// What is left of the Claude and the Codex plan. Both makers' own programs answer this for free, without a model.
import { tmpdir } from 'node:os'

import type { Plan } from '../types/index.d.ts'
import { builtLately } from './board.ts'
import { ANSWER_MS, askOnce } from './codex.ts'
import { readCache, readHome, saveCache } from './home.ts'
import { ALONE, findClaude, findCodex, parse, run, Stop, type Program } from './programs.ts'
import { claudeShare, planWords } from './shared.ts'

type Maker = 'claude' | 'codex'
type ClaudeLimit = {
  percent: number
  resets_at?: string | null
  scope?: { model?: { display_name?: string } | null } | null
}
type CodexLimit = { usedPercent: number; resetsAt?: number | null }
type CodexLimits = { primary?: CodexLimit | null; secondary?: CodexLimit | null; planType?: string | null }
type Known = { label: string; size: number }

// The size is what it costs a month in dollars: the makers give no number that works for both.
const CLAUDE_PLANS: Record<string, Known> = {
  pro: { label: 'Pro', size: 20 },
  max_5x: { label: 'Max 5x', size: 100 },
  max_20x: { label: 'Max 20x', size: 200 },
}
const CODEX_PLANS: Record<string, Known> = {
  plus: { label: 'Plus', size: 20 },
  prolite: { label: 'Pro, $100', size: 100 },
  pro: { label: 'Pro, $200', size: 200 },
}
const known = (plans: Record<string, Known>, name: string | null | undefined) =>
  name && Object.hasOwn(plans, name) ? plans[name] : undefined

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
  const longest = limits.reduce((a, b) => (b.resets > a.resets ? b : a), first!)
  return first
    ? {
        name,
        left: percentLeft(first.used),
        resets: first.resets,
        others,
        ...(longest !== first && { week: { left: percentLeft(longest.used), resets: longest.resets } }),
      }
    : null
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

export const codexPlan = (limits: CodexLimits | null | undefined): Plan | null => {
  const plan = planFrom(
    'Codex',
    [limits?.primary, limits?.secondary]
      .filter(limit => !!limit)
      .map(limit => ({ used: limit.usedPercent, resets: isoDate((limit.resetsAt ?? 0) * 1000) })),
  )
  return plan && { ...plan, ...known(CODEX_PLANS, limits?.planType) }
}

const askClaude = async (claude: Program) => {
  const { out } = await run(claude, ['-p', '/usage', '--model', 'haiku', ...ALONE], {
    cwd: tmpdir(),
    timeout: ANSWER_MS,
  })
  const report = out.split('\n').find(line => line.includes('"usage_report"')) ?? ''
  return parse<{ usage_report?: { rate_limits?: { limits?: ClaudeLimit[] } } }>(report)?.usage_report?.rate_limits
    ?.limits
}

/** Only the name of the plan is taken from the answer. Without it everything else still works. */
const claudeTier = async (claude: Program) =>
  parse<{ planTier?: string }>((await run(claude, ['auth', 'status', '--json'], { cwd: tmpdir() })).out)?.planTier

const ask = async (maker: Maker): Promise<Plan | null> => {
  if (maker === 'claude') {
    const plan = claudePlan(await askClaude(findClaude()))
    return plan && { ...plan, ...known(CLAUDE_PLANS, await claudeTier(findClaude())) }
  }
  const codex = findCodex()
  const answer = codex && (await askOnce<{ rateLimits?: CodexLimits }>(codex, 'account/rateLimits/read'))
  return answer ? codexPlan(answer.rateLimits) : null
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

/** What the panel saw last, without what is too long ago. */
const keptPlans = () =>
  (['claude', 'codex'] as const).flatMap(maker => {
    const kept = readCache<{ at: number; plan: Plan }>(`plan-${maker}.json`)
    return kept && Date.now() - kept.at <= STILL_GOOD_MS ? [kept.plan] : []
  })

/** The same in words. */
export const lastPlans = () =>
  keptPlans()
    .map(plan => [planWords(plan, Date.now()), ...plan.others.map(model => `${model.name} ${model.left}%`)].join(', '))
    .join('. ')

/** So many workers start at once without asking. */
const AT_ONCE = 4
/** Each next job goes to the AI that is furthest behind its share, so both plans last until they fill up again. */
export const whoBuilds = (share: number, built: string[]): ('claude' | 'astra')[] => {
  let claude = built.filter(builder => builder === 'claude').length
  return Array.from({ length: AT_ONCE }, (_, index) => {
    if (share * (built.length + index + 1) - claude < 0.5) return 'astra'
    claude++
    return 'claude'
  })
}

/** Undefined when it is not known what is left of both plans. */
export const nextBuilders = () => {
  const share = claudeShare(keptPlans(), Date.now())
  return share === null ? undefined : whoBuilds(share, builtLately(readHome('board.md'), Date.now()))
}

/** Of one maker, or of both, and then one that does not answer is left out. */
export const plans = async (maker?: string): Promise<Plan[]> => {
  if (maker === 'claude' || maker === 'codex') return planOf(maker)
  if (maker !== undefined) throw new Stop('the plan must be claude or codex')
  return (await Promise.all([planOf('claude'), planOf('codex')].map(answer => answer.catch(() => [])))).flat()
}
