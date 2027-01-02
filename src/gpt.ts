// Workers built by Astra. Each one is a session of its own in Codex, so you can open it, and it goes on when you close it again.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename } from 'node:path'

import { dropTree, newTree } from './branch.ts'
import { askOnce, type Codex, loadedIn, lookAtCodex, unknownMethod, withCodex } from './codex.ts'
import { CACHE, folderOf, slash, writeCache } from './home.ts'
import { type Choice, inWords, modelsFor, type Size, type Wanted } from './models.ts'
import { findCodex, firstLine, parse, Stop } from './programs.ts'
import { isSame, originalOf, topOf, treePlace } from './project.ts'
import {
  buildRights,
  canClose,
  type Config,
  type ConfigRead,
  FULL,
  fullAccess,
  TOO_OLD,
  userConfig,
  withoutProject,
} from './rights.ts'
import { WEEK } from './shared.ts'

/** The branch Tower made for a job. Tower keeps this record outside the project. */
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
  /** The personal rules Codex loaded, independent of which choice Tower selected. */
  rightsVersion?: string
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
  /** Rights temporarily replaced by :read-only while the job is closed. */
  beforeStop?: Restore
}
type Item = { type: string; text?: string; content?: { type: string; text?: string }[]; startedAtMs?: number }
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
  /** How many things it did in this turn, its commands too. */
  did: number
  isOpen: boolean
  turn: string
}

const DIR = `${CACHE}/astra`
const HOUR = 60 * 60_000
const fileOf = (name: string) => `${DIR}/${name}.json`

/** A file for each, so two that start at the same moment never lose each other. */
const keepGpt = (worker: Gpt) => {
  mkdirSync(DIR, { recursive: true, mode: 0o700 })
  const { name, thread, rightsVersion, cwd, project, tree, branch, size, brief, started, isClosed, beforeStop } = worker
  writeCache(`astra/${name}.json`, {
    name,
    thread,
    rightsVersion,
    cwd,
    project,
    tree,
    branch,
    size,
    brief,
    started,
    isClosed,
    beforeStop,
  })
}
export const gptCalled = (name: string) =>
  existsSync(fileOf(name)) ? parse<Gpt>(readFileSync(fileOf(name), 'utf8')) : null
const updateGpt = (
  worker: Gpt,
  fields: Partial<Pick<Gpt, 'rightsVersion' | 'brief' | 'size' | 'isClosed' | 'beforeStop'>>,
) => {
  const current = gptCalled(worker.name)
  if (current?.thread === worker.thread) keepGpt({ ...current, ...fields })
}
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

const statusIn = async (codex: Codex, threadId: string) =>
  (await codex.call<{ thread: { status: Status } }>('thread/read', { threadId })).thread.status

const describe = (status: Status, turn?: Turn, isOpen = false): GptState => {
  const flags = status.activeFlags ?? []
  return {
    state: stateFrom(status, turn),
    waitingFor: flags.includes('waitingOnApproval') ? 'permission prompt' : flags.length > 0 ? 'input needed' : '',
    problem: firstLine(turn?.error?.message ?? ''),
    turn: turn?.id ?? '',
    steps: (turn?.items ?? [])
      .filter(item => item.type === 'agentMessage' && item.text?.trim())
      .map(item => ({ at: item.startedAtMs ?? 0, text: firstLine(item.text!).slice(0, 200) })),
    did: turn?.items?.length ?? 0,
    isOpen,
  }
}

const stateIn = async (codex: Codex, worker: Gpt, loaded: string[]): Promise<GptState> => {
  const status = await statusIn(codex, worker.thread)
  const turn = await lastTurn(codex, worker.thread)
  const isOpen = !worker.isClosed && (loaded.includes(worker.thread) || Date.now() - changed(worker) < HOUR)
  return describe(status, turn, isOpen)
}

const AWAY = describe({ type: 'notLoaded' })

// Wait needs the actual outcome before review and push, even after the service has exited.
export const stateOf = async (worker: Gpt) => {
  const live = await lookAtCodex((codex, loaded) => stateIn(codex, worker, loaded))
  if (live) return live
  const codex = findCodex()
  const saved =
    codex &&
    (await askOnce<{ data: Turn[] }>(codex, 'thread/turns/list', {
      threadId: worker.thread,
      limit: 1,
      itemsView: 'full',
      deferImages: true,
    }))
  return describe({ type: 'notLoaded' }, saved?.data?.[0])
}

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

const configFor = async (codex: Codex) => {
  const answer = await codex.call<ConfigRead>('config/read', { includeLayers: true }).catch(() => null)
  if (!answer?.config)
    throw new Stop('Tower could not read your Codex permissions. Check your Codex settings and try again')
  const hasProfiles = await codex.call('permissionProfile/list', {}).then(
    () => true,
    error => {
      if (unknownMethod('permissionProfile/list', error.cause)) return false
      throw new Stop('Tower could not check which permissions your Codex supports. Try again')
    },
  )
  return { ...userConfig(answer), hasProfiles }
}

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
const settings = (
  { name, tree, cwd }: Pick<Gpt, 'name' | 'tree' | 'cwd'>,
  config: Awaited<ReturnType<typeof configFor>>,
) => {
  const build = buildRights(config, [folderOf(name), tree].filter(Boolean), config.hasProfiles)
  const { approvals } = build
  const { approvalPolicy } = approvals
  const cannotApprove =
    approvalPolicy === 'never' ||
    (typeof approvalPolicy === 'object' && approvalPolicy.granular?.sandbox_approval === false)
  const approvalWarning = cannotApprove
    ? 'Codex cannot approve access to Git under your policy. This job may be unable to commit.'
    : approvals.approvalsReviewer === 'user' && 'Codex may wait for you to approve a commit. Open Chat to answer.'
  return {
    revision: build.revision,
    warning: (sandbox: Opened['sandbox'], worktree?: string) => {
      const full = build.full && sandbox?.type === 'dangerFullAccess'
      const notice =
        build.full && !full
          ? `This job uses your own Codex setup${sandbox?.type === 'workspaceWrite' ? ' with workspace write access' : ''}.`
          : build.warning
      const readOnly =
        sandbox?.type === 'readOnly' &&
        (cannotApprove
          ? 'This job is read-only and cannot write edits or a report.'
          : 'This job is read-only. Edits and its report need approval.')
      // Put access first, before any potentially long output from a Git hook.
      const warning = [notice, readOnly, !full && approvalWarning, worktree].filter(Boolean).join('\n')
      return warning && `tower: ${warning}`
    },
    turn: { ...approvals, permissions: build.permissions },
    params: {
      cwd,
      ...approvals,
      ...(build.workspaceRoots && { runtimeWorkspaceRoots: [cwd, ...build.workspaceRoots] }),
      config: {
        ...withoutProject(cwd),
        ...build.settings,
        project_doc_fallback_filenames: [...new Set([...(config.project_doc_fallback_filenames ?? []), 'CLAUDE.md'])],
      },
    },
  }
}

type Opened = {
  thread: { id: string }
  activePermissionProfile?: { id: string } | null
  runtimeWorkspaceRoots?: string[]
  sandbox?: { type: string; networkAccess?: boolean; writableRoots?: string[] }
  model?: string
  reasoningEffort?: string | null
}
// The same three levels, from least to most access, in config and in the app server's reply.
const SANDBOX_MODES = [
  { mode: 'read-only', profile: ':read-only', type: 'readOnly' },
  { mode: 'workspace-write', profile: ':workspace', type: 'workspaceWrite' },
  { mode: 'danger-full-access', profile: FULL, type: 'dangerFullAccess' },
] as const

const sandboxFits = (build: ReturnType<typeof settings>, opened: Opened) => {
  const { default_permissions, sandbox_mode }: Config = build.params.config
  const requested = SANDBOX_MODES.findIndex(({ mode, profile }) =>
    default_permissions ? profile === default_permissions : mode === sandbox_mode,
  )
  // The sandbox mode alone cannot confirm a custom profile's denied paths.
  if (requested < 0) return !!default_permissions && opened.activePermissionProfile?.id === default_permissions
  const actual = SANDBOX_MODES.findIndex(({ type }) => type === opened.sandbox?.type)
  if (actual < 0 || actual > requested) return false
  if (!default_permissions || default_permissions === FULL) return true
  // The restricted built-ins grant neither shell internet nor extra writable folders.
  const { networkAccess = false, writableRoots = [] } = opened.sandbox ?? {}
  if (networkAccess !== false) return false
  if (opened.sandbox?.type !== 'workspaceWrite') return true
  const allowed = build.params.runtimeWorkspaceRoots ?? []
  const withinJob = (roots: string[]) =>
    Array.isArray(roots) && roots.every(root => typeof root === 'string' && allowed.some(dir => isSame(dir, root)))
  const { runtimeWorkspaceRoots, activePermissionProfile } = opened
  if (runtimeWorkspaceRoots && !withinJob(runtimeWorkspaceRoots)) return false
  // For a confirmed workspace, writableRoots can also include Codex's internal memory folder.
  return (!!runtimeWorkspaceRoots && activePermissionProfile?.id === default_permissions) || withinJob(writableRoots)
}

type Restore = { permissions: string } | { sandboxPolicy: NonNullable<Opened['sandbox']> }
const unrestricted = { sandboxPolicy: { type: 'dangerFullAccess' } }

const towerProfile = (opened: Opened, config: Config) => {
  const active = opened.activePermissionProfile?.id
  return active && Object.hasOwn(config.permissions ?? {}, active)
}

/** Starts a session or opens it again, with its rights. An older Codex skips settings it does not know, and would give it more. */
const open = async (
  codex: Codex,
  build: ReturnType<typeof settings>,
  id: { threadId: string } | { model: string },
  mode: 'open' | 'join' | 'reload' | Restore = 'open',
) => {
  const method = 'threadId' in id ? 'thread/resume' : 'thread/start'
  // Config overrides unload an idle session and stop its background commands.
  const params = mode === 'join' ? { ...id, excludeTurns: true } : { ...id, ...build.params }
  if ('threadId' in id) codex.unloaded.delete(id.threadId)
  let opened = await codex.call<Opened>(method, params)
  // Full access and legacy sandboxes can keep the same name even if web search changed.
  if ('threadId' in id && mode === 'reload' && !codex.unloaded.has(id.threadId))
    throw new Stop("Codex kept this job's earlier permissions. Close any chat connected to this job and try again.")
  const { permissions: expected, ...policy } = build.turn
  const active = opened.activePermissionProfile?.id
  const restore =
    typeof mode === 'object' && active === ':read-only' && 'threadId' in id && !codex.unloaded.has(id.threadId)
      ? mode
      : undefined
  // Switch out of Tower's own profile in a connected chat, but leave stricter limits set by Codex alone.
  const switchProfile =
    expected === FULL
      ? (restore || towerProfile(opened, build.params.config)) && sandboxFits(build, opened)
      : expected && active !== expected
  if ('threadId' in id && switchProfile) {
    const change = expected === FULL ? (restore ?? unrestricted) : { permissions: expected }
    await codex.call('thread/settings/update', { ...change, ...id, ...policy })
    opened = await codex.call<Opened>(method, params)
  }
  if (!sandboxFits(build, opened)) {
    if (expected && expected !== FULL) throw new Stop(TOO_OLD)
    const full = opened.sandbox?.type === 'dangerFullAccess' ? ' Codex reports full access.' : ''
    const retry = !('threadId' in id)
      ? ''
      : codex.reloadsIdle
        ? ' Close any connected chat and try again.'
        : ' Leave the job idle for 30 minutes with no chat open before trying again.'
    throw new Stop(`Tower could not confirm the requested sandbox.${full}${retry}`)
  }
  // Pin the checked sandbox on resume. Replacing a named profile with its mode would lose file rules.
  const permissions = expected === FULL && opened.sandbox?.type !== 'dangerFullAccess' ? undefined : expected
  const sandboxPolicy = 'threadId' in id && !permissions && !opened.activePermissionProfile ? opened.sandbox : undefined
  return { ...opened, turn: { ...policy, permissions, sandboxPolicy } }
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

const say = (
  codex: Codex,
  thread: string,
  opened: Awaited<ReturnType<typeof open>>,
  choice: Choice | undefined,
  text: string,
) =>
  codex.call('turn/start', {
    threadId: thread,
    input: [{ type: 'text', text }],
    // Said again, because in a terminal that joined it other rights can have been picked.
    ...opened.turn,
    ...(choice && { model: choice[0], effort: choice[1] }),
  })

const nameThread = (codex: Codex, threadId: string, name: string, closed = false) =>
  codex.call('thread/name/set', { threadId, name: closed ? name : `${name} (open from Tower)` }).catch(() => {})

/** Opens it with its own settings. `before` is what it worked with last, empty when Codex does not say. */
const load = async (codex: Codex, worker: Gpt, idleChat = false) => {
  const config = await configFor(codex)
  const build = settings(worker, config)
  const changed = worker.rightsVersion !== build.revision
  const loaded = (changed || worker.beforeStop) && (await loadedIn(codex)).includes(worker.thread)
  const reload = changed && loaded
  // Reattaching to an older server would restart its idle timer on every retry.
  if (reload && !codex.reloadsIdle)
    throw new Stop(
      'This version of Codex keeps the earlier permissions until the job has been idle for 30 minutes with no chat open. Resume then.',
    )
  const mode = reload ? 'reload' : loaded ? worker.beforeStop : idleChat && !changed ? 'join' : 'open'
  const opened = await open(codex, build, { threadId: worker.thread }, mode)
  const { model, reasoningEffort } = opened
  if (changed || worker.beforeStop) updateGpt(worker, { rightsVersion: build.revision, beforeStop: undefined })
  return { build, opened, before: model && reasoningEffort ? inWords([model, reasoningEffort]) : '' }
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
    const config = await configFor(codex)
    checkTrust(config, dir, top, original)
    const choice = await choiceFor(codex, wanted)
    const place = top && !original ? await treePlace(top, name) : ''
    return begin(async () => {
      const made = place ? await newTree(top, place, name) : null
      const tree = made ? place : ''
      const branch = made?.branch
        ? { name: made.branch, remote: made.remote, base: made.base, from: made.from, isFromRemote: made.isFromRemote }
        : undefined
      let build, started
      try {
        build = settings({ name, tree, cwd: dir }, config)
        started = await open(codex, build, { model: choice[0] })
      } catch (error) {
        const left = branch && (await dropTree(top, place, branch.name, branch.from))
        if (left) throw new Stop(`${(error as Error).message}. ${left}`)
        throw error
      }
      const thread = started.thread.id
      const project = original || top
      keepGpt({
        name,
        thread,
        rightsVersion: build.revision,
        cwd: slash(dir),
        project,
        tree,
        branch,
        size: wanted.size,
        brief,
        started: Date.now(),
      })
      await say(codex, thread, started, choice, prompt(tree, branch))
      await nameThread(codex, thread, name)
      return { id: thread, choice, warning: build.warning(started.sandbox, made?.warning), hasRemote: !!branch?.remote }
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
      updateGpt(worker, { brief: worker.brief })
      return { message: `${worker.name} is still working and has it now`, warning: '' }
    }
    const choice = wanted && (await choiceFor(codex, wanted))
    // A refused resume must leave both the current and previous reports in place.
    const { before, build, opened } = await load(codex, worker)
    await begin(() => say(codex, worker.thread, opened, choice, text + whenStopped))
    updateGpt(worker, { brief: worker.brief, ...(wanted && { size: wanted.size }), isClosed: false })
    await nameThread(codex, worker.thread, worker.name)
    const result = `${worker.name} goes on${choice ? `\nAstra: ${inWords(choice)}.${before && ` Before: ${before}.`}` : ''}`
    return { message: result, warning: build.warning(opened.sandbox) }
  })

/** A terminal can send the next turn itself, so an idle session needs the same checks as a resume. */
export const wakeGpt = async (worker: Gpt) =>
  withCodex(async codex => {
    const status = !worker.isClosed && (await statusIn(codex, worker.thread)).type
    try {
      if (status !== 'active') await load(codex, worker, status === 'idle')
      if (worker.isClosed) await nameThread(codex, worker.thread, worker.name)
      return true
    } catch (error) {
      if (error instanceof Stop) return false
      throw error
    }
  })

/** Reading stored messages never attaches a client that could start work with stale rights. */
export const transcript = (threadId: string) =>
  withCodex(async codex => {
    const lines: string[] = []
    let cursor: string | null = null
    do {
      const page: { data: Turn[]; nextCursor: string | null } = await codex.call('thread/turns/list', {
        threadId,
        cursor,
        sortDirection: 'asc',
        itemsView: 'full',
        deferImages: true,
      })
      for (const turn of page.data) {
        for (const item of turn.items) {
          if (item.type === 'userMessage' && item.content)
            lines.push(
              'User: ' +
                item.content
                  .filter(part => part.type === 'text')
                  .map(part => part.text)
                  .join('\n'),
            )
          if (item.type === 'agentMessage' && item.text) lines.push('Astra: ' + item.text)
        }
      }
      cursor = page.nextCursor
    } while (cursor)
    return lines.join('\n\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
  })

/**
 * Codex writes down the name of a session's rights, and its other apps refuse to open one with a name they do not know. So a closed
 * job gets the smallest ones Codex has a name for: it has read the web, and those do not keep your keys closed. More is up to you there.
 */
const freeGpt = (worker: Gpt) =>
  withCodex(async codex => {
    const threadId = worker.thread
    const loaded = (await loadedIn(codex)).includes(threadId)
    const opened = loaded ? null : (await load(codex, worker)).opened
    const config = await configFor(codex)
    if (canClose(config.windows)) {
      // Only undo a restriction we put there. Codex or the user may already have limited full access.
      const before =
        config.hasProfiles && fullAccess(config)
          ? (opened ?? (await codex.call<Opened>('thread/resume', { threadId, excludeTurns: true }).catch(() => null)))
          : null
      await codex.call('thread/settings/update', { threadId, permissions: ':read-only' })
      if (before?.sandbox && ['dangerFullAccess', 'workspaceWrite'].includes(before.sandbox.type)) {
        const profile = before.activePermissionProfile?.id
        const beforeStop = towerProfile(before, buildRights(config, [], true).settings)
          ? unrestricted
          : profile && profile !== FULL
            ? { permissions: profile }
            : { sandboxPolicy: before.sandbox }
        updateGpt(worker, { beforeStop })
      }
    }
    await nameThread(codex, threadId, worker.name, true)
  })

export const stopGpt = async (worker: Gpt) => {
  await lookAtCodex(async (codex, loaded) => {
    const { state, turn } = await stateIn(codex, worker, [])
    if (state === 'working' || state === 'blocked')
      await codex.call('turn/interrupt', { threadId: worker.thread, turnId: turn })
    // Ending the work leaves its commands running, like a dev server.
    if (loaded.includes(worker.thread)) {
      try {
        await codex.call('thread/backgroundTerminals/clean', { threadId: worker.thread })
      } catch (error) {
        // Codex cleans the terminals itself if it unloads the thread after the interrupt.
        if ((await loadedIn(codex)).includes(worker.thread)) throw error
      }
    }
  })
  const closed = { ...worker, isClosed: true }
  updateGpt(worker, { isClosed: true })
  // It is closed either way. Without this only the Chat button opens it.
  await freeGpt(closed).catch(() => {})
  return `${worker.name} is closed`
}
