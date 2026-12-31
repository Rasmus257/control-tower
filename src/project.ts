// Which project a folder belongs to. The folder a chat is opened in decides what its Tower may see.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

import { isJobName } from './board.ts'
import { HOME, readCache, real, saveCache, slash } from './home.ts'
import { findGit, run } from './programs.ts'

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

const GIT = findGit()
// With GIT_DIR and the like set, git would answer about another folder than the one it is asked about. It never stops to ask for a
// password. A project that is only partly on this computer would fetch the rest when git looks at it, with a program its settings name.
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))),
  GIT_TERMINAL_PROMPT: '0',
  GIT_NO_LAZY_FETCH: '1',
}
// A project's own settings can name programs that git starts by itself, and Tower also looks at projects you do not trust yet.
const RUN_NOTHING = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null']
const gitWith =
  (more: { timeout?: number; input?: string } = {}) =>
  async (...args: string[]) => {
    if (!GIT) return { ok: false, out: '', err: 'git not found' }
    const { err, ...rest } = await run(GIT, [...RUN_NOTHING, ...args], { env, ...more })
    // A remote's address can hold a password, and what failed is shown to you and to Claude.
    return { ...rest, err: err.replace(/\/\/[^/@\s]+@/g, '//') }
  }
/** Over the network, so it gets more time. */
export const slowGit = gitWith({ timeout: 2 * 60_000 })
/** Over all the files of a commit, so it gets still more time. Git reads `input`. */
export const longGit = (input: string, ...args: string[]) => gitWith({ timeout: 10 * 60_000, input })(...args)
const look = gitWith()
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

/** The commit a branch is at, empty when there is no such branch. */
export const tipOf = async (dir: string, branch: string) => {
  const { out } = await git(dir, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`)
  return /^[0-9a-f]{40,64}$/.test(out) ? out : ''
}

/** Where a project keeps something of git's, like `objects`. */
export const gitPath = async (dir: string, name: string) => {
  const { out } = await git(dir, 'rev-parse', '--git-path', name)
  return out && resolve(dir, out)
}

const NOT_WRITTEN = ['*.lock', '*package-lock.json', '*pnpm-lock.yaml'].map(name => `:(exclude)${name}`)
const ONLY_READ = ['--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty']
/** All that is different from the main branch, committed or not. */
export const changesIn = async (dir: string) => {
  let base = 'HEAD'
  for (const main of ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) {
    const { ok, out } = await git(dir, 'merge-base', 'HEAD', main)
    if (!ok) continue
    base = out
    break
  }
  const [diff, added] = await Promise.all([
    git(dir, 'diff', ...ONLY_READ, base, '--', '.', ...NOT_WRITTEN),
    git(dir, 'ls-files', '--others', '--exclude-standard'),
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

export const projectName = async (dir: string) => {
  const top = topOf(dir)
  return basename((await originalOf(top)) || top || dir).replaceAll('|', '/')
}

type Origin = { cwd: string; project: string; from: string[] }
const originOf = (name: string) => {
  const job = isJobName(name) ? readCache<Origin>(`from-${name}.json`) : null
  return job && typeof job.cwd === 'string' && typeof job.project === 'string' && Array.isArray(job.from) ? job : null
}
const scopeKeys = ({ dir, repo }: Scope) => (dir ? [comparable(dir), repo.toLowerCase()].filter(Boolean) : [])

/** A new job can reuse a name. Only a resume keeps the projects that sent it before. */
export const rememberFrom = async (name: string, cwd: string, project?: string) => {
  const scope = await scopeOf(process.cwd())
  const old = !project && originOf(name)
  const previous = old && isSame(old.cwd, cwd) ? old.from : []
  const from = [...new Set([...previous, ...scopeKeys(scope)])]
  saveCache(`from-${name}.json`, { cwd, project: project ?? (await projectName(cwd)), from })
}

export const sentFrom = (name: string, scope: Scope) => {
  const job = originOf(name)
  return job && scopeKeys(scope).some(key => job.from.includes(key)) ? job : undefined
}
