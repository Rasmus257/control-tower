import { parentPort, workerData } from 'node:worker_threads'

import { lookAtCodex } from './codex.ts'
import { type Gpt, stateIn } from './gpt.ts'

// Send each answer as it arrives so that one slow thread cannot hide all the others.
const workers: Gpt[] = workerData
await lookAtCodex((codex, loaded) =>
  Promise.all(
    workers.map(async (worker, index) => {
      const state = await stateIn(codex, worker, loaded, true).catch(() => null)
      if (state) parentPort!.postMessage({ index, state })
    }),
  ),
)
parentPort!.postMessage(null)
