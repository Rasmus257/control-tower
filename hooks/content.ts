// What the panel says: one overview in, sections with rows out. No drawing here.
import { capital, DAY, planWords, PR_WORDS } from '../src/shared'
import type { Board, Job, Overview, Plan, PrState, Row, Sessions } from '../types'
import { AMBER, BLUE, calendar, GRAY, ICON, logo, ORANGE, RED, ring, spinner } from './icons'

/** From this many percent on, what is left of a plan turns red. */
const LOW = 20

/** What the picture of a row stands for. */
export type Kind =
  | 'Needs you'
  | 'Working'
  | 'Stopped'
  | 'Waiting'
  | 'Idle'
  | 'Date'
  | 'Done'
  | 'Cancelled'
  | Capitalize<(typeof PR_WORDS)[PrState]>
export type Item = {
  icon: string
  alt: Kind
  title: string
  sub: string
  now?: string
  where?: string
  right?: string
  link?: string
  chat?: string
  /** The worker that waits for a yes that can be given here. */
  asks?: string
}
type Section = {
  name: string
  items: Item[]
  max: number
  count: string
  /** What it says without rows. Without this it is only there when it has rows. */
  empty?: string
}
export const NOTHING_GOING_ON = 'Nothing going on. Tell Tower what you want done.'
export type PlanRow = ReturnType<typeof planRows>[number]

/** All that a panel draws, and what its buttons do. */
export type Shown = {
  title: string
  repo: string
  stats: string
  problem: string
  plans: PlanRow[]
  sections: Section[]
  /** The names of the sections that show all their rows. */
  expanded: readonly string[]
  toggle: (section: string) => void
  openSettings: () => void
  /** Left out where a chat cannot be opened. */
  openChat?: (session: string) => void
  /** Asks the user for the permission that worker waits for. */
  askFor: (job: string) => void
}

/** The rows of a section that are shown, and what the button under them says. Without words there is no button. */
export const visibleRows = (items: Item[], max: number, isExpanded: boolean) => ({
  rows: isExpanded ? items : items.slice(0, max),
  button: items.length <= max ? '' : isExpanded ? 'Show less' : `and ${items.length - max} more`,
})

/** "fix(billing): pay credits" reads better as "Pay credits". */
export const plain = (title: string) =>
  capital(
    title.replace(/^(feat|fix|chore|docs|refactor|perf|test|build|ci|style|revert|release)(\([^)]*\))?!?:\s*/i, ''),
  )

type Color = 'warning' | 'success' | 'error' | 'suggestion' | 'inactive'
/** For where no picture can be drawn: in a terminal, and in VS Code when it is too busy to draw. */
export const SIGNS: Record<Kind, [sign: string, color: Color]> = {
  'Needs you': ['!', 'warning'],
  Working: ['●', 'success'],
  Stopped: ['○', 'inactive'],
  Waiting: ['○', 'inactive'],
  Idle: ['○', 'inactive'],
  'Tests pass': ['✓', 'success'],
  'Changes asked for': ['!', 'warning'],
  'Tests fail': ['✗', 'error'],
  'Clashes with newer code': ['✗', 'error'],
  'No tests': ['○', 'inactive'],
  'Tests running': ['●', 'inactive'],
  'Not finished': ['○', 'inactive'],
  Date: ['◇', 'suggestion'],
  Done: ['✓', 'success'],
  Cancelled: ['✗', 'inactive'],
}

export const linkName = (url: string) => {
  const number = url.match(/\/pull\/(\d+)/)?.[1]
  return number ? `#${number}` : 'Open'
}

export const ago = (ms: number) => {
  const min = Math.max(0, Math.round(ms / 60_000))
  if (min < 1) return 'just started'
  if (min < 60) return `${min} min`
  return min < 1440 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${Math.floor(min / 1440)} days`
}

/** 94250 is "94k", 1610288 is "1.6M". */
export const big = (n: number) => {
  if (n < 1000) return String(n)
  return n < 999_500 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(n < 9_950_000 ? 1 : 0).replace('.0', '')}M`
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const twoDigits = (n: number) => String(n).padStart(2, '0')

/** How many days until a date like 2026-12-28, and how to say it. */
export const day = (date: string, now: number) => {
  const at = new Date(`${date}T00:00`)
  // Rounded, because a day on which the clock changes has 23 or 25 hours.
  const days = Math.round((at.getTime() - new Date(now).setHours(0, 0, 0, 0)) / DAY)
  const words = `${WEEKDAYS[at.getDay()]} ${at.getDate()} ${MONTHS[at.getMonth()]}`
  if (days < 0) return { days, words: `${words}, overdue` }
  return { days, words: days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : words }
}

const resetWords = (resets: string, now: number) => {
  if (!resets) return ''
  const at = new Date(resets)
  const { days, words } = day(`${at.getFullYear()}-${twoDigits(at.getMonth() + 1)}-${twoDigits(at.getDate())}`, now)
  return `Resets ${days > 1 && days < 7 ? WEEKDAYS[at.getDay()] : words.replace(/^To/, 'to')} ${twoDigits(at.getHours())}:${twoDigits(at.getMinutes())}`
}

/** The bars at the top. A number from before the plan filled up again says nothing, so it is left out until the next look. */
export const planRows = (plans: readonly Plan[], now: number) =>
  plans
    .filter(plan => !plan.resets || Date.parse(plan.resets) > now)
    .map(({ name, left, resets, others }) => ({
      name,
      left,
      icon: logo(name === 'Claude' ? 'Claude' : 'OpenAI', 'still'),
      isLow: left <= LOW,
      resets: resetWords(resets, now),
      others: others.map(model => ({
        // Mythos draws from the same limit as Fable, but Claude only names Fable.
        name: model.name === 'Fable' ? 'Fable/Mythos' : model.name,
        left: model.left,
        isLow: model.left <= LOW,
        icon: ring(model.left, model.left <= LOW ? RED : ORANGE),
      })),
    }))

/** What needs you least comes last. */
const PR_LOOKS: Record<PrState, { icon: string; rank: number }> = {
  pass: { icon: ICON.check, rank: 0 },
  changes: { icon: ICON.bell, rank: 1 },
  fail: { icon: ICON.cross, rank: 2 },
  clash: { icon: ICON.cross, rank: 3 },
  untested: { icon: ICON.ring, rank: 4 },
  running: { icon: spinner(GRAY), rank: 5 },
  draft: { icon: ICON.ring, rank: 6 },
}

const aiName = (builder: string) => (/astra/i.test(builder) ? 'Astra' : 'Claude')
const builderLogo = (builder: string, isRunning: boolean) =>
  logo(aiName(builder) === 'Astra' ? 'OpenAI' : 'Claude', isRunning ? 'runs' : 'stopped')

const isWaiting = (job: Job) => job.waitingFor !== '' || job.state === 'waiting' || job.state === 'blocked'
/** Its job is done, or it was closed and the board does not know it any more. Then nobody has to answer what it said last. */
const isOver = (job: Job, { needs, working, done }: Board) =>
  job.kind === 'worker' &&
  job.state !== 'working' &&
  ![...needs, ...working].some(row => row.job === job.name) &&
  (!job.isOpen || done.some(row => row.job === job.name))
/** Workers ask through Tower. Only a dialog, or one of your own chats, has to be answered where it is. */
const waitWords = (job: Job) => {
  if (job.asks) return 'Needs your OK'
  if (job.waitingFor === 'permission prompt') return 'Asks for permission in its chat'
  return job.waitingFor || job.kind === 'chat' ? 'Waits for your answer in its chat' : 'Waits for your answer'
}

/** What goes along with a message to Tower, so it does not have to look up what the panel knows already. */
export const briefly = ({ jobs, prs, board, next }: Overview, plans: readonly Plan[], now: number) => {
  const workers = jobs.filter(job => job.kind === 'worker')
  const onBoard = new Set([...board.needs, ...board.working].map(row => row.job))
  const about = (job: Job) => [
    [job.name, job.state, job.waitingFor, !job.isOpen && 'closed'].filter(Boolean).join(' '),
    job.asks && `wants to: ${job.asks}`,
    job.state === 'working' && job.now && `now: ${job.now.slice(0, 120)}`,
  ]
  const line = (title: string, row: Row) => {
    const pr = prs.find(({ url }) => url === row.link)
    const job = workers.find(({ name }) => name === row.job)
    return [
      `${title}: ${row.what}`,
      row.project,
      ...(job ? about(job) : [row.job]),
      row.link && `${row.link}${pr ? ` ${PR_WORDS[pr.state]}` : ''}`,
    ]
      .filter(Boolean)
      .join(' | ')
  }
  return [
    ...board.needs.map(row => line('Needs you', row)),
    ...board.working.map(row => line('Working', row)),
    ...workers
      .filter(job => !onBoard.has(job.name) && !isOver(job, board) && (job.isOpen || job.state === 'working'))
      .map(job => [`Not on the board: ${job.project}`, ...about(job)].filter(Boolean).join(' | ')),
    ...jobs
      .filter(job => job.kind === 'chat' && isWaiting(job))
      .map(job => `Waits for the user in the user's own chat: ${job.project} | ${job.name}`),
    ...plans.filter(plan => Date.parse(plan.resets) > now).map(plan => planWords(plan, now)),
    ...(next ? [`Next to build: ${next.join(', ')}`] : []),
  ].join('\n')
}

/** Everything the panel shows, in order. A job sits in one place only. */
export const sections = ({ scope, jobs, prs, board }: Overview, now: number, sessions: Sessions = {}): Section[] => {
  const workers = jobs.filter(job => job.kind === 'worker')
  const waiting = jobs.filter(job => isWaiting(job) && !isOver(job, board))
  const live = workers.filter(job => job.state === 'working' && !job.waitingFor)
  const rows = [...board.working, ...board.needs]
  const onBoard = new Set(rows.map(row => row.job))
  const linked = new Set(rows.map(row => row.link))
  const workerOf = (row: Row) => workers.find(({ name }) => name === row.job)
  const waitingFor = (row: Row) => waiting.find(({ name }) => name === row.job)

  type Project = Pick<Row, 'project' | 'away'>
  const projectName = ({ project, away }: Project) => (!scope || away ? project : '')
  const sub = (item: Project, ...facts: string[]) => [...facts, projectName(item)].filter(Boolean).join(' · ')
  // A worktree gets a line of its own, or a PR link and a button beside it would cut it off.
  const about = (item: Row | Job, worktree: string | undefined, ...facts: string[]) =>
    worktree
      ? {
          sub: facts.filter(Boolean).join(' · '),
          where: [projectName(item), worktree].filter(Boolean).join(' / '),
        }
      : { sub: sub(item, ...facts) }
  /** The model, or only whose it is as long as that is not known. */
  const modelOf = (builder: string, job?: Job) => (job && sessions[job.session]?.model) || aiName(builder)

  const needsYou = { icon: ICON.bell, alt: 'Needs you' } as const
  const dates = board.dates.map(row => ({ row, ...day(row.date, now) })).sort((a, b) => a.days - b.days)

  const dueItem = ({ row, words }: (typeof dates)[number]): Item => ({
    ...needsYou,
    title: row.what,
    sub: sub(row, words),
    link: row.link,
  })
  const waitItem = (job: Job): Item => {
    const row = board.working.find(one => one.job === job.name)
    const isWorker = job.kind === 'worker'
    const model = isWorker ? modelOf(row?.builder || job.builder, job) : (sessions[job.session]?.model ?? '')
    return {
      ...needsYou,
      title: row?.what ?? job.name,
      ...about(job, job.worktree, model, waitWords(job)),
      now: job.asks,
      asks: job.asks && job.name,
      link: row?.away ? row.link : undefined,
      chat: isWorker ? job.session : '',
    }
  }
  const needItem = (row: Row): Item => {
    const asking = waitingFor(row)
    const job = asking ?? workerOf(row)
    const model = modelOf(row.builder || (job?.builder ?? ''), job)
    const isRunning = !asking && job?.state === 'working'
    const facts = asking
      ? [model, waitWords(asking)]
      : [row.builder && `${model} is ${isRunning ? 'still working' : 'done'}`]
    return {
      ...needsYou,
      title: row.what,
      ...about(row, job?.worktree, ...facts),
      now: isRunning ? job.now : asking?.asks,
      asks: asking?.asks && asking.name,
      link: row.link,
      chat: (isRunning || row.away ? job : asking)?.session,
    }
  }
  const workItem = (row: Row): Item => {
    const job = workerOf(row)
    const isRunning = job?.state === 'working'
    const used = job && sessions[job.session]
    return {
      icon: builderLogo(row.builder, isRunning),
      alt: isRunning ? 'Working' : 'Stopped',
      title: row.what,
      ...about(
        row,
        job?.worktree,
        modelOf(row.builder, job),
        isRunning ? ago(now - job.started) : 'Tower is checking it',
        used ? `${big(used.tokens)} tokens` : '',
      ),
      now: isRunning ? job.now : '',
      link: row.link,
      chat: job?.session,
    }
  }
  /** Nobody works on it now. It waits for something else, like a release or an answer from somebody. */
  const restItem = (row: Row): Item => {
    const job = workerOf(row)
    const pr = prs.find(({ url }) => url === row.link)
    const facts = [
      job && `${modelOf(row.builder || job.builder, job)} ${job.state === 'done' ? 'is done' : 'has stopped'}`,
      pr && PR_WORDS[pr.state],
    ].filter(Boolean)
    return {
      icon: ICON.clock,
      alt: 'Waiting',
      title: row.what,
      ...about(row, job?.worktree, capital(facts.join(' · '))),
      link: row.link,
      chat: job?.session,
    }
  }
  const looseItem = (job: Job): Item => ({
    icon: builderLogo(job.builder, true),
    alt: 'Working',
    title: job.name,
    ...about(job, job.worktree, modelOf(job.builder, job), ago(now - job.started)),
    now: job.now,
    chat: job.session,
  })
  const idleItem = (job: Job): Item => ({
    icon: builderLogo(job.builder, false),
    alt: 'Idle',
    title: job.name,
    ...about(job, job.worktree, modelOf(job.builder, job), 'Ready for a job'),
    chat: job.session,
  })

  const needs = [
    ...dates.filter(({ days }) => days <= 0).map(dueItem),
    ...waiting.filter(job => !board.needs.some(row => row.job === job.name)).map(waitItem),
    ...board.needs.map(needItem),
  ]
  const isBusy = (row: Row) => {
    const job = workerOf(row)
    return job?.state === 'working' || job?.isFollowed
  }
  const rest = board.working.filter(row => !waitingFor(row) && !isBusy(row)).map(restItem)
  const working = [
    ...board.working.filter(row => !waitingFor(row) && isBusy(row)).map(workItem),
    ...live.filter(job => !onBoard.has(job.name)).map(looseItem),
  ]
  const idle = workers
    .filter(job => job.isOpen && !onBoard.has(job.name))
    .filter(job => isOver(job, board) || (job.state === 'done' && !job.waitingFor))
    .map(idleItem)
  const openPrs = prs
    .filter(pr => !linked.has(pr.url))
    .sort((a, b) => PR_LOOKS[a.state].rank - PR_LOOKS[b.state].rank)
    .map((pr): Item => {
      const words = capital(PR_WORDS[pr.state])
      return {
        icon: PR_LOOKS[pr.state].icon,
        alt: words,
        title: plain(pr.title),
        sub: sub(pr, words),
        link: pr.url,
      }
    })
  const coming = dates
    .filter(({ days }) => days > 0 && days <= 14)
    .map(({ row, days, words }): Item => ({
      icon: calendar(days === 1 ? AMBER : BLUE),
      alt: 'Date',
      title: row.what,
      sub: sub(row),
      right: words,
      link: row.link,
    }))
  const closed = (name: 'Done' | 'Cancelled', icon: string) =>
    board.done
      .filter(row => !!row.isCancelled === (name === 'Cancelled') && (!row.date || day(row.date, now).days >= -7))
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 3)
      .map((row): Item => ({
        icon,
        alt: name,
        title: row.what,
        sub: sub(row),
        right: row.builder && aiName(row.builder),
        link: row.link,
      }))

  return [
    { name: 'Needs you', items: needs, max: 6, count: String(needs.length || ''), empty: 'Nothing needs you' },
    {
      name: 'Working',
      items: working,
      max: 6,
      count: live.length > 0 ? `${live.length} live` : '',
      empty: 'Nothing running',
    },
    { name: 'Waiting', items: rest, max: 3, count: '' },
    { name: 'Idle', items: idle, max: 3, count: '', empty: 'No idle workers' },
    { name: 'Open PRs', items: openPrs, max: 4, count: String(openPrs.length) },
    { name: 'Coming up', items: coming, max: 3, count: '' },
    { name: 'Done', items: closed('Done', ICON.check), max: 3, count: '' },
    { name: 'Cancelled', items: closed('Cancelled', ICON.stopped), max: 3, count: '' },
  ].filter(section => section.items.length > 0 || section.empty)
}
