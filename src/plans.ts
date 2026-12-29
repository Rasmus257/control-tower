// What is left of the Claude and the Codex plan. Both makers' own programs answer this for free, without a model.
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'

import type { Plan } from '../types/index.d.ts'
import { CLIENT, codexEnv } from './codex.ts'
import { readCache, saveCache } from './home.ts'
import { findClaude, findCodex, parse, run, Stop, type Program } from './programs.ts'
import { planWords } from './shared.ts'

type Maker = 'claude' | 'codex'
type ClaudeLimit = {
  percent: number
  resets_at?: string | null
  scope?: { model?: { display_name?: string } | null } | null
}
type CodexLimit = { usedPercent: number; resetsAt?: number | null }
type CodexLimits = { primary?: CodexLimit | null; secondary?: CodexLimit | null }

// Several panels ask, and Claude Code works some seconds for it, so they share one answer.
const KEEP_MS = 9 * 60_000
// When the next look fails, the last answer is still close enough.
const STILL_GOOD_MS = 60 * 60_000

const percentLeft = (used: number) => Math.min(100, Math.max(0, Math.round(100 - used)))
const isoDate = (at: string | number | null | undefined) => {
  const date = new Date(at || NaN)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

/** Of several limits, the one that stops the work first. */
const planFrom = (
  name: Plan['name'],
  limits: { used: number; resets: string }[],
  others: Plan['others'] = [],
): Plan | null => {
  const first = limits.sort((a, b) => b.used - a.used)[0]
  return first ? { name, left: percentLeft(first.used), resets: first.resets, others } : null
}

/** A limit with a scope is for some models only, like Fable's. */
export const claudePlan = (limits: ClaudeLimit[] | null | undefined) =>
  planFrom(
    'Claude',
    (limits ?? [])
      .filter(limit => !limit.scope)
      .map(limit => ({ used: limit.percent, resets: isoDate(limit.resets_at) })),
    (limits ?? []).flatMap(limit =>
      limit.scope?.model?.display_name
        ? [{ name: limit.scope.model.display_name, left: percentLeft(limit.percent) }]
        : [],
    ),
  )

export const codexPlan = (limits: CodexLimits | null | undefined) =>
  planFrom(
    'Codex',
    [limits?.primary, limits?.secondary]
      .filter(limit => !!limit)
      .map(limit => ({ used: limit.usedPercent, resets: isoDate((limit.resetsAt ?? 0) * 1000) })),
  )

// On a computer busy with tests this took 40 seconds.
const SLOW_MS = 2 * 60_000

// Without settings, so none of the user's plugins, hooks or servers start for this.
const askClaude = async (claude: Program) => {
  const { out } = await run(
    claude,
    [
      '-p',
      '/usage',
      '--model',
      'haiku',
      '--output-format',
      'stream-json',
      '--verbose',
      '--no-session-persistence',
      '--strict-mcp-config',
      '--setting-sources',
      '',
    ],
    { cwd: tmpdir(), timeout: SLOW_MS },
  )
  const report = out.split('\n').find(line => line.includes('"usage_report"')) ?? ''
  return parse<{ usage_report?: { rate_limits?: { limits?: ClaudeLimit[] } } }>(report)?.usage_report?.rate_limits
    ?.limits
}

const askCodex = ([file, ...before]: Program) =>
  new Promise<CodexLimits | undefined>(done => {
    const child = spawn(file, [...before, 'app-server'], {
      cwd: tmpdir(),
      env: codexEnv(),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const say = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`)
    const end = (answer?: CodexLimits) => {
      clearTimeout(timer)
      child.kill()
      done(answer)
    }
    const timer = setTimeout(end, SLOW_MS)
    child.on('error', () => end()).on('exit', () => end())
    child.stdin.on('error', () => end())
    createInterface({ input: child.stdout }).on('line', line => {
      const got = parse<{ id?: number; result?: { rateLimits?: CodexLimits } }>(line)
      if (got?.id === 1) {
        say({ method: 'initialized' })
        say({ id: 2, method: 'account/rateLimits/read' })
      }
      if (got?.id === 2) end(got.result?.rateLimits)
    })
    say({ id: 1, method: 'initialize', params: CLIENT })
  })

const ask = async (maker: Maker): Promise<Plan | null> => {
  if (maker === 'claude') return claudePlan(await askClaude(findClaude()))
  const codex = findCodex()
  return codex && codexPlan(await askCodex(codex))
}

const planOf = async (maker: Maker): Promise<Plan[]> => {
  const file = `plan-${maker}.json`
  const kept = readCache<{ at: number; plan: Plan }>(file)
  const age = Date.now() - (kept?.at ?? 0)
  if (kept && age < KEEP_MS) return [kept.plan]
  const fresh = await ask(maker)
  if (fresh) saveCache(file, { at: Date.now(), plan: fresh })
  if (fresh) return [fresh]
  if (kept && age < STILL_GOOD_MS) return [kept.plan]
  if (maker === 'codex' && !findCodex()) return []
  throw new Stop(`${maker} did not say how much is left of its plan`)
}

/** What the panel saw last, in words. Empty when that is too long ago. */
export const lastPlans = () =>
  (['claude', 'codex'] as const)
    .flatMap(maker => {
      const kept = readCache<{ at: number; plan: Plan }>(`plan-${maker}.json`)
      if (!kept || Date.now() - kept.at > STILL_GOOD_MS) return []
      return [
        [planWords(kept.plan, Date.now()), ...kept.plan.others.map(model => `${model.name} ${model.left}%`)].join(', '),
      ]
    })
    .join('. ')

/** Of one maker, or of both, and then one that does not answer is left out. */
export const plans = async (maker?: string): Promise<Plan[]> => {
  if (maker === 'claude' || maker === 'codex') return planOf(maker)
  if (maker !== undefined) throw new Stop('the plan must be claude or codex')
  return (await Promise.all([planOf('claude'), planOf('codex')].map(answer => answer.catch(() => [])))).flat()
}
