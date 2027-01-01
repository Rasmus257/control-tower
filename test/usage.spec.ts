// What is left of the plans, and tokens used.
import assert from 'node:assert/strict'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { builtLately } from '../src/board.ts'
import { claudePlan, codexPlan, whoBuilds } from '../src/plans.ts'
import { claudeShare } from '../src/shared.ts'
import { modelName, readMore, type Today } from '../src/tokens.ts'
import { computer } from './helpers.ts'

const week = { percent: 50, resets_at: '2027-01-01T13:00:00+00:00', scope: null }
const fable = { ...week, percent: 28, scope: { model: { display_name: 'Fable' } } }

test('the numbers say what is left, not what is used, and Fable is named apart', () => {
  assert.deepEqual(claudePlan([week, fable]), {
    name: 'Claude',
    left: 50,
    resets: '2027-01-01T13:00:00.000Z',
    others: [{ name: 'Fable', left: 72 }],
  })
  assert.deepEqual(codexPlan({ primary: { usedPercent: 4, resetsAt: 1799109867 }, secondary: null }), {
    name: 'Codex',
    left: 96,
    resets: '2027-01-05T00:44:27.000Z',
    others: [],
  })
})

test('with several limits, the one that stops the work first is shown', () => {
  const hours = { percent: 90, resets_at: '2026-12-29T03:00:00+00:00', scope: null }
  assert.deepEqual(
    [claudePlan([week, hours, fable])!.left, claudePlan([week, hours, fable])!.resets],
    [10, '2026-12-29T03:00:00.000Z'],
  )
  assert.equal(
    codexPlan({ primary: { usedPercent: 10, resetsAt: 1 }, secondary: { usedPercent: 60, resetsAt: 2 } })!.left,
    40,
  )
  assert.equal(claudePlan([week, { ...fable, percent: 100 }])!.left, 50)
})

test('no answer is no plan, never a made up number, and a strange date does not hide the rest', () => {
  assert.equal(claudePlan([{ ...week, percent: 104 }])!.left, 0)
  for (const none of [undefined, null, [], [fable]]) assert.equal(claudePlan(none), null)
  for (const none of [undefined, null, {}, { primary: null, secondary: null }]) assert.equal(codexPlan(none), null)
  assert.deepEqual(
    [
      claudePlan([{ ...week, resets_at: 'soon' }])!.resets,
      claudePlan([{ ...week, resets_at: null }])!.resets,
      codexPlan({ primary: { usedPercent: 1 } })!.resets,
    ],
    ['', '', ''],
  )
})

const used = (percent: number) => ({
  out: JSON.stringify({ usage_report: { rate_limits: { limits: [{ ...week, percent }] } } }),
})
const asked = (pc: ReturnType<typeof computer>, who: string) => pc.calls().filter(call => call.me === who).length

test('a plan that does not answer never holds back the other one', async () => {
  const pc = computer()
  pc.answer({ '-p': { code: 1 }, limits: { primary: { usedPercent: 2, resetsAt: 1799109867 } } })
  const codex = await pc.tower(['plans', 'codex'])
  assert.deepEqual([JSON.parse(codex.out)[0].left, asked(pc, 'claude')], [98, 0])
  assert.deepEqual(
    JSON.parse((await pc.tower(['plans'])).out).map((plan: { name: string }) => plan.name),
    ['Codex'],
  )
  assert.equal((await pc.tower(['plans', 'gemini'])).code, 1)
})

test('no answer is asked again at once, a good one is kept for a while and used when the next one fails', async () => {
  const pc = computer()
  const claudeLeft = async () => {
    const { code, out } = await pc.tower(['plans', 'claude'])
    return code === 0 ? JSON.parse(out)[0].left : 'failed'
  }
  const age = (minutes: number) => {
    const file = join(pc.root, '.cache/control-tower/plan-claude.json')
    writeFileSync(
      file,
      JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), at: Date.now() - minutes * 60_000 }),
    )
  }
  pc.answer({ '-p': { code: 1 } })
  assert.equal(await claudeLeft(), 'failed')
  pc.answer({ '-p': used(59) })
  const looks = pc.calls().filter(call => call.args[1] === '/usage').length
  assert.deepEqual([await claudeLeft(), await claudeLeft()], [41, 41])
  assert.equal(pc.calls().filter(call => call.args[1] === '/usage').length, looks + 1)
  pc.answer({ '-p': { code: 1 } })
  age(20)
  assert.equal(await claudeLeft(), 41)
  age(61)
  assert.equal(await claudeLeft(), 'failed')
})

const now = Date.parse('2027-01-01T20:00:00Z')
const inDays = (days: number) => new Date(now + days * 864e5).toISOString()
const plan = (name: 'Claude' | 'Codex', left: number, days: number, more = {}) => ({
  name,
  left,
  resets: inDays(days),
  others: [],
  ...more,
})
const twentyX = { label: 'Max 20x', size: 200 }
const hundred = { label: 'Pro, $100', size: 100 }

test('which plans there are is read along, and one that Tower does not know has no size', async () => {
  const pc = computer()
  const limits = { primary: { usedPercent: 2, resetsAt: 1799109867 }, planType: 'prolite' }
  const ask = async (tier: string) => {
    pc.answer({ '-p': used(4), auth: { out: JSON.stringify({ email: 'me@x.se', planTier: tier }) }, limits })
    rmSync(join(pc.root, '.cache/control-tower'), { recursive: true, force: true })
    const { out } = await pc.tower(['plans'])
    assert.ok(!out.includes('me@x.se'))
    return JSON.parse(out).map(({ label, size }: { label?: string; size?: number }) => [label, size])
  }
  assert.deepEqual(await ask('max_20x'), [
    ['Max 20x', 200],
    ['Pro, $100', 100],
  ])
  assert.deepEqual((await ask('toString'))[0], [undefined, undefined])
  assert.equal(codexPlan({ ...limits, planType: 'something new' })!.label, undefined)
})

test('a plan twice as big gets twice the jobs, and without both sizes only the percentages count', () => {
  const share = (...plans: Parameters<typeof claudeShare>[0]) => {
    const found = claudeShare(plans, now)
    return found === null ? null : Math.round(found * 100)
  }
  const [claude, codex] = [plan('Claude', 90, 6, twentyX), plan('Codex', 90, 6, hundred)]
  assert.equal(share(claude, codex), 67)
  assert.equal(share(claude, plan('Codex', 90, 6)), 50)
  // It fills up again tomorrow, so what is left of it can go now.
  assert.equal(share(claude, plan('Codex', 90, 1, hundred)), 25)
  assert.equal(share(plan('Claude', 0, 6, twentyX), codex), 0)
  assert.equal(share(claude, plan('Codex', 0, 6, hundred)), 100)
  // Nothing left anywhere, one plan only, or a plan from before it filled up again.
  assert.equal(share(plan('Claude', 0, 6), plan('Codex', 0, 6)), null)
  assert.equal(share(claude), null)
  assert.equal(share(claude, plan('Codex', 90, -1, hundred)), null)
})

test('a limit of a few hours does not make a plan look bigger than its week', () => {
  const short = { percent: 50, resets_at: inDays(0.1), scope: null }
  const long = { percent: 40, resets_at: inDays(6), scope: null }
  const both = claudePlan([short, long])!
  assert.deepEqual([both.left, both.week], [50, { left: 60, resets: long.resets_at }])
  const codex = plan('Codex', 60, 6)
  assert.equal(claudeShare([both, codex], now), 0.5)
  // With nearly nothing left of those hours, the other one goes first.
  assert.ok(claudeShare([claudePlan([{ ...short, percent: 99 }, long])!, codex], now)! < 0.1)
  // Those hours are over by now, so only the week still counts.
  assert.equal(
    claudeShare([claudePlan([{ ...short, percent: 100, resets_at: inDays(-0.01) }, long])!, codex], now),
    0.5,
  )
})

test('the jobs follow the share from the first one on, and who built too much waits', () => {
  const built = (claude: number, astra: number) => [...Array(claude).fill('claude'), ...Array(astra).fill('astra')]
  assert.deepEqual(whoBuilds(2 / 3, []), ['claude', 'astra', 'claude', 'claude'])
  assert.deepEqual(whoBuilds(2 / 3, built(10, 2)), ['astra', 'astra', 'astra', 'claude'])
  assert.deepEqual(whoBuilds(1, built(0, 9)), Array(4).fill('claude'))
  assert.deepEqual(whoBuilds(0, built(9, 0)), Array(4).fill('astra'))
  // Over a whole week of jobs the share comes out.
  const all: string[] = []
  while (all.length < 30) all.push(whoBuilds(2 / 3, all)[0]!)
  assert.equal(all.filter(one => one === 'claude').length, 20)
})

test('open jobs and those finished today count, older ones are in what is left of the plans already', () => {
  const board = `## Needs you
- A | web | claude | web-a
## Working
- B | web | Astra | web-b
  a note | with | claude
- No builder | web
## Dates
- C | web | claude | web-c | 2027-01-02
## Done
- D | shop | claude | shop-d | 2026-12-30
- E | shop | astra | shop-e | 2027-01-01 | cancelled
- Old | shop | claude | shop-old | 2026-12-20
`
  assert.deepEqual(builtLately(board, now), ['claude', 'astra', 'astra'])
  assert.deepEqual(builtLately('', now), [])
})

const midnight = Date.parse('2026-12-29T00:00:00Z')
const dir = mkdtempSync(join(tmpdir(), 'tower-tokens-'))
after(() => rmSync(dir, { recursive: true }))
const claude = (id: string, time: string, input: number, write: number, again: number, output: number) =>
  `${JSON.stringify({ type: 'assistant', timestamp: time, cwd: 'C:\\x\\mod', message: { id, model: 'claude-opus-5-6', usage: { input_tokens: input, cache_creation_input_tokens: write, cache_read_input_tokens: again, output_tokens: output } } })}\n`
const codex = (time: string, total: number, input: number, cached: number, output: number) =>
  `${JSON.stringify({ timestamp: time, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: total }, last_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } } } })}\n`
const file = (name: string, text: string) => {
  const path = join(dir, name)
  writeFileSync(path, text)
  return path
}
const sum = (today: Today) =>
  Object.values(today)
    .flatMap(answers => Object.values(answers))
    .reduce((a, b) => a + b, 0)

test('one answer is written on several lines and counts once, without what was read again', () => {
  const today = {}
  const log = readMore(
    file(
      'a.jsonl',
      claude('m1', '2026-12-29T01:00:00Z', 2, 100, 90000, 10).repeat(3) +
        claude('m2', '2026-12-29T01:01:00Z', 1, 50, 90100, 9),
    ),
    undefined,
    today,
    midnight,
  )
  assert.deepEqual(
    [log.total, log.model, sum(today), Object.keys(today)],
    [172, 'claude-opus-5-6', 172, ['C:\\x\\mod']],
  )
})

test('yesterday counts for the job, not for today', () => {
  const today = {}
  const log = readMore(
    file(
      'b.jsonl',
      claude('m1', '2026-12-28T23:59:00Z', 0, 1000, 0, 0) + claude('m2', '2026-12-29T00:01:00Z', 0, 7, 0, 0),
    ),
    undefined,
    today,
    midnight,
  )
  assert.deepEqual([log.total, sum(today)], [1007, 7])
})

test('only new lines are read the next time, and a half written line is not lost', () => {
  const today = {}
  const one = claude('m1', '2026-12-29T01:00:00Z', 0, 100, 0, 0)
  const two = claude('m2', '2026-12-29T01:00:00Z', 0, 30, 0, 0)
  const path = file('c.jsonl', one + two.slice(0, 40))
  let log = readMore(path, undefined, today, midnight)
  assert.deepEqual([log.total, log.at], [100, one.length])
  appendFileSync(path, two.slice(40))
  log = readMore(path, log, today, midnight)
  assert.deepEqual([log.total, sum(today), readMore(path, log, today, midnight).total], [130, 130, 130])
})

test('a copied chat does not count its old answers twice today', () => {
  const today = {}
  const text = claude('m1', '2026-12-29T01:00:00Z', 0, 100, 0, 0)
  readMore(file('d.jsonl', text), undefined, today, midnight)
  assert.equal(
    readMore(file('e.jsonl', text + claude('m2', '2026-12-29T02:00:00Z', 0, 5, 0, 0)), undefined, today, midnight)
      .total,
    105,
  )
  assert.equal(sum(today), 105)
})

test("Astra's steps count once, without what was read again", () => {
  const today = {}
  const meta = `${JSON.stringify({ type: 'session_meta', payload: { type: 'x', cwd: 'C:\\wt\\web' } })}\n${JSON.stringify({ type: 'turn_context', payload: { cwd: 'C:\\wt\\web', model: 'gpt-6-luna' } })}\n`
  const path = file(
    'f.jsonl',
    meta +
      codex('2026-12-29T01:00:00Z', 1000, 990, 900, 10).repeat(2) +
      codex('2026-12-29T01:02:00Z', 2500, 1450, 1000, 50),
  )
  const { total, model } = readMore(path, undefined, today, midnight)
  assert.deepEqual([total, model], [600, 'gpt-6-luna'])
  assert.deepEqual([sum(today), Object.keys(today)], [600, ['C:\\wt\\web']])
})

test('letters outside English and a broken line do not move the place in the file', () => {
  const line = `${JSON.stringify({ type: 'user', text: 'Sökta jobb, ”svenska” 🚀' })}\n`
  const path = file('g.jsonl', `${line}{broken "type":"assistant"\n${claude('m1', '2026-12-29T01:00:00Z', 0, 5, 0, 0)}`)
  const log = readMore(path, undefined, {}, midnight)
  assert.deepEqual([log.total, log.at], [5, statSync(path).size])
})

test('a model is called by its short name', () => {
  assert.deepEqual(
    ['claude-opus-5-6', 'claude-haiku-5-5-20260101', 'gpt-6-luna', 'gpt-6.3-astra', '<synthetic>', undefined].map(
      modelName,
    ),
    ['Opus', 'Haiku', 'Luna', 'Astra', '', ''],
  )
})

test('the whole count: helpers belong to their chat, and a broken memory of last time is no problem', async () => {
  const pc = computer()
  const logs = join(pc.root, '.claude/projects/my-project')
  const stamp = new Date().toISOString()
  const line = (id: string, tokens: number, cwd = pc.project) =>
    `${JSON.stringify({ type: 'assistant', timestamp: stamp, cwd, message: { id, model: 'claude-opus-5-6', usage: { input_tokens: tokens } } })}\n`
  mkdirSync(join(logs, 'chat-1/subagents'), { recursive: true })
  writeFileSync(join(logs, 'chat-1.jsonl'), line('a', 100))
  writeFileSync(join(logs, 'chat-1/subagents/one.jsonl'), line('b', 20))
  writeFileSync(join(logs, 'chat-2.jsonl'), line('c', 5, join(pc.root, 'elsewhere')))
  const count = async () => JSON.parse((await pc.tower(['tokens', pc.project])).out)
  const thread = '01a2c2d6-f22c-75c3-8491-beb19569a815'
  const codexLogs = join(pc.root, '.codex/sessions/2026/12/29')
  mkdirSync(codexLogs, { recursive: true })
  writeFileSync(
    join(codexLogs, `rollout-2026-12-29T18-26-36-${thread}.jsonl`),
    `${JSON.stringify({ type: 'turn_context', payload: { cwd: pc.project, model: 'gpt-6-luna' } })}\n`,
  )
  const right = {
    today: 120,
    sessions: {
      [thread]: { model: 'Luna', tokens: 0 },
      'chat-1': { model: 'Opus', tokens: 120 },
      'chat-2': { model: 'Opus', tokens: 5 },
    },
  }
  assert.deepEqual(await count(), right)
  assert.deepEqual(await count(), right)
  // A job that waits since yesterday still says which model it runs on.
  const yesterday = new Date(Date.now() - 864e5)
  const kept = join(pc.root, '.cache/control-tower/tokens.json')
  utimesSync(join(logs, 'chat-2.jsonl'), yesterday, yesterday)
  assert.deepEqual((await count()).sessions['chat-2'], { model: 'Opus', tokens: 5 })
  const longAgo = new Date(Date.now() - 9 * 864e5)
  utimesSync(join(logs, 'chat-2.jsonl'), longAgo, longAgo)
  assert.equal((await count()).sessions['chat-2'], undefined)
  writeFileSync(join(logs, 'chat-2.jsonl'), line('c', 5, join(pc.root, 'elsewhere')))
  writeFileSync(kept, '{"half')
  assert.deepEqual(await count(), right)
})
