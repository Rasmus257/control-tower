// On its own: it runs inside this process to look faster than every 15 seconds, so it needs the environment for itself.
import assert from 'node:assert/strict'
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
  assert.match(await waiting, /^my-job: blocked permission prompt\nreport: .*reports\/my-job\.md$/)
  assert.equal(await waitFor('nobody', 5), 'nobody: not found\nno report')
  pc.answer({ agents: { err: 'not logged in', code: 1 } })
  await assert.rejects(waitFor('my-job', 5), /cannot see how my-job is doing: not logged in/)
})
