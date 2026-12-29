// What is left of the Claude and the Codex plan. Both makers' own programs answer this for free, without a model.
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'

import type { Plan } from '../types/index.d.ts'
import { readCache, saveCache } from './home.ts'
import { findClaude, findCodex, parse, run, type Program } from './programs.ts'

type ClaudeLimit = { percent: number; resets_at?: string | null; scope?: { model?: { display_name?: string } | null } | null }
type CodexLimit = { usedPercent: number; resetsAt?: number | null }
type CodexLimits = { primary?: CodexLimit | null; secondary?: CodexLimit | null }

// Several panels ask, and Claude Code works some seconds for it, so they share one answer.
const KEEP_MS = 9 * 60_000
const CACHE = 'plans.json'

const left = (used: number) => Math.min(100, Math.max(0, Math.round(100 - used)))
const isoDate = (at: string | number | null | undefined) => {
  const date = new Date(at || NaN)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

/** Of several limits, the one that stops the work first. */
const plan = (name: Plan['name'], limits: { used: number; resets: string }[], others: Plan['others'] = []): Plan | null => {
  const first = limits.sort((a, b) => b.used - a.used)[0]
  return first ? { name, left: left(first.used), resets: first.resets, others } : null
}

/** A limit with a scope is for some models only, like Fable's. */
export const claudePlan = (limits: ClaudeLimit[] | null | undefined) => plan('Claude',
  (limits ?? []).filter(limit => !limit.scope).map(limit => ({ used: limit.percent, resets: isoDate(limit.resets_at) })),
  (limits ?? []).flatMap(limit => limit.scope?.model?.display_name ? [{ name: limit.scope.model.display_name, left: left(limit.percent) }] : []))

export const codexPlan = (limits: CodexLimits | null | undefined) => plan('Codex',
  [limits?.primary, limits?.secondary].filter(limit => !!limit).map(limit => ({ used: limit.usedPercent, resets: isoDate((limit.resetsAt ?? 0) * 1000) })))

// Without settings, so none of the user's plugins, hooks or servers start for this.
const askClaude = async (claude: Program) => {
  const { out } = await run(claude, ['-p', '/usage', '--model', 'haiku', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config', '--setting-sources', ''], { cwd: tmpdir(), timeout: 60_000 })
  const line = out.split('\n').find(line => line.includes('"usage_report"')) ?? ''
  return parse<{ usage_report?: { rate_limits?: { limits?: ClaudeLimit[] } } }>(line)?.usage_report?.rate_limits?.limits
}

const askCodex = ([file, ...before]: Program) => new Promise<CodexLimits | undefined>(done => {
  const child = spawn(file, [...before, 'app-server'], { cwd: tmpdir(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
  const say = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`)
  const end = (answer?: CodexLimits) => { clearTimeout(timer); child.kill(); done(answer) }
  const timer = setTimeout(end, 20_000)
  child.on('error', () => end()).on('exit', () => end())
  child.stdin.on('error', () => end())
  createInterface({ input: child.stdout }).on('line', line => {
    const got = parse<{ id?: number; result?: { rateLimits?: CodexLimits } }>(line)
    if (got?.id === 1) { say({ method: 'initialized' }); say({ id: 2, method: 'account/rateLimits/read' }) }
    if (got?.id === 2) end(got.result?.rateLimits)
  })
  say({ id: 1, method: 'initialize', params: { clientInfo: { name: 'control-tower', title: 'Tower', version: '1' } } })
})

export const plans = async (): Promise<Plan[]> => {
  const kept = readCache<{ at: number; plans: Plan[] }>(CACHE)
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.plans
  const codex = findCodex()
  const [claudeLimits, codexLimits] = await Promise.all([askClaude(findClaude()), codex && askCodex(codex)])
  const found = [claudePlan(claudeLimits), codexPlan(codexLimits)].filter(one => one !== null)
  // An answer that lacks one is not kept, so the next panel tries again.
  if (found.length === (codex ? 2 : 1)) saveCache(CACHE, { at: Date.now(), plans: found })
  return found
}
