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

/** "Claude 64% left, 16% for each day until it resets". The second half only when it is known when that is. */
export const planWords = ({ name, left, resets }: Plan, now: number) => {
  const days = (Date.parse(resets) - now) / DAY
  return `${name} ${left}% left${days > 0 ? `, ${Math.round(left / Math.max(days, 1))}% for each day until it resets` : ''}`
}
