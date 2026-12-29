import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import type { Overview } from '../types'

declare const setTimeout: (run: (value?: unknown) => void, ms: number) => void
// Opening the panel looks things up in the background.
const settle = () => new Promise(done => setTimeout(done, 50))

const overview: Overview = {
  scope: 'mod', repo: 'me/mod', merged: 2, jobs: [], prs: [],
  board: { needs: [{ what: 'Try the nuke', project: 'mod', builder: 'claude', date: '', link: 'https://github.com/me/mod/pull/410', job: 'mod-nuke' }], working: [], dates: [], done: [] },
}

/** Claude Code around the panel, with an answer for every command it runs. */
const around = (on: On, answer: (command: string) => string | Error) => {
  const seen = { opened: [] as string[], commands: [] as string[], ran: [] as string[][] }
  on('command.register', (_, e) => { seen.commands.push(e.name); return { value: { command: e.name } } })
  on('ui.open', (_, e) => { seen.opened.push(e.id); return { value: { isPlaced: true } } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.every', () => ({ value: undefined }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('session.cwd', () => ({ value: '/code/mod' }))
  on('process.run', (_, e) => {
    seen.ran.push([...e.argv])
    const said = answer(e.argv[2]!)
    if (said instanceof Error) throw said
    return { value: { exitCode: said ? 0 : 1, stdout: said, stderr: said ? '' : 'tower: Claude Code not found\nmore', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return seen
}
const start = { cwd: '/code/mod', surface: 'vscode', isInteractive: true } as const
const typed = (command: string) => ({ command, args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } }) as const

test('/tower-panel opens the panel again without the model reading anything', async ($, on) => {
  const seen = around(on, () => '')
  await $.session.start(start)
  expect(seen.commands).toEqual(['tower-panel'])
  expect(seen.opened).toEqual([])
  const ran = await $.command.run(typed('tower-panel'))
  expect(seen.opened).toEqual(['tower'])
  expect(ran.isTextDisplayOnly).toBe(true)
  expect(ran.context ?? []).toEqual([])
  await settle()
})

test('/tower opens the panel, and it asks about the folder the chat is in', async ($, on) => {
  const seen = around(on, command => command === 'status' ? JSON.stringify(overview) : '')
  on('command.run', () => ({}))
  await $.session.start(start)
  await $.command.run(typed('control-tower:tower'))
  await settle()
  expect(seen.opened).toEqual(['tower'])
  const status = seen.ran.find(argv => argv[2] === 'status')!
  expect([status[0], status[1]!.endsWith('/tower.mjs'), ...status.slice(3)]).toEqual(['node', true, '/code/mod', '--json'])
})
