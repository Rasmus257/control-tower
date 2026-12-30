// The branch of a job of Astra's. Tower makes it from the newest code and pushes it when Claude has read it, because Astra has no
// sign-in for either. Astra reads the web, so what a job left in a project is not trusted: with your sign-in git only runs from a repo
// of Tower's own, and where git has to read the project's settings, hooks or filters it runs in Codex's sandbox.
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { Branch, Gpt } from './gpt.ts'
import { CACHE, folderOf } from './home.ts'
import { firstLine, Stop } from './programs.ts'
import { git, gitPath, githubName, longGit, slowGit, tipOf } from './project.ts'
import { openPr } from './prs.ts'
import { gitInSandbox } from './sandbox.ts'

type Git = typeof slowGit
/** A hook can run all the tests of a project. */
const CHECK_MS = 20 * 60_000
const MAINS = ['origin/HEAD', 'origin/main', 'origin/master']
// Next to its commits a project can keep a list of what each one holds and comes after. Git believes it, and a job could have written it.
const NO_LIST = ['-c', 'core.commitGraph=false']

const emptyRepo = async (project: string, dir: string) => {
  const format = (await git(project, 'rev-parse', '--show-object-format')).out || 'sha1'
  return slowGit('init', '--quiet', '--bare', '--template=', `--object-format=${format}`, dir)
}

/**
 * Runs git with your sign-in from a new, empty repo of Tower's own, which only borrows the project's commits. It is in a folder that
 * is closed to Astra, so git reads no setting, hook or filter that a job could have left in the project.
 */
const withOwnRepo = async <T>(project: string, work: (git: Git, own: string) => Promise<T>) => {
  mkdirSync(CACHE, { recursive: true, mode: 0o700 })
  const own = mkdtempSync(join(CACHE, 'git-'))
  try {
    await emptyRepo(project, own)
    mkdirSync(join(own, 'objects/info'), { recursive: true })
    writeFileSync(join(own, 'objects/info/alternates'), `${await gitPath(project, 'objects')}\n`)
    // A project that holds only the newest part of its history says in this file where it ends.
    const shallow = await gitPath(project, 'shallow')
    if (existsSync(shallow)) copyFileSync(shallow, join(own, 'shallow'))
    // From the project's folder, for a remote that is a path from there. Git still reads nothing of the project: its repo is the new one.
    return await work((...args) => slowGit('-C', project, '--git-dir', own, ...NO_LIST, ...args), own)
  } finally {
    rmSync(own, { recursive: true, force: true })
  }
}

/** A remote that is a folder on this computer, as git sees it. A job can have written what is in it, and it needs no sign-in. */
const isLocal = (address: string) =>
  /^file:\/\//i.test(address) ||
  /^[a-z]:[\\/]/i.test(address) ||
  !(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) || /^[^/\\]*:/.test(address))

type Newest = { main?: string; commit?: string; taken?: string[]; why: string }
/** Gets the newest commit of the main branch on the remote into the project, and says which names like the job's are taken there. */
const getNewest = (project: string, address: string, job: string, known: string[]) =>
  withOwnRepo<Newest>(project, async (own, dir) => {
    const listed = await own('ls-remote', '--symref', address, 'HEAD', `refs/heads/${job}*`)
    if (!listed.ok) return { why: listed.err }
    const main = listed.out.match(/^ref: refs\/heads\/(\S+)\tHEAD$/m)?.[1]
    const taken = [...listed.out.matchAll(/\trefs\/heads\/(\S+)$/gm)].map(([, name]) => name!)
    // A remote with nothing on it yet has nothing newer.
    if (!/\tHEAD$/m.test(listed.out)) return { taken, why: '' }
    const got = await own(
      ...['-c', 'fetch.unpackLimit=1', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false'],
      ...['fetch', '--quiet', '--no-tags', '--no-recurse-submodules'],
      ...known.map(commit => `--negotiation-tip=${commit}`),
      address,
      main ? `refs/heads/${main}` : 'HEAD',
    )
    if (!got.ok) return { main, taken, why: got.err }
    const commit = (await own('rev-parse', '--verify', '--quiet', 'FETCH_HEAD^{commit}')).out
    // What came is one file of commits with its index. In the project's own folder of those, git finds it without being told.
    const [from, to] = [join(dir, 'objects/pack'), join(await gitPath(project, 'objects'), 'pack')]
    const files = existsSync(from) ? readdirSync(from) : []
    mkdirSync(to, { recursive: true })
    // The index last: with it there, git reads the file it belongs to.
    for (const file of [
      ...files.filter(name => !name.endsWith('.idx')),
      ...files.filter(name => name.endsWith('.idx')),
    ])
      if (!existsSync(join(to, file))) copyFileSync(join(from, file), join(to, file))
    return { main, commit, taken, why: '' }
  })

const AS_STORED = ['--no-ext-diff', '--no-textconv']
/**
 * What a push of this commit adds, for Claude to read: the change as a whole, and then each commit, because all of them are pushed.
 * Git reads it from Tower's own repo, so nothing a job left in the project decides what is shown: not the files in the folder, not
 * where main is now, not a setting, not another commit put in the place of one. `unseen` is what git does not show.
 */
export const changesBetween = (project: string, { from, remote, isFromRemote }: Branch, commit: string) =>
  withOwnRepo(project, async (own, dir) => {
    if (commit === from) return { diff: '', unseen: [] }
    // The project's store of commits can hold one text under the name of another, and git does not notice: Claude would read what is
    // not pushed. So all that the review reads is copied, and git names each part of the copy after what is in it.
    const cannot = (why: string) => new Stop(`git cannot show what the commit holds: ${why || 'nothing was copied'}`)
    // The copy ends at the commit the job began at, with all its files. Git is told that nothing comes before that one.
    appendFileSync(join(dir, 'shallow'), `${from}\n`)
    const base = join(dir, 'objects/pack/pack')
    const what = ['pack-objects', '--revs', '-q', base]
    const packed = await longGit(`${commit}\n${from}\n`, '--git-dir', dir, ...NO_LIST, ...what)
    if (!/^[0-9a-f]{40,64}$/.test(packed.out)) throw cannot(packed.err)
    const pack = `${base}-${packed.out}`
    for (const made of ['idx', 'rev']) rmSync(`${pack}.${made}`, { force: true })
    rmSync(join(dir, 'objects/info/alternates'))
    const named = await longGit('', '--git-dir', dir, 'index-pack', `${pack}.pack`)
    if (!named.ok) throw cannot(named.err)
    const range = `${from}..${commit}`
    const listed = await own('rev-list', '--parents', range)
    const commits = listed.out.split('\n').flatMap(line => (line ? [line.split(' ')] : []))
    if (listed.ok && commits.length === 0) return { diff: '', unseen: [] }
    const log = (...how: string[]) => own('log', '--reverse', '--no-show-signature', ...AS_STORED, ...how, range, '--')
    const [whole, each, counts] = await Promise.all([
      own('diff', ...AS_STORED, from, commit, '--'),
      log('--format=commit %H by %an <%ae>%n%B', commits.length > 1 ? '--patch' : '--no-patch'),
      log('--format=', '--numstat'),
    ])
    const failed = [listed, whole, each, counts].find(({ ok }) => !ok)
    if (failed) throw cannot(failed.err)
    const hidden = [
      ...new Set(counts.out.split('\n').flatMap(line => (line.startsWith('-\t-\t') ? [line.slice(4)] : []))),
    ]
    // One parent each, down to the commit the job began at. Git shows no change for a commit with two, and all before another start.
    const isOneLine = commits.every(row => row.length === 2) && commits.at(-1)![1] === from
    return {
      diff: `${whole.out}\n\nITS COMMITS, oldest first:\n${each.out}`,
      unseen: [
        // A push sends all that the remote does not have, so also what came before a start that is only on this computer. Not to a
        // folder here: that push has the rights of the job and no more.
        !isFromRemote &&
          !isLocal(remote) &&
          'the remote may not have the commit the job began at, and what came before it is pushed too',
        !isOneLine && 'its commits do not go back in one line to where the job began',
        hidden.length > 0 &&
          `git shows no content of ${hidden.slice(0, 5).join(', ')}${hidden.length > 5 ? ` and ${hidden.length - 5} more` : ''}`,
      ].filter(Boolean) as string[],
    }
  })

/**
 * Git in the project, in the sandbox. What a job cannot write in is opened for this one command: the project's own .git, and the
 * file by that name in the worktree, which says where its branch is.
 */
const inProject = async (project: string, tree: string, ...args: string[]) =>
  gitInSandbox(
    project,
    [tree],
    [dirname(await gitPath(project, 'config')), join(tree, '.git')],
    ['-C', project, ...args],
  )

/** Takes away a worktree and a branch that Tower just made, when the job did not start after all. Without force, so never one with work in it. */
export const dropTree = async (project: string, tree: string, branch: string) => {
  await inProject(project, tree, 'worktree', 'remove', tree).catch(() => {})
  await inProject(project, tree, 'branch', '-D', branch).catch(() => {})
}

export type NewTree = {
  branch: string
  remote: string
  base: string
  from: string
  isFromRemote: boolean
  warning: string
}
/**
 * Makes a job's worktree, on a branch of its own from the newest code. Tower does this and not Astra, which has no sign-in to fetch
 * with. Nothing when the project has no commit yet, and without a branch when it could not be made: then Astra makes its own, as before.
 */
export const newTree = async (project: string, tree: string, job: string): Promise<NewTree | null> => {
  if (!(await git(project, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}')).ok) return null
  // Where it is pushed to later is decided now, before the job can change it. An address that starts with a dash would be read as a flag.
  const addressOf = async (...how: string[]) => {
    const address = firstLine((await git(project, 'remote', 'get-url', ...how, 'origin')).out)
    return address.startsWith('-') ? '' : address
  }
  const [remote, source] = [await addressOf('--push'), await addressOf()]
  const mains: string[] = []
  for (const main of MAINS) {
    const { ok, out } = await git(project, 'rev-parse', '--abbrev-ref', main)
    if (ok) mains.push(out)
  }
  const known = (await git(project, 'rev-parse', 'HEAD', ...mains)).out.split('\n').filter(Boolean)
  // What is in a folder on this computer a job can have written, so git is not sent there with your rights. The push there runs in the sandbox.
  const isFolder = source !== '' && isLocal(source)
  const newest = source && !isFolder ? await getNewest(project, source, job, [...new Set(known)]) : null
  const isTaken = async (branch: string) =>
    newest?.taken?.includes(branch) ||
    (await git(project, 'for-each-ref', `refs/heads/${branch}`, `refs/remotes/origin/${branch}`)).out !== ''
  let branch = job
  for (let n = 2; await isTaken(branch); n++) branch = `${job}-${n}`
  // The checkout runs the project's hooks and filters, so it happens in the sandbox. Git fills the folder, Tower makes it.
  mkdirSync(tree, { recursive: true })
  // Which commit it starts at is decided here. Making the worktree runs the project's hooks, and one could move the new branch.
  const at = await git(project, 'rev-parse', '--verify', '--quiet', `${newest?.commit || mains[0] || 'HEAD'}^{commit}`)
  const start = at.out
  const made = await inProject(
    project,
    tree,
    'worktree',
    'add',
    '--quiet',
    '--no-track',
    '-b',
    branch,
    tree,
    start,
  ).catch((error: Error) => ({ err: error.message }))
  // A hook of the project that fails makes git say no with the worktree made, so what is there counts.
  if (!start || (await tipOf(project, branch)) !== start || !existsSync(join(tree, '.git'))) {
    await dropTree(project, tree, branch)
    if (existsSync(tree) && readdirSync(tree).length === 0) rmdirSync(tree)
    const why = made.err || 'its branch is not at the commit Tower chose'
    const warning = `Tower could not make the worktree in Codex's sandbox (${why}), so Astra makes its own, and nothing is pushed for this job.`
    return { branch: '', remote: '', base: '', from: '', isFromRemote: false, warning }
  }
  return {
    branch,
    remote,
    base: newest?.main || (mains[0] ?? '').replace(/^origin\//, ''),
    from: start,
    isFromRemote: start === newest?.commit && remote === source,
    warning: newest?.why
      ? `Could not get the newest code (${newest.why}), so it builds on what this computer has.`
      : isFolder
        ? 'Its remote is a folder on this computer, so Tower did not fetch from it, and the job builds on what this computer has.'
        : '',
  }
}

/**
 * The project's own check before a push, its pre-push hook. Astra can have rewritten it, so it runs where Astra ran: in Codex's
 * sandbox, without your keys. It is a push that sends nothing, to an empty repo, so the hook gets what a real push gives it.
 */
const rehearse = async ({ name, cwd, project, tree, branch }: Gpt, commit: string) => {
  const empty = mkdtempSync(join(tmpdir(), 'tower-'))
  try {
    await emptyRepo(project!, empty)
    // Hooks look at the remote's name, so the empty repo is called origin. Where origin has a push address of its own, git would push
    // to both, so there it goes by its path.
    const isNamed = !(await git(tree, 'config', '--get', 'remote.origin.pushurl')).ok
    const named = isNamed ? ['-c', `remote.origin.url=${empty}`, '-c', `remote.origin.pushurl=${empty}`] : []
    const what = ['push', '--dry-run', isNamed ? 'origin' : empty, `${commit}:refs/heads/${branch!.name}`]
    const { ok, err } = await gitInSandbox(cwd, [folderOf(name), tree], [], ['-C', tree, ...named, ...what], CHECK_MS)
    // A hook that says nothing leaves only git's own line, which names the empty repo and nothing of use.
    const said = /^error: failed to push/.test(err) ? '' : `: ${err}`
    if (!ok) throw new Stop(`the project's own check before a push, its pre-push hook, failed in the sandbox${said}`)
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
}

/** Pushes one commit to the job's own branch. Never with force, and never onto a branch that was on the remote already. */
const send = async ({ name: job, cwd, project, tree, branch }: Gpt, commit: string) => {
  const { name, remote, pushed } = branch!
  const ref = `refs/heads/${name}`
  const go = async (push: Git, address: string, more = '') => {
    const there = await push('ls-remote', address, ref)
    if (!there.ok) throw new Stop(there.err + more)
    const at =
      there.out
        .split('\n')
        .find(line => line.endsWith(`\t${ref}`))
        ?.split('\t')[0] ?? ''
    if (at === commit) return
    // Without force git still moves a branch forward, so never one that this job did not push itself, like main.
    if (at && at !== pushed) throw new Stop(`the remote has a branch ${name} that this job did not push`)
    const sent = await push('push', '--porcelain', '--no-verify', address, `${commit}:${ref}`)
    // Git's own line for a branch it did not take, like one that no longer holds what was pushed before.
    const refused = sent.out.match(/^!\t.*\t(.+)$/m)?.[1]
    if (!sent.ok) throw new Stop((refused ? `the remote did not take the branch ${name}: ${refused}` : sent.err) + more)
  }
  if (!isLocal(remote)) return withOwnRepo(project!, own => go(own, remote))
  // A folder on this computer has hooks of its own that a push starts, and a job can have written them. That push needs no sign-in,
  // so it runs with the rights of the job and no more: a hook the job left then writes nowhere new, the remote's folder included.
  const folder = resolve(project!, /^file:/i.test(remote) ? fileURLToPath(remote) : remote)
  const why =
    '. The remote is a folder on this computer, so the push ran in the sandbox, which writes only where the job may'
  return go((...args) => gitInSandbox(cwd, [folderOf(job), tree], [], ['-C', tree, ...args]), folder, why)
}

/**
 * GitHub tells a person when a text names them with @, also when the @ is written as a code, and workers never message anyone.
 * Astra's words also go no further than GitHub takes.
 */
const asText = (text: string, most: number) =>
  text
    .replace(/&(#0*64|#x0*40|commat);/gi, '@')
    .replace(/(^|[^\w`/])@(?=\w)/g, '$1@\u200b')
    .slice(0, most)

/**
 * Pushes the commit that Claude reviewed, and opens its PR. `words` is what Astra wrote for the PR, the title on the first line.
 * When nothing could be pushed it throws one plain line, and the work stays where it is.
 */
export const deliver = async (gpt: Gpt, words: string) => {
  const { name, project, tree, branch } = gpt
  if (!project || !branch?.remote) throw new Stop(`${name} has no branch that Tower pushes`)
  if (!existsSync(tree)) throw new Stop(`the worktree of ${name} is gone: ${tree}`)
  const commit = await tipOf(project, branch.name)
  if (!commit) throw new Stop(`${name} has no commit on its branch ${branch.name}`)
  if (commit !== branch.reviewed)
    throw new Stop(
      `${name} committed after Claude's last review, and only a reviewed commit is pushed. Run: review ${name}`,
    )
  if (commit !== branch.pushed) {
    await rehearse(gpt, commit)
    await send(gpt, commit)
  }
  const pushed = `Tower pushed its branch ${branch.name}`
  // A folder on this computer is no server, also when its path reads like GitHub's address.
  const repo = isLocal(branch.remote) ? '' : githubName(branch.remote)
  if (!repo) return { commit, pr: '', words: `${pushed}. Its remote is not on GitHub, so there is no PR.` }
  const [title = '', ...text] = words.split('\n')
  const body = asText(text.join('\n').trim(), 60_000)
  const opened = await openPr(repo, branch.name, branch.base, asText(title.trim() || name, 250), body).catch(
    (error: Error) => error,
  )
  if (typeof opened === 'string') return { commit, pr: opened, words: `${pushed}. PR: ${opened}` }
  return {
    commit,
    pr: '',
    words: `${pushed}, but could not open the PR: ${firstLine(opened.message)}. To try again: push ${name}`,
  }
}
