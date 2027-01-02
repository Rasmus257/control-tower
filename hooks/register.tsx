// The panel beside a Tower chat. It asks tower.mjs what is going on every half minute, no model is involved.
import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface, Register } from 'claude-code'

import { claudeShare } from '../src/shared'
import type { Ask, Job, Overview, Plan, Seen, Settings, SettingsSeen, Tokens } from '../types'
import { cardsPane } from './cards'
import { big, briefly, planRows, sections, type Shown } from './content'
import { commandAnswer } from './notice'
import { settingsPane } from './settings'
import { terminalPane } from './terminal'

const PANE = 'tower'
const EVERY = 30_000
// Reading the plans takes the computer some seconds, and they move slowly.
const PLANS_EVERY = 10 * 60_000
const PLANS_RETRY = 60_000
/** From here a fresh chat is cheaper after about twenty steps. */
const LONG_CHAT = 200_000

const seen = atom({ plugin: 'control-tower', key: 'seen' } as const, { at: 0, data: null, error: '' } as Seen, {
  shape: 'seen-2',
})
const tokens = atom({ plugin: 'control-tower', key: 'tokens' } as const, { today: 0, sessions: {} } as Tokens, {
  shape: 'tokens-1',
})
const plans = atom({ plugin: 'control-tower', key: 'plans' } as const, [] as Plan[], { shape: 'plans-1' })
// The sections that show all their rows.
const expanded = atom({ plugin: 'control-tower', key: 'expanded' } as const, [] as string[], { shape: 'expanded-1' })
// closed: the person closed it, so only a command opens it again.
const view = atom({ plugin: 'control-tower', key: 'view' } as const, 'new' as 'new' | 'open' | 'closed', {
  shape: 'view-1',
})
// Only a Tower chat gets the overview along with its messages.
const isTower = atom({ plugin: 'control-tower', key: 'isTower' } as const, false as boolean, { shape: 'isTower-1' })
const isInSettings = atom({ plugin: 'control-tower', key: 'isInSettings' } as const, false as boolean, {
  shape: 'isInSettings-1',
})
const showsEmpty = atom({ plugin: 'control-tower', key: 'showsEmpty' } as const, true as boolean, {
  shape: 'showsEmpty-1',
})
const settings = atom(
  { plugin: 'control-tower', key: 'settings' } as const,
  { data: null, problem: '' } as SettingsSeen,
  {
    shape: 'settings-3',
  },
)

const nextLook = { Claude: 0, Codex: 0 }
let isReading = false
let isCounting = false
let lastNews = ''
let isLongSaid = false
let saving = Promise.resolve()

/** What Claude Code says when the program itself is missing, and not a file that the program looked for. */
const NOT_THERE = /failed to start: ENOENT/
let hasBun = true
const tower = async ($: EngineInterface, args: string[], timeoutMs?: number) => {
  const root = $.plugin.root
  const run = (program: string[]) => $.process.run([...program, `${root}/tower.mjs`, ...args], { cwd: root, timeoutMs })
  const withNode = (error?: unknown) => {
    if (error && !NOT_THERE.test(String((error as Error).message ?? error))) throw error
    hasBun = false
    return run(['node'])
  }
  const { exitCode, stdout, stderr } = await (hasBun
    ? run(['bun', '--env-file=', `--config=${root}/bunfig.toml`]).catch(withNode)
    : withNode())
  if (exitCode !== 0)
    throw new Error(
      stderr
        .trim()
        .split('\n')[0]
        ?.replace(/^tower: /, '') || 'Tower stopped',
    )
  return stdout
}
const why = (error: unknown) => {
  const message = String((error as Error).message ?? error)
  return NOT_THERE.test(message) ? 'Tower needs Bun, and it was not found. Get it at bun.sh' : message.slice(0, 200)
}

// Plans and tokens are extra: when they fail they are left out, and nothing else changes.
const refreshPlan = async ($: EngineInterface, name: Plan['name']) => {
  if (Date.now() < nextLook[name]) return
  nextLook[name] = Infinity // Until this look is over.
  const got = await tower($, ['plans', name.toLowerCase()], 150_000)
    .then(out => JSON.parse(out) as Plan[])
    .catch(() => null)
  nextLook[name] = Date.now() + (got ? PLANS_EVERY : PLANS_RETRY)
  await update($, plans, old =>
    [...old.filter(plan => plan.name !== name), ...(got ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
  )
  if (got) await $.store.set('plans', await read($, plans))
}

/** Each plan on its own, so one that answers slowly never holds back the other. */
const refreshPlans = async ($: EngineInterface) => {
  // It takes a while, so a new chat starts with the last answer any chat got.
  const last = (await $.store.get('plans')) as Plan[] | undefined
  if (last && (await read($, plans)).length === 0) await update($, plans, () => last)
  void refreshPlan($, 'Claude')
  void refreshPlan($, 'Codex')
}

const refreshTokens = async ($: EngineInterface) => {
  if (isCounting) return
  isCounting = true
  const got = await $.session
    .cwd()
    .then(cwd => tower($, ['tokens', cwd], 90_000))
    .then(out => JSON.parse(out) as Tokens)
    .catch(() => null)
  if (got) await update($, tokens, () => got)
  isCounting = false
}

const readSettings = async ($: EngineInterface, change: string[] = []) => {
  // It asks Codex for its models, which takes a second, but far longer on a busy computer.
  const data = JSON.parse(await tower($, ['settings', ...change], 150_000)) as Settings
  await update($, settings, () => ({ data, problem: '' }))
}
const lookAtSettings = ($: EngineInterface) =>
  readSettings($).catch(error => update($, settings, () => ({ data: null, problem: why(error) })))

/** One after the other, because each reads the whole file and writes it again. */
const saveSetting = ($: EngineInterface, change: string[]) => {
  saving = saving
    .then(() => readSettings($, change))
    .catch(async error => {
      $.ui.toast(`Could not save that: ${why(error)}`)
      // Gone for a moment, because a dropdown that is drawn the same again keeps the pick that failed.
      await update($, settings, () => ({ data: null, problem: '' }))
      await lookAtSettings($)
    })
}

// Every chat has a panel of its own, and this is set for all of them.
const setShowsEmpty = async ($: EngineInterface, value: boolean) => {
  await $.store.set('showsEmpty', value)
  await update($, showsEmpty, () => value)
}

const refresh = async ($: EngineInterface) => {
  void refreshPlans($)
  void refreshTokens($)
  if (isReading) return
  isReading = true
  try {
    const isEmptyShown = (await $.store.get('showsEmpty')) !== false
    await update($, showsEmpty, () => isEmptyShown)
    const data = JSON.parse(await tower($, ['status', await $.session.cwd(), '--json'])) as Overview
    const at = Date.now()
    await update($, seen, () => ({ at, data, error: data.jobError ?? data.prError ?? '' }))
  } catch (error) {
    await update($, seen, old => ({ ...old, error: why(error) }))
  } finally {
    isReading = false
  }
}

const show = async ($: EngineInterface) => {
  await update($, view, () => 'open' as const)
  await update($, isInSettings, () => false)
  await $.ui.open({ id: PANE, title: 'Tower' })
  void refresh($)
}

// Not in what stands behind <<, that is a brief for a worker.
const TOWER_ASK = /^(?:(?!<<)[^])*?\/tower(?:\.mjs)?["']?\s+["']?ask\b["']?\s*["']?([a-z0-9-]*)/
const YES = 'Allow once'
const NO = 'No'
/**
 * The user's own answer, passed on to the worker by this program. So no model can give it: Tower only makes the question appear. Says
 * how that went, for Tower.
 */
const askUser = async ($: EngineInterface, job: string): Promise<string> => {
  const look = async () => JSON.parse(await tower($, ['ask', job, '--json'])) as Ask | null
  const asks = await look()
  // Without that, the answer can only be given inside the worker.
  if (!asks) return tower($, ['ask', job])
  const question = `May ${job} do this? It calls it "${asks.about}".\n\n${asks.text}`
  // Closed without an answer, or by Claude Code because nobody was there, is never a yes.
  const said = await $.ui.ask(question, { header: 'Permission', options: [YES, NO] }).catch(() => '')
  if (said !== YES && said !== NO)
    return `${job} still waits. ${said ? `The user picked no answer and wrote: ${said}` : 'The user has not answered'}`
  // The question can be open for long, and the worker's own chat asks it too.
  if ((await look())?.answer !== asks.answer) return `That came too late: ${job} does not wait for this any more`
  await $.fs.write(asks.answer, said === YES ? 'allow' : 'deny')
  // Claude Code says for a moment longer that it waits, so the panel does not ask it right away.
  const goesOn = (one: Job) => (one.name === job ? { ...one, state: 'working', waitingFor: '', asks: undefined } : one)
  await update($, seen, old => ({ ...old, data: old.data && { ...old.data, jobs: old.data.jobs.map(goesOn) } }))
  return said === YES
    ? `The user allowed it, and ${job} goes on`
    : `The user said no. ${job} knows, and goes on without it`
}

const chatLength = async ($: EngineInterface) => {
  const tokens = (await $.session.usage().catch(() => null))?.context.tokens ?? 0
  const isNew = tokens > LONG_CHAT && !isLongSaid
  isLongSaid = tokens > LONG_CHAT
  return isNew ? `From Tower's panel and not from the user: this chat is long now, ${big(tokens)} tokens.` : ''
}
const news = async ($: EngineInterface) => {
  // With the panel closed nobody has looked for a while.
  if (Date.now() - (await read($, seen)).at > EVERY * 2) await refresh($)
  const { data, at } = await read($, seen)
  const now = data && Date.now() - at < EVERY * 2 ? briefly(data, await read($, plans), Date.now()) : lastNews
  if (now === lastNews) return ''
  lastNews = now
  return now && `From Tower's panel and not from the user, how things stand now:\n${now}`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const tick = async () => {
      if ((await read($, view)) === 'open') await refresh($)
    }
    $.clock.every(EVERY, tick)
    // Brings back a closed panel. /tower does too, but it loads all its instructions again.
    await $.command.register({ name: 'tower-panel', description: "Open Tower's panel again", immediate: true })
    void tick()
    return next(e)
  })

  on('command.run', { command: 'control-tower:tower' }, async ($, e, next) => {
    await update($, isTower, () => true)
    await show($)
    return next(e)
  })

  on('command.run', { command: 'tower-panel' }, async $ => {
    await show($)
    return { text: 'Panel opened.', isTextDisplayOnly: true as const }
  })

  // A Tower chat that was closed and opened again has no /tower to hear, but it still runs these.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const runsTower = /\/tower(\.mjs)?"? (status|start|resume|row)\b/.test(e.command)
    if (runsTower) await update($, isTower, () => true)
    if (runsTower && (await read($, view)) === 'new') await show($)
    const ran = await next(e)
    if (runsTower && (await read($, view)) === 'open') void refresh($)
    return ran
  })

  // In any form, because what it prints for the panel is not for Tower.
  on('tool.call', { tool: 'Bash', command: TOWER_ASK }, async ($, e) => {
    const stdout = await askUser($, TOWER_ASK.exec(e.command)![1]!).catch(problem => `tower: ${why(problem)}`)
    return { result: { stdout, stderr: '', interrupted: false } }
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.command || !(await read($, isTower))) return next(e)
    const isNotice = e.origin.kind === 'task-notification'
    const more = await Promise.all([
      (isNotice ? commandAnswer(e.text, file => $.fs.read(file)) : news($)).catch(() => ''),
      isNotice ? '' : chatLength($),
    ])
    return next(more.some(Boolean) ? { ...e, context: [...(e.context ?? []), ...more.filter(Boolean)] } : e)
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    if (e.origin.kind === 'person') await update($, view, () => 'closed' as const)
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const isEmptyShown = await read($, showsEmpty)
    const fold = {
      expanded: await read($, expanded),
      toggle: (part: string) =>
        update($, expanded, names => (names.includes(part) ? names.filter(name => name !== part) : [...names, part])),
    }
    if (await read($, isInSettings))
      return settingsPane($.ui.resolve(e) as Elements['vscode'], {
        isTerminal: e.surface === 'terminal',
        ...(await read($, settings)),
        ...fold,
        plans: await read($, plans),
        share: claudeShare(await read($, plans), Date.now()),
        showsEmpty: isEmptyShown,
        toggleEmpty: () => setShowsEmpty($, !isEmptyShown),
        save: (...change) => saveSetting($, change),
        back: () => update($, isInSettings, () => false),
      })
    const { at, data, error } = await read($, seen)
    if (!data) {
      const { Text } = $.ui.resolve(e)
      return <Text dimColor>{error || 'Looking...'}</Text>
    }
    const { today, sessions } = await read($, tokens)
    const shown: Shown = {
      title: data.scope || 'All projects',
      repo: data.repo,
      stats: [
        today > 0 && `${big(today)} tokens today`,
        data.merged > 0 && `${data.merged} ${data.merged === 1 ? 'PR' : 'PRs'} merged this week`,
      ]
        .filter(Boolean)
        .join(' · '),
      problem: error && `Could not refresh: ${error}`,
      plans: planRows(await read($, plans), at),
      sections: sections(data, at, sessions).filter(({ items }) => isEmptyShown || items.length > 0),
      ...fold,
      askFor: job =>
        void askUser($, job)
          .then(said => $.ui.toast(said))
          .catch(problem => $.ui.toast(`Could not ask: ${why(problem)}`)),
      openSettings: async () => {
        await update($, isInSettings, () => true)
        await lookAtSettings($)
      },
    }
    const openChat = (session: string) =>
      tower($, ['open', session]).catch(problem => $.ui.toast(`Could not open the chat: ${why(problem)}`))
    if (e.surface === 'terminal')
      return terminalPane(
        $.ui.resolve(e),
        { ...shown, openChat },
        { columns: e.props.bodyColumns, isInline: e.props.placement === 'inline' },
      )
    // The other apps can be on another computer than the terminal it opens in.
    return cardsPane($.ui.resolve(e), e.surface === 'vscode' ? { ...shown, openChat } : shown)
  })
}
