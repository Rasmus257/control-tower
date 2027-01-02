// Every Claude chat on this computer, and Astra's workers. Tower's own Claude workers are the ones that run in the background.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'

import type { Job } from '../types/index.d.ts'
import { askOf, fitsQuestion } from './asks.ts'
import { type Gpt, gptCalled, type GptState, recentGpt, stateOf } from './gpt.ts'
import { CACHE, slash } from './home.ts'
import { endOfLog, ownParts, stepsIn } from './logs.ts'
import { findClaude, isAlive, parse, run, Stop } from './programs.ts'
import { belongs, isSame, originalOf, type Scope, sentFrom, topOf, worktreeOf } from './project.ts'

/** Claude Code's own words for a worker that stands still until the user allows a step. */
export const PROMPT = 'permission prompt'

export type Chat = {
  kind: string
  name?: string
  state?: string
  status?: string
  waitingFor?: string
  cwd: string
  startedAt: number
  sessionId: string
  id: string
  pid?: number
  gpt?: Gpt & GptState
}

const allChats = async (): Promise<Chat[]> => {
  const got = await run(findClaude(), ['agents', '--json', '--all'])
  if (!got.ok) throw new Stop(got.err || 'Claude Code did not answer')
  const chats = parse<Chat[]>(got.out)
  if (!Array.isArray(chats)) throw new Stop('Claude Code did not answer with a list of chats')
  return chats.filter(chat => chat?.cwd)
}

const isWorker = (chat: Chat) => chat.kind === 'background'
/** What its permission prompt is about. Codex keeps its own prompts, so nothing for a worker of Astra's. */
export const askOfWorker = ({ waitingFor, gpt, sessionId }: Chat) =>
  waitingFor === PROMPT && !gpt ? askOf(sessionId) : undefined
/** The same, when the user can say yes or no to it in the Tower chat. */
export const answeredHere = (chat: Chat) => {
  const asks = askOfWorker(chat)
  return asks && fitsQuestion(asks) ? asks : undefined
}
export const isOpen = ({ gpt, pid }: Chat) => gpt?.isOpen ?? pid !== undefined

/** Giving a worker other models makes a copy of it, and the old one stays in Claude's list. */
const withoutCopies = (chats: Chat[]) => {
  const seen = new Set<string>()
  return chats
    .sort((a, b) => b.startedAt - a.startedAt)
    .filter(chat => {
      const key = `${chat.name} ${slash(chat.cwd).toLowerCase()}`
      return !isWorker(chat) || (!seen.has(key) && seen.add(key))
    })
}

const asChat = (gpt: Gpt & GptState): Chat => ({
  kind: 'background',
  name: gpt.name,
  state: gpt.state,
  waitingFor: gpt.waitingFor,
  cwd: gpt.cwd,
  startedAt: gpt.started,
  sessionId: gpt.thread,
  id: gpt.thread,
  gpt,
})

/** The worker with that name. An answer must never reach another one, so two of them is an error. */
export const findWorker = async (name: string): Promise<Chat | undefined> => {
  const gpt = gptCalled(name)
  const chats = (await allChats()).filter(chat => isWorker(chat) && chat.name === name)
  const [worker, other] = withoutCopies(gpt ? [...chats, asChat({ ...gpt, ...(await stateOf(gpt)) })] : chats)
  if (worker && other)
    throw new Stop(`two workers are called ${name}, in ${worker.cwd} and ${other.cwd}. Use another name for new jobs`)
  return worker
}

/** How many workers are at it right now, in all projects. */
export const countWorking = async () => {
  const [claude, gpt] = await Promise.all([allChats(), recentGpt()])
  return withoutCopies([...claude, ...gpt.map(asChat)]).filter(chat => isWorker(chat) && chat.state === 'working')
    .length
}

/** Claude Code only starts a worker in a folder the user has trusted. */
export const workerFolders = async () => (await allChats()).filter(isWorker).map(chat => chat.cwd)

const followers = `${CACHE}/followed`
const followerOf = (name: string) => {
  try {
    return Number(readFileSync(`${followers}/${name}`, 'utf8'))
  } catch {
    return 0
  }
}
/** Notes that this program waits for a worker and has its work checked, until the function it gives is called. */
export const noteFollowed = (name: string) => {
  mkdirSync(followers, { recursive: true, mode: 0o700 })
  writeFileSync(`${followers}/${name}`, String(process.pid))
  // Another one can wait for the same worker since then.
  return () => followerOf(name) === process.pid && rmSync(`${followers}/${name}`, { force: true })
}
export const isFollowed = (name: string) => {
  const pid = followerOf(name)
  return pid > 0 && isAlive(pid)
}

const fromLog = async (worker: Chat) => {
  try {
    const log = endOfLog(worker.sessionId)
    return {
      worktree: await worktreeOf(worker.cwd, JSON.stringify(ownParts(log))),
      now: stepsIn(log).at(-1)?.text ?? '',
    }
  } catch {
    return { worktree: '', now: '' } // Its log is locked or just went away. The next look gets it.
  }
}

/** Astra gets its place for a worktree from Tower, or works in the one it was started in. */
const treeOf = async ({ tree, cwd }: Gpt) => {
  if (tree) return existsSync(tree) ? basename(tree) : ''
  const top = topOf(cwd)
  return (await originalOf(top)) ? basename(top) : ''
}

/** All workers, and the chats that are doing something. */
export const openJobs = async (scope: Scope, finished: Set<string>): Promise<Job[]> => {
  const [claude, gpt] = await Promise.all([allChats(), recentGpt()])
  const chats = withoutCopies([...claude, ...gpt.map(asChat)]).filter(chat => isWorker(chat) || chat.status !== 'idle')
  const isInScope = await Promise.all(chats.map(chat => belongs(chat.cwd, scope)))
  return Promise.all(
    chats
      .flatMap((chat, index) => {
        if (isInScope[index]) return [{ chat, project: basename(slash(chat.cwd)), away: false }]
        if (!isWorker(chat) || !chat.name || finished.has(chat.name)) return []
        const job = sentFrom(chat.name, scope)
        return job && isSame(job.cwd, chat.cwd) ? [{ chat, project: job.project, away: true }] : []
      })
      .map(async ({ chat, project, away }) => ({
        kind: isWorker(chat) ? 'worker' : 'chat',
        name: chat.name ?? 'Chat',
        state: chat.state ?? chat.status ?? '',
        waitingFor: chat.waitingFor ?? '',
        asks: answeredHere(chat)?.about,
        project,
        ...(away && { away }),
        started: chat.startedAt,
        session: chat.sessionId ?? '',
        isOpen: isOpen(chat),
        isFollowed: isWorker(chat) && isFollowed(chat.name ?? ''),
        ...(chat.gpt
          ? {
              worktree: await treeOf(chat.gpt),
              now: chat.gpt.problem || (chat.gpt.steps.at(-1)?.text ?? ''),
              builder: 'astra',
            }
          : isWorker(chat)
            ? { ...(await fromLog(chat)), builder: 'claude' }
            : { worktree: '', now: '', builder: '' }),
      })),
  )
}
