// What is going on in one project, or in all of them. Tower reads the text, the panel beside its chat reads the JSON.
import type { Job, Overview, Pr } from '../types/index.d.ts'
import { readBoard } from './board.ts'
import { openJobs } from './chats.ts'
import { HOME, makeHome, readHome } from './home.ts'
import { firstLine, newMark } from './programs.ts'
import { lastPlans, nextBuilders } from './plans.ts'
import { openPrs } from './prs.ts'
import { scopeOf, sentFrom } from './project.ts'
import { PR_WORDS } from './shared.ts'

const why = (error: unknown) => firstLine(error instanceof Error ? error.message : String(error))
const list = (title: string, lines: string[], error?: string) => `${title}:\n${error ?? (lines.join('\n') || 'none')}\n`

const jobLine = ({ kind, name, state, waitingFor, isOpen, project, worktree, now }: Job) =>
  [
    kind,
    name,
    state,
    waitingFor,
    !isOpen && 'closed',
    project,
    worktree && `worktree ${worktree}`,
    now && `now: ${now}`,
  ]
    .filter(Boolean)
    .join(' | ')
const prLine = ({ url, updated, state, title }: Pr) => [url, updated.slice(0, 10), PR_WORDS[state], title].join(' | ')

export const status = async (folder: string, isJson: boolean) => {
  makeHome()
  const text = readHome('board.md')
  const scope = await scopeOf(folder)
  const { board, own, unread, finished } = readBoard(text, scope, name => sentFrom(name, scope)?.project)
  const links = [...board.working, ...board.needs].filter(row => row.away).map(row => row.link)
  // When one of them fails, the rest is still worth showing.
  const [jobs, prs] = await Promise.allSettled([openJobs(scope, finished), openPrs(scope, folder, links)])
  const all: Overview = {
    scope: scope.name,
    repo: scope.repo,
    board,
    next: nextBuilders(),
    ...(jobs.status === 'fulfilled' ? { jobs: jobs.value } : { jobs: [], jobError: why(jobs.reason) }),
    ...(prs.status === 'fulfilled' ? prs.value : { prs: [], merged: 0, prError: why(prs.reason) }),
  }
  if (isJson) return JSON.stringify(all)
  const rules = readHome('AGENTS.md').trim()
  const plans = lastPlans()
  return [
    `Home: ${HOME}`,
    scope.name ? `Scope: only ${scope.name} (${scope.dir})` : 'Scope: all projects',
    `End mark: ${newMark()}\n`,
    list('Workers and chats (idle chats left out)', all.jobs.map(jobLine), all.jobError),
    list('Open PRs', all.prs.map(prLine), all.prError),
    plans && `Plans: ${plans}${all.next ? `\nNext to build: ${all.next.join(', ')}` : ''}\n`,
    unread.length > 0 && `Lines of board.md the panel cannot show, rewrite them as rows: ${unread.join(', ')}\n`,
    `board.md${scope.name && `, only what is about ${scope.name}`}:\n${own}\n`,
    rules && `AGENTS.md, the user's own rules, they win over yours:\n${rules}\n`,
  ]
    .filter(Boolean)
    .join('\n')
}
