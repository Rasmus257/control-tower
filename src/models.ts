// The only place that names models. A job's size picks them for both AIs.
import { HOME, readHome } from './home.ts'
import { parse, Stop } from './programs.ts'

/** Claude can have more models, with commas: the next one takes over when the account does not have the first, or it is busy. */
export type Choice = [model: string, effort: string]
type Models = { claude: Choice; astra: Choice }

const SIZES = {
  easy: { claude: ['sonnet', 'medium'], astra: ['gpt-6.2-sol', 'medium'] },
  normal: { claude: ['opus', 'high'], astra: ['gpt-6.3-astra', 'high'] },
  hard: { claude: ['opus', 'xhigh'], astra: ['gpt-6.3-astra', 'xhigh'] },
  security: { claude: ['claude-mythos-5-2,opus', 'xhigh'], astra: ['gpt-6.3-astra', 'xhigh'] },
  fable: { claude: ['fable', 'high'], astra: ['gpt-6.3-astra', 'xhigh'] },
} satisfies Record<string, Models>

export type Size = keyof typeof SIZES
export const isSize = (text: string | undefined): text is Size => text !== undefined && Object.hasOwn(SIZES, text)

export const asSize = (text: string): Size => {
  if (!isSize(text)) throw new Stop(`size must be one of: ${Object.keys(SIZES).join(', ')}`)
  return text
}

/** What a job gets: a size, and after a colon the model for the AI that builds, when the user named one: easy:luna. */
export type Wanted = { size: Size; model: string }

export const asWanted = (text: string): Wanted => {
  const [, size = '', model] = /^([^:]*)(?::(.*))?$/s.exec(text)!
  if (model === '') throw new Stop('there is no model after the colon, write it like easy:luna')
  return { size: asSize(size), model: model?.toLowerCase() ?? '' }
}

/** models.json in Tower's folder can name other ones, for example { "hard": { "claude": ["fable", "high"] } }. */
export const modelsFor = (size: Size): Models => {
  const text = readHome('models.json')
  const mine = text ? parse<Partial<Record<Size, Partial<Models>>>>(text) : {}
  if (!mine) throw new Stop(`${HOME}/models.json is not valid JSON`)
  const models = { ...SIZES[size], ...mine[size] }
  for (const choice of [models.claude, models.astra]) {
    if (!Array.isArray(choice) || choice.length !== 2 || !choice.every(one => typeof one === 'string')) throw new Stop(`${HOME}/models.json: ${size} needs ["model", "effort"]`)
  }
  return models
}
