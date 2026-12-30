// What the settings in the panel show and change.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { computer } from './helpers.ts'

const setUp = () => {
  const pc = computer()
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
const modelOf = (said: any, size: string, builder: string) => {
  const { model, effort } = said[builder].sizes.find((one: any) => one.size === size)
  return [model, effort]
}

test('it shows your folder, your rules, and which models there are for each size', async () => {
  const { pc, write, settings } = setUp()
  writeFileSync(join(pc.home, 'AGENTS.md'), 'Merge small fixes yourself.\r\nAsk first.\r\n')
  write('{ "security": { "claude": ["claude-mythos-5-2", "high"] } }')
  const { said } = await settings()
  assert.equal(said.rules, 'Merge small fixes yourself.\nAsk first.')
  assert.match(said.home, /\/tower$/)
  assert.deepEqual(modelOf(said, 'easy', 'claude'), ['sonnet', 'medium'])
  assert.deepEqual(modelOf(said, 'security', 'claude'), ['claude-mythos-5-2', 'high'])
  const values = (builder: string) => said[builder].options.map((one: any) => one.value)
  // One you wrote in the file yourself can be picked too, or it would look like another one is set.
  assert.ok(values('claude').includes('claude-mythos-5-2'))
  assert.deepEqual(values('astra'), ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-luna', 'gpt-5.6-luna'])
  assert.deepEqual(
    said.claude.options.map((one: any) => one.label),
    ['Haiku', 'Sonnet', 'Opus', 'Fable', 'Mythos 5.2 or Opus', 'Mythos 5.2'],
  )
  // Security work never goes to GPT, so there is nothing to pick.
  assert.ok(!said.astra.sizes.some((one: any) => one.size === 'security'))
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
    ['easy', 'astra', 'opus'],
    ['easy', 'astra', 'gpt-secret'],
    ['security', 'astra', 'gpt-6-luna'],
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
    assert.deepEqual([code, claude.sizes.length, astra], [0, 4, { sizes: [], options: [] }])
  },
)
