// Workers built by Astra. Each one is a session of its own in Codex, so you can open it, and it goes on when you close it again.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'

import { type Codex, loadedIn, lookAtCodex, withCodex } from './codex.ts'
import { CACHE, real, REPORTS, slash } from './home.ts'
import { type Choice, modelsFor, type Size, type Wanted } from './models.ts'
import { firstLine, parse, Stop } from './programs.ts'
import { originalOf, topOf, treePlace } from './project.ts'
import { WEEK } from './shared.ts'

/** What Tower remembers of one. All the rest is in Codex. */
export type Gpt = {
  name: string
  thread: string
  cwd: string
  tree: string
  size: Size
  brief: string
  started: number
  isClosed?: boolean
}
type Item = { type: string; text?: string; startedAtMs?: number }
type Turn = {
  id: string
  status: 'completed' | 'interrupted' | 'failed' | 'inProgress'
  error?: { message: string } | null
  items: Item[]
}
type Begin = <T>(work: () => Promise<T>) => Promise<T>
type Status = { type: 'notLoaded' | 'idle' | 'systemError' | 'active'; activeFlags?: string[] }
export type GptState = {
  state: string
  waitingFor: string
  problem: string
  steps: { at: number; text: string }[]
  isOpen: boolean
  turn: string
}

const DIR = `${CACHE}/astra`
const HOUR = 60 * 60_000
const fileOf = (name: string) => `${DIR}/${name}.json`

/** A file for each, so two that start at the same moment never lose each other. */
const keepGpt = ({ name, thread, cwd, tree, size, brief, started, isClosed }: Gpt) => {
  mkdirSync(DIR, { recursive: true, mode: 0o700 })
  writeFileSync(fileOf(name), JSON.stringify({ name, thread, cwd, tree, size, brief, started, isClosed }))
}
export const gptCalled = (name: string) =>
  existsSync(fileOf(name)) ? parse<Gpt>(readFileSync(fileOf(name), 'utf8')) : null
export const gptWith = (thread: string) => allGpt().find(worker => worker.thread === thread)
/** When Tower last told it something. */
const changed = (worker: Gpt) => statSync(fileOf(worker.name), { throwIfNoEntry: false })?.mtimeMs ?? 0
const allGpt = () =>
  existsSync(DIR)
    ? readdirSync(DIR)
        .map(file => gptCalled(basename(file, '.json')))
        .filter(worker => !!worker)
    : []

const lastTurn = async (codex: Codex, thread: string) =>
  (await codex.call<{ data: Turn[] }>('thread/turns/list', { threadId: thread, limit: 1, itemsView: 'full' })).data[0]

const stateFrom = ({ type, activeFlags = [] }: Status, turn?: Turn) => {
  if (type === 'active') return activeFlags.length > 0 ? 'blocked' : 'working'
  if (turn?.status === 'completed') return 'done'
  return turn?.status === 'failed' || type === 'systemError' ? 'failed' : 'stopped'
}

const stateIn = async (codex: Codex, worker: Gpt, loaded: string[]): Promise<GptState> => {
  const {
    thread: { status },
  } = await codex.call<{ thread: { status: Status } }>('thread/read', { threadId: worker.thread })
  const turn = await lastTurn(codex, worker.thread)
  const flags = status.activeFlags ?? []
  return {
    state: stateFrom(status, turn),
    waitingFor: flags.includes('waitingOnApproval') ? 'permission prompt' : flags.length > 0 ? 'input needed' : '',
    problem: firstLine(turn?.error?.message ?? ''),
    turn: turn?.id ?? '',
    steps: (turn?.items ?? [])
      .filter(item => item.type === 'agentMessage' && item.text?.trim())
      .map(item => ({ at: item.startedAtMs ?? 0, text: firstLine(item.text!).slice(0, 200) })),
    // Codex puts an idle one away after some minutes. That costs nothing and it comes back by itself, so it still counts as open.
    isOpen: !worker.isClosed && (loaded.includes(worker.thread) || Date.now() - changed(worker) < HOUR),
  }
}

/** Its service only stops when nothing runs, so without one a worker is either finished or was cut off, like by a restart of the computer. */
const AWAY: GptState = { state: 'stopped', waitingFor: '', problem: '', steps: [], isOpen: false, turn: '' }

export const stateOf = async (worker: Gpt) =>
  (await lookAtCodex((codex, loaded) => stateIn(codex, worker, loaded))) ?? AWAY

/** The ones from the last week. Older ones are on the board, and answer to their name. */
export const recentGpt = async (): Promise<(Gpt & GptState)[]> => {
  const workers = allGpt().filter(worker => Date.now() - changed(worker) < WEEK)
  const states =
    workers.length === 0
      ? []
      : await lookAtCodex((codex, loaded) =>
          Promise.all(
            workers.map(worker =>
              loaded.includes(worker.thread) || Date.now() - changed(worker) < HOUR
                ? stateIn(codex, worker, loaded).catch(() => AWAY)
                : { ...AWAY, state: 'done' },
            ),
          ),
        )
  return workers.map((worker, index) => ({ ...worker, ...(states?.[index] ?? AWAY) }))
}

const comparable = (path: string) => slash(real(path)).toLowerCase()

/**
 * Codex runs what a project's own settings say, so it asks you once if you trust the project. Starting a session through the service
 * would skip that question and write down a yes, so Tower looks first and never says it for you.
 */
const checkTrust = async (codex: Codex, dir: string, top: string, original: string) => {
  type Config = {
    projects?: Record<string, { trust_level?: string }>
    project_doc_fallback_filenames?: string[] | null
  }
  const { config } = await codex.call<{ config: Config }>('config/read', { cwd: dir })
  const trusted = Object.entries(config.projects ?? {})
    .filter(([, project]) => project.trust_level === 'trusted')
    .map(([path]) => comparable(path))
  if (![dir, top, original].some(path => path !== '' && trusted.includes(comparable(path)))) {
    throw new Stop(
      `Codex does not know this project yet, and only the user can say that they trust it. Run: trust "${original || top || dir}"`,
    )
  }
  return config
}

/** The same every time: Codex forgets these when it puts a session away. */
const settings = (worker: Pick<Gpt, 'tree'>, docs: string[] = []) => ({
  // Inside its folders it works freely. A step outside them, which a commit is too, goes to Codex's own reviewer and not to you.
  approvalPolicy: 'on-request',
  approvalsReviewer: 'auto_review',
  sandbox: 'workspace-write',
  config: {
    web_search: 'live',
    sandbox_workspace_write: { network_access: true, writable_roots: [REPORTS, worker.tree].filter(Boolean) },
    project_doc_fallback_filenames: [...new Set([...docs, 'CLAUDE.md'])],
  },
})

/** People say "luna", Codex wants "gpt-6-luna". Its list starts with the newest, so that one wins. */
const choiceFor = async (codex: Codex, { size, model }: Wanted): Promise<Choice> => {
  const [usual, effort] = modelsFor(size).astra
  if (!model) return [usual, effort]
  const ids = (await codex.call<{ data: { id: string }[] }>('model/list', {})).data.map(({ id }) => id)
  const found = ids.find(id => id === model) ?? ids.find(id => id.endsWith(`-${model}`))
  if (!found) throw new Stop(`Codex has no model called ${model} here. It has: ${ids.join(', ')}`)
  return [found, effort]
}

const say = (codex: Codex, thread: string, choice: Choice | undefined, text: string) =>
  codex.call('turn/start', {
    threadId: thread,
    input: [{ type: 'text', text }],
    ...(choice && { model: choice[0], effort: choice[1] }),
  })

/** Opens it with its own settings. */
const load = (codex: Codex, worker: Gpt) =>
  codex.call('thread/resume', { threadId: worker.thread, ...settings(worker) })

/** Starts one. The prompt gets the place for its worktree, empty when it does not need one. */
export const startGpt = async (
  dir: string,
  name: string,
  wanted: Wanted,
  brief: string,
  prompt: (tree: string) => string,
  begin: Begin,
) => {
  const top = await topOf(dir)
  const original = await originalOf(top)
  return withCodex(async codex => {
    const { project_doc_fallback_filenames: docs } = await checkTrust(codex, dir, top, original)
    const choice = await choiceFor(codex, wanted)
    const tree = top && !original ? await treePlace(top, name) : ''
    const { thread } = await begin(async () => {
      const started = await codex.call<{ thread: { id: string } }>('thread/start', {
        cwd: dir,
        model: choice[0],
        ...settings({ tree }, docs ?? []),
      })
      keepGpt({ name, thread: started.thread.id, cwd: slash(dir), tree, size: wanted.size, brief, started: Date.now() })
      await codex.call('thread/name/set', { threadId: started.thread.id, name })
      await say(codex, started.thread.id, choice, prompt(tree))
      return started
    })
    return { id: thread.id, choice }
  })
}

/** Gives it an answer or more to do. One that is still working reads it right away and goes on. */
export const tellGpt = async (
  worker: Gpt,
  wanted: Wanted | undefined,
  text: string,
  whenStopped: string,
  begin: Begin,
) =>
  withCodex(async codex => {
    const { state, turn } = await stateIn(codex, worker, [])
    if (state === 'working' || state === 'blocked') {
      if (wanted && (wanted.model || wanted.size !== worker.size))
        throw new Stop(`${worker.name} is still working, and only gets another size or model when it has stopped`)
      await codex.call('turn/steer', { threadId: worker.thread, expectedTurnId: turn, input: [{ type: 'text', text }] })
      keepGpt(worker)
      return `${worker.name} is still working and has it now`
    }
    const choice = wanted && (await choiceFor(codex, wanted))
    await begin(async () => {
      await load(codex, worker)
      await say(codex, worker.thread, choice, text + whenStopped)
    })
    keepGpt({ ...worker, size: wanted?.size ?? worker.size, isClosed: false })
    return `${worker.name} goes on`
  })

/** Before a terminal joins it, because that would open it with other settings. */
export const wakeGpt = async (worker: Gpt) =>
  withCodex(async codex => {
    if (!(await loadedIn(codex)).includes(worker.thread)) await load(codex, worker)
  })

export const stopGpt = async (worker: Gpt) => {
  await lookAtCodex(async (codex, loaded) => {
    const { state, turn } = await stateIn(codex, worker, [])
    if (state === 'working' || state === 'blocked')
      await codex.call('turn/interrupt', { threadId: worker.thread, turnId: turn })
    // Ending the work leaves its commands running, like a dev server.
    if (loaded.includes(worker.thread))
      await codex.call('thread/backgroundTerminals/clean', { threadId: worker.thread })
  })
  keepGpt({ ...worker, isClosed: true })
  return `${worker.name} is closed`
}
