// What the program and the panel both use. Nothing from Node in here, because the panel runs without it.
import type { Plan, PrState } from '../types/index.d.ts'

export const capital = <T extends string>(text: T) => (text.charAt(0).toUpperCase() + text.slice(1)) as Capitalize<T>

export const DAY = 24 * 60 * 60_000
export const WEEK = 7 * DAY

export const PR_WORDS = {
  draft: 'not finished',
  clash: 'clashes with newer code',
  changes: 'changes asked for',
  pass: 'tests pass',
  fail: 'tests fail',
  running: 'tests running',
  untested: 'no tests',
} as const satisfies Record<PrState, string>

/** How much of a plan can go each day until it fills up again, null when that is not known. */
const perDay = ({ left, resets, week = { left, resets } }: Plan, now: number) => {
  const days = (Date.parse(week.resets) - now) / DAY
  // A shorter limit that filled up again since the last look stops nothing.
  const most = Date.parse(resets) > now ? left : 100
  return days > 0 ? Math.min(most, week.left / Math.max(days, 1)) : null
}

/** The part of the jobs that Claude builds, from 0 to 1. Null when one of the plans is not known. */
export const claudeShare = (plans: readonly Plan[], now: number) => {
  const claude = plans.find(({ name }) => name === 'Claude')
  const codex = plans.find(({ name }) => name === 'Codex')
  const days = [claude, codex].map(plan => plan && perDay(plan, now))
  if (days[0] == null || days[1] == null) return null
  // A size of only one of them says nothing, so then it goes by the percentages.
  const sizes = claude?.size && codex?.size ? [claude.size, codex.size] : [1, 1]
  const [forClaude, forCodex] = [days[0] * sizes[0]!, days[1] * sizes[1]!]
  return forClaude + forCodex > 0 ? forClaude / (forClaude + forCodex) : null
}

/** "Claude 64% left, 16% for each day until it resets". The second half only when it is known when that is. */
export const planWords = ({ name, left, resets }: Plan, now: number) => {
  const days = (Date.parse(resets) - now) / DAY
  return `${name} ${left}% left${days > 0 ? `, ${Math.round(left / Math.max(days, 1))}% for each day until it resets` : ''}`
}
