// What the panel says: one overview in, sections with rows out. No drawing here.
import type { Job, Overview, Plan, PrState, Row, Sessions } from '../types'
import { AMBER, BLUE, calendar, GRAY, ICON, logo, ORANGE, RED, ring, spinner } from './icons'

const LOW = 20

export type Item = { icon: string; alt: string; title: string; sub: string; now?: string; where?: string; right?: string; link?: string; chat?: string }
export type Section = { name: string; items: Item[]; max: number; count: string }

/** "fix(billing): pay credits" reads better as "Pay credits". */
export const plain = (title: string) => {
  const text = title.replace(/^(feat|fix|chore|docs|refactor|perf|test|build|ci|style|revert|release)(\([^)]*\))?!?:\s*/i, '')
  return text.charAt(0).toUpperCase() + text.slice(1)
}
export const linkName = (url: string) => {
  const number = url.match(/\/pull\/(\d+)/)?.[1]
  return number ? `#${number}` : 'Open'
}
export const ago = (ms: number) => {
  const min = Math.max(0, Math.round(ms / 60_000))
  return min < 1 ? 'just started' : min < 60 ? `${min} min` : min < 1440 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${Math.floor(min / 1440)} days`
}
/** 94250 is "94k", 1610288 is "1.6M". */
export const big = (n: number) => n < 1000 ? String(n) : n < 999_500 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(n < 9_950_000 ? 1 : 0).replace('.0', '')}M`

const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const two = (n: number) => String(n).padStart(2, '0')
/** How many days until a date like 2026-12-28, and how to say it. */
export const day = (date: string, now: number) => {
  const today = new Date(now), at = new Date(`${date}T00:00`)
  const days = Math.round((at.getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86_400_000)
  const words = `${WEEK[at.getDay()]} ${at.getDate()} ${MONTHS[at.getMonth()]}`
  return { days, words: days < 0 ? `${words}, overdue` : days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : words }
}

const resetWords = (resets: string, now: number) => {
  if (!resets) return ''
  const at = new Date(resets), { days, words } = day(`${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`, now)
  return `Resets ${days > 1 && days < 7 ? WEEK[at.getDay()] : words.replace(/^To/, 'to')} ${two(at.getHours())}:${two(at.getMinutes())}`
}

/** The bars at the top. A number from before the plan filled up again says nothing, so it is left out until the next look. */
export const planRows = (all: readonly Plan[], now: number) => all.filter(plan => !plan.resets || Date.parse(plan.resets) > now).map(({ name, left, resets, others }) => ({
  name, left, icon: logo(name === 'Claude' ? 'Claude' : 'OpenAI', 'still'), isLow: left <= LOW, resets: resetWords(resets, now),
  // Mythos draws from the same limit as Fable, but Claude only names Fable.
  others: others.map(one => ({ name: one.name === 'Fable' ? 'Fable/Mythos' : one.name, left: one.left, isLow: one.left <= LOW, icon: ring(one.left, one.left <= LOW ? RED : ORANGE) })),
}))

const PR: Record<PrState, { icon: string; words: string; rank: number }> = {
  pass: { icon: ICON.check, words: 'Tests pass', rank: 0 },
  changes: { icon: ICON.bell, words: 'Changes asked for', rank: 1 },
  fail: { icon: ICON.cross, words: 'Tests fail', rank: 2 },
  clash: { icon: ICON.cross, words: 'Clashes with newer code', rank: 3 },
  untested: { icon: ICON.ring, words: 'No tests', rank: 4 },
  running: { icon: spinner(GRAY), words: 'Tests running', rank: 5 },
  draft: { icon: ICON.ring, words: 'Not finished', rank: 6 },
}

const who = (builder: string) => (/astra/i.test(builder) ? 'Astra' : 'Claude')
const builderLogo = (builder: string, runs: boolean) => logo(who(builder) === 'Astra' ? 'OpenAI' : 'Claude', runs ? 'runs' : 'stopped')

const isWaiting = (job: Job) => job.waitingFor !== '' || job.state === 'waiting' || job.state === 'blocked'
/** Workers ask through Tower. Only a dialog, or one of your own chats, has to be answered where it is. */
const waitWords = (job: Job) => job.waitingFor === 'permission prompt' ? 'Asks for permission in its chat'
  : job.waitingFor || job.kind === 'chat' ? 'Waits for your answer in its chat' : 'Waits for your answer'

/** What goes along with a message to Tower, so it does not have to look up what the panel knows already. */
export const briefly = ({ jobs, prs, board }: Overview, plans: readonly Plan[], now: number) => {
  const workers = jobs.filter(job => job.kind === 'worker'), onBoard = new Set([...board.needs, ...board.working].map(row => row.job))
  const about = (job?: Job) => job ? [[job.name, job.state, job.waitingFor, !job.isOpen && 'closed'].filter(Boolean).join(' '), job.state === 'working' && job.now && `now: ${job.now.slice(0, 120)}`] : []
  const line = (title: string, row: Row) => {
    const pr = prs.find(pr => pr.url === row.link), job = workers.find(job => job.name === row.job)
    return [`${title}: ${row.what}`, row.project, ...job ? about(job) : [row.job], row.link && `${row.link}${pr ? ` ${PR[pr.state].words.toLowerCase()}` : ''}`].filter(Boolean).join(' | ')
  }
  return [
    ...board.needs.map(row => line('Needs you', row)), ...board.working.map(row => line('Working', row)),
    ...workers.filter(job => !onBoard.has(job.name) && (job.isOpen || job.state === 'working')).map(job => [`Not on the board: ${job.project}`, ...about(job)].filter(Boolean).join(' | ')),
    ...jobs.filter(job => job.kind === 'chat' && isWaiting(job)).map(job => `Waits for the user in the user's own chat: ${job.project} | ${job.name}`),
    ...plans.filter(plan => Date.parse(plan.resets) > now).map(({ name, left, resets }) => `${name} ${left}% left, ${Math.round(left / Math.max((Date.parse(resets) - now) / 864e5, 1))}% for each day until it resets`),
  ].filter(Boolean).join('\n')
}

/** Everything the panel shows, in order. A job sits in one place only. */
export const sections = ({ scope, jobs, prs, board }: Overview, now: number, sessions: Sessions = {}): Section[] => {
  // The project is named only when there are several.
  const sub = (project: string, ...rest: string[]) => [...rest, scope === '' ? project : ''].filter(Boolean).join(' · ')
  // On a line of its own, or a PR link and a button beside it would cut it off.
  const about = (project: string, job: Job | undefined, ...rest: string[]) => job?.worktree
    ? { sub: rest.filter(Boolean).join(' · '), where: [scope === '' ? project : '', job.worktree].filter(Boolean).join(' / ') } : { sub: sub(project, ...rest) }
  const workers = jobs.filter(job => job.kind === 'worker'), waits = jobs.filter(isWaiting)
  const rows = [...board.working, ...board.needs], onBoard = new Set(rows.map(row => row.job)), links = new Set(rows.map(row => row.link))
  const dates = board.dates.map(row => ({ row, ...day(row.date, now) })).sort((a, b) => a.days - b.days)
  /** The model when it is known. */
  const maker = (builder: string, job?: Job) => (job && sessions[job.session]?.model) || who(builder)
  const needsYou = { icon: ICON.bell, alt: 'Needs you' }

  const dueItem = ({ row, words }: (typeof dates)[number]): Item => ({ ...needsYou, title: row.what, sub: sub(row.project, words), link: row.link })
  const waitItem = (job: Job): Item => {
    const row = board.working.find(row => row.job === job.name), from = job.kind === 'worker' ? maker(row?.builder || job.builder, job) : sessions[job.session]?.model ?? ''
    return { ...needsYou, title: row?.what ?? job.name, ...about(job.project, job, from, waitWords(job)), chat: job.kind === 'worker' ? job.session : '' }
  }
  const needItem = (row: Row): Item => {
    const job = waits.find(job => job.name === row.job), worker = job ?? workers.find(job => job.name === row.job), from = maker(row.builder || (worker?.builder ?? ''), worker)
    const runs = !job && worker?.state === 'working'
    return { ...needsYou, title: row.what, ...about(row.project, worker, ...job ? [from, waitWords(job)] : [row.builder && `${from} is ${runs ? 'still working' : 'done'}`]), now: runs ? worker.now : '', link: row.link, chat: (runs ? worker : job)?.session }
  }
  const workItem = (row: Row): Item => {
    const job = workers.find(job => job.name === row.job), runs = job?.state === 'working'
    const used = job && sessions[job.session]
    return {
      icon: builderLogo(row.builder, runs), alt: runs ? 'Working' : 'Stopped', title: row.what, link: row.link, chat: job?.session, now: runs ? job.now : '',
      ...about(row.project, job, maker(row.builder, job), runs ? ago(now - job.started) : 'Tower is checking it', used ? `${big(used.tokens)} tokens` : ''),
    }
  }
  const looseItem = (job: Job): Item => ({ icon: builderLogo(job.builder, true), alt: 'Working', title: job.name, ...about(job.project, job, ...job.kind === 'worker' ? [maker(job.builder, job)] : [], ago(now - job.started)), now: job.now, chat: job.session })
  const idleItem = (job: Job): Item => ({ icon: builderLogo(job.builder, false), alt: 'Idle', title: job.name, ...about(job.project, job, maker(job.builder, job), 'Ready for a job'), chat: job.session })

  const live = workers.filter(job => job.state === 'working' && !job.waitingFor)
  const needs = [
    ...dates.filter(({ days }) => days <= 0).map(dueItem),
    ...waits.filter(job => !board.needs.some(row => row.job === job.name)).map(waitItem),
    ...board.needs.map(needItem),
  ]
  const working = [
    ...board.working.filter(row => !waits.some(job => job.name === row.job)).map(workItem),
    ...live.filter(job => !onBoard.has(job.name)).map(looseItem),
  ]
  const idle = workers.filter(job => job.isOpen && job.state === 'done' && !job.waitingFor && !onBoard.has(job.name)).map(idleItem)
  const open = prs.filter(pr => !links.has(pr.url)).sort((a, b) => PR[a.state].rank - PR[b.state].rank)
    .map(pr => ({ icon: PR[pr.state].icon, alt: PR[pr.state].words, title: plain(pr.title), sub: sub(pr.project, PR[pr.state].words), link: pr.url }))
  const coming = dates.filter(({ days }) => days > 0 && days <= 14)
    .map(({ row, days, words }) => ({ icon: calendar(days === 1 ? AMBER : BLUE), alt: 'Date', title: row.what, sub: sub(row.project), right: words, link: row.link }))
  const closed = (name: 'Done' | 'Cancelled', icon: string) => board.done
    .filter(row => !!row.isCancelled === (name === 'Cancelled') && (!row.date || day(row.date, now).days >= -7)).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3)
    .map(row => ({ icon, alt: name, title: row.what, sub: sub(row.project), right: row.builder && who(row.builder), link: row.link }))

  return [
    { name: 'Needs you', items: needs, max: 6, count: String(needs.length) },
    { name: 'Working', items: working, max: 6, count: live.length > 0 ? `${live.length} live` : '' },
    { name: 'Idle', items: idle, max: 3, count: '' },
    { name: 'Open PRs', items: open, max: 4, count: String(open.length) },
    { name: 'Coming up', items: coming, max: 3, count: '' },
    { name: 'Done', items: closed('Done', ICON.check), max: 3, count: '' },
    { name: 'Cancelled', items: closed('Cancelled', ICON.stopped), max: 3, count: '' },
  ].filter(section => section.items.length > 0)
}
