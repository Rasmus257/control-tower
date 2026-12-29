import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readBoard, tooOld, withRow } from '../src/board.ts'

const ALL = { name: '', dir: '', repo: '' }
const what = (lines: string) => readBoard(`## Working\n${lines}`, ALL).board.working.map(row => row.what)

test('a row is read whatever order the rest is in', () => {
  const row = {
    what: 'Bigger nuke',
    project: 'mod',
    builder: 'claude',
    date: '2026-12-28',
    link: 'https://github.com/a/b/pull/1',
    job: 'mod-nuke',
    isCancelled: false,
  }
  for (const line of [
    '- Bigger nuke | mod | claude | mod-nuke | 2026-12-28 | https://github.com/a/b/pull/1',
    '* Bigger nuke|mod|https://github.com/a/b/pull/1|2026-12-28|mod-nuke|claude',
    '1. [ ] Bigger nuke | mod | approved | [PR](https://github.com/a/b/pull/1) | mod-nuke | 2026-12-28 | claude',
  ])
    assert.deepEqual(readBoard(`## Needs you (2)\r\n${line}\r\n`, ALL).board.needs, [row])
  const [short] = readBoard('### Dates\n- Demo | 2027-01-08\n- x | web | fix\n', ALL).board.dates
  assert.deepEqual([short!.project, short!.date], ['', '2027-01-08'])
  assert.equal(readBoard('## Working\n- x | web | fix', ALL).board.working[0]!.job, 'fix')
  const { done } = readBoard(
    '## Done\n- 404 page | web | claude | Cancelled | web-404\n- x | web | canceled\n- Cancelled orders page | web',
    ALL,
  ).board
  assert.deepEqual(
    done.map(row => [row.job, row.isCancelled]),
    [
      ['web-404', true],
      ['', true],
      ['', false],
    ],
  )
})

test('what cannot be shown is named, never dropped in silence', () => {
  const { board, unread } = readBoard(
    '# Board\nIntro\n## Working\n- One | web\n  more about one\n| two | web |\n## Dates\n- Never | web | 2026-02-30\n- Never | web | 2026-13-45\n- Yes | web | 2028-02-29\n## Notes\nanything\n',
    ALL,
  )
  assert.deepEqual([board.working.length, board.dates.map(row => row.what), unread], [1, ['Yes'], [6, 8, 9]])
  assert.deepEqual(what('- One\n    - detail\n\t- detail\n - Two'), ['One', 'Two'])
})

test('a project sees its own rows and those of no project, by folder or by repo name', () => {
  const names = (scope: Parameters<typeof readBoard>[1]) =>
    readBoard('## Working\n- a | Web\n- b | mod\n- c\n', scope).board.working.map(row => row.what)
  assert.deepEqual(names({ name: 'web', dir: 'x', repo: '' }), ['a', 'c'])
  assert.deepEqual(names({ name: 'fix-tree', dir: 'x', repo: 'me/web' }), ['a', 'c'])
  assert.deepEqual(names(ALL), ['a', 'b', 'c'])
})

const now = Date.parse('2026-12-29T12:00Z')
const old = now - 8 * 864e5
const fresh = now - 6 * 864e5
const board =
  '# Board\n## Needs you\n- Try the nuke | mod | claude | mod-nuke\n  goes with mod-sound\n## Working\n- Fix | web | astra | fix\n## Dates\n- Look | web | web-look | 2027-01-08\n## Done\n- Icon | mod | claude | mod-icon | 2026-12-10\n'
const reports = ['mod-nuke', 'mod-sound', 'fix', 'web-look', 'mod-icon'].map(job => `${job}/report.md`)
const gone = (names: string[], text = board, changed = old) =>
  tooOld(
    [...reports, ...names].map(name => ({ name, changed })),
    text,
    now,
  )

test('pictures and videos of a finished job go after seven days, everything else stays', () => {
  assert.deepEqual(
    gone(['mod-icon-1.png', 'mod-icon.MP4', 'mod-icon/after.webp', 'shots/mod-icon-2.jpg', 'mod-icon.csv']),
    ['mod-icon-1.png', 'mod-icon.MP4', 'mod-icon/after.webp', 'shots/mod-icon-2.jpg'],
  )
  assert.deepEqual(gone(['mod-icon-1.png'], board, fresh), [])
})

test('a job that is still open keeps its pictures, wherever they lie and however they are written', () => {
  assert.deepEqual(
    gone([
      'mod-nuke-1.png',
      'shots/mod-nuke-1.png',
      'Mod-Nuke-1.PNG',
      'fix-1.png',
      'web-look/a.png',
      'mod-sound-1.png',
      'mod-icon-and-mod-nuke.png',
    ]),
    [],
  )
})

test('the week starts when the report was written, not when the picture was made', () => {
  const picture = { name: 'mod-icon/1.png', changed: old }
  const left = (...reports: { name: string; changed: number }[]) => tooOld([...reports, picture], board, now)
  assert.deepEqual(left({ name: 'mod-icon/report.md', changed: fresh }), [])
  // Older jobs have theirs beside the folder, and it counts as long as there is no newer one.
  assert.deepEqual(left({ name: 'mod-icon.md', changed: old }), ['mod-icon/1.png'])
  assert.deepEqual(left({ name: 'mod-icon.md', changed: old }, { name: 'mod-icon\\report.md', changed: fresh }), [])
})

test('a picture that only has the name of a job somewhere in it is not from that job', () => {
  const done = board.replace('- Fix | web | astra | fix\n', '')
  assert.deepEqual(gone(['customer-fix-final.png', 'fix-1.png', 'fix/after.png', 'fixture.png'], done), [
    'fix-1.png',
    'fix/after.png',
  ])
})

test('a picture of no known job stays, and so does everything when the board is cut off', () => {
  assert.deepEqual(gone(['holiday.png', 'mod-iconic.png']), [])
  for (const text of ['', '# Board\n## Needs you\n', board.replace('## Dates', '')])
    assert.deepEqual(gone(['mod-icon-1.png'], text), [])
})

const plain =
  '# Board\n\nMine to keep.\n\n## Needs you\n\n## Working\n\n- 404 page | web | astra | web-404\n  the old one had a joke\n- Nuke | mod | claude | mod-nuke\n\n## Dates\n\n## Done\n\n- Icon | mod | claude | mod-icon | 2026-12-10\n'
const on = { today: '2026-12-29' }

test('a row moves with its notes, and nothing else on the board changes', () => {
  const moved = withRow(plain, 'needs', 'web-404', {
    ...on,
    note: 'look at it on a phone',
    link: 'https://github.com/a/b/pull/4',
  })!
  assert.equal(
    moved,
    '# Board\n\nMine to keep.\n\n## Needs you\n\n- 404 page | web | astra | web-404 | https://github.com/a/b/pull/4\n  the old one had a joke\n  look at it on a phone\n\n## Working\n\n- Nuke | mod | claude | mod-nuke\n\n## Dates\n\n## Done\n\n- Icon | mod | claude | mod-icon | 2026-12-10\n',
  )
  assert.equal(
    withRow(plain.replaceAll('\n', '\r\n'), 'needs', 'web-404', on)!.replaceAll('\r\n', '\n'),
    withRow(plain, 'needs', 'web-404', on),
  )
})

test('a new wording takes the place of the old row, and a new job gets one of its own', () => {
  const said = withRow(plain, 'working', 'Funny 404 page | web | astra | web-404', on)!
  assert.deepEqual(
    [said.match(/web-404/g)!.length, said.includes('- Funny 404 page'), said.includes('had a joke')],
    [1, true, true],
  )
  assert.match(
    withRow(plain, 'working', 'Search | web | claude | web-search', on)!,
    /## Working\n\n- Search \| web \| claude \| web-search\n- 404 page/,
  )
  assert.match(withRow(plain, 'dates', 'Demo | web | 2027-01-08', on)!, /## Dates\n\n- Demo \| web \| 2027-01-08\n/)
  assert.equal(withRow(plain, 'needs', 'web-nothing', on), null)
  assert.match(withRow('# Board\n', 'needs', 'x | web | web-x', on)!, /## Needs you\n\n- x \| web \| web-x/)
})

test('done gets the day it was done, cancelled says so, and each project keeps its last ten', () => {
  const late = withRow(plain, 'dates', 'Nuke | mod | mod-nuke | 2026-12-20', on)!
  const again = withRow(withRow(late, 'cancelled', 'mod-nuke', on)!, 'working', 'mod-nuke', on)!
  assert.match(again, /## Working\n\n- Nuke \| mod \| mod-nuke\n/)
  assert.match(withRow(late, 'done', 'mod-nuke', on)!, /## Done\n\n- Nuke \| mod \| mod-nuke \| 2026-12-29\n/)
  const dropped = withRow(plain, 'cancelled', 'mod-nuke', on)!
  assert.match(dropped, /- Nuke \| mod \| claude \| mod-nuke \| 2026-12-29 \| cancelled\n/)
  assert.doesNotMatch(withRow(dropped, 'done', 'mod-nuke', on)!, /cancelled/)
  let long = plain
  for (let n = 1; n <= 12; n++) long = withRow(long, 'done', `Job ${n} | web | web-${n}`, on)!
  const { done } = readBoard(long, ALL).board
  assert.deepEqual(
    [done.filter(row => row.project === 'web').map(row => row.job), done.at(-1)!.job],
    [[12, 11, 10, 9, 8, 7, 6, 5, 4, 3].map(n => `web-${n}`), 'mod-icon'],
  )
})

test('moving a row around leaves no gaps behind', () => {
  let board = plain
  for (let i = 0; i < 5; i++)
    for (const place of ['needs', 'done', 'working'] as const) board = withRow(board, place, 'web-404', on)!
  assert.doesNotMatch(board, /\n\n\n/)
})
