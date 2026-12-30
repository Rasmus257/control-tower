// What the settings in the panel show, and what a pick in there changes.
import type { Settings } from '../types/index.d.ts'
import { askOnce } from './codex.ts'
import { HOME, readHome } from './home.ts'
import { type Builder, CLAUDE_MODELS, modelsFor, saveModel, type Size } from './models.ts'
import { findCodex, Stop } from './programs.ts'
import { capital } from './shared.ts'

type Option = Settings[Builder]['options'][number]

/** Without fable, which is one model by name. Security work never goes to GPT. */
const SIZES: Record<Builder, Size[]> = {
  claude: ['easy', 'normal', 'hard', 'security'],
  astra: ['easy', 'normal', 'hard'],
}

/** "claude-mythos-5-2,opus" is "Mythos 5.2 or Opus". */
const claudeLabel = (models: string) =>
  models
    .split(',')
    .map(model => capital(model.trim().replace(/^claude-/, '')).replace(/-(\d+)-(\d+)$/, ' $1.$2'))
    .join(' or ')
const claudeOption = (value: string): Option => ({ value, label: claudeLabel(value) })

const gptOptions = async (): Promise<Option[] | null> => {
  const codex = findCodex()
  if (!codex) return null
  type Model = { id: string; displayName?: string; hidden?: boolean }
  const answer = await askOnce<{ data?: Model[] }>(codex, 'model/list', {})
  return (answer?.data ?? [])
    .filter(({ hidden }) => !hidden)
    .map(({ id, displayName }) => ({ value: id, label: displayName ?? id }))
}

const modelsOf = (builder: Builder, options: Option[]): Settings[Builder] => {
  const sizes = SIZES[builder].map(size => {
    const [model, effort] = modelsFor(size)[builder]
    return { size, model, effort }
  })
  // One that is only in your own file belongs in the list too, or it would look like another one is picked.
  const own = [...new Set(sizes.map(({ model }) => model))].filter(
    model => !options.some(({ value }) => value === model),
  )
  const ownOption = (value: string) => (builder === 'claude' ? claudeOption(value) : { value, label: value })
  return { sizes, options: [...options, ...own.map(ownOption)] }
}

export const settings = async (): Promise<Settings> => {
  const gpt = await gptOptions()
  return {
    home: HOME,
    // The panel refuses the line ends of Windows.
    rules: readHome('AGENTS.md').replaceAll('\r', '').trim(),
    claude: modelsOf('claude', CLAUDE_MODELS.map(claudeOption)),
    astra: gpt ? modelsOf('astra', gpt) : { sizes: [], options: [] },
  }
}

export const pickModel = async (size: string, builder: string, model: string): Promise<Settings> => {
  if (builder !== 'claude' && builder !== 'astra') throw new Stop('builder must be claude or astra')
  const now = await settings()
  const { sizes, options } = now[builder]
  const row = sizes.find(one => one.size === size)
  if (!row) throw new Stop(`${builder} has no size ${size} to pick a model for`)
  if (!options.some(({ value }) => value === model))
    throw new Stop(`${builder} has no model ${model} here. It has: ${options.map(({ value }) => value).join(', ')}`)
  saveModel(row.size as Size, builder, model)
  return { ...now, [builder]: { options, sizes: sizes.map(one => (one === row ? { ...row, model } : one)) } }
}
