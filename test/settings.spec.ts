// What the settings in the panel show and change.
import assert from 'node:assert/strict'
import { existsSync, linkSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { computer } from './helpers.ts'

/** How Claude Code tells which models an account has: the newest under a short name, then older ones and Mythos. */
const HAS = [
  ['default', 'claude-opus-5-6', 'Default (recommended)'],
  ['opus', 'claude-opus-5-6', 'Opus 5.6'],
  ['sonnet', 'claude-sonnet-5-6', 'Sonnet 5.6'],
  ['haiku', 'claude-haiku-5-5', 'Haiku 5.5'],
  ['claude-opus-5-5', 'claude-opus-5-5', 'Opus 5.5'],
]
/** What it says when it does not look the account up: with telemetry off, or nobody signed in. */
const SHORT = [
  ['default', 'claude-opus-5-6', 'Default (recommended)'],
  ['opus', 'claude-opus-5-6', 'Opus'],
  ['haiku', 'claude-haiku-5-5', 'Haiku'],
]
const MYTHOS = ['claude-mythos-5-2', 'claude-mythos-5-2', 'Mythos 5.2']
const claudeHas = (models: string[][]) => ({
  out: JSON.stringify({
    type: 'control_response',
    response: {
      subtype: 'success',
      response: {
        models: models.map(([value, resolvedModel, displayName]) => ({ value, resolvedModel, displayName })),
      },
    },
  }),
})

const setUp = (models = [...HAS, MYTHOS]) => {
  const pc = computer()
  pc.answer({ '-p': claudeHas(models) })
  const file = join(pc.home, 'models.json')
  return {
    pc,
    write: (text: string) => writeFileSync(file, text),
    kept: () => (existsSync(file) ? readFileSync(file, 'utf8') : ''),
    settings: async (...args: string[]) => {
      const { code, out, err } = await pc.tower(['settings', ...args])
      return { code, err, said: code === 0 ? JSON.parse(out) : null }
    },
  }
}
const rowOf = (said: any, size: string, builder: string) => said[builder].find((one: any) => one.size === size)
const modelOf = (said: any, size: string, builder: string) => {
  const { model, effort } = rowOf(said, size, builder)
  return [model, effort]
}
const labels = (said: any, size: string, builder: string) =>
  rowOf(said, size, builder).options.map((one: any) => one.label)
/** What the panel shows as picked. */
const picked = (said: any, size: string, builder: string) => {
  const { model, options } = rowOf(said, size, builder)
  return options.find((one: any) => one.value === model).label
}

test('only an explicit choice in personal settings gives a GPT build your Codex setup', async () => {
  const { pc, settings, write } = setUp()
  write('{"rights":"codex"}')
  writeFileSync(join(pc.home, 'AGENTS.md'), 'Use my own Codex setup')
  pc.answer({ service: { config: { sandbox_mode: 'danger-full-access' } } })
  const file = join(pc.root, '.cache/control-tower/gpt-rights.json')
  const read = async () => (await settings()).said.rights
  assert.equal((await read()).value, 'tower')
  const { said, err } = await settings('rights', 'codex')
  assert.equal(said.rights.value, 'codex')
  assert.deepEqual(
    said.rights.options.map((o: any) => o.label),
    ["Tower's rights", 'My own Codex setup'],
  )
  assert.match(err, /full access.*keys and sign-ins.*push code.*change this setting.*web.*nobody is watching/i)
  assert.equal((await settings('rights', 'other')).code, 1)
  assert.equal((await read()).value, 'codex')
  await settings('rights', 'tower')
  assert.equal((await read()).value, 'tower')
  for (const bad of ['"codex', '"other"', '{"rights":"codex"}', 'null']) {
    writeFileSync(file, bad)
    assert.equal((await read()).value, 'tower')
  }
  const projectFile = join(pc.project, 'gpt-rights.json')
  writeFileSync(projectFile, '"codex"')
  unlinkSync(file)
  linkSync(projectFile, file)
  assert.equal((await read()).value, 'tower')
  await settings('rights', 'tower')
  assert.equal(readFileSync(projectFile, 'utf8'), '"codex"')
})

test('it shows your folder, your rules, and which models there are for each size', async () => {
  const { pc, write, settings } = setUp()
  writeFileSync(join(pc.home, 'AGENTS.md'), 'Merge small fixes yourself.\r\nAsk first.\r\n')
  write('{ "security": { "claude": ["claude-mythos-5-2", "high"] } }')
  const { said } = await settings()
  assert.equal(said.rules, 'Merge small fixes yourself.\nAsk first.')
  assert.match(said.home, /\/tower$/)
  assert.deepEqual(modelOf(said, 'easy', 'claude'), ['sonnet', 'medium'])
  assert.deepEqual(modelOf(said, 'security', 'claude'), ['claude-mythos-5-2', 'high'])
  assert.deepEqual(labels(said, 'easy', 'astra'), [
    'GPT-6.3-ASTRA',
    'GPT-6.2-ASTRA',
    'GPT-6.2-SOL',
    'GPT-6-LUNA',
    'GPT-5.6-LUNA',
  ])
  assert.deepEqual(modelOf(said, 'security', 'astra'), ['gpt-6.3-astra', 'xhigh'])
})

test('you can pick what your account has, the newest of each kind', async () => {
  const mine = (await setUp().settings()).said
  for (const size of ['easy', 'audit', 'security'])
    assert.deepEqual(labels(mine, size, 'claude'), ['Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5', 'Mythos 5.2'])
  assert.deepEqual([picked(mine, 'audit', 'claude'), picked(mine, 'security', 'claude')], ['Mythos 5.2', 'Opus 5.6'])
  // Astra has one model for both, so there is one to pick.
  assert.equal(rowOf(mine, 'audit', 'astra'), undefined)
  // Without Mythos the job runs on Opus, so that is what it says.
  const other = (await setUp(HAS).settings()).said
  assert.deepEqual(labels(other, 'audit', 'claude'), ['Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5'])
  assert.equal(picked(other, 'audit', 'claude'), 'Opus 5.6')
})

test('what you wrote in the file yourself shows as picked, whatever way it is written', async () => {
  const { write, settings } = setUp()
  const pickedWith = async (model: string) => {
    write(JSON.stringify({ easy: { claude: [model, 'low'] } }))
    const { said } = await settings()
    return [picked(said, 'easy', 'claude'), labels(said, 'easy', 'claude').length]
  }
  assert.deepEqual(await pickedWith('claude-opus-5-6'), ['Opus 5.6', 4])
  assert.deepEqual(await pickedWith('haiku, opus'), ['Haiku 5.5', 4])
  // An older one, and one nobody knows, come on top of the list.
  assert.deepEqual(await pickedWith('claude-opus-5-5'), ['Opus 5.5', 5])
  assert.deepEqual(await pickedWith('claude-new-9-20270101'), ['New 9', 5])
  assert.deepEqual(await pickedWith('my-own-model'), ['my-own-model', 5])
})

test('when Claude does not look your account up, it never says that you do not have Mythos', async () => {
  const { write, kept, settings } = setUp(SHORT)
  const { said } = await settings()
  assert.equal(picked(said, 'audit', 'claude'), 'Mythos 5.2 or Opus')
  assert.deepEqual(labels(said, 'audit', 'claude'), ['Opus', 'Haiku', 'Mythos 5.2 or Opus'])
  // Another pick can be taken back.
  const other = (await settings('audit', 'claude', 'opus')).said
  assert.equal(picked(other, 'audit', 'claude'), 'Opus')
  await settings('audit', 'claude', 'claude-mythos-5-2,opus')
  assert.equal(JSON.parse(kept()).audit.claude, undefined)
  write('{ "audit": { "claude": ["claude-mythos-5-2", "high"] } }')
  assert.equal(picked((await settings()).said, 'audit', 'claude'), 'Mythos 5.2')
})

test('when Claude or Codex does not answer, what is set still shows', async () => {
  const { pc, settings } = setUp()
  pc.answer({ '-p': { err: 'not signed in', code: 1 } })
  const { said } = await settings()
  assert.deepEqual(labels(said, 'normal', 'claude'), ['Opus'])
  assert.equal(said.astra.length, 5)
})

test('going back to Mythos for an audit gives back the Opus that steps in for it', async () => {
  const { kept, settings } = setUp()
  const { said } = await settings('audit', 'claude', 'opus')
  const mythos = rowOf(said, 'audit', 'claude').options.find((one: any) => one.label === 'Mythos 5.2').value
  await settings('audit', 'claude', mythos)
  assert.equal(JSON.parse(kept()).audit.claude, undefined)
})

test('another model for a size leaves the rest of your file as it is, and the next job gets it', async () => {
  const { pc, write, kept, settings } = setUp()
  write(
    '{ "easy": { "claude": ["opus", "low"], "astra": ["gpt-6-luna", "low"] }, "hard": { "claude": ["fable", "high"] } }',
  )
  const { said } = await settings('easy', 'claude', 'haiku')
  assert.deepEqual(modelOf(said, 'easy', 'claude'), ['haiku', 'low'])
  assert.deepEqual(JSON.parse(kept()), {
    easy: { claude: ['haiku', 'low'], astra: ['gpt-6-luna', 'low'] },
    hard: { claude: ['fable', 'high'] },
  })
  const { out } = await pc.tower(['start', pc.project, 'my-job', 'claude', 'easy'], 'x')
  assert.match(out, /Claude: haiku, low effort\.$/)
})

test('another reviewer for security leaves its builder as it is, and still builds nothing', async () => {
  const { pc, write, kept, settings } = setUp()
  write('{ "security": { "claude": ["opus", "high"] } }')
  await settings('security', 'astra', 'gpt-6-luna')
  assert.deepEqual(JSON.parse(kept()).security, { claude: ['opus', 'high'], astra: ['gpt-6-luna', 'xhigh'] })
  const { out } = await pc.tower(['start', pc.project, 'one', 'claude', 'security'], 'x')
  assert.match(out, /Claude: opus, high effort\. Astra: gpt-6-luna, xhigh effort, reviews\./)
  const audit = await pc.tower(['start', pc.project, 'look', 'claude', 'audit'], 'x')
  assert.match(audit.out, /Astra: gpt-6-luna, xhigh effort, reviews\./)
  const { err } = await pc.tower(['start', pc.project, 'two', 'astra', 'security'], 'x')
  assert.match(err, /security work is for Claude/)
})

test("Tower's own choice is not written down, so a newer Tower can still change it", async () => {
  const { kept, settings } = setUp()
  await settings('easy', 'claude', 'haiku')
  assert.deepEqual(JSON.parse(kept()).easy.claude, ['haiku', 'medium'])
  await settings('easy', 'claude', 'sonnet')
  assert.equal(JSON.parse(kept()).easy.claude, undefined)
})

test('a file with a mistake in it is never written over', async () => {
  const { write, kept, settings } = setUp()
  write('{ easy')
  const { code, err } = await settings('easy', 'claude', 'haiku')
  assert.equal(code, 1)
  assert.match(err, /models\.json is not valid JSON/)
  assert.equal(kept(), '{ easy')
})

test('a wrong size, AI or model changes nothing', async () => {
  const { kept, settings } = setUp()
  for (const args of [
    ['huge', 'claude', 'opus'],
    ['easy', 'gemini', 'opus'],
    ['easy', 'claude', ''],
    ['easy', 'claude', ' '],
    ['easy', 'claude'],
    ['easy', 'claude', 'gpt-6-luna'],
    ['easy', 'claude', 'fable'],
    ['easy', 'astra', 'opus'],
    ['easy', 'astra', 'gpt-secret'],
  ])
    assert.equal((await settings(...args)).code, 1, args.join(' '))
  assert.equal(kept(), '')
})

test(
  'without Codex there is nothing to pick for GPT, and the rest still works',
  { skip: process.platform === 'win32' && 'the Codex app from the Store may be here' },
  async () => {
    const { pc } = setUp()
    const { code, out } = await pc.tower(['settings'], '', { TOWER_CODEX: '', PATH: join(pc.root, 'bin') })
    const { claude, astra } = JSON.parse(out)
    assert.deepEqual([code, claude.length, astra], [0, 6, []])
  },
)
