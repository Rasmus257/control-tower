// What is going on in one project, or in all of them. Tower reads the text, the panel beside its chat reads the JSON.
import type { Overview, PrState } from '../types/index.d.ts'
import { readBoard } from './board.ts'
import { openJobs } from './chats.ts'
import { HOME, makeHome, readHome } from './home.ts'
import { firstLine } from './programs.ts'
import { openPrs } from './prs.ts'
import { scopeOf } from './project.ts'

const WORDS: Record<PrState, string> = {
  draft: 'not finished', clash: 'clashes with newer code', changes: 'changes asked for', pass: 'tests pass', fail: 'tests fail', running: 'tests running', untested: 'no tests',
}
const why = (error: unknown) => firstLine(error instanceof Error ? error.message : String(error))
const list = (title: string, lines: string[], error?: string) => `${title}:\n${error ?? (lines.join('\n') || 'none')}\n`

export const status = async (folder: string, isJson: boolean) => {
  makeHome()
  const text = readHome('board.md'), scope = await scopeOf(folder)
  const { board, own, unread } = readBoard(text, scope)
  // When one of them fails, the rest is still worth showing.
  const [jobs, prs] = await Promise.allSettled([openJobs(scope), openPrs(scope, folder)])
  const all: Overview = {
    scope: scope.name, repo: scope.repo, board,
    ...(jobs.status === 'fulfilled' ? { jobs: jobs.value } : { jobs: [], jobError: why(jobs.reason) }),
    ...(prs.status === 'fulfilled' ? prs.value : { prs: [], merged: 0, prError: why(prs.reason) }),
  }
  if (isJson) return JSON.stringify(all)
  const rules = readHome('AGENTS.md').trim()
  return [
    `Home: ${HOME}`,
    scope.name ? `Scope: only ${scope.name} (${scope.dir})\n` : 'Scope: all projects\n',
    list('Workers and chats (idle chats left out)', all.jobs.map(job => [job.kind, job.name, job.state, job.waitingFor, !job.isOpen && 'closed', job.project, job.worktree && `worktree ${job.worktree}`, job.now && `now: ${job.now}`].filter(Boolean).join(' | ')), all.jobError),
    list('Open PRs', all.prs.map(pr => [pr.url, pr.updated.slice(0, 10), WORDS[pr.state], pr.title].join(' | ')), all.prError),
    unread.length > 0 && `Lines of board.md the panel cannot show, rewrite them as rows: ${unread.join(', ')}\n`,
    `board.md${scope.name && `, only what is about ${scope.name}`}:\n${own}\n`,
    rules && `AGENTS.md, the user's own rules, they win over yours:\n${rules}\n`,
  ].filter(Boolean).join('\n')
}
