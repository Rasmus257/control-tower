import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readBoard, tooOld } from '../src/board.ts'

const ALL = { name: '', dir: '', repo: '' }
const what = (lines: string) => readBoard(`## Working\n${lines}`, ALL).board.working.map(row => row.what)

test('a row is read whatever order the rest is in', () => {
  const row = { what: 'Bigger nuke', project: 'mod', builder: 'claude', date: '2026-12-28', link: 'https://github.com/a/b/pull/1', job: 'mod-nuke', isCancelled: false }
  for (const line of [
    '- Bigger nuke | mod | claude | mod-nuke | 2026-12-28 | https://github.com/a/b/pull/1',
    '* Bigger nuke|mod|https://github.com/a/b/pull/1|2026-12-28|mod-nuke|claude',
    '1. [ ] Bigger nuke | mod | approved | [PR](https://github.com/a/b/pull/1) | mod-nuke | 2026-12-28 | claude',
  ]) assert.deepEqual(readBoard(`## Needs you (2)\r\n${line}\r\n`, ALL).board.needs, [row])
  const [short] = readBoard('### Dates\n- Demo | 2027-01-08\n- x | web | fix\n', ALL).board.dates
  assert.deepEqual([short!.project, short!.date], ['', '2027-01-08'])
  assert.equal(readBoard('## Working\n- x | web | fix', ALL).board.working[0]!.job, 'fix')
  const { done } = readBoard('## Done\n- 404 page | web | claude | Cancelled | web-404\n- x | web | canceled\n- Cancelled orders page | web', ALL).board
  assert.deepEqual(done.map(row => [row.job, row.isCancelled]), [['web-404', true], ['', true], ['', false]])
})

test('what cannot be shown is named, never dropped in silence', () => {
  const { board, unread } = readBoard('# Board\nIntro\n## Working\n- One | web\n  more about one\n| two | web |\n## Dates\n- Never | web | 2026-02-30\n- Never | web | 2026-13-45\n- Yes | web | 2028-02-29\n## Notes\nanything\n', ALL)
  assert.deepEqual([board.working.length, board.dates.map(row => row.what), unread], [1, ['Yes'], [6, 8, 9]])
  assert.deepEqual(what('- One\n    - detail\n\t- detail\n - Two'), ['One', 'Two'])
})

test('a project sees its own rows and those of no project, by folder or by repo name', () => {
  const names = (scope: Parameters<typeof readBoard>[1]) => readBoard('## Working\n- a | Web\n- b | mod\n- c\n', scope).board.working.map(row => row.what)
  assert.deepEqual(names({ name: 'web', dir: 'x', repo: '' }), ['a', 'c'])
  assert.deepEqual(names({ name: 'fix-tree', dir: 'x', repo: 'me/web' }), ['a', 'c'])
  assert.deepEqual(names(ALL), ['a', 'b', 'c'])
})

const now = Date.parse('2026-12-29T12:00Z'), old = now - 8 * 864e5, fresh = now - 6 * 864e5
const board = '# Board\n## Needs you\n- Try the nuke | mod | claude | mod-nuke\n  goes with mod-sound\n## Working\n- Fix | web | astra | fix\n## Dates\n- Look | web | web-look | 2027-01-08\n## Done\n- Icon | mod | claude | mod-icon | 2026-12-10\n'
const reports = ['mod-nuke', 'mod-sound', 'fix', 'web-look', 'mod-icon'].map(job => `${job}.md`)
const gone = (names: string[], text = board, changed = old) => tooOld([...reports, ...names].map(name => ({ name, changed })), text, now)

test('pictures and videos of a finished job go after seven days, everything else stays', () => {
  assert.deepEqual(gone(['mod-icon-1.png', 'mod-icon.MP4', 'mod-icon/after.webp', 'shots/mod-icon-2.jpg', 'mod-icon.csv']), ['mod-icon-1.png', 'mod-icon.MP4', 'mod-icon/after.webp', 'shots/mod-icon-2.jpg'])
  assert.deepEqual(gone(['mod-icon-1.png'], board, fresh), [])
})

test('a job that is still open keeps its pictures, wherever they lie and however they are written', () => {
  assert.deepEqual(gone(['mod-nuke-1.png', 'shots/mod-nuke-1.png', 'Mod-Nuke-1.PNG', 'fix-1.png', 'web-look/a.png', 'mod-sound-1.png', 'mod-icon-and-mod-nuke.png']), [])
})

test('the week starts when the report was written, not when the picture was made', () => {
  assert.deepEqual(tooOld([{ name: 'mod-icon.md', changed: fresh }, { name: 'mod-icon-1.png', changed: old }], board, now), [])
})

test('a picture that only has the name of a job somewhere in it is not from that job', () => {
  const done = board.replace('- Fix | web | astra | fix\n', '')
  assert.deepEqual(gone(['customer-fix-final.png', 'fix-1.png', 'fix/after.png', 'fixture.png'], done), ['fix-1.png', 'fix/after.png'])
})

test('a picture of no known job stays, and so does everything when the board is cut off', () => {
  assert.deepEqual(gone(['holiday.png', 'mod-iconic.png']), [])
  for (const text of ['', '# Board\n## Needs you\n', board.replace('## Dates', '')]) assert.deepEqual(gone(['mod-icon-1.png'], text), [])
})
