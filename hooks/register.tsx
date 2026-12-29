// The panel beside a Tower chat. It asks tower.mjs what is going on every half minute, no model is involved.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Overview, Plan, Seen, Tokens } from '../types'
import { big, briefly, linkName, planRows, sections, type Item } from './content'
import { ICON, ORANGE } from './icons'
import { terminalPane } from './terminal'

const PANE = 'tower'
const EVERY = 30_000
// Reading the plans takes the computer some seconds, and they move slowly.
const PLANS_EVERY = 10 * 60_000, PLANS_RETRY = 60_000

const seen = atom({ plugin: 'control-tower', key: 'seen' } as const, { at: 0, data: null, error: '' } as Seen, { shape: 'seen-2' })
const tokens = atom({ plugin: 'control-tower', key: 'tokens' } as const, { today: 0, sessions: {} } as Tokens, { shape: 'tokens-1' })
const plans = atom({ plugin: 'control-tower', key: 'plans' } as const, [] as Plan[], { shape: 'plans-1' })
// The sections that show all their rows.
const long = atom({ plugin: 'control-tower', key: 'long' } as const, [] as string[], { shape: 'long-1' })
// closed: the person closed it, so only a command opens it again.
const view = atom({ plugin: 'control-tower', key: 'view' } as const, 'new' as 'new' | 'open' | 'closed', { shape: 'view-1' })
// Only a Tower chat gets the overview along with its messages.
const isTower = atom({ plugin: 'control-tower', key: 'isTower' } as const, false as boolean, { shape: 'isTower-1' })

const nextLook = { Claude: 0, Codex: 0 }
let isReading = false, isCounting = false, told = ''

const tower = async ($: EngineInterface, args: string[], timeoutMs?: number) => {
  const { exitCode, stdout, stderr } = await $.process.run(['node', `${$.plugin.root}/tower.mjs`, ...args], { cwd: $.plugin.root, timeoutMs })
  if (exitCode !== 0) throw new Error(stderr.trim().split('\n')[0]?.replace(/^tower: /, '') || 'Tower stopped')
  return stdout
}
const why = (error: unknown) => {
  const message = String((error as Error).message ?? error)
  return /ENOENT/.test(message) ? 'Tower needs Node.js, and it was not found' : message.slice(0, 200)
}

// Plans and tokens are extra: when they fail they are left out, and nothing else changes.
const refreshPlan = async ($: EngineInterface, name: Plan['name']) => {
  if (Date.now() < nextLook[name]) return
  nextLook[name] = Infinity // Until this look is over.
  const got = await tower($, ['plans', name.toLowerCase()], 150_000).then(out => JSON.parse(out) as Plan[]).catch(() => null)
  nextLook[name] = Date.now() + (got ? PLANS_EVERY : PLANS_RETRY)
  await update($, plans, old => [...old.filter(plan => plan.name !== name), ...(got ?? [])].sort((a, b) => a.name.localeCompare(b.name)))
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
  const got = await $.session.cwd().then(cwd => tower($, ['tokens', cwd], 90_000)).then(out => JSON.parse(out) as Tokens).catch(() => null)
  if (got) await update($, tokens, () => got)
  isCounting = false
}

const refresh = async ($: EngineInterface) => {
  void refreshPlans($)
  void refreshTokens($)
  if (isReading) return
  isReading = true
  try {
    const data = JSON.parse(await tower($, ['status', await $.session.cwd(), '--json'])) as Overview, at = Date.now()
    await update($, seen, () => ({ at, data, error: data.jobError ?? data.prError ?? '' }))
  } catch (error) {
    await update($, seen, old => ({ ...old, error: why(error) }))
  } finally {
    isReading = false
  }
}

const show = async ($: EngineInterface) => {
  await update($, view, () => 'open' as const)
  await $.ui.open({ id: PANE, title: 'Tower' })
  void refresh($)
}

// Each step of a chat reads the whole chat again, so what is known already goes along with the message instead of costing a step.
const FOLLOWED = /^([a-z0-9-]+: (still working|working|done|failed|stopped|blocked|not found)|tower: )[^]*/m
const answerIn = async ($: EngineInterface, notice: string) => {
  const file = notice.match(/<output-file>([^<]+)<\/output-file>/)?.[1], said = file && (await $.fs.read(file)).match(FOLLOWED)?.[0].trim()
  return said ? `What that command printed, so there is no need to read its file:\n${said.slice(0, 20_000)}` : ''
}
const news = async ($: EngineInterface) => {
  // With the panel closed nobody has looked for a while.
  if (Date.now() - (await read($, seen)).at > EVERY * 2) await refresh($)
  const { data, at } = await read($, seen), now = data && Date.now() - at < EVERY * 2 ? briefly(data, await read($, plans), Date.now()) : told
  if (now === told) return ''
  told = now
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
    const runsTower = /\/tower\.mjs"? (status|start|resume|row)\b/.test(e.command)
    if (runsTower) await update($, isTower, () => true)
    if (runsTower && (await read($, view)) === 'new') await show($)
    const ran = await next(e)
    if (runsTower && (await read($, view)) === 'open') void refresh($)
    return ran
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.command || !(await read($, isTower))) return next(e)
    const more = await (e.origin.kind === 'task-notification' ? answerIn($, e.text) : news($)).catch(() => '')
    return next(more ? { ...e, context: [...(e.context ?? []), more] } : e)
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    if (e.origin.kind === 'person') await update($, view, () => 'closed' as const)
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Link, Button } = $.ui.resolve(e), { at, data, error } = await read($, seen)
    if (!data) return <Text dimColor>{error || 'Looking...'}</Text>

    const { today, sessions } = await read($, tokens), open = await read($, long)
    const list = sections(data, at, sessions), bars = planRows(await read($, plans), at)
    const stats = [today > 0 && `${big(today)} tokens today`, data.merged > 0 && `${data.merged} PRs merged this week`].filter(Boolean).join(' · ')

    const openChat = (session: string) => tower($, ['open', session]).catch(error => $.ui.toast(`Could not open the chat: ${why(error)}`))
    const turn = (name: string) => update($, long, old => old.includes(name) ? old.filter(one => one !== name) : [...old, name])
    if (e.surface === 'terminal') {
      const { bodyColumns: columns, placement } = e.props
      return terminalPane($.ui.resolve(e), { name: data.scope || 'All projects', stats, error, columns, isInline: placement === 'inline', bars, list, open, onChat: openChat, onMore: turn })
    }

    const { Svg } = $.ui.resolve(e)
    const icon = (source: string, alt = '', size = 16) => <Svg source={source} alt={alt} width={size} height={size} />
    const card = (color: 'warning' | 'userMessageBackground', rows: RenderChildren) => (
      <Box flexDirection="column" rowGap={0.4} paddingX={1.5} paddingY={0.5} borderStyle="round" borderColor={color} backgroundColor="userMessageBackground">{rows}</Box>
    )

    const planRow = ({ name, left, resets, others, isLow, icon: source }: (typeof bars)[number]) => (
      <Box key={name} flexWrap="nowrap" columnGap={1} alignItems="flex-start">
        <Box paddingTop={0.1} flexShrink={0}>{icon(source)}</Box>
        <Box flexDirection="column" flexGrow={1} flexShrink={1} rowGap={0.2}>
          <Box justifyContent="space-between"><Text>{name}</Text><Text color={isLow ? 'error' : undefined}>{left}% left</Text></Box>
          <Box height={0.3} backgroundColor="promptBorder"><Box height={0.3} width={`${left}%`} backgroundColor={isLow ? 'error' : name === 'Claude' ? ORANGE : 'text'} /></Box>
          <Box flexWrap="nowrap" justifyContent="space-between" columnGap={1}>
            <Text dimColor maxLines={1}>{resets}</Text>
            {others.map(other => (
              <Box flexShrink={0} flexWrap="nowrap" columnGap={0.6} alignItems="center">
                <Text dimColor>{other.name}</Text>{icon(other.icon, '', 12)}<Text dimColor={!other.isLow} color={other.isLow ? 'error' : undefined}>{other.left}%</Text>
              </Box>
            ))}
          </Box>
        </Box>
      </Box>
    )

    const itemRow = (item: Item, maxLines: number) => (
      <Box flexWrap="nowrap" columnGap={1} alignItems="flex-start">
        <Box paddingTop={0.1} flexShrink={0}>{icon(item.icon, item.alt)}</Box>
        <Box flexDirection="column" flexGrow={1} flexShrink={1}>
          <Text maxLines={maxLines}>{item.title}</Text>
          {item.sub !== '' && <Text dimColor maxLines={1}>{item.sub}</Text>}
          {item.now && <Text dimColor maxLines={1}>{item.now}</Text>}
          {item.where && <Box flexWrap="nowrap" columnGap={0.5} alignItems="center"><Box flexShrink={0}>{icon(ICON.branch, 'Worktree', 12)}</Box><Text dimColor maxLines={1}>{item.where}</Text></Box>}
        </Box>
        {item.right && <Box flexShrink={0}><Text dimColor>{item.right}</Text></Box>}
        {item.link && <Box flexShrink={0}><Link href={item.link} label={linkName(item.link)} /></Box>}
        {item.chat && e.surface === 'vscode' && <Box flexShrink={0}><Button key={`chat ${item.chat}`} label="Chat" plain onPress={() => openChat(item.chat!)} /></Box>}
      </Box>
    )

    return (
      <Box flexDirection="column" rowGap={0.8}>
        <Box flexDirection="column">
          {data.repo ? <Link href={`https://github.com/${data.repo}`}><Text bold>{data.scope}</Text></Link> : <Text bold>{data.scope || 'All projects'}</Text>}
          {stats !== '' && <Text dimColor maxLines={1}>{stats}</Text>}
        </Box>
        {bars.length > 0 && card('userMessageBackground', bars.map(planRow))}
        {list.length === 0 && <Text dimColor>Nothing going on. Tell Tower what you want done.</Text>}
        {list.map(({ name, items, max, count }) => (
          <Box key={name} flexDirection="column" rowGap={0.3}>
            <Box columnGap={0.6} alignItems="center">
              <Text dimColor>{name}</Text>
              {name === 'Working' && count !== '' && icon(ICON.live)}
              {count !== '' && <Text>{count}</Text>}
            </Box>
            {card(name === 'Needs you' ? 'warning' : 'userMessageBackground', [
              ...items.slice(0, open.includes(name) ? undefined : max).map(item => itemRow(item, name === 'Needs you' ? 2 : 1)),
              items.length > max && <Box><Button key={`more ${name}`} label={open.includes(name) ? 'Show less' : `and ${items.length - max} more`} plain onPress={() => turn(name)} /></Box>,
            ])}
          </Box>
        ))}
        {error !== '' && <Text color="error">Could not refresh: {error}</Text>}
      </Box>
    )
  })
}
