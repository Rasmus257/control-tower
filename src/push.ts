// Tower pushes what Astra built and opens its PR, because Astra has no sign-in for that. Astra reads the web, so what it left in the
// project is not trusted: whatever the review said, none of it runs outside the sandbox here, and none of it is read as a setting.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { isStrong } from './astra.ts'
import { codexEnv, needCodex } from './codex.ts'
import { type Gpt, keepBranch } from './gpt.ts'
import { CACHE, folderOf } from './home.ts'
import { firstLine, run, Stop } from './programs.ts'
import { GIT, git, gitPath, githubName, slowGit, tipOf } from './project.ts'
import { openPr } from './prs.ts'
import { asFlags, rights } from './rights.ts'

/** A hook can run all the tests of a project. */
const CHECK_MS = 20 * 60_000

/**
 * The project's own check before a push, its pre-push hook. Astra can have rewritten it, so it runs where Astra ran: in Codex's
 * sandbox, without your keys. It is a push that sends nothing, to an empty repo, so the hook gets what a real push gives it.
 */
const rehearse = async ({ name, cwd, tree, branch }: Gpt) => {
  if (!existsSync(await gitPath(tree, 'hooks/pre-push'))) return
  const codex = needCodex()
  const empty = mkdtempSync(join(tmpdir(), 'tower-'))
  try {
    await slowGit('init', '--quiet', '--bare', '--template=', empty)
    // Hooks look at the remote's name, so the empty repo is called origin. Where origin has a push address of its own, git would push
    // to both, so there it goes by its path.
    const isNamed = !(await git(tree, 'config', '--get', 'remote.origin.pushurl')).ok
    const { ok, err } = await run(
      codex,
      [
        'sandbox',
        ...asFlags(rights('build', await isStrong(codex, cwd), [folderOf(name), tree])),
        '--',
        ...GIT!,
        '-C',
        tree,
        ...(isNamed ? ['-c', `remote.origin.pushurl=${empty}`] : []),
        'push',
        '--dry-run',
        isNamed ? 'origin' : empty,
        `refs/heads/${branch!.name}`,
      ],
      { cwd, env: codexEnv(), timeout: CHECK_MS },
    )
    // A hook that says nothing leaves only git's own line, which names the empty repo and nothing of use.
    const said = /^error: failed to push/.test(err) ? '' : `: ${err}`
    if (!ok) throw new Stop(`the project's own check before a push, its pre-push hook, failed in the sandbox${said}`)
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
}

/**
 * Pushes one commit to the job's own branch, with your sign-in. From a new, empty repo that only borrows the project's commits, in a
 * folder that is closed to Astra: git then reads no setting, hook or filter that Astra could have left in the project.
 */
const send = async ({ project, branch }: Gpt, commit: string) => {
  const { name, remote, pushed } = branch!
  const ref = `refs/heads/${name}`
  mkdirSync(CACHE, { recursive: true, mode: 0o700 })
  const own = mkdtempSync(join(CACHE, 'push-'))
  // From the project's folder, for a remote that is a path from there. Git still reads nothing of the project: its repo is the new one.
  const from = (...args: string[]) => slowGit('-C', project!, '--git-dir', own, ...args)
  try {
    await slowGit('init', '--quiet', '--bare', '--template=', own)
    mkdirSync(join(own, 'objects/info'), { recursive: true })
    writeFileSync(join(own, 'objects/info/alternates'), `${await gitPath(project!, 'objects')}\n`)
    const there = await from('ls-remote', remote, ref)
    if (!there.ok) throw new Stop(there.err)
    const at = there.out.split('\n').find(line => line.endsWith(`\t${ref}`))?.split('\t')[0] ?? ''
    if (at === commit) return
    // Without force git still moves a branch forward, so never onto one that was there already, like main.
    if (at && at !== pushed) throw new Stop(`the remote has a branch ${name} that this job did not push`)
    const sent = await from('push', '--porcelain', '--no-verify', remote, `${commit}:${ref}`)
    // Git's own line for a branch it did not take, like one that no longer holds what was pushed before.
    const refused = sent.out.match(/^!\t.*\t(.+)$/m)?.[1]
    if (!sent.ok) throw new Stop(refused ? `the remote did not take the branch ${name}: ${refused}` : sent.err)
  } finally {
    rmSync(own, { recursive: true, force: true })
  }
}

/** GitHub tells a person when a text names them with @, and workers never message anyone. Astra's words also go no further than GitHub takes. */
const asText = (text: string, most: number) => text.replace(/(^|[^\w`/])@(?=\w)/g, '$1@\u200b').slice(0, most)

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
    throw new Stop(`${name} committed after Claude's last review, and only a reviewed commit is pushed. Run: review ${name}`)
  if (commit !== branch.pushed) {
    await rehearse(gpt)
    await send(gpt, commit)
    keepBranch(name, { pushed: commit })
  }
  const pushed = `Tower pushed its branch ${branch.name}`
  const repo = githubName(branch.remote)
  if (!repo) return { words: `${pushed}. Its remote is not on GitHub, so there is no PR.`, pr: '' }
  const [title = '', ...text] = words.split('\n')
  try {
    const pr = await openPr(
      repo,
      branch.name,
      branch.base,
      asText(title.trim() || name, 250),
      asText(text.join('\n').trim(), 60_000),
    )
    return { words: `${pushed}. PR: ${pr}`, pr }
  } catch (error) {
    const why = firstLine((error as Error).message)
    return { words: `${pushed}, but could not open the PR: ${why}. To try again: push ${name}`, pr: '' }
  }
}
