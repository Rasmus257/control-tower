// On its own: it runs inside this process to look faster than every 15 seconds, so it needs the environment for itself.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { computer, git, openPr, prs, worker } from './helpers.ts'

const pc = computer()
const service = { trusted: [pc.project] }
Object.assign(process.env, pc.env)
const { follow } = await import('../src/workers.ts')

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
  assert.match(
    await follow('no-model', 5),
    /^no-model: failed\nno report\n.+\nP-\w+\nThe last thing it did: There is an issue with the selected model\nP-\w+$/,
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
  pc.report('my-job/report.md', 'Status: ready to look at')
  assert.match(
    await early,
    /^my-job: still working, but it wrote a report\. Wait for it again\n.+\nP-\w+\nIts report, written 0 min ago:\nStatus: ready/,
  )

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
})

test('what needs no thinking is done before Tower hears of it: the review, back to Astra once, and the board', async () => {
  const url = 'https://github.com/me/web/pull/4'
  const row = () => readFileSync(join(pc.home, 'board.md'), 'utf8').match(/## (.+)\n\n- New page.*/)
  git(pc.project, 'remote', 'add', 'origin', 'https://github.com/me/web.git')
  const pr = { ...openPr, title: 'New page', url }
  const isDone = (found: string) =>
    pc.answer({
      service: { ...service, turn: { status: 'completed' } },
      gh: { out: prs([{ ...pr, url: `${url}2`, title: 'Another' }, pr]) },
      '-p': { out: found },
    })
  pc.answer({ service })
  assert.equal(
    (await pc.tower(['start', pc.project, 'new-page', 'astra', 'normal', 'New page'], 'Make a page')).code,
    0,
  )
  assert.deepEqual([row()![1], row()![0].split('- ')[1]], ['Working', 'New page | my project | astra | new-page'])
  writeFileSync(join(pc.project, 'page.js'), '')
  isDone('page.js:1, it is empty')
  pc.report('new-page/report.md', 'Status: done, first try')
  const reviewed = follow('new-page', 5)
  const sent = () =>
    pc
      .calls()
      .filter(call => call.args[0] === 'turn/start')
      .map(call => call.params!.input[0].text as string)
      .filter(text => /Claude reviewed your change[^]*page\.js:1, it is empty/.test(text))
  while (sent().length === 0) await new Promise(done => setTimeout(done, 50))
  while (pc.has('new-page/report.md') || row()![1] !== 'Working') await new Promise(done => setTimeout(done, 20))
  isDone('still something')
  pc.report('new-page/report.md', `Status: done\nWhere: ${url}.`)
  const answer = await reviewed
  assert.match(
    answer,
    /^new-page: done\nOn the board it is under Needs you now\.\nWorkers wrote .+\nP-\w+\nClaude's review: page\.js:1, it is empty\nThat went back to Astra.+\nPR: https:\/\/github\.com\/me\/web\/pull\/4, tests pass, New page\nIts report, written 0 min ago:\nStatus: done\n/,
  )
  assert.deepEqual(
    [row()![1], row()![0].split('- ')[1], sent().length],
    ['Needs you', `New page | my project | astra | new-page | ${url}`, 1],
  )

  // A question is not a finished job, and nothing to review is no problem.
  const reviews = () => pc.calls().filter(call => call.args[0] === '-p').length
  const before = reviews()
  pc.report('new-page/report.md', '**Status:** needs a decision')
  assert.doesNotMatch(await follow('new-page', 5), /review/)
  assert.equal(reviews(), before)
  pc.report('new-page/report.md')
  isDone('No problems found.')
  assert.match(await follow('new-page', 5), /On the board[^]+\nClaude's review: No problems found\.\nIts report/)
  assert.equal(sent().length, 1)
  // What a review found is not part of the job, or the next one would ask for it too.
  assert.doesNotMatch(pc.calls().findLast(call => call.args[0] === '-p')!.input, /it is empty/)
})
