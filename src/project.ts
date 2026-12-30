// Which project a folder belongs to. The folder a chat is opened in decides what its Tower may see.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

import { HOME, real, slash } from './home.ts'
import { findGit, firstLine, run, Stop } from './programs.ts'

export type Scope = {
  /** The project's folder name, empty for all projects. */
  name: string
  dir: string
  /** owner/name on GitHub. */
  repo: string
}
const ALL: Scope = { name: '', dir: '', repo: '' }

/** So two spellings of one folder are equal. The slash at the end keeps website out of web. */
const comparable = (dir: string) => {
  const path = slash(dir).replace(/\/?$/, '/')
  return process.platform === 'linux' ? path : path.toLowerCase()
}
export const isInside = (path: string, dir: string) => comparable(path).startsWith(comparable(dir))
export const isSame = (one: string, other: string) => comparable(real(one)) === comparable(real(other))

export const GIT = findGit()
// With GIT_DIR and the like set, git would answer about another folder than the one it is asked about. It never stops to ask for a password.
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))),
  GIT_TERMINAL_PROMPT: '0',
}
// A project that is only partly on this computer fetches the rest when git looks at it, with a program that its settings name.
const LOOK = { ...env, GIT_NO_LAZY_FETCH: '1' }
// A project's own settings can name programs that git starts by itself, and Tower also looks at projects you do not trust yet.
const RUN_NOTHING = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null']
const gitWith =
  (options: { env: NodeJS.ProcessEnv; timeout?: number }) =>
  async (...args: string[]) =>
    GIT ? run(GIT, [...RUN_NOTHING, ...args], options) : { ok: false, out: '', err: 'git not found' }
/** Over the network, or with a whole checkout to write, so it gets more time. */
export const slowGit = gitWith({ env, timeout: 2 * 60_000 })
const look = gitWith({ env: LOOK })
export const git = (dir: string, ...args: string[]) => look('-C', dir, ...args)

/** owner/name, for a remote on github.com or an SSH name for it like github-work. Another server's names stay on this computer. */
export const githubName = (remote: string) =>
  remote
    .replace(/(\.git)?\/?$/, '')
    .match(/^(?:\w+:\/\/)?(?:[^@/]+@)?(?:[\w-]+\.)*github(?:\.com|[^./:]*)(?::\d+)?[:/]([\w.-]+\/[\w.-]+)$/i)?.[1] ?? ''

/** The top folder of the git project a folder is in, empty when it is in none. Git is not asked: its settings can name any folder. */
export const topOf = (dir: string) => {
  if (!existsSync(dir)) return ''
  let top = real(dir)
  while (!existsSync(join(top, '.git'))) {
    if (dirname(top) === top) return ''
    top = dirname(top)
  }
  return slash(top)
}

/** Two checkouts of one repo count as one project. */
export const repoOf = async (dir: string) => githubName((await git(dir, 'remote', 'get-url', 'origin')).out)

/** The first one is the project itself, the rest are its worktrees. */
const checkoutsOf = async (dir: string) =>
  (await git(dir, 'worktree', 'list', '--porcelain')).out
    .split('\n')
    .filter(line => line.startsWith('worktree '))
    .map(line => slash(line.slice('worktree '.length).trim()))

/** The project that a worktree is from. Empty when the project does not list this folder as one, whatever the folder itself says. */
export const originalOf = async (top: string) => {
  const [project = ''] = top ? await checkoutsOf(top) : []
  if (!project || isSame(project, top)) return ''
  return (await checkoutsOf(project)).slice(1).some(tree => isSame(tree, top)) ? project : ''
}

const timesIn = (text: string, path: string) => {
  let times = 0
  for (let at = text.indexOf(path); at !== -1; at = text.indexOf(path, at + path.length))
    if (!/[\w-]/.test(text[at + path.length] ?? '')) times++
  return times
}

/** Where a new worktree goes: in the folder the project has most of them in, or in one next to it. */
export const treePlace = async (project: string, job: string) => {
  const parents = (await checkoutsOf(project))
    .slice(1)
    .map(tree => slash(dirname(tree)))
    .filter(dir => isInside(dir, project) || !dir.includes('/.'))
  const times = (dir: string) => parents.filter(one => one === dir).length
  const place = `${parents.sort((a, b) => times(b) - times(a))[0] ?? `${project}-worktrees`}/${job}`
  let free = place
  for (let n = 2; existsSync(free); n++) free = `${place}-${n}`
  return free
}

const MAINS = ['origin/HEAD', 'origin/main', 'origin/master']

/** The commit a branch is at, empty when there is no such branch. */
export const tipOf = async (dir: string, branch: string) => {
  const { out } = await git(dir, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`)
  return /^[0-9a-f]{40,64}$/.test(out) ? out : ''
}

/** Where a project keeps something of git's, like `objects` or `hooks/pre-push`, by its own settings. Asking runs nothing. */
export const gitPath = async (dir: string, name: string) => {
  const { out } = GIT ? await run(GIT, ['-C', dir, 'rev-parse', '--git-path', name], { env: LOOK }) : { out: '' }
  return out && resolve(dir, out)
}

export type NewTree = { branch: string; remote: string; base: string; warning: string }
/**
 * Makes a job's worktree, on a branch of its own from the newest code. Tower does this and not Astra, which has no sign-in to fetch
 * with. Nothing when the project has no commit yet.
 */
export const newTree = async (project: string, tree: string, job: string): Promise<NewTree | null> => {
  if (!(await git(project, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}')).ok) return null
  // Where it is pushed to later is decided now, before the job can change it. An address that starts with a dash would be read as a flag.
  const address = firstLine((await git(project, 'remote', 'get-url', '--push', 'origin')).out)
  const remote = address.startsWith('-') ? '' : address
  const fetched = remote ? await slowGit('-C', project, 'fetch', '--quiet', '--no-recurse-submodules', 'origin') : null
  let from = ''
  for (const main of remote ? MAINS : []) {
    const { ok, out } = await git(project, 'rev-parse', '--abbrev-ref', main)
    if (!ok) continue
    from = out
    break
  }
  const isTaken = async (branch: string) =>
    (await git(project, 'for-each-ref', `refs/heads/${branch}`, `refs/remotes/origin/${branch}`)).out !== ''
  let branch = job
  for (let n = 2; await isTaken(branch); n++) branch = `${job}-${n}`
  const made = await slowGit('-C', project, 'worktree', 'add', '--quiet', '--no-track', '-b', branch, tree, from || 'HEAD')
  if (!made.ok) throw new Stop(`could not make a worktree for ${job}: ${made.err}`)
  return {
    branch,
    remote,
    base: from.replace(/^origin\//, ''),
    warning:
      fetched && !fetched.ok
        ? `Could not get the newest code (${fetched.err}), so it builds on what this computer has.`
        : '',
  }
}

/** Takes away a worktree and a branch that Tower just made, when the job did not start after all. Without force, so never one with work in it. */
export const dropTree = async (project: string, tree: string, branch: string) => {
  await git(project, 'worktree', 'remove', tree)
  await git(project, 'branch', '-D', branch)
}

const NOT_WRITTEN = ['*.lock', '*package-lock.json', '*pnpm-lock.yaml'].map(name => `:(exclude)${name}`)
const ONLY_READ = ['--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty']
/** All that is different from the main branch, committed or not. With a commit, only what that commit holds. */
export const changesIn = async (dir: string, commit = '') => {
  let base = 'HEAD'
  for (const main of [...MAINS, 'main', 'master']) {
    const { ok, out } = await git(dir, 'merge-base', commit || 'HEAD', main)
    if (!ok) continue
    base = out
    break
  }
  const [diff, added] = await Promise.all([
    git(dir, 'diff', ...ONLY_READ, base, ...(commit ? [commit] : []), '--', '.', ...NOT_WRITTEN),
    commit ? { out: '' } : git(dir, 'ls-files', '--others', '--exclude-standard'),
  ])
  return [diff.out, added.out && `New files that are not in git yet:\n${added.out}`].filter(Boolean).join('\n\n')
}

/** So many times more than any other, or it is not clear. */
const CLEAR_LEAD = 4
/**
 * The name of the worktree a worker is in, from what it wrote. Claude Code does not say, but workers use its full path in all they do.
 * Empty when it is not clear: one that only looked around has named others too.
 */
export const worktreeOf = async (dir: string, written: string) => {
  // It writes C:\\wt\\fix, C:/wt/fix, /c/wt/fix or ~/wt/fix for the same folder, so the drive is left out.
  const home = slash(homedir())
    .toLowerCase()
    .replace(/^[a-z]:/, '')
  const text = written
    .replace(/\\+/g, '/')
    .toLowerCase()
    .replace(/(~|\$home)\//g, `${home}/`)
  const [most, next] = (await checkoutsOf(dir))
    .slice(1)
    .map(path => ({ name: basename(path), times: timesIn(text, path.toLowerCase().replace(/^[a-z]:/, '')) }))
    .sort((a, b) => b.times - a.times)
  return most && most.times - (next?.times ?? 0) >= CLEAR_LEAD ? most.name : ''
}

const projectsIn = (dir: string) =>
  readdirSync(dir, { withFileTypes: true })
    .filter(one => !one.isFile() && existsSync(join(dir, one.name, '.git')))
    .map(one => join(dir, one.name))

/** All projects in Tower's own folder, above it, and in any folder that projects lie in. Anywhere else that project only. */
export const scopeOf = async (folder: string): Promise<Scope> => {
  if (isInside(HOME, folder) || isInside(folder, HOME)) return ALL
  const top = topOf(folder)
  if (!top && projectsIn(folder).length > 0) return ALL
  const dir = top || slash(folder)
  return { name: basename(dir), dir, repo: await repoOf(dir) }
}

// All of them, because a PR from a fork goes to the original. Read from the file: asking git takes half a second for 60 projects.
const remotesOf = async (dir: string) => {
  const file = join(dir, '.git/config')
  if (!existsSync(file)) return [await repoOf(dir)] // A worktree has its settings in the project it is from.
  return [...readFileSync(file, 'utf8').matchAll(/^\s*url\s*=\s*(\S+)/gim)].map(([, remote]) => githubName(remote!))
}

/** The GitHub accounts that the projects on this computer come from. Empty when it is not clear where those projects are. */
export const ownersNear = async (folder: string) => {
  // Projects can lie next to Tower's folder too, but a home folder with one repo in it says nothing about the rest.
  const dir = [folder, dirname(HOME)].find(
    one => comparable(one) !== comparable(homedir()) && projectsIn(one).length > 0,
  )
  const remotes = dir ? await Promise.all(projectsIn(dir).map(remotesOf)) : []
  return [...new Set(remotes.flat().map(name => name.split('/')[0]!.toLowerCase()))].filter(Boolean).sort()
}

/** In the project's folder, or in another checkout of the same repo. */
export const belongs = async (dir: string, scope: Scope, repo = repoOf) =>
  !scope.dir ||
  isInside(dir, scope.dir) ||
  (scope.repo !== '' && (await repo(dir)).toLowerCase() === scope.repo.toLowerCase())
