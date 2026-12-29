// Reading board.md. Both you and Tower write in it by hand, so it forgives a lot.
import type { Board, Row } from '../types/index.d.ts'
import type { Scope } from './project.ts'

const PARTS: [keyof Board, RegExp][] = [['needs', /^#+\s+needs you\b/i], ['working', /^#+\s+working\b/i], ['dates', /^#+\s+dates\b/i], ['done', /^#+\s+done\b/i]]
const HEADING = /^#+\s/
// Never far in: what is indented belongs to the row above it.
const ROW = /^ ?(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+?)\s*$/

const isDate = (text: string) => {
  const at = new Date(/^\d{4}-\d\d-\d\d$/.test(text) ? `${text}T00:00Z` : NaN)
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(text)
}
const isBuilder = (text: string) => /^(claude|astra)$/i.test(text)
const isCancelled = (text: string) => /^cancell?ed$/i.test(text)
export const isJobName = (text: string) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(text) && !isBuilder(text) && !isCancelled(text) && !/^[\d-]+$/.test(text)
const linkIn = (text = '') => text.match(/https:\/\/[^\s)>\]]+/)?.[0] ?? ''

/** "what | project", then in any order: builder, job name, date, link, and the word cancelled. */
const readRow = (text: string): Row => {
  const [what = '', ...rest] = text.split('|').map(part => part.trim())
  const project = rest[0] && !isDate(rest[0]) && !isBuilder(rest[0]) && !linkIn(rest[0]) ? rest.shift()! : ''
  const pick = (is: (text: string) => boolean) => rest.find(is) ?? ''
  return {
    what, project, builder: pick(isBuilder), date: pick(isDate), link: linkIn(rest.find(linkIn)),
    // A word like "approved" could be a job's name too, so one with a dash goes first.
    job: pick(part => isJobName(part) && part.includes('-')) || pick(isJobName),
    isCancelled: rest.some(isCancelled),
  }
}

// A row that names no project is about nothing in particular, so every project shows it.
const isMine = ({ project }: Row, { name, repo }: Scope) => !name || !project || [name, repo.split('/')[1]].some(one => one?.toLowerCase() === project.toLowerCase())

/** The rows of one project or of all, the same as text with the notes under them, and the numbers of the lines that cannot be shown. */
export const readBoard = (text: string, scope: Scope): { board: Board; own: string; unread: number[] } => {
  const board: Board = { needs: [], working: [], dates: [], done: [] }, own: string[] = [], unread: number[] = []
  let part: keyof Board | undefined, isOwn = true
  text.split(/\r?\n/).forEach((line, index) => {
    if (HEADING.test(line)) {
      part = PARTS.find(([, heading]) => heading.test(line))?.[0]
      isOwn = true
    } else if (part && /^ ?\S/.test(line)) {
      const found = line.match(ROW)?.[1], row = found && readRow(found)
      isOwn = row ? isMine(row, scope) : !scope.name
      if (!row || (part === 'dates' && !row.date)) unread.push(index + 1)
      else if (isOwn) board[part].push(row)
    }
    if (isOwn && line.trim()) own.push(line)
  })
  return { board, own: own.join('\n'), unread }
}

const DAYS = 7
const HEAVY = /\.(png|jpe?g|webp|gif|mp4|webm|mov)$/i
/** Workers call their pictures <job>-<what>.png, some put them in a folder. */
const isFrom = (path: string, job: string) => path.split(/[\\/]/).some(part => new RegExp(`^${job}([^a-z0-9]|$)`, 'i').test(part))
const mentions = (path: string, job: string) => new RegExp(`(^|[^a-z0-9])${job}([^a-z0-9]|$)`, 'i').test(path)

/**
 * The pictures and videos in reports/ that can go: from a job that is not open any more, a week after its report was written.
 * In doubt a file stays, and without all four headings on the board everything does.
 */
export const tooOld = (files: { name: string; changed: number }[], text: string, now: number): string[] => {
  const lines = text.split(/\r?\n/)
  if (!PARTS.every(([, heading]) => lines.some(line => heading.test(line)))) return []
  let isDone = false
  const openText = lines.filter(line => {
    if (HEADING.test(line)) isDone = /^#+\s+done\b/i.test(line)
    return !isDone
  }).join('\n')
  const isOld = (changed: number) => now - changed > DAYS * 864e5
  const reports = files.filter(file => file.name.endsWith('.md')).map(file => ({ job: file.name.slice(0, -3), changed: file.changed })).filter(({ job }) => isJobName(job))
  // Its name anywhere above Done keeps a job open, also in the details under a row.
  const open = [...new Set(openText.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g))].filter(word => word.includes('-') || reports.some(({ job }) => job === word))
  const finished = reports.filter(({ job, changed }) => isOld(changed) && !open.includes(job))
  return files
    .filter(({ name, changed }) => HEAVY.test(name) && isOld(changed) && finished.some(({ job }) => isFrom(name, job)) && !open.some(job => mentions(name, job)))
    .map(file => file.name)
}
