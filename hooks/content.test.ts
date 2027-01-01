import { expect, test } from 'claude-code/testing'

import type { Overview, Row } from '../types'
import { ago, big, briefly, day, linkName, plain, planRows, sections as allSections } from './content'

const now = new Date('2026-12-28T12:00').getTime()
const row = { project: 'mod', builder: '', date: '', link: '', job: '', isCancelled: false }
const job = {
  kind: 'worker' as const,
  waitingFor: '',
  project: 'mod',
  started: now - 12 * 60_000,
  session: '',
  worktree: '',
  now: '',
  builder: '',
  isOpen: true,
  isFollowed: false,
}
const base: Overview = {
  scope: 'mod',
  repo: '',
  merged: 0,
  jobs: [],
  prs: [],
  board: { needs: [], working: [], dates: [], done: [] },
}
const sections = (...about: Parameters<typeof allSections>) =>
  allSections(...about).filter(part => part.items.length > 0)
const names = (data: Overview) =>
  sections(data, now).map(
    part =>
      `${part.name}: ${part.items.map(item => `${item.title} (${[item.sub, item.now, item.where, item.right].filter(Boolean).join(' | ')})`).join(', ')}`,
  )

test('words are plain', () => {
  expect(plain('fix(billing)!: pay credits')).toBe('Pay credits')
  expect(plain('Note: this stays')).toBe('Note: this stays')
  expect(ago(20_000)).toBe('just started')
  expect(ago(75 * 60_000)).toBe('1 h 15 min')
  expect(day('2026-12-29', now).words).toBe('Tomorrow')
  expect(day('2026-12-27', now).words).toBe('Sun 27 Dec, overdue')
})

test('what needs you, works and is idle is always there, also with nothing in it', () => {
  const said = (data: Overview) =>
    allSections(data, now).map(part => [part.name, part.count, part.items.length || part.empty])
  expect(said(base)).toEqual([
    ['Needs you', '', 'Nothing needs you'],
    ['Working', '', 'Nothing running'],
    ['Idle', '', 'No idle workers'],
  ])
  expect(
    said({
      ...base,
      board: { ...base.board, needs: [{ ...row, what: 'Merge it?' }], done: [{ ...row, what: 'Old' }] },
    }),
  ).toEqual([
    ['Needs you', '1', 1],
    ['Working', '', 'Nothing running'],
    ['Idle', '', 'No idle workers'],
    ['Done', '', 1],
  ])
})

test('a worker that waits for an answer moves to Needs you and is shown once', () => {
  const working = [{ ...row, what: 'Fix the crash', builder: 'astra', job: 'mod-crash' }]
  expect(
    names({ ...base, jobs: [{ ...job, name: 'mod-crash', state: 'working' }], board: { ...base.board, working } }),
  ).toEqual(['Working: Fix the crash (Astra · 12 min)'])
  expect(
    names({
      ...base,
      jobs: [{ ...job, name: 'mod-crash', state: 'blocked', waitingFor: 'permission prompt' }],
      board: { ...base.board, working },
    }),
  ).toEqual(['Needs you: Fix the crash (Astra · Asks for permission in its chat)'])
})

test('only jobs sent elsewhere name their project, including permission prompts and loose workers', () => {
  const away = { ...job, name: 'web-fix', project: 'web', away: true, session: 'abc', state: 'working' }
  const working = [{ ...row, what: 'Fix login', project: 'web', away: true, builder: 'claude', job: away.name }]
  const data = { ...base, jobs: [away], board: { ...base.board, working } }
  expect(names(data)).toEqual(['Working: Fix login (Claude · 12 min · web)'])
  expect(names({ ...base, jobs: [away] })).toEqual(['Working: web-fix (Claude · 12 min · web)'])
  const blocked = { ...data, jobs: [{ ...away, waitingFor: 'permission prompt', state: 'blocked' }] }
  expect(names(blocked)).toEqual(['Needs you: Fix login (Claude · Asks for permission in its chat · web)'])
  expect(sections(blocked, now)[0]!.items[0]!.chat).toBe('abc')
  expect(briefly(blocked, [], now)).toBe('Working: Fix login | web | web-fix blocked permission prompt')
  expect(briefly({ ...base, board: { ...base.board, needs: [] }, next: ['astra', 'claude'] }, [], now)).toBe(
    'Next to build: astra, claude',
  )
})

test('a question is answered to Tower, and is shown once when Tower has put it on the board', () => {
  const jobs = [{ ...job, name: 'mod-crash', state: 'blocked' }]
  expect(names({ ...base, jobs })).toEqual(['Needs you: mod-crash (Claude · Waits for your answer)'])
  expect(
    names({
      ...base,
      jobs,
      board: {
        ...base.board,
        needs: [{ ...row, what: 'Fix the crash: which fix?', builder: 'claude', job: 'mod-crash' }],
      },
    }),
  ).toEqual(['Needs you: Fix the crash: which fix? (Claude · Waits for your answer)'])
  expect(names({ ...base, jobs: [{ ...job, kind: 'chat', name: 'My chat', state: 'waiting' }] })).toEqual([
    'Needs you: My chat (Waits for your answer in its chat)',
  ])
})

test('a finished worker is never shown as still working', () => {
  const working = [{ ...row, what: 'Fix the crash', builder: 'claude', job: 'mod-crash' }]
  const crash = (more: object) =>
    names({ ...base, jobs: [{ ...job, name: 'mod-crash', state: 'done', ...more }], board: { ...base.board, working } })
  // Tower only checks it as long as a wait runs for it. After that the row waits for something else, like a release.
  expect(crash({ isFollowed: true })).toEqual(['Working: Fix the crash (Claude · Tower is checking it)'])
  expect(crash({})).toEqual(['Waiting: Fix the crash (Claude is done)'])
  expect(crash({ state: 'stopped', isOpen: false })).toEqual(['Waiting: Fix the crash (Claude has stopped)'])
})

test('what nobody works on is not under Working, and says how its PR is doing', () => {
  const link = 'https://github.com/me/mod/pull/4'
  const pr = { project: 'mod', title: 'x', url: link, state: 'running' as const, updated: '' }
  const working = [
    { ...row, what: 'Ask again on Monday' },
    { ...row, what: 'Put it live', link },
    { ...row, what: 'Fix the crash', builder: 'astra', job: 'mod-crash', link },
  ]
  const data = { ...base, prs: [pr], board: { ...base.board, working } }
  expect(names({ ...data, jobs: [{ ...job, name: 'mod-crash', state: 'done' }] })).toEqual([
    'Waiting: Ask again on Monday (), Put it live (Tests running), Fix the crash (Astra is done · tests running)',
  ])
  expect(allSections(data, now).map(({ name }) => name)).toEqual(['Needs you', 'Working', 'Waiting', 'Idle'])
})

test('a job that is over needs no answer any more, whatever its worker said last', () => {
  const blocked = { ...job, name: 'mod-crash', state: 'blocked', builder: 'claude' }
  const done = [{ ...row, what: 'Fix the crash', builder: 'claude', job: 'mod-crash', date: '2026-12-28' }]
  const over = 'Done: Fix the crash (Claude)'
  expect(names({ ...base, jobs: [blocked], board: { ...base.board, done } })).toEqual([
    'Idle: mod-crash (Claude · Ready for a job)',
    over,
  ])
  expect(names({ ...base, jobs: [{ ...blocked, isOpen: false }], board: { ...base.board, done } })).toEqual([over])
  // Done keeps only the last ones, so later on the board does not know it either.
  expect(names({ ...base, jobs: [{ ...blocked, isOpen: false }] })).toEqual([])
  expect(briefly({ ...base, jobs: [blocked], board: { ...base.board, done } }, [], now)).toBe('')
  // It works again, or its row is back.
  expect(names({ ...base, jobs: [{ ...blocked, state: 'working' }], board: { ...base.board, done } })[0]).toBe(
    'Working: mod-crash (Claude · 12 min)',
  )
  expect(names({ ...base, jobs: [{ ...blocked, isOpen: false }], board: { ...base.board, needs: done } })).toEqual([
    'Needs you: Fix the crash (Claude · Waits for your answer)',
  ])
})

test('the logo says who builds, and only turns while the job runs', () => {
  const icon = (builder: string, state: string) =>
    sections(
      {
        ...base,
        jobs: [{ ...job, name: 'mod-crash', state, isFollowed: true }],
        board: { ...base.board, working: [{ ...row, what: 'Fix the crash', builder, job: 'mod-crash' }] },
      },
      now,
    )[0]!.items[0]!.icon
  const shape = (source: string) => source.match(/ d="([^"]+)"/)![1]
  expect(shape(icon('claude', 'working')) === shape(icon('astra', 'working'))).toBe(false)
  expect(shape(icon('astra', 'done'))).toBe(shape(icon('astra', 'working')))
  expect(icon('astra', 'working')).toContain('fill="#fff"')
  expect([icon('astra', 'working').includes('animation'), icon('astra', 'done').includes('animation')]).toEqual([
    true,
    false,
  ])
})

test('a job has the right logo from the start, also before Tower has put it on the board', () => {
  const icon = (jobBuilder: string, rows: Row[]) =>
    sections(
      {
        ...base,
        jobs: [{ ...job, name: 'mod-crash', state: 'working', builder: jobBuilder }],
        board: { ...base.board, working: rows },
      },
      now,
    )[0]!.items[0]!.icon
  const onBoard = (builder: string) => [{ ...row, what: 'Fix the crash', builder, job: 'mod-crash' }]
  for (const builder of ['astra', 'claude']) expect(icon(builder, [])).toBe(icon(builder, onBoard(builder)))
  expect(names({ ...base, jobs: [{ ...job, name: 'mod-crash', state: 'working', builder: 'astra' }] })).toEqual([
    'Working: mod-crash (Astra · 12 min)',
  ])
})

test('a date moves to Needs you on its day and stays there until it is done', () => {
  const dates = [
    ['Demo', '2027-01-08'],
    ['Call the bank', '2026-12-29'],
    ['Check the refund', '2026-12-28'],
    ['Pay the bill', '2026-12-26'],
    ['Far away', '2027-03-01'],
  ].map(([what, date]) => ({ ...row, what: what!, date: date! }))
  const data = { ...base, board: { ...base.board, dates } }
  expect(names(data)).toEqual([
    'Needs you: Pay the bill (Sat 26 Dec, overdue), Check the refund (Today)',
    'Coming up: Call the bank (Tomorrow), Demo (Fri 8 Jan)',
  ])
  const [tomorrow, later] = sections(data, now)[1]!.items
  expect(tomorrow!.icon === later!.icon).toBe(false)
})

test('a PR on the board is not listed twice, and the project shows only when there are several', () => {
  const link = 'https://github.com/a/mod/pull/1'
  const pr = { project: 'mod', title: 'feat: bigger nuke', url: link, state: 'pass' as const, updated: '' }
  expect(
    names({ ...base, prs: [pr], board: { ...base.board, needs: [{ ...row, what: 'Bigger nuke', link }] } }),
  ).toEqual(['Needs you: Bigger nuke ()'])
  expect(names({ ...base, scope: '', prs: [pr] })).toEqual(['Open PRs: Bigger nuke (Tests pass · mod)'])
})

test('the count beside Working is what runs right now, not every row', () => {
  const working = ['mod-a', 'mod-b', 'mod-c'].map(job => ({ ...row, what: job, builder: 'claude', job }))
  const jobs = [
    { ...job, name: 'mod-a', state: 'working' },
    { ...job, name: 'mod-b', state: 'done' },
    { ...job, name: 'mod-c', state: 'blocked' },
    { ...job, kind: 'chat' as const, name: 'My chat', state: 'busy' },
  ]
  const counts = (data: Overview) => sections(data, now).map(part => `${part.name} ${part.count}`)
  expect(counts({ ...base, jobs, board: { ...base.board, working } })).toEqual([
    'Needs you 1',
    'Working 1 live',
    'Waiting ',
  ])
  expect(counts({ ...base, jobs: [], board: { ...base.board, working, done: [{ ...row, what: 'Old' }] } })).toEqual([
    'Waiting ',
    'Done ',
  ])
})

test('plans show what is left, when they fill up again, and turn red when low', () => {
  const claude = {
    name: 'Claude' as const,
    left: 50,
    resets: new Date('2027-01-01T14:00').toISOString(),
    others: [{ name: 'Fable', left: 12 }],
  }
  const codex = { name: 'Codex' as const, left: 20, resets: new Date('2026-12-28T15:05').toISOString(), others: [] }
  expect(
    planRows([claude, codex], now).map(({ icon, others, ...rest }) => ({
      ...rest,
      others: others.map(({ icon, ...one }) => one),
    })),
  ).toEqual([
    {
      name: 'Claude',
      left: 50,
      isLow: false,
      resets: 'Resets Fri 14:00',
      others: [{ name: 'Fable/Mythos', left: 12, isLow: true }],
    },
    { name: 'Codex', left: 20, isLow: true, resets: 'Resets today 15:05', others: [] },
  ])
  // A week or more ahead the day's name alone would mislead.
  expect(planRows([{ ...codex, resets: new Date('2027-01-04T10:00').toISOString() }], now)[0]!.resets).toBe(
    'Resets Mon 4 Jan 10:00',
  )
})

test('a number from before the plan filled up again is not shown', () => {
  expect(planRows([{ name: 'Codex', left: 4, resets: new Date(now - 1).toISOString(), others: [] }], now)).toEqual([])
})

test('a PR link shows its number', () => {
  expect(
    [
      'https://github.com/a/mod/pull/410',
      'https://github.com/a/mod/pull/7/files',
      'https://github.com/a/mod/issues/12',
      'https://example.com/x',
    ].map(linkName),
  ).toEqual(['#410', '#7', 'Open', 'Open'])
})

test('big numbers are short', () => {
  expect([999, 1000, 94_250, 999_600, 1_610_288, 12_400_000, 540_983_003].map(big)).toEqual([
    '999',
    '1k',
    '94k',
    '1M',
    '1.6M',
    '12M',
    '541M',
  ])
})

test('a job says which model works on it and what it has used, and opens its chat', () => {
  const working = [
    { ...row, what: 'Fix the crash', builder: 'claude', job: 'mod-a' },
    { ...row, what: 'New icon', builder: 'astra', job: 'mod-b', link: 'https://github.com/a/mod/pull/2' },
  ]
  const jobs = [
    { ...job, name: 'mod-a', state: 'working', session: 'aaa' },
    { ...job, name: 'mod-b', state: 'working', session: 'bbb' },
  ]
  const [part] = sections({ ...base, jobs, board: { ...base.board, working } }, now, {
    aaa: { model: 'Mythos', tokens: 1_610_288 },
    bbb: { model: '', tokens: 5000 },
  })
  expect(part!.items.map(item => item.sub)).toEqual(['Mythos · 12 min · 1.6M tokens', 'Astra · 12 min · 5k tokens'])
  expect(part!.items.map(item => [item.link, item.chat])).toEqual([
    ['', 'aaa'],
    ['https://github.com/a/mod/pull/2', 'bbb'],
  ])
})

test('what needs you says which model it comes from', () => {
  const sessions = {
    aaa: { model: 'Mythos', tokens: 5 },
    bbb: { model: 'Opus', tokens: 5 },
    ccc: { model: 'Sonnet', tokens: 5 },
    ddd: { model: '', tokens: 5 },
  }
  const jobs = [
    { ...job, name: 'mod-a', state: 'blocked', session: 'aaa' },
    { ...job, name: 'mod-b', state: 'blocked', session: 'ddd', builder: 'astra' },
    { ...job, name: 'mod-c', state: 'done', session: 'ccc' },
    { ...job, kind: 'chat' as const, name: 'My chat', state: 'waiting', session: 'bbb' },
  ]
  const needs = [
    { ...row, what: 'Merge it?', builder: 'claude', job: 'mod-a' },
    { ...row, what: 'Look at it', builder: 'claude', job: 'mod-c' },
    { ...row, what: 'Pay the bill' },
  ]
  expect(
    sections({ ...base, jobs, board: { ...base.board, needs } }, now, sessions)[0]!.items.map(
      item => `${item.title}: ${item.sub}`,
    ),
  ).toEqual([
    'mod-b: Astra · Waits for your answer',
    'My chat: Opus · Waits for your answer in its chat',
    'Merge it?: Mythos · Waits for your answer',
    'Look at it: Sonnet is done',
    'Pay the bill: ',
  ])
})

test('a worker that waits for permission can be opened from Needs you, your own chat is open already', () => {
  const [part] = sections(
    { ...base, jobs: [{ ...job, name: 'mod-a', state: 'blocked', waitingFor: 'permission prompt', session: 'aaa' }] },
    now,
  )
  expect(part!.items[0]!.chat).toBe('aaa')
  expect(
    sections({ ...base, jobs: [{ ...job, kind: 'chat', name: 'My chat', state: 'waiting', session: 'ccc' }] }, now)[0]!
      .items[0]!.chat,
  ).toBe('')
})

test('Done shows the three newest from the last week, so it never piles up', () => {
  const done = [
    ['Old', '2026-12-20'],
    ['A week ago', '2026-12-21'],
    ['Yesterday', '2026-12-27'],
    ['Today, newest', '2026-12-28'],
    ['Today, first', '2026-12-28'],
    ['No date', ''],
  ].map(([what, date]) => ({ ...row, what: what!, date: date! }))
  const titles = (rows: typeof done) =>
    sections({ ...base, board: { ...base.board, done: rows } }, now).flatMap(part => part.items.map(item => item.title))
  expect(titles(done)).toEqual(['Today, newest', 'Today, first', 'Yesterday'])
  expect(titles(done.slice(0, 2))).toEqual(['A week ago'])
  expect(titles(done.slice(0, 1))).toEqual([])
})

test('a cancelled job is never shown as done', () => {
  const done = [
    { ...row, what: '404 page', date: '2026-12-28', isCancelled: true },
    { ...row, what: 'Dark mode', date: '2026-12-27' },
    { ...row, what: 'Old idea', date: '2026-12-20', isCancelled: true },
  ]
  expect(names({ ...base, board: { ...base.board, done } })).toEqual(['Done: Dark mode ()', 'Cancelled: 404 page ()'])
  expect(sections({ ...base, board: { ...base.board, done } }, now).map(part => part.items[0]!.alt)).toEqual([
    'Done',
    'Cancelled',
  ])
})

test('a job says which worktree it is in, after its project when there are several', () => {
  const data = {
    ...base,
    jobs: [{ ...job, name: 'mod-crash', state: 'working', worktree: 'fix-crash' }],
    board: { ...base.board, working: [{ ...row, what: 'Fix the crash', builder: 'claude', job: 'mod-crash' }] },
  }
  expect(names(data)).toEqual(['Working: Fix the crash (Claude · 12 min | fix-crash)'])
  expect(names({ ...data, scope: '' })).toEqual(['Working: Fix the crash (Claude · 12 min | mod / fix-crash)'])
  const needs = [{ ...row, what: 'Look at the fix', builder: 'claude', job: 'mod-crash' }]
  expect(names({ ...data, jobs: [{ ...data.jobs[0]!, state: 'done' }], board: { ...base.board, needs } })).toEqual([
    'Needs you: Look at the fix (Claude is done | fix-crash)',
  ])
})

test('a running job says what it is doing, also when you can look at it already', () => {
  const running = { ...job, name: 'mod-crash', state: 'working', now: 'Wait for the PR checks', worktree: 'fix-crash' }
  const crash = { ...row, what: 'Fix the crash', builder: 'claude', job: 'mod-crash' }
  expect(names({ ...base, jobs: [running], board: { ...base.board, working: [crash] } })).toEqual([
    'Working: Fix the crash (Claude · 12 min | Wait for the PR checks | fix-crash)',
  ])
  expect(names({ ...base, jobs: [{ ...running, name: 'new-job' }] })).toEqual([
    'Working: new-job (Claude · 12 min | Wait for the PR checks | fix-crash)',
  ])
  expect(names({ ...base, jobs: [running], board: { ...base.board, needs: [crash] } })).toEqual([
    'Needs you: Fix the crash (Claude is still working | Wait for the PR checks | fix-crash)',
  ])
  expect(
    names({
      ...base,
      jobs: [{ ...running, state: 'done', isFollowed: true }],
      board: { ...base.board, working: [crash] },
    }),
  ).toEqual(['Working: Fix the crash (Claude · Tower is checking it | fix-crash)'])
})

test('a worker that is open without a job is idle, not done and not gone', () => {
  const idle = { ...job, name: 'mod-spare', state: 'done', builder: 'astra' }
  const crash = { ...row, what: 'Fix the crash', builder: 'astra', job: 'mod-spare' }
  expect(names({ ...base, jobs: [idle] })).toEqual(['Idle: mod-spare (Astra · Ready for a job)'])
  expect(names({ ...base, scope: '', jobs: [{ ...idle, worktree: 'spare' }] })).toEqual([
    'Idle: mod-spare (Astra · Ready for a job | mod / spare)',
  ])
  expect(sections({ ...base, jobs: [{ ...idle, session: 'abc' }] }, now)[0]!.items[0]!.chat).toBe('abc')
  // Its last job is still on the board, it waits for an answer, or it was closed.
  expect(names({ ...base, jobs: [idle], board: { ...base.board, working: [crash] } })).toEqual([
    'Waiting: Fix the crash (Astra is done)',
  ])
  expect(names({ ...base, jobs: [idle], board: { ...base.board, needs: [crash] } })).toEqual([
    'Needs you: Fix the crash (Astra is done)',
  ])
  expect(names({ ...base, jobs: [{ ...idle, state: 'blocked' }] })).toEqual([
    'Needs you: mod-spare (Astra · Waits for your answer)',
  ])
  expect(names({ ...base, jobs: [{ ...idle, isOpen: false }] })).toEqual([])
})

test('what goes along with a message is short, and says what the panel knows', () => {
  const job = (name: string, state: string, more = {}) => ({
    kind: 'worker' as const,
    name,
    state,
    waitingFor: '',
    project: 'web',
    started: 0,
    session: name,
    isOpen: true,
    isFollowed: false,
    worktree: '',
    now: 'Runs the tests',
    builder: 'astra',
    ...more,
  })
  const row = (what: string, job: string, link = '') => ({
    what,
    project: 'web',
    builder: 'astra',
    date: '',
    link,
    job,
    isCancelled: false,
  })
  const link = 'https://github.com/me/web/pull/4'
  const text = briefly(
    {
      scope: '',
      repo: '',
      merged: 0,
      prs: [
        { project: 'web', title: 'x', url: link, state: 'pass', updated: '' },
        { project: 'web', title: 'other', url: `${link}2`, state: 'fail', updated: '' },
      ],
      jobs: [
        job('web-404', 'working'),
        job('web-page', 'done', { isOpen: false }),
        job('web-idle', 'done'),
        job('web-old', 'done', { isOpen: false }),
        { ...job('My chat', 'busy'), kind: 'chat' },
        { ...job('Other chat', 'waiting'), kind: 'chat' },
      ],
      board: {
        needs: [row('New page', 'web-page', link)],
        working: [row('404 page', 'web-404'), row('Lost one', 'web-lost')],
        dates: [],
        done: [row('Finished', 'web-old')],
      },
    },
    [
      { name: 'Claude', left: 64, resets: '2027-01-01T12:00', others: [] },
      { name: 'Codex', left: 91, resets: '2026-12-28T20:00', others: [] },
      { name: 'Codex', left: 3, resets: '2026-12-28T11:00', others: [] },
    ],
    now,
  )
  expect(text.split('\n')).toEqual([
    `Needs you: New page | web | web-page done closed | ${link} tests pass`,
    'Working: 404 page | web | web-404 working | now: Runs the tests',
    'Working: Lost one | web | web-lost',
    'Not on the board: web | web-idle done',
    "Waits for the user in the user's own chat: web | Other chat",
    'Claude 64% left, 16% for each day until it resets',
    'Codex 91% left, 91% for each day until it resets',
  ])
})
