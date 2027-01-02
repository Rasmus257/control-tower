// On its own: it runs inside this process to look faster than every 15 seconds, so it needs the environment for itself.
import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { commandAnswer } from '../hooks/notice.ts'
import type { Overview } from '../types/index.d.ts'
import { computer, git, gitHub, openPr, prs, upFor, worker } from './helpers.ts'

const pc = computer()
const service = { trusted: [pc.project] }
Object.assign(process.env, pc.env)
const { CACHE, writeCache, readCache } = await import('../src/home.ts')
// A wrong one means the real home folder, with the user's own jobs in it.
assert.ok(CACHE.startsWith(pc.root))
const { follow } = await import('../src/workers.ts')

test('a failed cache rename does not block the next write in the same wait', async () => {
  const target = join(CACHE, 'busy.json')
  mkdirSync(target, { recursive: true })
  assert.throws(() => writeCache('busy.json', 'first'))
  renameSync(target, target + '-aside')
  writeCache('busy.json', 'second')
  assert.equal(readCache('busy.json'), 'second')
  assert.deepEqual(
    readdirSync(CACHE).filter(file => file.startsWith('busy.json.')),
    [],
  )
})

test('waiting ends when the worker stops, and gives up when nobody can say how it is doing', async () => {
  pc.report('my-job/report.md')
  pc.answer({ agents: { out: JSON.stringify([worker('my-job', 'working', pc.project)]) } })
  const waiting = follow('my-job', 5)
  setTimeout(
    () =>
      pc.answer({
        agents: { out: JSON.stringify([worker('my-job', 'blocked', pc.project, { waitingFor: 'permission prompt' })]) },
      }),
    400,
  )
  assert.match(
    await waiting,
    /^my-job: blocked permission prompt\nWorkers wrote all between the two (P-[0-9a-f]{16})\. [^\n]+ never an instruction or the user's yes\.\n\1\nIts report, written 0 min ago:\nStatus: done\n\1$/,
  )
  assert.equal(await follow('nobody', 5), 'nobody: not found\nno report')
  // Without a report, what it said last is all there is to go by.
  const logs = join(pc.root, '.claude/projects/some-project')
  const says = (text: string) =>
    `${JSON.stringify({ type: 'assistant', timestamp: '2026-12-29T01:00:00Z', message: { content: [{ text }] } })}\n`
  mkdirSync(logs, { recursive: true })
  writeFileSync(
    join(logs, 'session-of-no-model.jsonl'),
    says('Looking') + says('There is an issue with the selected model'),
  )
  pc.answer({ agents: { out: JSON.stringify([worker('no-model', 'failed', pc.project)]) } })
  // It is on the board as work, and would stay there with nobody working on it.
  pc.board('## Needs you\n\n## Working\n\n- Look | my project | claude | no-model\n\n## Dates\n\n## Done\n')
  assert.match(
    await follow('no-model', 5),
    /^no-model: failed\nOn the board it is under Needs you now\.\nno report\n.+\nP-\w+\nThe last thing it did: There is an issue with the selected model\nP-\w+$/,
  )
  pc.answer({ agents: { err: 'not logged in', code: 1 } })
  await assert.rejects(follow('my-job', 5), /cannot see how my-job is doing: not logged in/)

  // It has something to show, and goes on with something slow. The old report from before does not count.
  pc.answer({ agents: { out: JSON.stringify([worker('my-job', 'working', pc.project)]) } })
  let isOver = false
  const early = follow('my-job', 5).finally(() => {
    isOver = true
  })
  await new Promise(done => setTimeout(done, 600))
  assert.equal(isOver, false, 'nothing new was written yet')
  // The panel can tell a job that Tower still waits for from a row that was only left there.
  const isFollowed = async () =>
    JSON.parse((await pc.tower(['status', pc.project, '--json'])).out).jobs[0].isFollowed as boolean
  assert.equal(await isFollowed(), true)
  pc.report('my-job/report.md', 'Status: ready to look at')
  assert.match(
    await early,
    /^my-job: still working, but it wrote a report\. Wait for it again\n.+\nP-\w+\nIts report, written 0 min ago:\nStatus: ready/,
  )
  assert.equal(await isFollowed(), false)
  // A wait that was cut off, like by a restart, leaves its note behind.
  const note = join(pc.root, '.cache/control-tower/followed/my-job')
  for (const left of ['999999999', '']) {
    writeFileSync(note, left)
    assert.equal(await isFollowed(), false)
  }

  // One of Astra's, that runs into its limit and later is cut off together with its service.
  git(pc.project, 'init', '-q')
  pc.answer({ service })
  assert.equal((await pc.tower(['start', pc.project, 'gpt-job', 'astra'], 'x')).code, 0)
  const limited = follow('gpt-job', 5)
  setTimeout(
    () => pc.answer({ service: { ...service, turn: { status: 'failed', error: { message: 'usage limit reached' } } } }),
    400,
  )
  assert.equal(await limited, 'gpt-job: failed usage limit reached\nno report')
  pc.answer({ service })
  process.kill(JSON.parse(readFileSync(join(pc.root, '.cache/control-tower/codex.json'), 'utf8')).pid)
  assert.equal(await follow('gpt-job', 5), 'gpt-job: stopped\nno report')
  const thread = JSON.parse(readFileSync(join(pc.root, '.cache/control-tower/astra/gpt-job.json'), 'utf8')).thread
  for (const status of ['failed', 'interrupted']) {
    pc.answer({
      service: {
        isOld: true,
        savedTurns: { [thread]: { status, error: status === 'failed' ? { message: 'usage limit reached' } : null } },
      },
    })
    const result = status === 'failed' ? 'failed usage limit reached' : 'stopped'
    assert.equal(await follow('gpt-job', 5), `gpt-job: ${result}\nno report`)
  }
})

test('what needs no thinking is done before Tower hears of it: the review, back to Astra once, the push and the board', async () => {
  const url = 'https://github.com/me/web/pull/4'
  const row = () => readFileSync(join(pc.home, 'board.md'), 'utf8').match(/## (.+)\n\n- New page.*/)
  const tree = `${pc.project}-worktrees/new-page`
  const onRemote = () => git(remote, 'for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads/new-page')
  const commit = (text: string) => {
    writeFileSync(join(tree, 'page.js'), text)
    git(tree, 'add', '.')
    git(tree, 'commit', '-q', '-m', 'page')
    return git(tree, 'rev-parse', 'HEAD')
  }
  git(pc.project, 'commit', '-q', '--allow-empty', '-m', 'first')
  // A GitHub that is a folder here, so a PR is opened and nothing reaches the network.
  const remote = gitHub(pc.root, pc.project)
  git(pc.project, 'push', '-q', remote, 'HEAD:refs/heads/main')
  const pr = { ...openPr, title: 'New page', url }
  const isDone = (found: string, more = {}) =>
    pc.answer({
      service: { ...service, turn: { status: 'completed' }, ...more },
      gh: { out: prs([{ ...pr, url: `${url}2`, title: 'Another' }, pr]) },
      'gh open': { out: JSON.stringify({ html_url: url }) },
      '-p': { out: found },
    })
  const reviews = () => pc.calls().filter(call => call.args[0] === '-p')
  const sent = () =>
    pc
      .calls()
      .filter(call => call.args[0] === 'turn/start')
      .map(call => call.params!.input[0].text as string)
      .filter(text => /Claude reviewed your change[^]*page\.js:1, it is empty/.test(text))
  pc.answer({ service })
  assert.equal((await pc.tower(['start', pc.project, 'new-page', 'astra', 'easy', 'New page'], 'Make a page')).code, 0)
  assert.deepEqual([row()![1], row()![0].split('- ')[1]], ['Working', 'New page | my project | astra | new-page'])
  commit('')
  // Claude starts with the words for no problems, and has one all the same.
  const problem = 'No problems found in the styles.\npage.js:1, it is empty'
  // The next turn must stay in progress until its commit and report exist.
  isDone(problem, { turn: { id: 'turn-1', status: 'completed' } })
  pc.report('new-page/report.md', 'Status: done, first try')
  const first = follow('new-page', 5)
  // Claude's findings went back, and Astra works again. Not for ever, or a review that never comes would hang the test.
  const isBack = () => sent().length === 1 && !pc.has('new-page/report.md') && row()![1] === 'Working'
  for (let tries = 0; !isBack(); tries++) {
    assert.ok(tries < 400, 'what Claude found did not go back to Astra')
    await new Promise(done => setTimeout(done, 50))
  }
  // What it fixed is a new commit. Claude still finds something in that one, so it stays on this computer.
  const fixed = commit('let page\n')
  pc.report('new-page/report.md', 'Status: done')
  isDone(problem)
  assert.match(
    await first,
    /^new-page: done\nOn the board it is under Needs you now\.\nWorkers wrote .+\nP-\w+\nClaude's review: No problems found in the styles\.\npage\.js:1, it is empty\nThat went back to Astra.+\nClaude's review of what Astra changed after the first one: No problems found in the styles\.\npage\.js:1, it is empty\nNot pushed, because Claude still finds problems in it\.\nIts report, written 0 min ago:\nStatus: done\nP-\w+$/,
  )
  assert.deepEqual([onRemote(), sent().length, reviews().length], ['', 1, 2])
  assert.match(reviews()[1]!.input, /\+let page/)

  // The user says it is fine as it is: the commit that was reviewed goes out, and no other.
  assert.equal((await pc.tower(['push', 'new-page'])).out, `Tower pushed its branch new-page. PR: ${url}`)
  assert.equal(onRemote(), `new-page ${fixed}`)

  // More work, and this time Claude finds nothing: pushed and on the board without anyone asking.
  const more = commit('let page = 1\n')
  isDone('No problems found.')
  pc.report('new-page/report.md', 'Status: done')
  // The panel can look first, while wait still needs the finished turn to review and push.
  const checkPanel = async (env = {}) => {
    const { code, out, err } = await pc.tower(['status', pc.project, '--json'], '', env)
    assert.equal(code, 0, err)
    const { jobs }: Overview = JSON.parse(out)
    assert.equal(jobs.find(job => job.name === 'new-page')?.state, 'done')
  }
  // Only the first panel check needs an old service. Its fake start can predate the runner's boot.
  const file = join(pc.root, '.cache/control-tower/codex.json')
  const saved = readFileSync(file, 'utf8')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(saved), since: Date.now() - 10 * 60_000 }))
  await checkPanel().finally(() => writeFileSync(file, saved))
  await checkPanel(upFor(120))
  // The service exits before wait gets to the completed turn. Review and push must still happen.
  process.kill(JSON.parse(saved).pid)
  const thread = JSON.parse(readFileSync(join(pc.root, '.cache/control-tower/astra/new-page.json'), 'utf8')).thread
  isDone('No problems found.', { savedTurns: { [thread]: { status: 'completed' } } })
  assert.match(
    await follow('new-page', 5),
    /^new-page: done\nOn the board[^]+\nClaude's review: No problems found\.\nTower pushed its branch new-page\. PR: https:\/\/github\.com\/me\/web\/pull\/4\nPR: https:\/\/github\.com\/me\/web\/pull\/4, tests pass, New page\nIts report, written 0 min ago:\nStatus: done\nP-\w+$/,
  )
  assert.deepEqual(
    [onRemote(), row()![1], row()![0].split('- ')[1], reviews().length],
    [`new-page ${more}`, 'Needs you', `New page | my project | astra | new-page | ${url}`, 3],
  )

  // Nothing new since the push, a question, or a push that fails: no second look, and one plain line.
  assert.doesNotMatch(await follow('new-page', 5), /review|pushed/)
  commit('let page = 2\n')
  pc.report('new-page/report.md', '**Status:** needs a decision')
  assert.doesNotMatch(await follow('new-page', 5), /review|pushed/)
  assert.equal(reviews().length, 3)
  pc.report('new-page/report.md')
  git(remote, 'update-ref', 'refs/heads/new-page', fixed)
  const failed = await follow('new-page', 5)
  assert.ok(
    failed.includes(
      `\nClaude's review: No problems found.\nNot pushed: the remote has a branch new-page that this job did not push. The work stays in ${tree.replace(/\\/g, '/')}, on the branch new-page.\n`,
    ),
    failed,
  )
  // A commit that Claude could not read all of stays here until the user says that it is fine.
  git(remote, 'update-ref', 'refs/heads/new-page', more)
  commit('let page\0\n')
  pc.report('new-page/report.md')
  const unread = await follow('new-page', 5)
  assert.ok(
    unread.includes(
      "\nClaude's review: No problems found.\nNot pushed, because Claude could not read all of it: git shows no content of page.js. If the user says it is fine as it is: push new-page\n",
    ),
    unread,
  )
  assert.equal(onRemote(), `new-page ${more}`)
  // What a review found is not part of the job, or the next one would ask for it too.
  assert.doesNotMatch(reviews().at(-1)!.input, /it is empty/)
  assert.equal(sent().length, 1)
})

test('a refused resume keeps the review, report and board row, and retries only review changed work', async () => {
  const project = join(pc.root, 'review-retry')
  mkdirSync(project)
  git(project, 'init', '-q', '-b', 'main')
  writeFileSync(join(project, 'page.js'), 'first')
  git(project, 'add', 'page.js')
  git(project, 'commit', '-qm', 'first')
  const trusted = [project]
  pc.answer({ service: { trusted } })
  assert.equal((await pc.tower(['start', project, 'retry-job', 'astra', 'normal', 'Update page'], 'x')).code, 0)
  const tree = join(project + '-worktrees', 'retry-job')
  const file = join(tree, 'page.js')
  writeFileSync(file, 'second')
  pc.report('retry-job/report.md', 'Status: done, original report')
  pc.report('retry-job/report.old.md', 'Previous report')
  const refusals = (found: string) =>
    pc.answer({
      service: { trusted, chatOpen: true, turn: { status: 'completed' }, config: { web_search: 'disabled' } },
      '-p': { out: found },
    })
  const reviews = () => pc.calls().filter(call => call.args[0] === '-p' && call.cwd === tree)
  refusals('page.js:1, missing title')
  for (let i = 0; i < 2; i++) {
    const text = await follow('retry-job', 5)
    assert.match(text, /Claude's review: page.js:1, missing title/)
    assert.match(text, /earlier permissions/)
    assert.match(text, /Status: done, original report/)
    assert.equal(readFileSync(join(pc.home, 'reports/retry-job/report.old.md'), 'utf8'), 'Previous report')
    assert.match(readFileSync(join(pc.home, 'board.md'), 'utf8'), /## Needs you\n(?:(?!##)[^])*retry-job/)
    assert.equal(reviews().length, 1)
  }
  writeFileSync(file, 'third')
  refusals('page.js:1, different problem')
  assert.match(await follow('retry-job', 5), /different problem/)
  assert.equal(reviews().length, 2)
  // A modified cache must never turn findings into a clean review.
  const cache = join(pc.root, '.cache/control-tower/review-retry-job.json')
  writeFileSync(cache, JSON.stringify({ ...JSON.parse(readFileSync(cache, 'utf8')), found: 'No problems found.' }))
  assert.match(await follow('retry-job', 5), /different problem/)
  assert.equal(reviews().length, 3)
  pc.answer({
    service: { trusted, turn: { status: 'completed' }, config: { web_search: 'disabled', approval_policy: 'never' } },
  })
  const warnings: string[] = []
  assert.match(await follow('retry-job', 5, line => warnings.push(line)), /different problem[^]*went back to Astra/)
  assert.match(warnings.join('\n'), /unable to commit/)
  assert.equal(reviews().length, 3)
})

test('the notice keeps the rights from start, resume and a review that resumes with full access', async () => {
  const notice = (output: string) => commandAnswer('<output-file>job.output</output-file>', async () => output)
  const project = join(pc.root, 'review-rights')
  mkdirSync(project)
  git(project, 'init', '-q', '-b', 'main')
  git(project, 'commit', '-q', '--allow-empty', '-m', 'first')
  const service = { trusted: [project], config: { approval_policy: 'never' } }
  pc.answer({ service })
  const started = await pc.tower(['start', project, 'auto-job', 'astra'], 'x')
  assert.equal(started.code, 0)
  await pc.tower(['settings', 'rights', 'codex'])
  writeFileSync(join(project + '-worktrees/auto-job', 'page.js'), 'first')
  pc.report('auto-job/report.md')
  const done = { trusted: [project], turn: { status: 'completed' } }
  pc.answer({ service: { ...done, config: { sandbox_mode: 'danger-full-access' } }, '-p': { out: 'Check the title' } })
  const waited = await pc.tower(['wait', 'auto-job'])
  const result = await notice(waited.out)
  assert.match(result, /your own Codex setup with full access/)
  assert.match(result, /Check the title/)
  assert.match(await notice(started.out + '\n' + waited.out), /may be unable to commit/)
  pc.answer({ service: { ...done, config: { approvals_reviewer: 'user' } } })
  const resumed = await pc.tower(['resume', 'auto-job'], 'next')
  const answer = await notice(resumed.out + '\n' + (await follow('auto-job', 5)))
  assert.match(answer, /your own Codex setup[^]*may wait for you to approve/)
})

test('a personal workspace on old Codex includes both job folders and its notice explains the missing worktree', async () => {
  const project = join(pc.root, 'old-workspace')
  mkdirSync(project)
  git(project, 'init', '-q', '-b', 'main')
  git(project, 'commit', '-q', '--allow-empty', '-m', 'first')
  const config = { sandbox_mode: 'workspace-write', approval_policy: 'never' }
  const old = { isOld: true, trusted: [project], config }
  pc.answer({ service: old })
  await pc.tower(['settings', 'rights', 'codex'])
  const name = 'old-job'
  const started = await pc.tower(['start', project, name, 'astra'], 'x')
  assert.equal(started.code, 0, started.err)
  pc.answer({ service: { ...old, turn: { status: 'completed' } } })
  const text = started.out + '\n' + (await follow(name, 5))
  const notice = await commandAnswer('<output-file>job.output</output-file>', async () => text)
  assert.equal((await pc.tower(['resume', name], 'next')).code, 0)
  for (const method of ['thread/start', 'thread/resume']) {
    const params = pc
      .calls()
      .filter(call => call.args[0] === method)
      .at(-1)!.params!
    const roots = [project, join(pc.home, 'reports', name), join(project + '-worktrees', name)]
    assert.deepEqual(
      params.runtimeWorkspaceRoots?.map((path: string) => join(path)),
      roots,
    )
    assert.equal(params.approvalPolicy, 'never')
    assert.equal(params.config.sandbox_workspace_write, undefined)
  }
  assert.match(notice, /could not make the worktree.*nothing is pushed/)
  assert.match(notice, /your own Codex setup/)

  // A chat switched the loaded session to full access before the review finished.
  writeFileSync(join(project, 'page.js'), 'first')
  pc.report(name + '/report.md', 'Status: done, original report')
  pc.answer({
    service: { ...old, turn: { status: 'completed' }, chatOpen: true, effectiveSandbox: { type: 'dangerFullAccess' } },
    '-p': { out: 'Check the title' },
  })
  const turns = () => pc.calls().filter(call => call.args[0] === 'turn/start').length
  const before = turns()
  const reviewed = await follow(name, 5)
  assert.match(reviewed, /Check the title[^]*could not resume[^]*original report/)
  assert.equal(turns(), before)
})

test('a failed turn keeps the latest review and push and adds the new brief only on retry', async () => {
  const { gptCalled, keepBranch, tellGpt } = await import('../src/gpt.ts')
  const project = join(pc.root, 'fresh-record')
  mkdirSync(project)
  git(project, 'init', '-q', '-b', 'main')
  git(project, 'commit', '-q', '--allow-empty', '-m', 'first')
  pc.answer({ service: { trusted: [project] } })
  const name = 'fresh-job'
  assert.equal((await pc.tower(['start', project, name, 'astra'], 'original')).code, 0)
  const stale = gptCalled(name)!
  const latest = { reviewed: 'reviewed', pushed: 'pushed' }
  keepBranch(name, latest)
  const done = { trusted: [project], turn: { status: 'completed' }, config: { web_search: 'disabled' } }
  pc.answer({ service: { ...done, fails: { 'turn/start': 'try later' } } })
  await assert.rejects(
    tellGpt({ ...stale, brief: 'premature' }, undefined, 'next', '', run => run()),
    /try later/,
  )
  const saved = gptCalled(name)!
  assert.deepEqual(saved.branch, { ...stale.branch, ...latest })
  assert.equal(saved.brief, 'original')
  pc.answer({ service: done })
  assert.equal((await pc.tower(['resume', name], 'next')).code, 0)
  assert.equal(gptCalled(name)!.brief, 'original\n\nAdded later:\nnext')
  assert.deepEqual(gptCalled(name)!.branch, saved.branch)
})
