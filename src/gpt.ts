// Workers built by Astra. Each one is a session of its own in Codex, so you can open it, and it goes on when you close it again.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'

import { dropTree, newTree } from './branch.ts'
import { type Codex, loadedIn, lookAtCodex, withCodex } from './codex.ts'
import { CACHE, folderOf, slash } from './home.ts'
import { type Choice, inWords, modelsFor, type Size, type Wanted } from './models.ts'
import { firstLine, parse, Stop } from './programs.ts'
import { isSame, originalOf, topOf, treePlace } from './project.ts'
import { CANNOT_CLOSE, canClose, PROFILE, rights, TOO_OLD, type Windows } from './rights.ts'
import { WEEK } from './shared.ts'

/** The branch Tower made for a job. Astra cannot read or change what stands here. */
export type Branch = {
  name: string
  /** Where Tower pushes it: the project's remote as it was before the job began. Empty when it had none. */
  remote: string
  /** The branch it started from, and that its PR goes to. Empty when that is not known. */
  base: string
  /** The commit it started from. Claude's review shows all that the branch holds since then. */
  from: string
  /** Tower got that commit from the remote it pushes to, so a push sends no more than what came after it. */
  isFromRemote: boolean
  /** The commit that Claude's last review was about. Only that one is pushed. */
  reviewed?: string
  /** The commit Tower pushed last. */
  pushed?: string
}
/** What Tower remembers of one. All the rest is in Codex. */
export type Gpt = {
  name: string
  thread: string
  cwd: string
  /** The git project it was started in, empty when it was in none. */
  project?: string
  tree: string
  /** Not there for a job from before Tower made the branches, and for one that works in a folder it was given. */
  branch?: Branch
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
const keepGpt = ({ name, thread, cwd, project, tree, branch, size, brief, started, isClosed }: Gpt) => {
  mkdirSync(DIR, { recursive: true, mode: 0o700 })
  writeFileSync(
    fileOf(name),
    JSON.stringify({ name, thread, cwd, project, tree, branch, size, brief, started, isClosed }),
  )
}
export const gptCalled = (name: string) =>
  existsSync(fileOf(name)) ? parse<Gpt>(readFileSync(fileOf(name), 'utf8')) : null
/** Writes down what Tower did with a job's branch. In the record as it is now: a review takes minutes, and the job can be told more meanwhile. */
export const keepBranch = (name: string, change: Partial<Branch>) => {
  const gpt = gptCalled(name)
  if (gpt?.branch) keepGpt({ ...gpt, branch: { ...gpt.branch, ...change } })
}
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

type Config = {
  projects?: Record<string, { trust_level?: string }>
  project_doc_fallback_filenames?: string[] | null
  windows?: Windows
}
const configFor = async (codex: Codex, dir: string) =>
  (await codex.call<{ config: Config }>('config/read', { cwd: dir })).config

/**
 * Codex runs what a project's own settings say, so it asks you once if you trust the project. Starting a session through the service
 * would skip that question and write down a yes, so Tower looks first and never says it for you.
 */
const checkTrust = ({ projects = {} }: Config, dir: string, top: string, original: string) => {
  const mine = [dir, top, original].filter(Boolean)
  const isTrusted = Object.entries(projects).some(
    ([path, { trust_level }]) => trust_level === 'trusted' && mine.some(one => isSame(one, path)),
  )
  if (!isTrusted)
    throw new Stop(
      `Codex does not know this project yet, and only the user can say that they trust it. Run: trust "${original || top || dir}"`,
    )
}

/** The same every time: Codex forgets these when it puts a session away. */
const settings = ({ name, tree }: Pick<Gpt, 'name' | 'tree'>, config: Config) => ({
  // Inside its folders it works freely. A step outside them, which a commit is too, goes to Codex's own reviewer and not to you.
  approvalPolicy: 'on-request',
  approvalsReviewer: 'auto_review',
  config: {
    ...rights('build', canClose(config.windows), [folderOf(name), tree].filter(Boolean)),
    web_search: 'live',
    project_doc_fallback_filenames: [...new Set([...(config.project_doc_fallback_filenames ?? []), 'CLAUDE.md'])],
  },
})

type Opened = {
  thread: { id: string }
  activePermissionProfile?: { id: string } | null
  model?: string
  reasoningEffort?: string | null
}
/** Starts a session or opens it again, with its rights. An older Codex skips settings it does not know, and would give it more. */
const open = async (codex: Codex, method: 'thread/start' | 'thread/resume', params: object, config: Config) => {
  const opened = await codex.call<Opened>(method, params)
  if (canClose(config.windows) && opened.activePermissionProfile?.id !== PROFILE) throw new Stop(TOO_OLD)
  return opened
}

/** People say "luna", Codex wants "gpt-6-luna". Its list starts with the newest, so that one wins. */
const choiceFor = async (codex: Codex, { size, model }: Wanted): Promise<Choice> => {
  const [usual, effort] = modelsFor(size).astra
  if (!model) return [usual, effort]
  const ids = (await codex.call<{ data: { id: string }[] }>('model/list', {})).data.map(({ id }) => id)
  const found = ids.find(id => id === model) ?? ids.find(id => id.endsWith(`-${model}`))
  if (!found) throw new Stop(`Codex has no model called ${model} here. It has: ${ids.join(', ')}`)
  return [found, effort]
}

const say = (codex: Codex, thread: string, config: Config, choice: Choice | undefined, text: string) =>
  codex.call('turn/start', {
    threadId: thread,
    input: [{ type: 'text', text }],
    // Said again, because in a terminal that joined it other rights can have been picked.
    ...(canClose(config.windows) && { permissions: PROFILE }),
    ...(choice && { model: choice[0], effort: choice[1] }),
  })

const nameThread = (codex: Codex, threadId: string, name: string, closed = false) =>
  codex.call('thread/name/set', { threadId, name: closed ? name : `${name} (open from Tower)` }).catch(() => {})

/** Opens it with its own settings. `before` is what it worked with last, empty when Codex does not say. */
const load = async (codex: Codex, worker: Gpt) => {
  const config = await configFor(codex, worker.cwd)
  const params = { threadId: worker.thread, ...settings(worker, config) }
  const { model, reasoningEffort } = await open(codex, 'thread/resume', params, config)
  return { config, before: model && reasoningEffort ? inWords([model, reasoningEffort]) : '' }
}

/**
 * Starts one, in a worktree and on a branch that Tower makes for it. Without those when it was started in a worktree, or outside git.
 * Where Tower could not make them the prompt gets the place alone, and Astra makes its own.
 */
export const startGpt = async (
  dir: string,
  name: string,
  wanted: Wanted,
  brief: string,
  prompt: (tree: string, branch?: Branch) => string,
  begin: Begin,
) => {
  const top = topOf(dir)
  const original = await originalOf(top)
  return withCodex(async codex => {
    const config = await configFor(codex, dir)
    checkTrust(config, dir, top, original)
    const choice = await choiceFor(codex, wanted)
    const place = top && !original ? await treePlace(top, name) : ''
    return begin(async () => {
      const made = place ? await newTree(top, place, name) : null
      const tree = made ? place : ''
      const branch = made?.branch
        ? { name: made.branch, remote: made.remote, base: made.base, from: made.from, isFromRemote: made.isFromRemote }
        : undefined
      const params = { cwd: dir, model: choice[0], ...settings({ name, tree }, config) }
      const started = await open(codex, 'thread/start', params, config).catch(async error => {
        if (branch) await dropTree(top, place, branch.name)
        throw error
      })
      const thread = started.thread.id
      const project = original || top
      keepGpt({ name, thread, cwd: slash(dir), project, tree, branch, size: wanted.size, brief, started: Date.now() })
      await say(codex, thread, config, choice, prompt(tree, branch))
      await nameThread(codex, thread, name)
      const warnings = [made?.warning, canClose(config.windows) ? '' : CANNOT_CLOSE]
      return { id: thread, choice, warning: warnings.filter(Boolean).join('\n'), hasRemote: !!branch?.remote }
    })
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
    const before = await begin(async () => {
      const loaded = await load(codex, worker)
      await say(codex, worker.thread, loaded.config, choice, text + whenStopped)
      return loaded.before
    })
    keepGpt({ ...worker, size: wanted?.size ?? worker.size, isClosed: false })
    await nameThread(codex, worker.thread, worker.name)
    return `${worker.name} goes on${choice ? `\nAstra: ${inWords(choice)}.${before && ` Before: ${before}.`}` : ''}`
  })

/** Which rights the next message in it has. The simple sandbox on Windows has none with a name. */
const giveRights = async (codex: Codex, { thread, cwd }: Gpt, permissions: string) => {
  const { windows } = await configFor(codex, cwd)
  if (canClose(windows)) await codex.call('thread/settings/update', { threadId: thread, permissions })
}

/** Before a terminal joins it, because that would open it with other settings. */
export const wakeGpt = async (worker: Gpt) =>
  withCodex(async codex => {
    if (!(await loadedIn(codex)).includes(worker.thread)) await load(codex, worker)
    else if (worker.isClosed) await giveRights(codex, worker, PROFILE)
    if (worker.isClosed) await nameThread(codex, worker.thread, worker.name)
  })

/**
 * Codex writes down the name of a session's rights, and its other apps refuse to open one with a name they do not know. So a closed
 * job gets the smallest ones Codex has a name for: it has read the web, and those do not keep your keys closed. More is up to you there.
 */
const freeGpt = (worker: Gpt) =>
  withCodex(async codex => {
    if (!(await loadedIn(codex)).includes(worker.thread)) await load(codex, worker)
    await giveRights(codex, worker, ':read-only')
    await nameThread(codex, worker.thread, worker.name, true)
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
  // It is closed either way. Without this only the Chat button opens it.
  await freeGpt(worker).catch(() => {})
  return `${worker.name} is closed`
}
