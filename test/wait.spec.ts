// On its own: it runs inside this process to look faster than every 15 seconds, so it needs the environment for itself.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { computer, worker } from './helpers.ts'

test('waiting ends when the worker stops, and gives up when nobody can say how it is doing', async () => {
  const pc = computer()
  Object.assign(process.env, pc.env)
  const { waitFor } = await import('../src/workers.ts')
  pc.report('my-job.md')
  pc.answer({ agents: { out: JSON.stringify([worker('my-job', 'working', pc.project)]) } })
  const waiting = waitFor('my-job', 5)
  setTimeout(() => pc.answer({ agents: { out: JSON.stringify([worker('my-job', 'blocked', pc.project, { waitingFor: 'permission prompt' })]) } }), 400)
  assert.match(await waiting, /^my-job: blocked permission prompt\nreport, written 0 min ago: .*reports\/my-job\.md$/)
  assert.equal(await waitFor('nobody', 5), 'nobody: not found\nno report')
  pc.answer({ agents: { err: 'not logged in', code: 1 } })
  await assert.rejects(waitFor('my-job', 5), /cannot see how my-job is doing: not logged in/)

  // It has something to show, and goes on with something slow. The old report from before does not count.
  pc.answer({ agents: { out: JSON.stringify([worker('my-job', 'working', pc.project)]) } })
  let isOver = false
  const early = waitFor('my-job', 5).finally(() => { isOver = true })
  await new Promise(done => setTimeout(done, 600))
  assert.equal(isOver, false, 'nothing new was written yet')
  pc.report('my-job.md', 'Status: ready to look at')
  assert.match(await early, /^my-job: still working, but it wrote a report\nreport, written 0 min ago: /)

  // One of Astra's, that runs into its limit and later is cut off together with its service.
  execFileSync('git', ['init', '-q', pc.project])
  const service = { trusted: [pc.project] }
  pc.answer({ service })
  assert.equal((await pc.tower(['start', pc.project, 'gpt-job', 'astra'], 'x')).code, 0)
  const limited = waitFor('gpt-job', 5)
  setTimeout(() => pc.answer({ service: { ...service, turn: { status: 'failed', error: { message: 'usage limit reached' } } } }), 400)
  assert.equal(await limited, 'gpt-job: failed usage limit reached\nno report')
  pc.answer({ service })
  process.kill(JSON.parse(readFileSync(join(pc.root, '.cache/control-tower/codex.json'), 'utf8')).pid)
  assert.equal(await waitFor('gpt-job', 5), 'gpt-job: stopped\nno report')
})
