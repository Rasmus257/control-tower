// The branch of a job of Astra's. Tower makes it from the newest code and pushes it when Claude has read it, because Astra has no
// sign-in for either. Astra reads the web, so what a job left in a project is not trusted: with your sign-in git only runs from a repo
// of Tower's own, and where git has to read the project's settings, hooks or filters it runs in Codex's sandbox.
import {
  appendFileSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { Branch, Gpt } from './gpt.ts'
import { CACHE, folderOf, slash } from './home.ts'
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

const emptyRepo = async (project: string, dir: string, run: Git = slowGit) => {
  const format = (await git(project, 'rev-parse', '--show-object-format')).out || 'sha1'
  return run('init', '--quiet', '--bare', '--template=', `--object-format=${format}`, dir)
}

/** The commit ids in a file of the project's git folder. A job can have put a link to another file there, so nothing else is taken. */
const idsIn = (file: string) => {
  try {
    const opened = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const lines = fstatSync(opened).isFile() ? readFileSync(opened, 'utf8').split(/\r?\n/) : []
      return lines.filter(line => /^[0-9a-f]{40,64}$/.test(line))
    } finally {
      closeSync(opened)
    }
  } catch {
    return []
  }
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
    const ends = idsIn(await gitPath(project, 'shallow'))
    if (ends.length > 0) writeFileSync(join(own, 'shallow'), ends.map(id => `${id}\n`).join(''))
    // Git stands in its own repo, not in the project: there it finds no program, nested repo or setting that a job left.
    return await work((...args) => slowGit('-C', own, '--git-dir', own, ...NO_LIST, ...args), own)
  } finally {
    rmSync(own, { recursive: true, force: true })
  }
}

/** A remote that is a folder on this computer, as git sees it. A job can have written what is in it, and it needs no sign-in. */
const isLocal = (address: string) =>
  /^file:\/\//i.test(address) ||
  /^[a-z]:[\\/]/i.test(address) ||
  !(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) || /^[^/\\]*:/.test(address))

/**
 * owner/name, only for an address that is github.com itself in one of the forms GitHub gives. Stricter than githubName, which also
 * takes an SSH name: this one decides what is pushed without Claude reading it, so no address that git could read as another server.
 */
const onGitHub = (address: string) =>
  address
    .match(
      /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/,
    )?.[1]
    ?.toLowerCase() ?? ''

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

// Also what your own settings could hide or hand to a nested repo: which commit of a submodule is used is shown as its id.
const AS_STORED = ['--no-ext-diff', '--no-textconv', '--submodule=short', '--ignore-submodules=none']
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
    // A project that keeps only a part of its files here lacks some that the change does not touch. Git stops at one that it needs.
    const what = ['pack-objects', '--revs', '--missing=allow-any', '-q', base]
    const packed = await longGit(`${commit}\n${from}\n`, '-C', dir, '--git-dir', dir, ...NO_LIST, ...what)
    if (!/^[0-9a-f]{40,64}$/.test(packed.out)) throw cannot(packed.err)
    const pack = `${base}-${packed.out}`
    for (const made of ['idx', 'rev']) rmSync(`${pack}.${made}`, { force: true })
    rmSync(join(dir, 'objects/info/alternates'))
    const named = await longGit('', '-C', dir, '--git-dir', dir, 'index-pack', `${pack}.pack`)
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

const protectedFolders = (tree: string) => ['.agents', '.codex', '.aws', '.claude'].map(name => join(tree, name))
const entry = (path: string) => lstatSync(path, { throwIfNoEntry: false })

// Git can empty a sandbox root on the Mac but cannot remove the root itself.
const emptyCheckout = async (project: string, tree: string) => {
  const pointer = join(tree, '.git')
  if (!entry(pointer)?.isFile()) return false
  // Codex protects the index behind .git too. Only open it when the two pointers agree and neither is a link.
  const text = readFileSync(pointer, 'utf8')
  const target = /^gitdir: (.+)$/.exec(text.trim())?.[1]
  if (!target) return false
  const admin = resolve(tree, target)
  if (dirname(admin) !== join(project, '.git/worktrees') || realpathSync.native(admin) !== admin) return false
  const back = join(admin, 'gitdir')
  if (!entry(back)?.isFile() || resolve(admin, readFileSync(back, 'utf8').trim()) !== pointer) return false

  const at = ['-C', tree, '--git-dir', admin, '--work-tree', tree, '-c', 'core.fsmonitor=false']
  const status = await gitInSandbox(project, [], [], [
    ...at,
    '--no-optional-locks',
    'status',
    '--porcelain',
    '--ignored',
    '--untracked-files=all',
    '--ignore-submodules=none',
  ])
  if (!status.ok || status.out || realpathSync.native(tree) !== resolve(tree)) return false
  // Git can report a clean submodule and still delete ignored work inside it. Keep gitlinks out of git rm.
  const index = await gitInSandbox(project, [], [], [...at, 'ls-files', '--stage', '-z'])
  if (!index.ok || realpathSync.native(tree) !== resolve(tree)) return false
  const opened = protectedFolders(tree).filter(path => entry(path)?.isDirectory())
  const folders = new Set(opened)
  const rm = ['rm', '-r', '-q', '--ignore-unmatch', '--', '.']
  for (const row of index.out.split('\0')) {
    if (!row.startsWith('160000 ')) continue
    const path = row.slice(row.indexOf('\t') + 1)
    let dir = tree
    for (const name of path.split('/')) {
      if (!name || name === '.' || name === '..' || /[\\\uFFFD]/.test(name)) return false
      dir = join(dir, name)
      if (!entry(dir)?.isDirectory()) return false
      folders.add(dir)
    }
    if (readdirSync(dir).length) return false
    rm.push(`:(exclude,literal)${path}`)
  }
  const removed = await gitInSandbox(project, [tree], [admin, ...opened], [...at, ...rm])
  if (!removed.ok || realpathSync.native(tree) !== resolve(tree)) return false
  for (const dir of [...folders].reverse()) {
    if (!entry(dir)?.isDirectory()) continue
    if (realpathSync.native(dir) !== dir) return false
    rmdirSync(dir)
  }
  if (readdirSync(tree).join() !== '.git' || !entry(pointer)?.isFile() || readFileSync(pointer, 'utf8') !== text)
    return false
  unlinkSync(pointer)
  return true
}

/** Only undo the checkout Tower made, while it is still clean, unlocked and at its starting commit. */
export const dropTree = async (project: string, tree: string, branch: string, from?: string) => {
  const left = `Tower could not safely clean up the worktree at ${tree} and branch ${branch} in ${project}.`
  const common = join(project, '.git')
  const ref = `refs/heads/${branch}`
  const run = (...args: string[]) => gitInSandbox(project, [], [common], ['-C', project, ...args])
  try {
    if (!entry(common)?.isDirectory()) return left
    let list = await run('worktree', 'list', '--porcelain', '-z')
    // Before Git 2.36 a newline in a path cannot be told apart from a field separator.
    const sep = list.ok ? '\0' : '\n'
    if (!list.ok && !/[\r\n]/.test(tree)) list = await run('worktree', 'list', '--porcelain')
    if (!list.ok) return left
    const rows = list.out.split(sep + sep).map(row => row.split(sep))
    const own = rows.find(row => row[0] === `worktree ${slash(tree)}`)
    const start = from ?? rows[0]?.[1]?.match(/^HEAD ([0-9a-f]{40,64})$/)?.[1]
    if (!start || rows.some(row => row !== own && row.includes(`branch ${ref}`))) return left
    if (own && (!own.includes(`HEAD ${start}`) || !own.includes(`branch ${ref}`))) return left
    if (own?.some(field => field.startsWith('locked'))) return left
    const folder = entry(tree)
    if (folder) {
      if (!folder.isDirectory() || realpathSync.native(tree) !== resolve(tree)) return left
      if (readdirSync(tree).length && (!own || !(await emptyCheckout(project, tree)))) return left
      rmdirSync(tree)
    }
    // With the folder gone, Git can remove just this registration, without pruning anyone else's.
    if (own && !(await run('worktree', 'remove', tree)).ok)
      return `Check Git's worktree list for ${tree}. Tower left branch ${branch} in ${project}.`
    if (!(await run('update-ref', '--no-deref', '-d', ref, start)).ok)
      return `Tower left branch ${branch} in ${project}.`
    return ''
  } catch {
    return left
  }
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
  // Asked for by name, not looked up in a list: on a disk that does not tell My-Job from my-job, git takes the one for the other,
  // and a branch that Tower then cleans up would be yours.
  const has = async (ref: string) => (await git(project, 'rev-parse', '--verify', '--quiet', ref)).ok
  const isTaken = async (branch: string) =>
    newest?.taken?.includes(branch) ||
    (await has(`refs/heads/${branch}`)) ||
    (await has(`refs/remotes/origin/${branch}`))
  let branch = job
  for (let n = 2; await isTaken(branch); n++) branch = `${job}-${n}`
  // Choose the commit before checkout. A project hook could move the branch.
  const at = await git(project, 'rev-parse', '--verify', '--quiet', `${newest?.commit || mains[0] || 'HEAD'}^{commit}`)
  const start = at.out
  const common = dirname(await gitPath(project, 'config'))
  // Only open paths under a new folder. A pre-existing one could hold links to other places.
  mkdirSync(dirname(tree), { recursive: true })
  mkdirSync(tree)
  const made = await gitInSandbox(
    project,
    [tree],
    [common, join(tree, '.git'), ...protectedFolders(tree)],
    ['-C', project, 'worktree', 'add', '--quiet', '--no-track', '-b', branch, tree, start],
  ).catch((error: Error) => ({ ok: false, err: error.message }))
  const tip = await tipOf(project, branch)
  // A failed post-checkout hook leaves a working checkout. A failed filter can leave just a dead .git file.
  let ready = entry(tree)?.isDirectory() && entry(join(tree, '.git'))?.isFile()
  if (ready && !made.ok) {
    const check = ['-C', tree, 'rev-parse', '--verify', '--symbolic-full-name', 'HEAD']
    const head = await gitInSandbox(project, [], [], check)
    ready = head.ok && head.out === `refs/heads/${branch}`
  }
  if (!start || tip !== start || !ready) {
    if (!tip && entry(tree)?.isDirectory() && readdirSync(tree).length === 0) rmdirSync(tree)
    const left = tip || entry(tree) ? await dropTree(project, tree, branch, start) : ''
    // A hook of the project can have written the line, so it is given as what was said, not as Tower's own words.
    const why = made.err
      ? `Git or a hook of the project said: ${made.err}`
      : 'Its branch was not at the commit Tower chose.'
    if (left) throw new Stop(`${left} ${why}`)
    const warning = `Tower could not make the worktree in Codex's sandbox, so Astra makes its own, and nothing is pushed for this job. ${why}`
    return { branch: '', remote: '', base: '', from: '', isFromRemote: false, warning }
  }
  return {
    branch,
    remote,
    base: newest?.main || (mains[0] ?? '').replace(/^origin\//, ''),
    from: start,
    // Fetched from where it is pushed to: the same address, or two addresses of one repo on GitHub.
    isFromRemote:
      start === newest?.commit && (remote === source || (!!onGitHub(remote) && onGitHub(remote) === onGitHub(source))),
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
  const inSandbox = (...args: string[]) => gitInSandbox(cwd, [folderOf(name), tree], [], args, CHECK_MS)
  try {
    // Made in the sandbox too: a job writes in the folder for temporary files, and could put a link to another folder in its place.
    const made = await emptyRepo(project!, empty, inSandbox)
    if (!made.ok)
      throw new Stop(`the sandbox could not make the empty repo that the project's pre-push hook runs against`)
    // Hooks look at the remote's name, so the empty repo is called origin. Where origin has a push address of its own, git would push
    // to both, so there it goes by its path.
    const isNamed = !(await git(tree, 'config', '--get', 'remote.origin.pushurl')).ok
    const named = isNamed ? ['-c', `remote.origin.url=${empty}`, '-c', `remote.origin.pushurl=${empty}`] : []
    const what = ['push', '--dry-run', isNamed ? 'origin' : empty, `${commit}:refs/heads/${branch!.name}`]
    const { ok, err } = await inSandbox('-C', tree, ...named, ...what)
    // A hook that says nothing leaves only git's own line, which names the empty repo and nothing of use.
    const said = /^error: failed to push/.test(err) ? '' : `. The hook said: ${err}`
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
 * GitHub tells a person when a text names them with @, also when the @ or the name is written as a code, and workers never message
 * anyone. So every @ gets a sign behind it that is not seen and breaks the name. Astra's words also go no further than GitHub takes.
 */
const asText = (text: string, most: number) =>
  text
    .replace(/&(#0*64|#x0*40|commat);/gi, '@')
    .replaceAll('@', '@\u200b')
    .slice(0, most)

/**
 * Pushes the commit that Claude reviewed, and opens its PR. `words` is what Astra wrote for the PR, the title on the first line.
 * `onPushed` hears of the push as soon as the remote has it.
 * When nothing could be pushed it throws one plain line, and the work stays where it is.
 */
export const deliver = async (gpt: Gpt, words: string, onPushed: (commit: string) => void) => {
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
    // Written down before the PR step: stopped in that step, Tower would not know the branch on the remote as its own.
    onPushed(commit)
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
