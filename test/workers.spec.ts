import assert from 'node:assert/strict'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { basename, join, parse, resolve } from 'node:path'
import { after, test } from 'node:test'

import { computer, worker, git, makeFolder } from './helpers.ts'

const promptOf = (call: { args: string[] }) => call.args.at(-1)!
const REFUSED = /only builds inside one project/
const astraCalls = (pc: ReturnType<typeof computer>) => pc.calls().filter(call => call.args[0] === 'exec')
/** Tower has a worker in each of these. */
const workersIn = (...dirs: string[]) => ({
  agents: { out: JSON.stringify(dirs.map((dir, i) => worker(`job-${i}`, 'working', dir))) },
})
const flag = (call: { args: string[] }, name: string) => call.args[call.args.indexOf(name) + 1]

test('a brief arrives letter for letter, whatever is in it', async () => {
  const pc = computer()
  const brief = '--help me: "quotes" \'single\' $HOME `ls` 100% C:\\temp\\\n\n- list ^& | < > åäö 🚀 !'
  const { code, out } = await pc.tower(['start', pc.project, 'my-job', 'claude'], brief)
  assert.equal(code, 0)
  assert.match(out, /started abc123\nClaude: opus, medium effort\. Astra: gpt-6\.3-astra, medium effort, reviews\./)
  const [call] = pc.launches()
  assert.ok(promptOf(call!).endsWith(`THE JOB:\n${brief}`))
  assert.equal(call!.args.at(-2), '--')
  assert.equal(call!.cwd.toLowerCase(), pc.project.toLowerCase())
  assert.deepEqual(
    [flag(call!, '--name'), flag(call!, '--model'), flag(call!, '--effort'), flag(call!, '--disallowedTools')],
    ['my-job', 'opus', 'medium', 'AskUserQuestion,EnterWorktree,ScheduleWakeup,CronCreate,Workflow'],
  )
  const { hooks, ...settings } = JSON.parse(flag(call!, '--settings')!)
  assert.deepEqual([settings, Object.keys(hooks)], [{ disableClaudeAiConnectors: true }, ['PermissionRequest']])
})

test('a size picks the models, and models.json can name others', async () => {
  const pc = computer()
  await pc.tower(['start', pc.project, 'one', 'claude', 'easy'], 'x')
  assert.deepEqual([flag(pc.launches()[0]!, '--model'), flag(pc.launches()[0]!, '--effort')], ['sonnet', 'medium'])
  const clear = await pc.tower(['start', pc.project, 'clear-one', 'claude', 'clear'], 'x')
  assert.match(clear.out, /Claude: sonnet, high effort\. Astra: gpt-6\.3-astra, medium effort, reviews\./)
  // It is reviewed, and can say that it needs a stronger model.
  const prompt = promptOf(pc.launches()[1]!)
  assert.match(prompt, /have Astra review your diff/)
  assert.match(prompt, /review clear <</)
  assert.match(prompt, /Status: needs a bigger size/)
  pc.report('../models.json', '{ "easy": { "claude": ["haiku", "low"] } }')
  const { out } = await pc.tower(['start', pc.project, 'two', 'claude', 'easy'], 'x')
  assert.match(out, /Claude: haiku, low effort\.$/)
  pc.report('../models.json', '{ easy')
  assert.match(
    (await pc.tower(['start', pc.project, 'three', 'claude', 'easy'], 'x')).err,
    /models\.json is not valid JSON/,
  )
})

test('a Claude model can be named for one job, and a GPT one is not taken for it', async () => {
  const pc = computer()
  const models = () => {
    const call = pc.launches().at(-1)!
    return [flag(call, '--model'), flag(call, '--effort'), call.args.includes('--fallback-model')]
  }
  assert.match(
    (await pc.tower(['start', pc.project, 'one', 'claude', 'normal:Haiku'], 'x')).out,
    /\nClaude: haiku, medium effort\. Astra: gpt-6\.3-astra, medium effort, reviews\.$/,
  )
  assert.deepEqual(models(), ['haiku', 'medium', false])
  await pc.tower(['start', pc.project, 'two', 'claude', 'security:claude-opus-5-6'], 'x')
  assert.deepEqual(models(), ['claude-opus-5-6', 'xhigh', false])
  for (const model of ['luna', 'gpt-6-luna', '--help'])
    assert.match(
      (await pc.tower(['start', pc.project, 'three', 'claude', `easy:${model}`], 'x')).err,
      /Claude has no model called .* A GPT model is for astra/,
    )
  assert.equal(pc.launches().length, 2)
})

test('looking for holes goes to Mythos, or Opus for people who do not have it, and fixing them to Opus', async () => {
  const pc = computer()
  const models = () => {
    const call = pc.launches().at(-1)!
    return [flag(call, '--model'), call.args.includes('--fallback-model') && flag(call, '--fallback-model')]
  }
  const { out } = await pc.tower(['start', pc.project, 'one', 'claude', 'audit'], 'x')
  assert.deepEqual(models(), ['claude-mythos-5-2', 'opus'])
  assert.match(out, /Claude: claude-mythos-5-2 \(or opus, if this account does not have it\), xhigh effort\./)
  await pc.tower(['start', pc.project, 'fix', 'claude', 'security'], 'x')
  assert.deepEqual(models(), ['opus', false])
  await pc.tower(['start', pc.project, 'two', 'claude', 'hard'], 'x')
  assert.deepEqual(models(), ['opus', false])
  pc.report('../models.json', '{ "hard": { "claude": ["fable, opus,sonnet", "high"] } }')
  await pc.tower(['start', pc.project, 'three', 'claude', 'hard'], 'x')
  assert.deepEqual(models(), ['fable', 'opus,sonnet'])
})

test('an audit is told to change nothing, and only a fix is told to open a PR', async () => {
  const pc = computer()
  const told = async (size: string) => {
    await pc.tower(['start', pc.project, size, 'claude', size], 'x')
    return promptOf(pc.launches().at(-1)!)
  }
  const [audit, fix] = [await told('audit'), await told('security')]
  assert.match(audit, /You look for security holes and fix none\./)
  assert.doesNotMatch(audit, /You build this|open a PR if/)
  assert.match(fix, /You build this\..*open a PR if/s)
  assert.doesNotMatch(fix, /fix none/)
  // Astra only reviews both.
  for (const prompt of [audit, fix]) {
    assert.match(prompt, /astra \. review/)
    assert.doesNotMatch(prompt, /astra \. build/)
  }
  assert.match(await told('hard'), /astra \. build hard/)
  for (const size of ['audit', 'security'])
    assert.match((await pc.tower(['astra', pc.project, 'build', size], 'x')).err, /security work is for Claude/)
})

test('a mistake in models.json stops an audit before its worker runs', async () => {
  const pc = computer()
  pc.report('../models.json', '{ "security": { "astra": "luna" } }')
  assert.match(
    (await pc.tower(['start', pc.project, 'look', 'claude', 'audit'], 'x')).err,
    /needs \["model", "effort"\]/,
  )
  assert.equal(pc.launches().length, 0)
})

test('a very long brief goes into a file, a command has a limit', async () => {
  const pc = computer()
  const brief = '"long" '.repeat(20_000)
  assert.equal((await pc.tower(['start', pc.project, 'my-job', 'claude'], brief)).code, 0)
  assert.ok(promptOf(pc.launches()[0]!).endsWith('reports/my-job/brief.md'))
  assert.ok(pc.has('my-job/brief.md'))
  pc.answer({ agents: { out: JSON.stringify([worker('my-job', 'done', pc.project)]) } })
  assert.equal((await pc.tower(['resume', 'my-job'], brief)).code, 0)
  assert.match(promptOf(pc.launches()[1]!), /^It is long.*reports\/my-job\/brief\.md\n\nFrom Tower: when you are done/)
})

test('a name that is in use is not used again, and its report stays', async () => {
  const pc = computer()
  const other = join(pc.root, 'other')
  mkdirSync(other)
  pc.report('my-job/report.md')
  for (const [state, dir, words] of [
    ['working', pc.project, /not finished yet/],
    ['blocked', pc.project, /not finished yet/],
    ['done', other, /in .*other already/],
  ] as const) {
    pc.answer({ agents: { out: JSON.stringify([worker('my-job', state, dir)]) } })
    const { code, err } = await pc.tower(['start', pc.project, 'my-job', 'claude'], 'x')
    assert.equal(code, 1)
    assert.match(err, words)
  }
  assert.deepEqual([pc.launches().length, pc.has('my-job/report.md')], [0, true])
  pc.answer({ agents: { out: JSON.stringify([worker('my-job', 'done', pc.project)]) } })
  assert.equal((await pc.tower(['start', pc.project, 'my-job', 'claude'], 'x')).code, 0)
})

test('an answer never goes to a worker of another project with the same name', async () => {
  const pc = computer()
  const other = join(pc.root, 'other')
  mkdirSync(other)
  pc.answer({
    agents: {
      out: JSON.stringify([worker('fix', 'done', pc.project, { pid: 1 }), worker('fix', 'done', other, { pid: 2 })]),
    },
  })
  for (const command of ['resume', 'stop', 'logs'])
    assert.match((await pc.tower([command, 'fix'], 'yes, delete it')).err, /two workers are called fix/)
  assert.deepEqual(
    pc.calls().filter(call => call.args[0] !== 'agents'),
    [],
  )
})

test('the last report is put aside, never lost and never taken for the new one', async () => {
  const pc = computer()
  const read = (name: string) => readFileSync(join(pc.home, 'reports', name), 'utf8')
  pc.report('my-job/report.md', 'first')
  pc.answer({ launch: { err: 'usage limit reached', code: 1 } })
  const failed = await pc.tower(['start', pc.project, 'my-job', 'claude'], 'x')
  assert.deepEqual([failed.code, failed.err, read('my-job/report.md')], [1, 'tower: usage limit reached', 'first'])
  pc.answer({})
  assert.equal((await pc.tower(['start', pc.project, 'my-job', 'claude'], 'x')).code, 0)
  assert.deepEqual([pc.has('my-job/report.md'), read('my-job/report.old.md')], [false, 'first'])
  pc.report('my-job/report.md', 'second')
  pc.answer({ agents: { out: JSON.stringify([worker('my-job', 'blocked', pc.project)]) } })
  assert.equal((await pc.tower(['resume', 'my-job'], 'x')).code, 0)
  assert.deepEqual([pc.has('my-job/report.md'), read('my-job/report.old.md')], [false, 'second'])
})

test('a mistake in models.json is found before anything starts', async () => {
  const pc = computer()
  for (const mine of [
    '{ "normal": { "astra": null } }',
    '{ "normal": { "claude": ["opus"] } }',
    '{ "normal": { "claude": "opus" } }',
  ]) {
    pc.report('../models.json', mine)
    assert.match(
      (await pc.tower(['start', pc.project, 'my-job', 'claude'], 'x')).err,
      /models\.json: normal needs \["model", "effort"\]/,
    )
  }
  assert.equal(pc.launches().length, 0)
})

test('a wrong start says what is wrong and starts nothing', async () => {
  const pc = computer()
  const tries: [string[], string, RegExp][] = [
    [[pc.project, 'My Job', 'claude'], 'x', /job name/],
    [[pc.project, 'a--b', 'claude'], 'x', /job name/],
    [[pc.project, '../../x', 'claude'], 'x', /job name/],
    [[pc.project, '2026-12-29', 'claude'], 'x', /job name/],
    [[pc.project, 'my-job', 'gpt'], 'x', /builder/],
    [[pc.project, 'my-job', 'claude', 'huge'], 'x', /size must be/],
    [[pc.project, 'my-job', 'claude'], ' \n', /no prompt/],
    [[join(pc.root, 'nope'), 'my-job', 'claude'], 'x', /no such folder/],
    [[pc.project], 'x', /usage: {2}start/],
  ]
  for (const [args, input, words] of tries) {
    const { code, err } = await pc.tower(['start', ...args], input)
    assert.equal(code, 1)
    assert.match(err, words)
    assert.ok(!err.includes('    at '), 'no stack trace')
  }
  assert.equal(pc.launches().length, 0)
})

test(
  'without Codex Claude still builds, and is not told to call Astra',
  { skip: process.platform === 'win32' && 'the Codex app from the Store may be here' },
  async () => {
    const pc = computer()
    const without = { TOWER_CODEX: '', PATH: join(pc.root, 'bin') }
    assert.equal((await pc.tower(['start', pc.project, 'my-job', 'claude'], 'x', without)).code, 0)
    assert.ok(!promptOf(pc.launches()[0]!).includes('Astra'))
    assert.match((await pc.tower(['start', pc.project, 'my-job', 'astra'], 'x', without)).err, /Codex not found/)
  },
)

test(
  'a folder is trusted under one spelling, so both are tried',
  { skip: process.platform !== 'win32' && 'only Windows has drive letters' },
  async () => {
    const pc = computer()
    const path = resolve(pc.project)
    for (const trusts of [path[0]!.toLowerCase() + path.slice(1), path[0]!.toUpperCase() + path.slice(1)]) {
      pc.answer({ launch: { out: 'started', trusts } })
      assert.equal((await pc.tower(['start', pc.project.toUpperCase(), 'my-job', 'claude'], 'x')).code, 0)
    }
    pc.answer({ launch: { trusts: 'nowhere' } })
    assert.match((await pc.tower(['start', pc.project, 'my-job', 'claude'], 'x')).err, /not trusted/)
  },
)

test('an answer goes to the same worker, also when it starts with a dash', async () => {
  const pc = computer()
  pc.answer({
    agents: {
      out: JSON.stringify([
        worker('my-job', 'done', pc.project, { pid: 7 }),
        worker('my-job', 'done', pc.project, { startedAt: 0, id: 'old', sessionId: 'old' }),
      ]),
    },
  })
  assert.equal((await pc.tower(['resume', 'my-job'], '--yes, do that')).code, 0)
  const [stop, launch] = pc.calls().filter(call => call.args[0] !== 'agents')
  // Earlier than that Claude Code would make a copy, without any of Tower's flags.
  const order = pc.calls().map(call => call.args[0])
  assert.deepEqual(order.slice(order.indexOf('stop'), -1), ['stop', 'agents', 'agents', 'agents'])
  assert.deepEqual(
    [stop!.args, launch!.args.slice(0, -1)],
    [
      ['stop', 'id-of-my-job'],
      ['--bg', '--resume', 'session-of-my-job', '--'],
    ],
  )
  assert.match(promptOf(launch!), /^--yes, do that\n\nFrom Tower: when you are done, write a new report/)
})

test('with a size it goes on with stronger models, under the same name', async () => {
  const pc = computer()
  pc.answer({ agents: { out: JSON.stringify([worker('my-job', 'done', pc.project)]) } })
  const logs = join(pc.root, '.claude/projects/some-project')
  mkdirSync(logs, { recursive: true })
  writeFileSync(
    join(logs, 'session-of-my-job.jsonl'),
    ['claude-sonnet-5-6', 'claude-opus-5-6', '<synthetic>']
      .map(model => `${JSON.stringify({ type: 'assistant', message: { model, content: [] } })}\n`)
      .join(''),
  )
  assert.equal(
    (await pc.tower(['resume', 'my-job', 'hard'], 'x')).out,
    'started abc123\nClaude: opus, high effort. Before: claude-opus-5-6.',
  )
  const [call] = pc.launches()
  assert.deepEqual(
    [
      flag(call!, '--model'),
      flag(call!, '--effort'),
      flag(call!, '--name'),
      pc.calls().some(call => call.args[0] === 'stop'),
    ],
    ['opus', 'high', 'my-job', false],
  )
  assert.match(promptOf(call!), /^x\n\nFrom Tower: this is a hard job now, so call Astra with hard too\.\n/)
  await pc.tower(['resume', 'my-job', 'security'], 'x')
  assert.match(promptOf(pc.launches()[1]!), /call Astra with security too\.\n/)
})

test('a worker with a long chat is not woken after an hour, unless it is asked for', async () => {
  const pc = computer()
  pc.answer({ agents: { out: JSON.stringify([worker('my-job', 'done', pc.project, { pid: 1 })]) } })
  pc.report('my-job/report.md')
  const logs = join(pc.root, '.claude/projects/some-project')
  mkdirSync(logs, { recursive: true })
  const lastStep = (minutesAgo: number, tokens: number) => {
    const timestamp = new Date(Date.now() - minutesAgo * 60_000).toISOString()
    const usage = { input_tokens: 2, cache_read_input_tokens: tokens - 1002, cache_creation_input_tokens: 1000 }
    const steps = [
      { type: 'assistant', timestamp, message: { model: 'claude-opus-5-6', content: [], usage } },
      // Claude Code's own words in a chat read nothing, and can come much later.
      {
        type: 'assistant',
        timestamp: new Date().toISOString(),
        message: { model: '<synthetic>', content: [], usage: { input_tokens: 0 } },
      },
    ]
    writeFileSync(join(logs, 'session-of-my-job.jsonl'), steps.map(step => `${JSON.stringify(step)}\n`).join(''))
  }
  lastStep(21 * 60, 216_000)
  for (const size of [[], ['hard']]) {
    const { code, err } = await pc.tower(['resume', 'my-job', ...size], 'x')
    assert.equal(code, 1)
    assert.match(
      err,
      /^tower: my-job last worked 21 h ago, so it would read all 216k tokens of its chat again at full price\. Start a new worker, and name \S.*\/reports\/my-job\/report\.md in its brief$/,
    )
  }
  assert.ok(pc.calls().every(call => call.args[0] === 'agents'))
  assert.ok(pc.has('my-job/report.md'))

  assert.equal((await pc.tower(['resume', 'my-job', 'anyway'], 'x')).code, 0)
  assert.equal((await pc.tower(['resume', 'my-job', 'hard', 'anyway'], 'x')).code, 0)
  assert.equal(flag(pc.launches()[1]!, '--model'), 'opus')
  for (const [minutes, tokens] of [
    [50, 216_000],
    [21 * 60, 90_000],
  ] as const) {
    lastStep(minutes, tokens)
    assert.equal((await pc.tower(['resume', 'my-job'], 'x')).code, 0, `${minutes} minutes, ${tokens} tokens`)
  }
  assert.match((await pc.tower(['resume', 'my-job', 'hard', 'x', 'anyway'], 'x')).err, /usage:/)
})

test('starting a job puts it on the board, and more work brings its row back under Working', async () => {
  const pc = computer()
  const board = () => readFileSync(join(pc.home, 'board.md'), 'utf8')
  pc.answer({ launch: { err: 'no such model', code: 1 } })
  assert.equal((await pc.tower(['start', pc.project, 'my-job', 'claude', 'easy', 'Blue | round button'], 'x')).code, 1)
  assert.doesNotMatch(board(), /my-job/)
  pc.answer({})
  await pc.tower(['start', pc.project, 'my-job', 'claude', 'easy', 'Blue | round button'], 'x')
  assert.match(board(), /## Working\n\n- Blue \/ round button \| my project \| claude \| my-job\n/)
  assert.equal((await pc.tower(['row', 'needs', 'my-job', 'the user likes it dark'])).code, 0)
  assert.match(board(), /## Needs you\n\n- Blue .* my-job\n {2}the user likes it dark\n/)
  pc.answer({ agents: { out: JSON.stringify([worker('my-job', 'done', pc.project)]) } })
  await pc.tower(['resume', 'my-job'], 'darker')
  assert.match(board(), /## Working\n\n- Blue .* my-job\n {2}the user likes it dark\n/)
  await pc.tower(['start', pc.project, 'no-job-yet', 'claude'], 'x')
  assert.doesNotMatch(board(), /no-job-yet/)
  assert.match((await pc.tower(['row', 'done', 'no-job-yet'])).err, /has no row on the board yet/)
  for (const wrong of [
    ['row', 'finished', 'my-job'],
    ['row', 'done'],
    ['row', 'done', ' '],
  ])
    assert.match((await pc.tower(wrong)).err, /usage: +row/)
})

test('a job that is over closes its worker, without anyone asking', async () => {
  const pc = computer()
  const closed = () =>
    pc
      .calls()
      .filter(call => call.args[0] === 'stop')
      .map(call => call.args[1])
  const has = (state: string, more = {}) =>
    pc.answer({ agents: { out: JSON.stringify([worker('my-job', state, pc.project, more)]) } })
  const row = (place: string, what = 'my-job') => pc.tower(['row', place, what])
  pc.board(
    '# Board\n\n## Needs you\n\n- Blue button | my project | claude | my-job\n\n## Working\n\n## Dates\n\n## Done\n',
  )
  has('blocked', { pid: 1 })
  await row('working')
  assert.deepEqual(closed(), [])
  assert.deepEqual(await row('done'), { code: 0, out: '', err: '' })
  assert.deepEqual(closed(), ['id-of-my-job'])
  // A whole row, and one that nobody wants any more, also while it works.
  has('done', { pid: 1 })
  await row('done', 'Blue button | my project | claude | my-job')
  has('working', { pid: 1 })
  await row('cancelled')
  assert.equal(closed().length, 3)
  // Something slow of a finished job may go on. A closed one is left alone, and a row does not need a worker.
  await row('done')
  has('done')
  await row('done')
  await row('done', 'Send the invoice | my project')
  assert.equal(closed().length, 3)
  // The row has moved, whatever happens to the worker.
  pc.answer({
    agents: { out: JSON.stringify([worker('my-job', 'done', pc.project, { pid: 1 })]) },
    stop: { code: 1, err: 'busy' },
  })
  await row('working')
  const failed = await row('done')
  assert.deepEqual(
    [failed.code, failed.out],
    [0, 'On the board, but its worker is still open: my-job could not be closed: busy'],
  )
  assert.match(readFileSync(join(pc.home, 'board.md'), 'utf8'), /## Done\n\n(- Send.*\n)?- Blue button/)
})

test('a worker that cannot go on is not closed first, and if it was, the message says so', async () => {
  const pc = computer()
  const gone = join(pc.root, 'gone')
  mkdirSync(gone)
  pc.answer({
    agents: {
      out: JSON.stringify([
        worker('busy', 'working', pc.project),
        worker('gone', 'done', gone, { pid: 1 }),
        worker('my-job', 'done', pc.project, { pid: 7 }),
      ]),
    },
    launch: { err: 'usage limit reached', code: 1 },
  })
  rmSync(gone, { recursive: true })
  assert.match((await pc.tower(['resume', 'busy'], 'x')).err, /still working/)
  assert.match((await pc.tower(['resume', 'gone'], 'x')).err, /folder gone worked in is gone/)
  assert.match((await pc.tower(['resume', 'nobody'], 'x')).err, /no worker called nobody/)
  assert.match((await pc.tower(['resume', '../outside'], 'x')).err, /job name/)
  assert.equal(
    pc.calls().some(call => call.args[0] === 'stop'),
    false,
  )
  assert.match(
    (await pc.tower(['resume', 'my-job'], 'x')).err,
    /usage limit reached\nIt is closed now, nothing is lost/,
  )
})

test('starting a job clears old pictures of finished jobs only', async () => {
  const pc = computer()
  const old = new Date(Date.now() - 8 * 864e5)
  pc.board('## Needs you\n## Working\n- Fix | web | claude | web-fix\n## Dates\n## Done\n')
  const names = ['done-job/1.png', 'web-fix/1.png', 'done-job/report.md', 'web-fix/report.md']
  for (const name of names) {
    pc.report(name)
    utimesSync(join(pc.home, 'reports', name), old, old)
  }
  await pc.tower(['start', pc.project, 'new-job', 'claude'], 'x')
  assert.deepEqual(names.map(pc.has), [false, true, true, true])
})

test('cleaning up never follows a link out of the reports folder', async () => {
  const pc = computer()
  const photos = join(pc.root, 'photos')
  const old = new Date(Date.now() - 8 * 864e5)
  mkdirSync(photos)
  writeFileSync(join(photos, 'holiday.png'), '')
  utimesSync(join(photos, 'holiday.png'), old, old)
  pc.board('## Needs you\n## Working\n## Dates\n## Done\n')
  pc.report('done-job.md')
  utimesSync(join(pc.home, 'reports/done-job.md'), old, old)
  symlinkSync(photos, join(pc.home, 'reports/done-job'), 'junction')
  assert.equal((await pc.tower(['start', pc.project, 'new-job', 'claude'], 'x')).code, 0)
  assert.ok(existsSync(join(photos, 'holiday.png')))
})

test('a worker is closed and looked at by its name', async () => {
  const pc = computer()
  pc.answer({ agents: { out: JSON.stringify([worker('my-job', 'working', pc.project)]) }, stop: { out: 'stopped' } })
  assert.equal((await pc.tower(['logs', 'my-job'])).out, 'nothing yet')
  const logs = join(pc.root, '.claude/projects/some-project')
  const at = new Date(2026, 11, 29, 14, 5).toISOString()
  mkdirSync(logs, { recursive: true })
  writeFileSync(
    join(logs, 'session-of-my-job.jsonl'),
    [
      { type: 'user', message: { content: 'the job' } },
      {
        type: 'assistant',
        timestamp: at,
        message: {
          content: [
            { type: 'thinking', thinking: 'hm' },
            { type: 'text', text: 'The PR is open.\nMore about it.' },
            { type: 'tool_use', name: 'Read', input: { file_path: 'x' } },
          ],
        },
      },
      {
        type: 'assistant',
        timestamp: at,
        message: {
          content: [
            {
              type: 'tool_use',
              name: 'Bash',
              input: { command: 'gh pr checks', description: 'Wait for the PR checks' },
            },
          ],
        },
      },
    ]
      .map(line => JSON.stringify(line))
      .join('\n') + '\n{"type":"assistant","mess',
  )
  assert.equal((await pc.tower(['logs', 'my-job'])).out, '14:05 The PR is open.\n14:05 Wait for the PR checks')
  assert.equal((await pc.tower(['stop', 'my-job'])).out, 'stopped')
  assert.deepEqual(
    pc
      .calls()
      .filter(call => call.args[0] !== 'agents')
      .map(call => call.args),
    [['stop', 'id-of-my-job']],
  )
})

test('Astra gets the prompt, the pictures and the right rights, never an API key', async () => {
  const pc = computer()
  pc.report('a.png')
  pc.answer({ codex: { out: 'Looks good åäö' }, ...workersIn(pc.project) })
  const picture = join(pc.home, 'reports/a.png')
  const { out } = await pc.tower(['astra', pc.project, 'review', 'hard', picture], 'Look at "this"')
  assert.equal(out, 'Looks good åäö')
  const [call] = astraCalls(pc)
  assert.deepEqual(
    [call!.input, call!.key, flag(call!, '-i'), flag(call!, '-m'), flag(call!, '-C')],
    ['Look at "this"', '', picture, 'gpt-6.3-astra', pc.project],
  )
  await pc.tower(['astra', pc.project, 'build', picture], 'x')
  assert.equal(flag(astraCalls(pc)[1]!, '-i'), picture)
})

test('when Astra fails, its last words are shown', async () => {
  const pc = computer()
  pc.answer({ codex: { err: 'You have hit your usage limit', code: 1 } })
  const { code, err } = await pc.tower(['astra', pc.project, 'review'], 'x')
  assert.deepEqual([code, err], [1, 'tower: Astra failed\nYou have hit your usage limit'])
  pc.answer({ codex: { out: '' } })
  assert.match(
    (await pc.tower(['astra', pc.project, 'review'], 'x')).err,
    /Astra finished without an answer, so look at what it changed/,
  )
  assert.match((await pc.tower(['astra', pc.project, 'review', 'nope.png'], 'x')).err, /no such image: nope\.png/)
  assert.match((await pc.tower(['astra', pc.project, 'delete'], 'x')).err, /mode must be/)
})

test('Astra never builds in a folder that holds more than a project', async () => {
  const pc = computer()
  const link = join(pc.root, '..', `${basename(pc.root)}-link`)
  symlinkSync(pc.root, link, 'junction')
  after(() => rmSync(link, { force: true }))
  const dirs = [pc.root, join(pc.root, '..'), parse(pc.root).root, pc.home, join(pc.home, 'reports'), link]
  pc.answer(workersIn(...dirs))
  for (const dir of dirs) {
    const { code, err } = await pc.tower(['astra', dir, 'build'], 'x')
    assert.deepEqual([dir, code, REFUSED.test(err)], [dir, 1, true])
  }
  assert.deepEqual(astraCalls(pc), [])
})

test('a text that is passed on cannot end early and run as commands', async () => {
  const pc = computer()
  const marks: string[] = []
  for (const name of ['one', 'two']) await pc.tower(['start', pc.project, name, 'claude'], 'x')
  for (const call of pc.launches()) {
    const found = [...promptOf(call).matchAll(/<<'([^']*)' \.\.\. (\S+)/g)]
    assert.equal(found.length, 2)
    for (const [, begin, end] of found) assert.deepEqual([begin, /^P-[0-9a-f]{16}$/.test(begin!)], [end, true])
    marks.push(found[0]![1]!)
  }
  assert.notEqual(marks[0], marks[1])
})

test('the manager chat may not run Astra, or push what wait did not, without asking', () => {
  const [line] = readFileSync(new URL('../skills/tower/SKILL.md', import.meta.url), 'utf8').match(
    /^allowed-tools:.*$/m,
  )!
  const commands = [...line!.matchAll(/Bash\("\$\{CLAUDE_PLUGIN_ROOT\}\/tower" (\S+?)(?: \*)?\)/g)].map(
    match => match[1],
  )
  assert.deepEqual(commands.sort(), [
    'ask',
    'logs',
    'open',
    'plans',
    'resume',
    'review',
    'row',
    'start',
    'status',
    'stop',
    'tokens',
    'trust',
    'wait',
    'watch',
  ])
})

test('Astra never builds where programs keep their settings, but does in a worktree', async () => {
  const pc = computer()
  const at = (path: string) => makeFolder(pc.root, path)
  const elsewhere = { CLAUDE_CONFIG_DIR: at('work/claude settings'), CODEX_HOME: at('work/codex settings') }
  const dirs = [
    '.ssh',
    '.claude/skills/mine',
    'AppData/Roaming/x',
    'Library/LaunchAgents',
    'work',
    'work/claude settings/skills',
    'work/codex settings',
  ].map(at)
  const fine = ['my project/.claude/worktrees/fix', 'Library of mine'].map(at)
  pc.answer(workersIn(...dirs, ...fine))
  const tries = await Promise.all(dirs.map(dir => pc.tower(['astra', dir, 'build'], 'x', elsewhere)))
  assert.deepEqual(
    tries.map(({ err }, i) => [dirs[i], REFUSED.test(err)]),
    dirs.map(dir => [dir, true]),
  )
  assert.deepEqual(astraCalls(pc), [])
  for (const dir of fine) await pc.tower(['astra', dir, 'build'], 'x', elsewhere)
  assert.equal(astraCalls(pc).length, 2)
})

test('Astra builds in a worktree that lies between settings, but never in the settings around it', async () => {
  const pc = computer()
  const repo = (path: string) => {
    const dir = join(pc.root, path)
    mkdirSync(dir, { recursive: true })
    git(dir, 'init', '-q')
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'x')
    return dir
  }
  const tree = (from: string, path: string) => {
    const dir = join(pc.root, path)
    git(from, 'worktree', 'add', '-q', '--detach', dir)
    return dir
  }
  const app = repo('code/app')
  const trees = '.config/superpowers/worktrees/app'
  const fix = tree(app, `${trees}/fix`)
  const src = join(fix, 'src')
  const codex = tree(app, '.codex/worktrees/1a2b/app')
  mkdirSync(src)
  // A folder that only says it is that worktree, while git knows it lies somewhere else.
  const fake = join(pc.root, '.ssh')
  mkdirSync(fake)
  copyFileSync(join(fix, '.git'), join(fake, '.git'))
  const never = [
    join(pc.root, trees),
    join(pc.root, '.config'),
    fake,
    repo('.dotfiles'),
    tree(join(pc.root, '.dotfiles'), '.config/other'),
    tree(app, 'tower/reports/fix-2'),
    // Claude Code would load what is written here by itself.
    ...[
      '.claude/skills/mine',
      '.claude/skills/worktrees/mine',
      '.claude/skills/my-worktrees/mine',
      '.my-worktrees/mine',
      'Library/LaunchAgents/mine',
      '.ssh2',
    ].map(path => tree(app, path)),
  ]
  const refused = await Promise.all(
    [fix, src, codex, ...never].map(async dir => REFUSED.test((await pc.tower(['astra', dir, 'build'], 'x')).err)),
  )
  assert.deepEqual(refused, [false, false, false, ...never.map(() => true)])
  assert.equal(astraCalls(pc).length, 3)
})

test('git can be told that a settings folder is a worktree, and Astra still does not build there', async () => {
  const pc = computer()
  const app = join(pc.root, 'app')
  const fix = join(pc.root, '.config/worktrees/fix')
  const [keys, mail, shell] = ['.ssh', '.mail', '.shell'].map(name => join(pc.root, name)) as [string, string, string]
  for (const dir of [app, keys, mail, shell]) mkdirSync(dir)
  git(app, 'init', '-q')
  git(app, 'commit', '-q', '--allow-empty', '-m', 'x')
  git(app, 'worktree', 'add', '-q', fix)
  git(app, 'worktree', 'add', '-q', join(pc.root, 'gone'))
  const own = git(fix, 'rev-parse', '--absolute-git-dir')
  const other = git(join(pc.root, 'gone'), 'rev-parse', '--absolute-git-dir')
  // The project's own list says that this one lies in .mail.
  writeFileSync(join(other, 'gitdir'), `${join(mail, '.git')}\n`)
  // And this folder leads to a repo that says it works in the real worktree.
  git(app, 'config', 'extensions.worktreeConfig', 'true')
  git(fix, 'config', '--worktree', 'core.worktree', fix)
  copyFileSync(join(fix, '.git'), join(shell, '.git'))
  const build = async (dir: string, more = {}) => REFUSED.test((await pc.tower(['astra', dir, 'build'], 'x', more)).err)
  assert.deepEqual(
    await Promise.all([
      build(fix),
      build(keys, { GIT_DIR: own, GIT_WORK_TREE: fix }),
      build(mail, { GIT_DIR: other, GIT_WORK_TREE: mail }),
      build(shell),
    ]),
    [false, true, true, true],
  )
})

test(
  'a network spelling of a folder does not get around that',
  { skip: !existsSync('\\\\localhost\\C$\\') && 'only Windows has these, and only for admins' },
  async () => {
    const pc = computer()
    const dir = pc.root.replace(/^(\w):/, '\\\\localhost\\$1$')
    pc.answer(workersIn(dir))
    const { err } = await pc.tower(['astra', dir, 'build'], 'x')
    assert.match(err, REFUSED)
    assert.deepEqual(astraCalls(pc), [])
  },
)

test('Astra builds in a git project or where Tower has a worker, and nowhere else', async () => {
  const pc = computer()
  const at = (path: string) => makeFolder(pc.root, path)
  const build = async (dir: string) => !REFUSED.test((await pc.tower(['astra', dir, 'build'], 'x')).err)
  const [repo, inRepo, plain, inPlain, profile] = [
    'repo',
    'repo/src',
    'plain',
    'plain/src',
    'Documents/PowerShell',
  ].map(at) as [string, string, string, string, string]
  git(repo, 'init', '-q')
  pc.answer(workersIn(plain))
  assert.deepEqual(await Promise.all([repo, inRepo, plain, inPlain, profile, at('plain-2')].map(build)), [
    true,
    true,
    true,
    true,
    false,
    false,
  ])
  // Some people keep their whole home folder in git, or start a chat there.
  git(pc.root, 'init', '-q')
  pc.answer(workersIn(pc.root))
  assert.deepEqual(await Promise.all([repo, plain, profile].map(build)), [true, false, false])
})

test("workers follow the user's own rules, and without any never merge or message", async () => {
  const pc = computer()
  const start = async (name: string) => {
    assert.equal((await pc.tower(['start', pc.project, name, 'claude'], 'x')).err, '')
    return promptOf(pc.launches().at(-1)!)
  }
  const before = await start('one')
  assert.ok(!before.includes('AGENTS.md'))
  assert.match(before, /Never merge\. Never send a message to a person\./)
  pc.report('../AGENTS.md', 'Merge small fixes when the tests pass.')
  assert.match(
    await start('two'),
    /own rules are in .*\/tower\/AGENTS\.md\. Read them before you start\. Where they say something else than the rules here, they win/,
  )
})
