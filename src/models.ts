// The only place that names models. A job's size picks them for both AIs.
import { writeFileSync } from 'node:fs'

import { HOME, makeHome, readHome } from './home.ts'
import { parse, Stop } from './programs.ts'

/** Claude can have more models, with commas: the next one takes over when the account does not have the first, or it is busy. */
export type Choice = [model: string, effort: string]
type Models = { claude: Choice; astra: Choice }
export type Builder = keyof Models

const SIZES = {
  easy: { claude: ['sonnet', 'medium'], astra: ['gpt-6.2-sol', 'medium'] },
  // Half the price of Opus. Astra stays the strong one, because it reviews this.
  clear: { claude: ['sonnet', 'high'], astra: ['gpt-6.3-astra', 'medium'] },
  // Medium is both makers' own default. In Anthropic's tests xhigh cost over twice as much as high, for about one point.
  normal: { claude: ['opus', 'medium'], astra: ['gpt-6.3-astra', 'medium'] },
  hard: { claude: ['opus', 'high'], astra: ['gpt-6.3-astra', 'high'] },
  // Mythos finds what others miss, and costs twice as much. A hole that is known does not need it.
  audit: { claude: ['claude-mythos-5-2,opus', 'xhigh'], astra: ['gpt-6.3-astra', 'xhigh'] },
  security: { claude: ['opus', 'xhigh'], astra: ['gpt-6.3-astra', 'xhigh'] },
  fable: { claude: ['fable', 'high'], astra: ['gpt-6.3-astra', 'xhigh'] },
} satisfies Record<string, Models>

/** Tower's own choice, whatever models.json says. */
export const usualModel = (size: Size, builder: Builder): string => SIZES[size][builder][0]
export const inOrder = (models: string) => models.split(/\s*,\s*/)

/** A choice as Tower's chat reads it. */
export const inWords = ([models, effort]: Choice) => {
  const [model, ...others] = inOrder(models)
  return `${model}${others.length ? ` (or ${others.join(' or ')}, if this account does not have it)` : ''}, ${effort} effort`
}

export type Size = keyof typeof SIZES
export const isSize = (text: string | undefined): text is Size => text !== undefined && Object.hasOwn(SIZES, text)
/** Astra only reviews these. */
export const isForClaude = (size: Size | undefined) => size === 'audit' || size === 'security'

/** What a job gets: a size, and after a colon the model for the AI that builds, when the user named one: easy:luna. */
export type Wanted = { size: Size; model: string }

export const asWanted = (text: string): Wanted => {
  const [, size = '', model] = /^([^:]*)(?::(.*))?$/s.exec(text)!
  if (model === '') throw new Stop('there is no model after the colon, write it like easy:luna')
  if (!isSize(size)) throw new Stop(`size must be one of: ${Object.keys(SIZES).join(', ')}`)
  return { size, model: model?.toLowerCase() ?? '' }
}

type Own = Partial<Record<Size, Partial<Models>>>
const ownModels = () => {
  const text = readHome('models.json')
  const own = text ? parse<Own>(text) : {}
  if (!own) throw new Stop(`${HOME}/models.json is not valid JSON`)
  return own
}

/** models.json in Tower's folder can name other ones, for example { "hard": { "claude": ["fable", "high"] } }. */
export const modelsFor = (size: Size): Models => {
  const own = ownModels()
  // Astra has one model for both kinds of security work, so there is one to pick.
  const shared = size === 'audit' && own.security?.astra ? { astra: own.security.astra } : {}
  const models = { ...SIZES[size], ...shared, ...own[size] }
  for (const choice of [models.claude, models.astra]) {
    if (!Array.isArray(choice) || choice.length !== 2 || !choice.every(one => typeof one === 'string'))
      throw new Stop(`${HOME}/models.json: ${size} needs ["model", "effort"]`)
  }
  return models
}

/** The rest of the file stays. Back on Tower's own choice nothing is written down, so a newer Tower can still change it. */
export const saveModel = (size: Size, builder: Builder, model: string) => {
  const own = ownModels()
  const [, effort] = modelsFor(size)[builder]
  const [usual, usualEffort] = SIZES[size][builder]
  const isUsual = model === usual && effort === usualEffort
  own[size] = { ...own[size], [builder]: isUsual ? undefined : [model, effort] }
  const lines = Object.entries(own).map(([name, models]) => `  ${JSON.stringify(name)}: ${JSON.stringify(models)}`)
  makeHome()
  writeFileSync(`${HOME}/models.json`, `{\n${lines.join(',\n')}\n}\n`)
}
