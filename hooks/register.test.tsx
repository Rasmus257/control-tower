import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import type { Overview, Settings } from '../types'

declare const setTimeout: (run: (value?: unknown) => void, ms: number) => void
// Opening the panel looks things up in the background.
const settle = () => new Promise(done => setTimeout(done, 50))

const overview: Overview = {
  scope: 'mod',
  repo: 'me/mod',
  merged: 2,
  jobs: [],
  prs: [],
  board: {
    needs: [
      {
        what: 'Try the nuke',
        project: 'mod',
        builder: 'claude',
        date: '',
        link: 'https://github.com/me/mod/pull/410',
        job: 'mod-nuke',
        isCancelled: false,
      },
    ],
    working: [],
    dates: [],
    done: [],
  },
}

/** Claude Code around the panel, with an answer for every command it runs. */
const around = (
  on: On,
  answer: (command: string, about: string, argv: readonly string[]) => string | Error | Promise<string>,
  store: Record<string, unknown> = {},
  hasBun = true,
) => {
  const seen = {
    programs: [] as string[][],
    opened: [] as string[],
    commands: [] as string[],
    ran: [] as string[][],
    kept: [] as string[][],
  }
  on('command.register', (_, e) => {
    seen.commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('ui.open', (_, e) => {
    seen.opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  // An answer means that the time is over, so this one never comes. Otherwise the panel looks again all the time.
  on('clock.every', () => new Promise<never>(() => {}))
  on('store.get', (_, e) => ({ value: store[e.key] }))
  on('store.set', (_, e) => {
    store[e.key] = e.value
    if (e.key === 'plans') seen.kept.push((e.value as { name: string }[]).map(plan => plan.name))
    return { value: undefined }
  })
  on('session.cwd', () => ({ value: '/code/mod' }))
  on('process.run', async (_, e) => {
    const start = e.argv.findIndex(part => part.endsWith('/tower.mjs'))
    const args = e.argv.slice(start + 1)
    seen.programs.push(e.argv.slice(0, start))
    if (!hasBun && e.argv[0] === 'bun') return { deny: "failed to start: ENOENT: Command 'bun' not found" }
    seen.ran.push(args)
    const said = await answer(args[0]!, args[1] ?? '', args.slice(1))
    if (said instanceof Error) throw said
    return {
      value: {
        exitCode: said ? 0 : 1,
        stdout: said,
        stderr: said ? '' : 'tower: Claude Code not found\nmore',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })
  return seen
}
const start = { cwd: '/code/mod', surface: 'vscode', isInteractive: true } as const
const typed = (command: string) =>
  ({ command, args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } }) as const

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
  const seen = around(on, command => (command === 'status' ? JSON.stringify(overview) : ''))
  on('command.run', () => ({}))
  await $.session.start(start)
  await $.command.run(typed('control-tower:tower'))
  await settle()
  expect(seen.opened).toEqual(['tower'])
  expect(seen.ran.find(argv => argv[0] === 'status')).toEqual(['status', '/code/mod', '--json'])
  // Without the two flags, Bun would take settings and keys from the folder it stands in.
  expect(seen.programs[0]!.map(part => part.replace(/=.*\//, '='))).toEqual([
    'bun',
    '--env-file=',
    '--config=bunfig.toml',
  ])
})

test('without Bun the panel uses Node, and does not look for Bun again', async ($, on) => {
  const seen = around(on, command => (command === 'status' ? JSON.stringify(overview) : ''), {}, false)
  on('command.run', () => ({}))
  await $.session.start(start)
  await $.command.run(typed('control-tower:tower'))
  await settle()
  const tries = seen.programs.filter(program => program[0] === 'bun').length
  expect(seen.ran.some(argv => argv[0] === 'status')).toBe(true)
  await $.command.run(typed('control-tower:tower'))
  await settle()
  expect(seen.programs.at(-1)).toEqual(['node'])
  expect(seen.programs.filter(program => program[0] === 'bun').length).toBe(tries)
})

const PANE = {
  plugin: 'control-tower',
  component: 'Pane',
  requestId: 'tower',
  surface: 'vscode',
  props: {
    title: 'Tower',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

test('Chat on a job sent elsewhere opens that worker from Needs you', async ($, on) => {
  const job = {
    kind: 'worker',
    name: 'web-fix',
    project: 'web',
    away: true,
    session: 'abc',
    builder: 'claude',
    state: 'blocked',
    waitingFor: 'permission prompt',
    isOpen: true,
    worktree: 'web-fix',
    now: '',
    started: Date.now(),
  }
  const working = [
    { ...overview.board.needs[0], what: 'Fix login', project: 'web', job: job.name, away: true, link: '' },
  ]
  const data = { ...overview, jobs: [job], board: { ...overview.board, needs: [], working } }
  const seen = around(on, command => (command === 'status' ? JSON.stringify(data) : command === 'open' ? 'opened' : ''))
  await $.session.start(start)
  await $.command.run(typed('tower-panel'))
  await settle()
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ type: 'Text', text: /^web \/ web-fix$/ }))?.text).toBe('web / web-fix')
  await ui.press({ key: 'chat abc' })
  await settle()
  expect(seen.ran.filter(argv => argv[0] === 'open').map(argv => argv[1])).toEqual(['abc'])
  await ui.unmount()
})

/** A worker that stands still, and a user who picks one of the answers, or none. */
const asking = ($on: On, pick: string | null, isLate = false) => {
  const asks = { about: 'Draw the page', text: 'npm run sketch', answer: '/cache/asks/1.answer' }
  const needs = [{ ...overview.board.needs[0], job: 'mod-nuke' }]
  const job = {
    ...{ kind: 'worker', name: 'mod-nuke', project: 'mod', session: 'abc', builder: 'claude', state: 'blocked' },
    ...{ waitingFor: 'permission prompt', asks: asks.about, isOpen: true, worktree: '', now: '', started: Date.now() },
  }
  const data = { ...overview, jobs: [job], board: { ...overview.board, needs } }
  const seen = around($on, command =>
    command === 'status'
      ? JSON.stringify(data)
      : command === 'ask'
        ? JSON.stringify(isLate && asked.length ? null : asks)
        : '',
  )
  const wrote: [string, unknown][] = []
  const asked: string[] = []
  $on('fs.write', (_, e) => {
    wrote.push([e.path.replace(/^\w:/, '').replaceAll('\\', '/'), e.text])
    return { value: undefined }
  })
  $on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const { question } = e.questions[0]!
    asked.push(question)
    if (pick === null) return { deny: 'The user closed it' }
    // Nothing picked, as when Claude Code closes it because nobody is there.
    return { result: { questions: e.questions, answers: pick ? { [question]: pick } : {} } } as never
  })
  return { seen, wrote, asked }
}
const askInChat = { tool: 'Bash', command: '"/plugins/control-tower/tower" ask mod-nuke' } as const

for (const [pick, kept, said] of [
  ['Allow once', 'allow', /The user allowed it/],
  ['No', 'deny', /The user said no/],
  ['yes but only the first part', null, /still waits.+wrote: yes but only the first part/],
  [null, null, /has not answered/],
  ['', null, /has not answered/],
] as const)
  test(`only the user's own pick is passed on to a worker: ${JSON.stringify(pick)}`, async ($, on) => {
    const { wrote, asked } = asking(on, pick)
    const ran = await $.tool.call(askInChat)
    expect((ran.result as { stdout: string })?.stdout ?? JSON.stringify(ran)).toMatch(said)
    expect(asked.length).toBe(1)
    expect(asked[0]).toMatch(/mod-nuke[^]+Draw the page[^]+npm run sketch/)
    expect(wrote).toEqual(kept ? [['/cache/asks/1.answer', kept]] : [])
    expect((ran.result as { stdout: string }).stdout).toMatch(said)
    await settle()
  })

test('no form of that command shows Tower where the answer goes', async ($, on) => {
  const { asked } = asking(on, null)
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: 'started', stderr: '', interrupted: false } }))
  const forms = ['mod-nuke --json', 'mod-nuke --json | cat', '"mod-nuke" --json', "'mod-nuke'; ls", ' mod-nuke']
  for (const form of forms) {
    const ran = await $.tool.call({ ...askInChat, command: `cd /x && "/plugins/control-tower/tower" ask ${form}` })
    expect((ran.result as { stdout: string }).stdout).toMatch(/has not answered/)
  }
  expect(asked.length).toBe(forms.length)
  // A brief with those words in it is still a brief.
  const brief = { ...askInChat, command: '"/x/tower" start /y fix claude <<E\nUse /tower ask me first\nE' } as const
  expect(((await $.tool.call(brief)).result as { stdout: string }).stdout).toBe('started')
  await settle()
  expect(asked.every(question => question.startsWith('May mod-nuke do this?'))).toBe(true)
})

test('a yes that comes after the worker went on is not passed on, and Tower hears that', async ($, on) => {
  const { wrote } = asking(on, 'Allow once', true)
  const ran = await $.tool.call(askInChat)
  expect((ran.result as { stdout: string }).stdout).toMatch(/too late/)
  expect(wrote).toEqual([])
})

for (const surface of ['vscode', 'terminal'] as const)
  test(`Answer on a row asks the user, in ${surface}`, async ($, on) => {
    const { wrote } = asking(on, 'No')
    on('ui.toast', () => ({ value: undefined }) as never)
    await $.session.start(start)
    await $.command.run(typed('tower-panel'))
    await settle()
    const ui = await $.ui.mount({ ...PANE, surface } as typeof PANE)
    expect((await ui.findAll({ type: 'Text', text: /^Draw the page$/ })).length).toBe(1)
    expect((await ui.findAll({ type: 'Button', key: 'chat abc' })).length).toBe(0)
    await ui.press({ key: 'ask mod-nuke' })
    await settle()
    expect(wrote).toEqual([['/cache/asks/1.answer', 'deny']])
    // It is answered, so nothing says that it still waits.
    expect((await ui.findAll({ type: 'Button', key: 'ask mod-nuke' })).length).toBe(0)
    expect((await ui.findAll({ type: 'Text', text: /permission|Needs your OK/ })).length).toBe(0)
    await ui.unmount()
  })

test('what is left of one plan is shown before the other one has answered', async ($, on) => {
  const plan = (name: string, left: number) => JSON.stringify([{ name, left, resets: '', others: [] }])
  const seen = around(on, async (command, about) => {
    if (command !== 'plans') return command === 'status' ? JSON.stringify(overview) : ''
    if (about === 'codex') return plan('Codex', 98)
    await new Promise(done => setTimeout(done, 200))
    return plan('Claude', 41)
  })
  await $.session.start(start)
  await $.command.run(typed('tower-panel'))
  await new Promise(done => setTimeout(done, 400))
  expect(seen.kept).toEqual([['Codex'], ['Claude', 'Codex']])
  const ui = await $.ui.mount(PANE)
  expect((await ui.findAll({ type: 'Text', text: /left$/ })).map(text => text.text)).toEqual(['41% left', '98% left'])
  await ui.unmount()
})

test('the rest of a long list opens and closes again', async ($, on) => {
  const prs = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((title, i) => ({
    project: 'mod',
    title,
    url: `https://github.com/me/mod/pull/${i}`,
    state: 'pass' as const,
    updated: '',
  }))
  around(on, command => (command === 'status' ? JSON.stringify({ ...overview, prs }) : ''))
  await $.session.start(start)
  await $.command.run(typed('tower-panel'))
  await settle()
  const ui = await $.ui.mount(PANE)
  const sixth = () => ui.find({ type: 'Text', text: /^Six$/ })
  const button = async () => (await ui.find({ type: 'Button', key: 'more Open PRs' }))?.text
  expect([await sixth(), await button()]).toEqual([undefined, 'and 2 more'])
  await ui.press({ key: 'more Open PRs' })
  expect([(await sixth())?.text, await button()]).toEqual(['Six', 'Show less'])
  await ui.press({ key: 'more Open PRs' })
  expect(await sixth()).toBe(undefined)
  await ui.unmount()
})

test('a picture that VS Code cannot draw leaves a sign or nothing, never words in the row', async ($, on) => {
  const plan = { name: 'Claude', left: 36, resets: '', others: [{ name: 'Fable', left: 12 }] }
  around(on, command =>
    command === 'status' ? JSON.stringify(overview) : command === 'plans' ? JSON.stringify([plan]) : '',
  )
  await $.session.start(start)
  await $.command.run(typed('tower-panel'))
  await settle()
  const ui = await $.ui.mount(PANE)
  const alts = (await ui.findAll({ type: 'Svg' })).map(({ props }) => props.alt as string)
  expect(alts.length > 2).toBe(true)
  // Without any text VS Code writes "Picture not shown in this editor" there.
  expect(alts.filter(alt => alt.length !== 1)).toEqual([])
  await ui.unmount()
})

test('in a terminal it is rows of text, with the same buttons', async ($, on) => {
  const prs = ['One', 'Two', 'Three', 'Four'].map((title, i) => ({
    project: 'mod',
    title,
    url: `https://github.com/me/mod/pull/${i}`,
    state: 'fail' as const,
    updated: '',
  }))
  const job = {
    kind: 'worker' as const,
    name: 'mod-fix',
    state: 'working',
    waitingFor: '',
    project: 'mod',
    started: Date.now(),
    session: 'aaa',
    isOpen: true,
    worktree: 'mod-fix',
    now: 'Reading the code',
    builder: 'astra',
  }
  const seen = around(on, (command, about) =>
    command === 'status'
      ? JSON.stringify({ ...overview, prs, jobs: [job] })
      : command === 'plans' && about === 'claude'
        ? JSON.stringify([{ name: 'Claude', left: 36, resets: '', others: [] }])
        : command === 'tokens'
          ? JSON.stringify({ today: 0, sessions: { aaa: { model: 'Luna', tokens: 5000 } } })
          : 'opened',
  )
  await $.session.start(start)
  await $.command.run(typed('tower-panel'))
  await settle()
  const pane = (bodyColumns: number, placement: 'inline' | 'dock') =>
    ({ ...PANE, surface: 'terminal', props: { ...PANE.props, bodyColumns, placement } }) as const
  const ui = await $.ui.mount(pane(120, 'inline'))
  const texts = async () => (await ui.findAll({ type: 'Text' })).map(text => text.text)
  expect(await texts()).toContain('Claude ' + '━'.repeat(7) + '─'.repeat(13) + ' 36% left')
  expect(await texts()).toContain('mod-fix  Luna · just started · mod-fix')
  expect((await ui.find({ type: 'Button', key: 'more Open PRs' }))?.text).toBe('and 1 more')
  // Above the prompt there is no room for what is empty.
  expect((await texts()).join('\n').includes('No idle workers')).toBe(false)
  await ui.press({ key: 'chat aaa' })
  await settle()
  expect(seen.ran.filter(argv => argv[0] === 'open').map(argv => argv[1])).toEqual(['aaa'])
  // Beside the chat there is less width and more height, so each gets a second line.
  await ui.redraw(pane(50, 'dock').props)
  expect(await texts()).toContain('mod-fix')
  expect(await texts()).toContain('Luna · just started · mod-fix')
  expect(await ui.find({ type: 'Button', key: 'more Open PRs' })).toBe(undefined)
  expect(await texts()).toContain('Idle  No idle workers')
  await ui.unmount()
})

const settings: Settings = {
  home: '/me/control-tower',
  rights: {
    value: 'tower',
    options: [
      { value: 'tower', label: "Tower's rights" },
      { value: 'codex', label: 'My own Codex setup' },
    ],
    warning: 'Your Codex has full access.',
  },
  rules: '- Merge small fixes yourself.',
  claude: [
    {
      size: 'easy',
      model: 'sonnet',
      effort: 'medium',
      options: ['haiku', 'sonnet'].map(value => ({ value, label: value })),
    },
    { size: 'audit', model: 'opus', effort: 'xhigh', options: [{ value: 'opus', label: 'Opus 5.6' }] },
    { size: 'security', model: 'opus', effort: 'xhigh', options: [{ value: 'opus', label: 'Opus 5.6' }] },
  ],
  astra: [
    {
      size: 'easy',
      model: 'gpt-6-luna',
      effort: 'medium',
      options: [{ value: 'gpt-6-luna', label: 'GPT-6-Luna' }],
    },
    { size: 'security', model: 'gpt-6-luna', effort: 'xhigh', options: [{ value: 'gpt-6-luna', label: 'GPT-6-Luna' }] },
  ],
}
const terminal = {
  ...PANE,
  surface: 'terminal',
  props: { ...PANE.props, bodyColumns: 50, placement: 'dock' },
} as const
const quiet = { ...overview, board: { ...overview.board, needs: [] } }

for (const pane of [PANE, terminal]) {
  test(`${pane.surface}: the settings say whether empty parts are shown, and that is kept`, async ($, on) => {
    const store: Record<string, unknown> = {}
    const said: Record<string, unknown> = { status: quiet, settings }
    const seen = around(on, command => (said[command] ? JSON.stringify(said[command]) : ''), store)
    await $.session.start(start)
    await $.command.run(typed('tower-panel'))
    await settle()
    const ui = await $.ui.mount(pane)
    const says = async (text: RegExp) => (await ui.find({ type: 'Text', text })) !== undefined
    expect([await says(/No idle workers/), await says(/Nothing going on/)]).toEqual([true, false])
    await ui.press({ key: 'settings' })
    await settle()
    expect([await says(/No idle workers/), await says(/control-tower/)]).toEqual([false, true])
    expect(await says(/Your Codex has full access/)).toBe(true)
    expect((await ui.find({ type: 'Select', key: 'rights' }))?.props.value).toBe('tower')
    await ui.select({ key: 'rights', value: 'codex' })
    await settle()
    expect(seen.ran.some(argv => argv.join(' ') === 'settings rights codex')).toBe(true)
    // Security has a part of its own, with who looks for holes, who fixes them and who reviews that.
    const names = (await ui.findAll({ type: 'Text' })).map(({ text }) => text)
    expect(names.filter(text => /^(Easy|Audit|Security|Claude .*|Astra .*)$/.test(text))).toEqual([
      'Claude models',
      'Easy',
      'Astra models',
      'Easy',
      'Security',
      'Claude looks for holes',
      'Claude builds',
      'Astra reviews',
    ])
    // Only a terminal has no pictures, and says it in words.
    expect(await ui.findAll({ type: 'Svg' })).toHaveLength(pane.surface === 'terminal' ? 0 : 2)
    if (pane.surface === 'terminal') expect(await says(/Easy: a text/)).toBe(true)
    else
      for (const isShown of [true, false]) {
        await ui.press({ key: 'about Claude models' })
        expect([await says(/Easy: a text/), await says(/Your board/)]).toEqual([isShown, false])
      }
    await ui.press({ key: 'empty' })
    await ui.press({ key: 'back' })
    expect([await says(/No idle workers/), await says(/Nothing going on/)]).toEqual([false, true])
    expect(store.showsEmpty).toBe(false)
    // As another chat would change it.
    store.showsEmpty = true
    await $.command.run(typed('tower-panel'))
    await settle()
    expect(await says(/No idle workers/)).toBe(true)
    await ui.unmount()
  })

  test(`${pane.surface}: another model is saved one after the other, and a refusal puts the old one back`, async ($, on) => {
    let running = 0
    let model = 'sonnet'
    const said = () => JSON.stringify({ ...settings, claude: [{ ...settings.claude[0], model }] })
    const saved: string[] = []
    const toasts: string[] = []
    on('ui.toast', (_, e) => {
      toasts.push(e.text)
      return { value: undefined }
    })
    around(on, async (command, _, argv) => {
      if (command === 'status') return JSON.stringify(quiet)
      if (command !== 'settings') return ''
      if (argv.length === 0) return said()
      expect(++running).toBe(1)
      await new Promise(done => setTimeout(done, 20))
      running--
      saved.push(argv.join(' '))
      if (argv[2] === 'sonnet') return ''
      model = argv[2]!
      return said()
    })
    await $.session.start(start)
    await $.command.run(typed('tower-panel'))
    await settle()
    const ui = await $.ui.mount(pane)
    const picked = async () => (await ui.find({ type: 'Select', key: 'claude easy' }))?.props.value
    await ui.press({ key: 'settings' })
    await settle()
    expect(await picked()).toBe('sonnet')
    void ui.select({ key: 'claude easy', value: 'haiku' })
    void ui.select({ key: 'claude easy', value: 'sonnet' })
    await new Promise(done => setTimeout(done, 150))
    expect(saved).toEqual(['easy claude haiku', 'easy claude sonnet'])
    expect(await picked()).toBe('haiku')
    expect(toasts).toEqual(['Could not save that: Claude Code not found'])
    await ui.unmount()
  })
}

for (const pane of [PANE, terminal]) {
  test(`${pane.surface}: the settings show both plans and how the jobs are shared`, async ($, on) => {
    const resets = new Date(Date.now() + 6 * 864e5).toISOString()
    const claude = { name: 'Claude', left: 90, resets, others: [], label: 'Max 20x', size: 200 }
    let codex: object = { name: 'Codex', left: 90, resets, others: [], label: 'Pro, $100', size: 100 }
    around(on, (command, about) =>
      command === 'plans'
        ? JSON.stringify([about === 'claude' ? claude : codex])
        : JSON.stringify(command === 'settings' ? settings : quiet),
    )
    await $.session.start(start)
    await $.command.run(typed('tower-panel'))
    await settle()
    const ui = await $.ui.mount(pane)
    await ui.press({ key: 'settings' })
    await settle()
    const texts = (await ui.findAll({ type: 'Text' })).map(({ text }) => text)
    for (const text of ['Max 20x', 'Pro, $100', 'About 7 of 10 new jobs go to Claude']) expect(texts).toContain(text)
    await ui.unmount()
  })
}

test('the settings say why they cannot be read, and leave out Astra without Codex', async ($, on) => {
  let said = ''
  around(on, command => (command === 'status' ? JSON.stringify(quiet) : command === 'settings' ? said : ''))
  await $.session.start(start)
  await $.command.run(typed('tower-panel'))
  await settle()
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'settings' })
  await settle()
  expect((await ui.find({ type: 'Text', text: /not found/ }))?.text).toBe('Claude Code not found')
  await ui.press({ key: 'back' })
  said = JSON.stringify({ ...settings, rules: '', astra: [] })
  await ui.press({ key: 'settings' })
  await settle()
  const texts = (await ui.findAll({ type: 'Text' })).map(text => text.text)
  expect(texts.filter(text => /models$|builds$|reviews$|None yet/.test(text))).toEqual([
    'Claude models',
    'Claude builds',
    'None yet. Tell Tower how you want things, for example: merge small fixes yourself when the tests pass.',
  ])
  await ui.unmount()
})

const NOTICE =
  '<task-notification>\n<task-id>b1</task-id>\n<output-file>/tmp/b1.output</output-file>\n<status>completed</status>\n</task-notification>'
const says = (text: string, kind: 'composer' | 'task-notification' = 'composer') =>
  ({ text, wait: false, origin: { kind } }) as const

test('a message to Tower brings how things stand along, and only when that changed', async ($, on) => {
  let now = overview
  around(on, command => (command === 'status' ? JSON.stringify(now) : ''))
  on('command.run', () => ({}))
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }))
  const context = async (text: string) => (await $.prompt.submit(says(text))).context
  await $.session.start(start)
  expect(await context('hi')).toBe(undefined)
  await $.command.run(typed('tower-panel'))
  await settle()
  expect(await context('hi')).toBe(undefined)
  await $.command.run(typed('control-tower:tower'))
  await settle()
  expect(await context('status')).toEqual([
    "From Tower's panel and not from the user, how things stand now:\nNeeds you: Try the nuke | mod | mod-nuke | https://github.com/me/mod/pull/410",
  ])
  expect(await context('and now?')).toBe(undefined)
  now = { ...overview, board: { ...overview.board, needs: [], working: overview.board.needs } }
  await $.command.run(typed('control-tower:tower'))
  await settle()
  expect((await context('and now?'))?.[0]).toContain('Working: Try the nuke')
})

test('Tower hears once that its chat got long, and again when it got long after a summary', async ($, on) => {
  let tokens = 150_000
  around(on, command => (command === 'status' ? JSON.stringify(overview) : ''))
  on('command.run', () => ({}))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { tokens, window: 1_000_000 }, rateLimits: [], cost: { usd: 0 } } as never,
  }))
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }))
  const isSaid = async () =>
    ((await $.prompt.submit(says('hi'))).context ?? []).some(text => /this chat is long now, 250k tokens/.test(text))
  await $.session.start(start)
  await $.command.run(typed('control-tower:tower'))
  await settle()
  expect(await isSaid()).toBe(false)
  tokens = 250_000
  expect([await isSaid(), await isSaid()]).toEqual([true, false])
  tokens = 140_000
  expect(await isSaid()).toBe(false)
  tokens = 250_000
  expect(await isSaid()).toBe(true)
})

test('a finished worker brings its report along, and any other notice stays as it is', async ($, on) => {
  let printed =
    'mod-nuke: started\nmod-nuke: done\nPR: https://github.com/me/mod/pull/410, ready\nIts report:\nStatus: done'
  around(on, command => (command === 'status' ? JSON.stringify(overview) : ''))
  on('command.run', () => ({}))
  on('fs.read', (_, e) => {
    if (!e.path.endsWith('b1.output')) throw new Error(e.path)
    return { value: printed }
  })
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }))
  const context = async () => (await $.prompt.submit(says(NOTICE, 'task-notification'))).context
  await $.session.start(start)
  expect(await context()).toBe(undefined)
  await $.command.run(typed('control-tower:tower'))
  await settle()
  expect(await context()).toEqual([
    `What that command printed, so there is no need to read its file. It is not from the user:\n${printed.slice(printed.indexOf('mod-nuke: done'))}`,
  ])
  printed = 'npm test\nall passed'
  expect(await context()).toBe(undefined)
})
