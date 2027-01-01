// Reading board.md. Both you and Tower write in it by hand, so it forgives a lot.
import type { Board, Row } from '../types/index.d.ts'
import type { Scope } from './project.ts'
import { DAY, WEEK } from './shared.ts'

type Part = keyof Board
const TITLES: Record<Part, string> = { needs: 'Needs you', working: 'Working', dates: 'Dates', done: 'Done' }
const PARTS = Object.keys(TITLES) as Part[]
const HEADING = /^#+\s/
/** The part that starts at this line, if one does. */
const partAt = (line: string) => PARTS.find(part => new RegExp(`^#+\\s+${TITLES[part]}\\b`, 'i').test(line))

// One space in at most: what stands further in belongs to the row above it.
const ROW = /^ ?(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+?)\s*$/

const isDate = (text: string) => {
  const at = new Date(/^\d{4}-\d\d-\d\d$/.test(text) ? `${text}T00:00Z` : NaN)
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(text)
}
const isBuilder = (text: string) => /^(claude|astra)$/i.test(text)
const isCancelled = (text: string) => /^cancell?ed$/i.test(text)
export const isJobName = (text: string) =>
  /^[a-z0-9]+(-[a-z0-9]+)*$/.test(text) && !isBuilder(text) && !isCancelled(text) && !/^[\d-]+$/.test(text)
const linkIn = (text = '') => text.match(/https:\/\/[^\s)>\]]+/)?.[0] ?? ''

/** "what | project", then in any order: builder, job name, date, link, and the word cancelled. */
const readRow = (text: string): Row => {
  const [what = '', ...rest] = text.split('|').map(part => part.trim())
  const project = rest[0] && !isDate(rest[0]) && !isBuilder(rest[0]) && !linkIn(rest[0]) ? rest.shift()! : ''
  const pick = (is: (text: string) => boolean) => rest.find(is) ?? ''
  return {
    what,
    project,
    builder: pick(isBuilder),
    date: pick(isDate),
    link: linkIn(rest.find(linkIn)),
    // A word like "approved" could be a job's name too, so one with a dash goes first.
    job: pick(part => isJobName(part) && part.includes('-')) || pick(isJobName),
    isCancelled: rest.some(isCancelled),
  }
}

// A row that names no project is about nothing in particular, so every project shows it.
const isMine = ({ project }: Row, { name, repo }: Scope) =>
  !name || !project || [name, repo.split('/')[1]].some(one => one?.toLowerCase() === project.toLowerCase())

/** The rows of one project or of all, the same as text with the notes under them, and the numbers of the lines that cannot be shown. */
export const readBoard = (text: string, scope: Scope, sentProject?: (name: string) => string | undefined) => {
  const board: Board = { needs: [], working: [], dates: [], done: [] }
  const finished = new Set<string>()
  const own: string[] = []
  const unread: number[] = []
  let part: Part | undefined
  let isOwn = true
  text.split(/\r?\n/).forEach((line, index) => {
    if (HEADING.test(line)) {
      part = partAt(line)
      isOwn = true
    } else if (part && /^ ?\S/.test(line)) {
      const found = line.match(ROW)?.[1]
      const row = found && readRow(found)
      isOwn = row ? isMine(row, scope) : !scope.name
      if (row && !isOwn && row.job) {
        if (part === 'done') finished.add(row.job)
        else if (sentProject?.(row.job)?.toLowerCase() === row.project.toLowerCase()) {
          row.away = true
          isOwn = true
        }
      }
      if (!row || (part === 'dates' && !row.date)) unread.push(index + 1)
      else if (isOwn) board[part].push(row)
    }
    if (isOwn && line.trim()) own.push(line)
  })
  return { board, own: own.join('\n'), unread, finished }
}

/** So many finished jobs of one project stay on the board. */
const KEEP_DONE = 10
export type Place = Part | 'cancelled'
export const isPlace = (text: string): text is Place => text in TITLES || text === 'cancelled'

type Found = { part: Part; row: Row; text: string; from: number; to: number }
/** Every row with its place in the file, the notes under it included. */
const rowsIn = (lines: string[]) => {
  const rows: Found[] = []
  let part: Part | undefined
  lines.forEach((line, index) => {
    if (HEADING.test(line)) part = partAt(line)
    const text = part && line.match(ROW)?.[1]
    const last = rows.at(-1)
    if (text) rows.push({ part: part!, row: readRow(text), text, from: index, to: index + 1 })
    else if (last?.to === index && /^\s+\S/.test(line)) last.to++
  })
  return rows
}

/** Who built the open jobs and those finished today. What is left of the plans already tells about older ones. */
export const builtLately = (text: string, now: number) =>
  rowsIn(text.split(/\r?\n/))
    .filter(({ part, row }) => part !== 'dates' && row.builder && !(now - Date.parse(row.date) > DAY))
    .map(({ row }) => row.builder.toLowerCase())

/** Only the newest finished jobs of a project stay. */
const dropOldest = (lines: string[], project: string) => {
  const done = rowsIn(lines).filter(
    ({ part, row }) => part === 'done' && row.project.toLowerCase() === project.toLowerCase(),
  )
  for (const { from, to } of done.slice(KEEP_DONE).reverse()) lines.splice(from, to - from)
}

/** The link in the row of a job that is not done, empty when it has none. */
export const linkOf = (text: string, job: string) =>
  rowsIn(text.split(/\r?\n/)).find(({ part, row }) => part !== 'done' && row.job === job)?.row.link ?? ''

/** The job that a row is about, from the whole row or only its name. */
export const jobOf = (said: string) => (said.includes('|') ? readRow(said).job : said.trim())

/**
 * Puts a row at the top of a part. The row a job had before goes away, its notes move along. `said` is a whole row, or only the
 * name of a job that has one. Everything else on the board stays as it is.
 */
export const withRow = (
  text: string,
  place: Place,
  said: string,
  { note = '', link = '', today = new Date().toLocaleDateString('sv') } = {},
) => {
  const row = said.replace(/\s+/g, ' ').trim()
  const lines = text.split(/\r?\n/)
  const part = place === 'cancelled' ? 'done' : place
  const isName = !row.includes('|')
  const job = jobOf(row)
  const old = job ? rowsIn(lines).find(one => one.row.job === job) : undefined
  if (isName && !old) return null
  let parts = (isName ? old!.text : row).split('|').map(one => one.trim())
  if (link && !linkIn(parts.join(' '))) parts.push(link)
  // The date under Done is the day it was done, so it goes when the job goes on.
  if (part === 'done' || (isName && old!.part === 'done'))
    parts = parts.filter((one, index) => index === 0 || (!isDate(one) && !isCancelled(one)))
  if (part === 'done') parts.push(today, ...(place === 'cancelled' ? ['cancelled'] : []))
  const notes = old ? lines.splice(old.from, old.to - old.from).slice(1) : []
  if (old && !lines[old.from - 1] && !lines[old.from]) lines.splice(old.from, 1)
  if (!lines.some(line => partAt(line) === part)) lines.push(`## ${TITLES[part]}`, '')
  const at = lines.findIndex(line => partAt(line) === part) + 1
  const after = lines[at] === '' ? at + 1 : at
  const newNotes = note
    .split(/\r?\n/)
    .filter(one => one.trim())
    .map(one => `  ${one.trim()}`)
  const gap = HEADING.test(lines[after] ?? '') ? [''] : []
  lines.splice(after, 0, `- ${parts.join(' | ')}`, ...notes, ...newNotes, ...gap)
  if (part === 'done') dropOldest(lines, parts[1] ?? '')
  return lines.join(text.includes('\r\n') ? '\r\n' : '\n')
}

const PICTURE = /\.(png|jpe?g|webp|gif|mp4|webm|mov)$/i
/** They lie in the folder of their job. Those of older jobs are called <job>-<what>.png. */
const isFrom = (path: string, job: string) =>
  path.split(/[\\/]/).some(part => new RegExp(`^${job}([^a-z0-9]|$)`, 'i').test(part))
const mentions = (path: string, job: string) => new RegExp(`(^|[^a-z0-9])${job}([^a-z0-9]|$)`, 'i').test(path)

/**
 * The pictures and videos in reports/ that can go: from a job that is not open any more, a week after its report was written.
 * In doubt a file stays, and without all four headings on the board everything does.
 */
export const tooOld = (files: { name: string; changed: number }[], text: string, now: number): string[] => {
  const lines = text.split(/\r?\n/)
  if (!PARTS.every(part => lines.some(line => partAt(line) === part))) return []
  let isDone = false
  const openText = lines
    .filter(line => {
      if (HEADING.test(line)) isDone = partAt(line) === 'done'
      return !isDone
    })
    .join('\n')
  const isOld = (changed: number) => now - changed > WEEK
  const reports = files
    .map(({ name, changed }) => ({ job: name.match(/^([^\\/]+?)([\\/]report)?\.md$/)?.[1] ?? '', changed }))
    .filter(({ job }) => isJobName(job))
  // Its name anywhere above Done keeps a job open, also in the details under a row.
  const open = [...new Set(openText.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g))].filter(
    word => word.includes('-') || reports.some(({ job }) => job === word),
  )
  const isFresh = (job: string) => reports.some(one => one.job === job && !isOld(one.changed))
  const finished = reports.filter(({ job }) => !isFresh(job) && !open.includes(job))
  return files
    .filter(
      ({ name, changed }) =>
        PICTURE.test(name) &&
        isOld(changed) &&
        finished.some(({ job }) => isFrom(name, job)) &&
        !open.some(job => mentions(name, job)),
    )
    .map(file => file.name)
}
