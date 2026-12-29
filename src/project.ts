// Which project a folder belongs to. The folder a chat is opened in decides what its Tower may see.
import { existsSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'

import { HOME, slash } from './home.ts'
import { findGit, run } from './programs.ts'

export type Scope = {
  /** The project's folder name, empty for all projects. */
  name: string
  dir: string
  /** owner/name on GitHub. */
  repo: string
}
const ALL: Scope = { name: '', dir: '', repo: '' }

const closed = (path: string) => slash(path).toLowerCase().replace(/\/?$/, '/')
export const isInside = (path: string, dir: string) => closed(path).startsWith(closed(dir))

const GIT = findGit()
const git = async (dir: string, ...args: string[]) => GIT ? run(GIT, ['-C', dir, ...args]) : { ok: false, out: '', err: 'git not found' }

/** owner/name, for a remote on github.com or an SSH name for it like github-work. Another server's names stay on this computer. */
export const githubName = (remote: string) =>
  remote.replace(/(\.git)?\/?$/, '').match(/^(?:\w+:\/\/)?(?:[^@/]+@)?(?:[\w-]+\.)*github(?:\.com|[^./:]*)(?::\d+)?[:/]([^/:]+\/[^/]+)$/i)?.[1] ?? ''

/** The top folder of the git project a folder is in, empty when it is in none. */
export const topOf = async (dir: string) => slash((await git(dir, 'rev-parse', '--show-toplevel')).out)

/** Two checkouts of one repo count as one project. */
export const repoOf = async (dir: string) => githubName((await git(dir, 'remote', 'get-url', 'origin')).out)

const worktreesOf = async (dir: string) => (await git(dir, 'worktree', 'list', '--porcelain')).out.split('\n')
  .filter(line => line.startsWith('worktree ')).map(line => slash(line.slice('worktree '.length).trim())).slice(1) // The first one is the project itself.

const timesIn = (text: string, path: string) => {
  let times = 0
  for (let at = text.indexOf(path); at !== -1; at = text.indexOf(path, at + path.length)) if (!/[\w-]/.test(text[at + path.length] ?? '')) times++
  return times
}

const LOOKED = 4
/**
 * The name of the worktree a worker is in, from its log. Claude Code does not say, but workers write its full path in all they do.
 * Empty when it is not clear: one that only looked at the list has named each of them a few times.
 */
export const worktreeOf = async (dir: string, log: string) => {
  // A log has C:\\wt\\fix, C:/wt/fix and /c/wt/fix for the same folder, so the drive is left out.
  const text = log.replace(/\\+/g, '/').toLowerCase()
  const [most, next] = (await worktreesOf(dir))
    .map(path => ({ name: basename(path), times: timesIn(text, path.toLowerCase().replace(/^[a-z]:/, '')) })).sort((a, b) => b.times - a.times)
  return most && most.times - (next?.times ?? 0) >= LOOKED ? most.name : ''
}

const holdsProjects = (dir: string) => readdirSync(dir, { withFileTypes: true }).some(one => one.isDirectory() && existsSync(join(dir, one.name, '.git')))

/** All projects in Tower's own folder, above it, and in any folder that projects lie in. Anywhere else that project only. */
export const scopeOf = async (folder: string): Promise<Scope> => {
  if (isInside(HOME, folder) || isInside(folder, HOME)) return ALL
  const top = await topOf(folder)
  if (!top && holdsProjects(folder)) return ALL
  const dir = top || slash(folder)
  return { name: basename(dir), dir, repo: await repoOf(dir) }
}

/** In the project's folder, or in another checkout of the same repo. */
export const belongs = async (dir: string, scope: Scope, repo = repoOf) =>
  !scope.dir || isInside(dir, scope.dir) || (scope.repo !== '' && (await repo(dir)).toLowerCase() === scope.repo.toLowerCase())
