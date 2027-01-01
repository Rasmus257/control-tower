// What the settings in the panel show, and what a pick in there changes.
import { tmpdir } from 'node:os'

import type { ModelRow, Settings } from '../types/index.d.ts'
import { ANSWER_MS, askOnce } from './codex.ts'
import { HOME, readHome } from './home.ts'
import { type Builder, inOrder, modelsFor, saveModel, type Size, usualModel } from './models.ts'
import { ALONE, findClaude, findCodex, parse, run, Stop } from './programs.ts'
import { pickedRights, readPermissions, rightsWarning, saveRights, userConfig } from './rights.ts'
import { capital } from './shared.ts'

/** Without fable, which is one model by name. */
const SIZES: Size[] = ['easy', 'clear', 'normal', 'hard', 'audit', 'security']

/** A model this account has. A Claude one with a short name, like opus, also has a full one. */
type Model = { value: string; label: string; fullName?: string }

const claudeModels = async (): Promise<Model[]> => {
  // How Claude's own SDK starts a chat. The answer names the models of this account, and costs nothing.
  const question = { type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } }
  const { out } = await run(findClaude(), ['-p', '--input-format', 'stream-json', ...ALONE], {
    input: `${JSON.stringify(question)}\n`,
    cwd: tmpdir(),
    timeout: ANSWER_MS,
  })
  type Answer = {
    response?: { response?: { models?: { value: string; displayName: string; resolvedModel?: string }[] } }
  }
  const answer = parse<Answer>(out.split('\n').find(line => line.includes('"control_response"')) ?? '')
  return (answer?.response?.response?.models ?? [])
    .filter(({ value }) => value !== 'default')
    .map(({ value, displayName, resolvedModel }) => ({ value, label: displayName, fullName: resolvedModel }))
}

const gptModels = async (): Promise<Model[] | null> => {
  const codex = findCodex()
  if (!codex) return null
  type Answer = { data?: { id: string; displayName?: string; hidden?: boolean }[] }
  const answer = await askOnce<Answer>(codex, 'model/list', {})
  return (answer?.data ?? [])
    .filter(({ hidden }) => !hidden)
    .map(({ id, displayName }) => ({ value: id, label: displayName ?? id }))
}

/** Claude names seventeen, many of them old. Each kind starts with its newest: Opus 5.6, then Opus 5.5. */
const newest = (models: Model[]) => {
  const kind = ({ label }: Model) => label.split(' ')[0]
  return models.filter((model, index) => index === models.findIndex(other => kind(other) === kind(model)))
}

/** claude-mythos-5-2 is Mythos 5.2. Any other name stays as it is written. */
const nameOf = (model: string) => {
  const [, kind, version = ''] = /^(?:claude-)?([a-z]+)((?:-\d{1,2})*)(?:-\d{8})?$/.exec(model) ?? []
  return kind ? `${capital(kind)} ${version.slice(1).replaceAll('-', '.')}`.trim() : model
}

const rowsOf = (builder: Builder, has: Model[], offered = has) => {
  // With telemetry off, Claude does not look the account up and only gives its short names, like opus.
  const isLookedUp = has.some(({ value }) => /\d/.test(value))
  /** Of names with commas, a job gets the first one that this account has. */
  const used = (names: string) => {
    const found = inOrder(names).map(name => has.find(({ value, fullName }) => value === name || fullName === name))
    return isLookedUp ? found.find(one => one !== undefined) : found[0]
  }
  const sizes = builder === 'claude' ? SIZES : SIZES.filter(size => size !== 'audit')
  return sizes.map((size): ModelRow => {
    const [model, effort] = modelsFor(size)[builder]
    // Tower's own choice can name a second model that steps in, and picking the first one keeps that.
    const own = [...new Set([model, usualModel(size, builder)])]
    const options = offered.map(one => ({
      value: own.find(names => used(names) === one) ?? one.value,
      label: one.label,
    }))
    for (const names of own) {
      if (!options.some(({ value }) => value === names) && (names === model || !isLookedUp))
        options.push({ value: names, label: used(names)?.label ?? inOrder(names).map(nameOf).join(' or ') })
    }
    return { size, model, effort, options }
  })
}

const warningForCodex = async () => {
  const codex = findCodex()
  if (!codex) return rightsWarning()
  try {
    const setup = await readPermissions(codex)
    return rightsWarning(userConfig(setup), setup.hasProfiles)
  } catch {
    return rightsWarning()
  }
}

export const settings = async (choice?: string): Promise<Settings> => {
  const [claude, gpt, warning] = await Promise.all([claudeModels(), gptModels(), warningForCodex()])
  if (choice !== undefined) {
    if (choice === 'codex') console.error(warning)
    saveRights(choice)
  }
  return {
    home: HOME,
    rights: {
      value: pickedRights(),
      options: [
        { value: 'tower', label: "Tower's rights" },
        { value: 'codex', label: 'My own Codex setup' },
      ],
      warning,
    },
    // The panel refuses the line ends of Windows.
    rules: readHome('AGENTS.md').replaceAll('\r', '').trim(),
    claude: rowsOf('claude', claude, newest(claude)),
    astra: gpt ? rowsOf('astra', gpt) : [],
  }
}

export const pickModel = async (size: string, builder: string, model: string): Promise<Settings> => {
  if (builder !== 'claude' && builder !== 'astra') throw new Stop('builder must be claude or astra')
  const now = await settings()
  const row = now[builder].find(one => one.size === size)
  if (!row) throw new Stop(`${builder} has no size ${size} to pick a model for`)
  if (!row.options.some(({ value }) => value === model))
    throw new Stop(`${builder} has no model ${model} here. It has: ${row.options.map(({ value }) => value).join(', ')}`)
  saveModel(row.size as Size, builder, model)
  return { ...now, [builder]: now[builder].map(one => (one === row ? { ...row, model } : one)) }
}
