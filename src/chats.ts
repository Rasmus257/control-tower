// Every Claude chat on this computer. Tower's workers are the ones that run in the background.
import { basename } from 'node:path'

import type { Job } from '../types/index.d.ts'
import { readCache, saveCache, slash } from './home.ts'
import { endOfLog, ownParts, stepsIn } from './logs.ts'
import { findClaude, parse, run, Stop } from './programs.ts'
import { belongs, type Scope, worktreeOf } from './project.ts'

type Chat = { kind: string; name?: string; state?: string; status?: string; waitingFor?: string; cwd: string; startedAt: number; sessionId: string; id: string; pid?: number }

/** Newest first. */
const allChats = async (): Promise<Chat[]> => {
  const got = await run(findClaude(), ['agents', '--json', '--all'])
  if (!got.ok) throw new Stop(got.err || 'Claude Code did not answer')
  const chats = parse<Chat[]>(got.out)
  if (!Array.isArray(chats)) throw new Stop('Claude Code did not answer with a list of chats')
  return chats.filter(chat => chat?.cwd).sort((a, b) => b.startedAt - a.startedAt)
}

const isWorker = (chat: Chat) => chat.kind === 'background'

/** Giving a worker other models makes a copy of it, and the old one stays in Claude's list. */
const withoutCopies = (newestFirst: Chat[]) => {
  const seen = new Set<string>()
  return newestFirst.filter(chat => {
    const key = `${chat.name} ${slash(chat.cwd).toLowerCase()}`
    return chat.kind !== 'background' || (!seen.has(key) && seen.add(key))
  })
}

/** The worker with that name. An answer must never reach another one, so two of them is an error. */
export const findWorker = async (name: string): Promise<Chat | undefined> => {
  const [worker, other] = withoutCopies((await allChats()).filter(chat => isWorker(chat) && chat.name === name))
  if (worker && other) throw new Stop(`two workers are called ${name}, in ${worker.cwd} and ${other.cwd}. Use another name for new jobs`)
  return worker
}

/** Claude Code only starts a worker in a folder the user has trusted. */
export const workerFolders = async () => (await allChats()).filter(isWorker).map(chat => chat.cwd)

const fromLog = async (worker: Chat) => {
  try {
    const log = endOfLog(worker.sessionId)
    return { worktree: await worktreeOf(worker.cwd, JSON.stringify(ownParts(log))), now: stepsIn(log).at(-1)?.text ?? '' }
  } catch {
    return { worktree: '', now: '' } // Its log is locked or just went away. The next look gets it.
  }
}

// Claude Code only sees a Claude, also when that one hands the work to Astra. The board says who builds it, but a bit later.
const BUILDERS = 'builders.json'
const builders = () => readCache<Record<string, string>>(BUILDERS) ?? {}
export const keepBuilder = (job: string, builder: string) => saveCache(BUILDERS, { ...builders(), [job]: builder })

/** All workers, and the chats that are doing something. */
export const openJobs = async (scope: Scope): Promise<Job[]> => {
  const chats = withoutCopies(await allChats()).filter(chat => isWorker(chat) || chat.status !== 'idle')
  const builtBy = builders()
  const mine = await Promise.all(chats.map(chat => belongs(chat.cwd, scope)))
  return Promise.all(chats.filter((_, index) => mine[index]).map(async chat => ({
    kind: isWorker(chat) ? 'worker' : 'chat', name: chat.name ?? 'Chat', state: chat.state ?? chat.status ?? '', waitingFor: chat.waitingFor ?? '',
    project: basename(slash(chat.cwd)), started: chat.startedAt, session: chat.sessionId ?? '', isOpen: chat.pid !== undefined,
    ...(isWorker(chat) ? { ...await fromLog(chat), builder: builtBy[chat.name ?? ''] ?? '' } : { worktree: '', now: '', builder: '' }),
  })))
}
