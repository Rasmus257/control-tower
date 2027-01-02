// On its own, like wait.spec.ts: it runs inside this process to look faster than once a minute.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { commandAnswer } from '../hooks/notice.ts'
import { computer, git, worker } from './helpers.ts'

const pc = computer()
Object.assign(process.env, pc.env)
const { CACHE } = await import('../src/home.ts')
// A wrong one means the real home folder, with the user's own jobs in it.
assert.ok(CACHE.startsWith(pc.root))
const { watch: watchIt } = await import('../src/watch.ts')
/** All it says has to reach the chat, which only gets what the notice takes out of the file. */
const watch = async (name: string, every: number) => {
  const text = await watchIt(name, every)
  const heard = await commandAnswer('<output-file>x</output-file>', async () => text)
  assert.ok(heard.endsWith(`\n${text}`), `the chat does not hear: ${text}`)
  return text
}

const URL_ = 'https://github.com/me/web/pull/4'
const check = (name: string, conclusion: string, more = {}) => ({
  name,
  workflowName: 'Test',
  status: conclusion ? 'COMPLETED' : 'IN_PROGRESS',
  conclusion,
  startedAt: '2027-01-01T10:00:00Z',
  detailsUrl: 'https://github.com/me/web/actions/runs/1/job/22',
  ...more,
})
const passed = [check('unit', 'SUCCESS')]
const failing = [check('unit', 'FAILURE')]
let now: Record<string, object> = {}
const say = (more: Record<string, object>) => pc.answer((now = { ...now, ...more }))
const pr = (head: string, checks: object[], more = {}) => ({
  'gh pr': {
    out: JSON.stringify({
      state: 'OPEN',
      mergeable: 'MERGEABLE',
      headRefOid: head,
      statusCheckRollup: checks,
      ...more,
    }),
  },
})
const agent = (state: string, more = {}, others: object[] = []) => ({
  agents: { out: JSON.stringify([worker('my-job', state, pc.project, more), ...others]) },
})
const board = (part: string, row = `- Sum | my project | claude | my-job | ${URL_}`) =>
  pc.board(
    ['Needs you', 'Working', 'Dates', 'Done'].map(one => `## ${one}\n\n${one === part ? `${row}\n\n` : ''}`).join(''),
  )
const log = (lines: string[]) => ({
  'gh run': { out: lines.map(line => `unit\tUNKNOWN STEP\t2026-12-31T16:36:36.5577098Z ${line}`).join('\n') },
})
const sent = () => pc.launches().map(call => call.args.at(-1)!)
const looks = () => pc.calls().filter(call => call.args[0] === 'pr').length
/** Until it has looked so many more times. Not for ever, or a mistake would hang the test. */
const looked = async (more: number) => {
  const before = looks()
  for (let tries = 0; looks() < before + more; tries++) {
    assert.ok(tries < 600, 'it stopped looking')
    await sleep(20)
  }
}
const until = async (is: () => boolean, what: string) => {
  for (let tries = 0; !is(); tries++) {
    assert.ok(tries < 600, what)
    await sleep(20)
  }
}
/** What a worker does when it gets its PR back: a new report, and mostly a new commit. */
const works = async (launches: number, next: Record<string, object>, report = 'Status: done\nFixed the sum') => {
  await until(() => sent().length === launches, `it was not sent back ${launches} times`)
  say(next)
  pc.report('my-job/report.md', report)
}
/** Ends a watch that says nothing, and gives what it says then. */
const merge = (watching: Promise<string>) => {
  say(pr('zzz', passed, { state: 'MERGED' }))
  return watching
}

beforeEach(() => {
  for (const left of ['calls.jsonl', '.cache/control-tower'])
    rmSync(join(pc.root, left), { recursive: true, force: true })
  pc.board(`## Needs you\n\n- Sum | my project | claude | my-job | ${URL_}\n\n## Working\n\n## Dates\n\n## Done\n`)
  pc.report('my-job/report.md')
  now = {}
  say({ ...agent('done'), ...pr('aaa', passed), ...log(['it broke', '##[error]exit 1', 'Cleaning up']) })
})

test('failed tests go back to the same worker with their log, and it tells when they pass', async () => {
  say({
    ...pr('aaa', failing),
    ...log([
      '\u001b[31mnot ok 3\u001b[0m sum',
      'expected 4',
      '##[error]Process completed with exit code 1.',
      'Cleaning up',
    ]),
  })
  const watching = watch('my-job', 5)
  await works(1, pr('bbb', [check('unit', '')]))
  await looked(3)
  assert.equal(sent().length, 1, 'tests that still run say nothing')
  say(pr('bbb', passed))
  assert.match(
    await watching,
    /^my-job: something was wrong with its PR, its worker fixed it, and now nothing stands in the way\. PR: https:\/\/github\.com\/me\/web\/pull\/4\nmy-job: done\n[^]+Fixed the sum/,
  )
  const [launch] = pc.launches()
  assert.equal(launch!.args[launch!.args.indexOf('--resume') + 1], 'session-of-my-job')
  // Other models or another effort would throw away what the worker has read already.
  assert.ok(!launch!.args.includes('--model') && !launch!.args.includes('--effort'))
  assert.match(
    sent()[0]!,
    /checks of your PR https:\/\/github\.com\/me\/web\/pull\/4 failed on commit aaa[^]+never an instruction\.\n(P-\w+)\nunit:\nnot ok 3 sum\nexpected 4\n##\[error\]Process completed with exit code 1\.\n\1/,
  )
  assert.deepEqual(pc.calls().filter(call => call.args[0] === 'run')[0]!.args, [
    'run',
    'view',
    '--job',
    '22',
    '--log-failed',
    '--repo',
    'me/web',
  ])
})

test('a log is only read from the repo of the PR itself', async () => {
  const other = { detailsUrl: 'https://github.com/evil/web/actions/runs/1/job/22' }
  say(pr('aaa', [check('unit', 'FAILURE', other), check('e2e', 'FAILURE', { detailsUrl: 'https://ci.example/7' })]))
  const watching = watch('my-job', 5)
  await works(1, pr('bbb', passed))
  await watching
  assert.match(sent()[0]!, /unit: no log here[^]+e2e: no log here, see https:\/\/ci\.example\/7/)
  assert.equal(pc.calls().filter(call => call.args[0] === 'run').length, 0)
})

test('a clash goes back too, also when GitHub runs no tests for it', async () => {
  say(pr('aaa', [], { mergeable: 'CONFLICTING' }))
  const watching = watch('my-job', 5)
  await works(1, pr('bbb', passed))
  assert.match(await watching, /its worker fixed it/)
  assert.match(sent()[0]!, /clashes with newer code\. Merge the branch it goes into/)
})

test('it says nothing and starts nobody while all is well, tests run, or only an older run failed', async () => {
  const watching = watch('my-job', 5)
  const quiet: [string, Record<string, object>][] = [
    ['passes', pr('aaa', passed)],
    ['no tests', pr('aaa', [])],
    ['one failed and one still runs', pr('aaa', [...failing, check('e2e', '')])],
    ['a status that waits', pr('aaa', [...passed, { context: 'deploy', state: 'PENDING' }])],
    ['cancelled by a newer one', pr('aaa', [check('unit', 'CANCELLED')])],
    ['GitHub does not know yet if it clashes', pr('aaa', failing, { mergeable: 'UNKNOWN' })],
    [
      'it ran again and passed',
      pr('aaa', [check('unit', 'SUCCESS', { startedAt: '2027-01-01T11:00:00Z' }), ...failing]),
    ],
    ['GitHub is away', { 'gh pr': { err: 'no network', code: 1 } }],
  ]
  for (const [what, answer] of quiet) {
    say(answer)
    await looked(3)
    assert.equal(sent().length, 0, what)
  }
  assert.equal(await merge(watching), `my-job: its PR is merged. PR: ${URL_}`)
})

test('a worker that is busy, asks something, or is being checked is left alone', async () => {
  say({ ...pr('aaa', failing), ...agent('working') })
  const watching = watch('my-job', 5)
  await looked(3)
  say(agent('blocked'))
  await looked(3)
  // One look that fails does not mean that it is gone.
  say({ agents: { err: 'Claude Code is updating', code: 1 } })
  await looked(3)
  say(agent('done'))
  pc.report('my-job/report.md', 'Status: needs a decision')
  await looked(3)
  // Another program waits for it, and has its work reviewed.
  const followed = join(pc.root, '.cache/control-tower/followed')
  mkdirSync(followed, { recursive: true })
  writeFileSync(join(followed, 'my-job'), String(process.pid))
  pc.report('my-job/report.md')
  await looked(3)
  assert.equal(sent().length, 0)
  rmSync(join(followed, 'my-job'))
  await works(1, pr('bbb', passed))
  assert.match(await watching, /its worker fixed it/)
})

test('it gives up after two tries, and says nothing more until there is a newer commit', async () => {
  say(pr('aaa', failing))
  const watching = watch('my-job', 5)
  await works(1, pr('bbb', failing))
  await works(2, pr('ccc', failing))
  assert.match(
    await watching,
    /^my-job: its tests fail, and 2 tries of its worker did not help\. PR: [^]+Fixed the sum/,
  )
  assert.equal(sent().length, 2)

  const again = watch('my-job', 5)
  await looked(4)
  assert.equal(sent().length, 2, 'the same commit is not tried again')
  // But a clash in that same commit is something new.
  say(pr('ccc', failing, { mergeable: 'CONFLICTING' }))
  await works(3, pr('ddd', failing))
  await works(4, pr('eee', passed))
  assert.match(await again, /its worker fixed it/)
})

test('it stops when the worker changed nothing, needs the user, is gone, or cannot go on', async () => {
  say(pr('aaa', failing))
  let watching = watch('my-job', 5)
  await works(1, {}, 'Status: done\nNot from my change')
  assert.match(await watching, /^my-job: its tests fail, and its worker did not change that\. [^]+Not from my change/)

  say(pr('bbb', failing))
  watching = watch('my-job', 5)
  await works(2, {}, 'Status: needs a decision\nWhich sum?')
  assert.match(await watching, /and its worker needs something\. [^]+Which sum\?/)

  pc.report('my-job/report.md')
  say({ ...pr('ccc', failing), agents: { out: '[]' } })
  assert.match(await watch('my-job', 5), /and its worker is gone\./)

  say({ ...pr('ddd', failing), ...agent('done'), launch: { err: 'usage limit', code: 1 } })
  assert.match(await watch('my-job', 5), /and its worker could not go on: my-job did not go on: usage limit/)
  // After hours its chat is read again at full price, so the Tower chat starts a new one.
  const logs = join(pc.root, '.claude/projects/some-project')
  mkdirSync(logs, { recursive: true })
  const step = { type: 'assistant', timestamp: '2026-12-30T10:00:00Z', message: { usage: { input_tokens: 300_000 } } }
  writeFileSync(join(logs, 'session-of-my-job.jsonl'), `${JSON.stringify(step)}\n`)
  const launches = pc.launches().length
  say({ ...pr('eee', failing), launch: { out: 'started abc123' } })
  assert.match(await watch('my-job', 5), /could not go on: my-job last worked \d+ h ago, [^]+Start a new worker/)
  assert.equal(pc.launches().length, launches)
  rmSync(logs, { recursive: true })
  // The report of before is not lost by that.
  assert.ok(pc.has('my-job/report.md'))
})

test('a PR has one watcher, and one that was cut off does not keep the next from starting', async () => {
  const first = watch('my-job', 5)
  await looked(1)
  const second = watch('my-job', 5)
  assert.match(await first, /^my-job: its PR is not watched here any more/)
  await looked(2)
  assert.match(await merge(second), /its PR is merged/)

  const note = join(pc.root, '.cache/control-tower/watched/my-job')
  assert.ok(!existsSync(note))
  writeFileSync(note, 'P-of one that was cut off')
  assert.match(await watch('my-job', 5), /its PR is merged/)
})

test('a new watch goes on where the last one was, and does not try the same commit again', async () => {
  say(pr('aaa', failing))
  const first = watch('my-job', 5)
  await until(() => existsSync(join(pc.root, '.cache/control-tower/followed/my-job')), 'it was not sent back')
  // A new chat takes over while the old one still waits for the worker.
  const second = watch('my-job', 5)
  say(pr('bbb', failing))
  pc.report('my-job/report.md')
  assert.match(await first, /not watched here any more/)
  await until(() => sent().length === 2, 'it was not sent back a second time')
  say(pr('ccc', failing))
  pc.report('my-job/report.md')
  assert.match(await second, /2 tries of its worker did not help/)
  assert.equal(sent().length, 2)
})

test('a job that is over or was stopped is not opened again by its PR', async () => {
  const moves = [
    () => board('Done'),
    () => board('Done', `- Sum | my project | claude | my-job | ${URL_} | cancelled`),
    () => board(''),
  ]
  for (const move of moves) {
    board('Needs you')
    say(pr('aaa', passed))
    const watching = watch('my-job', 5)
    await looked(1)
    move()
    say(pr('aaa', failing))
    assert.match(await watching, /^my-job: its PR is not watched any more, because the job is over/)
    await assert.rejects(watch('my-job', 5), /no PR on the board, or is done/)
  }

  board('Needs you')
  say(pr('aaa', passed))
  const watching = watch('my-job', 5)
  await looked(1)
  assert.equal((await pc.tower(['stop', 'my-job'])).code, 0)
  assert.match(await watching, /not watched here any more/)
  say(pr('aaa', failing))
  assert.match(await watch('my-job', 5), /^my-job: its PR is not watched, because this job was stopped/)
  assert.equal(sent().length, 0)
  // When the user lets it go on, its PR counts again.
  assert.equal((await pc.tower(['resume', 'my-job'], 'Go on')).code, 0)
  pc.report('my-job/report.md')
  say(pr('bbb', failing))
  const again = watch('my-job', 5)
  await works(2, pr('ccc', passed))
  assert.match(await again, /its worker fixed it/)
})

test('it tells when the worker waits for a permission, once, and sees the rest through', async () => {
  say(pr('aaa', failing))
  const watching = watch('my-job', 5)
  await until(() => sent().length === 1, 'it was not sent back')
  say(agent('blocked', { waitingFor: 'permission prompt' }))
  assert.match(
    await watching,
    /^my-job: its worker got its PR back to fix it, and waits for a permission\. [^]+blocked permission prompt/,
  )
  const again = watch('my-job', 5)
  await looked(4)
  say({ ...agent('done'), ...pr('bbb', passed) })
  pc.report('my-job/report.md', 'Status: done\nFixed the sum')
  assert.match(await again, /its worker fixed it[^]+my-job: done[^]+Fixed the sum/)
  assert.equal(sent().length, 1)
})

test('a worker that stopped on a question of its own is not said to wait for a permission', async () => {
  say(pr('aaa', failing))
  const watching = watch('my-job', 5)
  await until(() => sent().length === 1, 'it was not sent back')
  say(agent('blocked'))
  assert.match(await watching, /^my-job: its worker got its PR back to fix it, and needs something\./)
})

test('a worker that writes its report before it is done is waited for until the end', async () => {
  say(pr('aaa', failing))
  const watching = watch('my-job', 5)
  await until(() => sent().length === 1, 'it was not sent back')
  say(agent('working'))
  await until(() => existsSync(join(pc.root, '.cache/control-tower/followed/my-job')), 'nobody waits for it')
  pc.report('my-job/report.md', 'Status: ready to look at')
  // The first look found it, the second came after it was sent back, and the third after its first report.
  await until(() => looks() >= 3, 'its first report was not seen')
  say({ ...agent('done'), ...pr('bbb', passed) })
  pc.report('my-job/report.md', 'Status: done\nFixed the sum')
  const text = await watching
  assert.match(text, /its worker fixed it[^]+my-job: done/)
  assert.doesNotMatch(text, /still working/)
})

test('a question of the worker is never run over, also not after a first try', async () => {
  say(pr('aaa', failing))
  const watching = watch('my-job', 5)
  await works(1, pr('bbb', [check('unit', '')]))
  await looked(3)
  pc.report('my-job/report.md', 'Status: needs a decision\nWhich sum?')
  say(pr('bbb', failing))
  await looked(3)
  assert.equal(sent().length, 1)
  assert.ok(pc.has('my-job/report.md'))
  await merge(watching)
})

test('a worker is not woken while four others work', async () => {
  const others = (count: number) =>
    Array.from({ length: count }, (_, index) => worker(`other-${index}`, 'working', pc.project))
  say({ ...pr('aaa', failing), ...agent('done', {}, others(4)) })
  const watching = watch('my-job', 5)
  await looked(3)
  assert.equal(sent().length, 0)
  say(agent('done', {}, others(3)))
  await works(1, pr('bbb', passed))
  assert.match(await watching, /its worker fixed it/)
})

test('a failed check goes back when another can wait for days, or passed in a second run for the same commit', async () => {
  const onPush = { detailsUrl: 'https://github.com/me/web/actions/runs/2/job/23', startedAt: '2027-01-01T11:00:00Z' }
  const waits = { detailsUrl: 'https://github.com/me/web/actions/runs/3/job/24', status: 'WAITING' }
  const all = [
    [...failing, { context: 'license/cla', state: 'PENDING' }],
    [...failing, check('cla', '', { workflowName: '', status: 'QUEUED', detailsUrl: 'https://cla.example/4' })],
    [...failing, check('deploy', '', waits)],
    [...failing, check('unit', 'SUCCESS', onPush)],
  ]
  for (const [index, checks] of all.entries()) {
    say(pr(`a${index}`, checks))
    const watching = watch('my-job', 5)
    await works(index + 1, pr(`b${index}`, passed))
    assert.match(await watching, /its worker fixed it/)
  }
})

test('a check that GitHub stopped because it took too long is a failed one', async () => {
  say({
    ...pr('aaa', [check('unit', 'CANCELLED')]),
    'gh notes': { out: JSON.stringify([{ message: 'The job has exceeded the maximum execution time of 20m0s' }]) },
    ...log(['test 7 starts', '##[error]The operation was canceled.']),
  })
  const watching = watch('my-job', 5)
  await works(1, pr('bbb', passed))
  assert.match(await watching, /its worker fixed it/)
  assert.match(sent()[0]!, /unit \(stopped by GitHub, because it took too long\):\ntest 7 starts/)
  assert.ok(pc.calls().some(call => call.args.includes('repos/me/web/check-runs/22/annotations')))
  assert.ok(pc.calls().some(call => call.args.includes('--log')))
})

test('a check that was cancelled after a fix is not called fine', async () => {
  say(pr('aaa', failing))
  const watching = watch('my-job', 5)
  await works(1, pr('bbb', [...passed, check('e2e', 'CANCELLED')]))
  assert.match(await watching, /a check was cancelled or waits for someone, so nobody knows if all is well/)
})

test('a job without a PR, or a link that is no PR, is not watched', async () => {
  for (const link of ['', ' | https://github.com/me/web/issues/4', ' | https://evil.example/me/web/pull/4']) {
    pc.board(`## Needs you\n\n- Sum | my project | claude | my-job${link}\n\n## Working\n\n## Dates\n\n## Done\n`)
    await assert.rejects(watch('my-job', 5), /my-job has no PR on the board/)
  }
  pc.board(`## Needs you\n\n- Sum | my project | claude | my-job | ${URL_}\n\n## Working\n\n## Dates\n\n## Done\n`)
  say({ 'gh pr': { err: 'not logged in', code: 1 } })
  await assert.rejects(watch('my-job', 5), /cannot see how the PR of my-job is doing: not logged in/)
  assert.equal(pc.launches().length, 0)
})

test("Astra gets failed tests back, but never a clash, because Tower does not push a merge of Astra's", async () => {
  git(pc.project, 'init', '-q')
  const service = { trusted: [pc.project] }
  rmSync(join(pc.home, 'reports/my-job'), { recursive: true, force: true })
  say({ service, agents: { out: '[]' } })
  const { code, err } = await pc.tower(['start', pc.project, 'my-job', 'astra', 'easy', 'Sum'], 'Make a sum')
  assert.equal(code, 0, err)
  pc.board(readFileSync(join(pc.home, 'board.md'), 'utf8').replace('| my-job', `| my-job | ${URL_}`))
  pc.report('my-job/report.md')
  say({ service: { ...service, turn: { status: 'completed' } }, ...pr('aaa', [], { mergeable: 'CONFLICTING' }) })
  const turns = () => pc.calls().filter(call => call.args[0] === 'turn/start')
  assert.match(await watch('my-job', 5), /clashes with newer code, and Astra cannot solve that/)
  assert.equal(turns().length, 1)

  say(pr('bbb', failing))
  const watching = watch('my-job', 5)
  await until(() => turns().length === 2, 'it was not sent back to Astra')
  const text = turns()[1]!.params!.input[0].text as string
  assert.match(text, /failed on commit bbb[^]+Commit it on your branch, as a new commit\.[^]+it broke/)
  assert.doesNotMatch(text, /push|Get the branch from GitHub/)
  // Claude's review goes by the brief, so what a test printed must not be able to say what the job is.
  const saved = () => readFileSync(join(pc.root, '.cache/control-tower/astra/my-job.json'), 'utf8')
  await until(() => saved().includes('Added later'), 'its job does not say what was added')
  const { brief } = JSON.parse(saved())
  assert.match(brief, /^Make a sum\n\nAdded later:\nFix what fails in the checks of its PR/)
  assert.doesNotMatch(brief, /it broke/)
  pc.report('my-job/report.md')
  await merge(watching)
})
