// On its own, like wait.spec.ts: it runs inside this process to look faster than once a minute.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { computer, git, worker } from './helpers.ts'

const pc = computer()
Object.assign(process.env, pc.env)
const { watch } = await import('../src/watch.ts')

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
const agent = (state: string, more = {}) => ({
  agents: { out: JSON.stringify([worker('my-job', state, pc.project, more)]) },
})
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
    ['a status that waits', pr('aaa', [...failing, { context: 'deploy', state: 'PENDING' }])],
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
  // The report of before is not lost by that.
  assert.ok(pc.has('my-job/report.md'))
})

test('a PR has one watcher, and one that was cut off does not keep the next from starting', async () => {
  const first = watch('my-job', 5)
  await looked(1)
  assert.equal(await watch('my-job', 5), 'my-job: its PR is watched already, so there is nothing to do')
  await merge(first)
  say(pr('aaa', passed, { state: 'CLOSED' }))
  assert.match(await watch('my-job', 5), /its PR is closed/)

  const { utimesSync } = await import('node:fs')
  const note = join(pc.root, '.cache/control-tower/watched/my-job')
  writeFileSync(note, '')
  utimesSync(note, new Date(Date.now() - 600_000), new Date(Date.now() - 600_000))
  assert.match(await watch('my-job', 5), /its PR is closed/)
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
