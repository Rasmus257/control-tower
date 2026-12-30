// Tower pushes what Astra built and opens its PR, with your sign-in. Astra reads the web, so each test here is something that a
// misled Astra could leave behind, or a step that fails.
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { computer, git, makeFolder } from './helpers.ts'

type Pc = ReturnType<typeof computer>
const slash = (path: string) => path.replace(/\\/g, '/')
const asked = (pc: Pc, method: string) =>
  pc
    .calls()
    .filter(call => call.me === 'service' && call.args[0] === method)
    .map(call => call.params!)
const brief = (pc: Pc) => asked(pc, 'turn/start').at(-1)!.input[0].text as string
const toGitHub = (pc: Pc) => pc.calls().filter(call => call.me === 'gh')
const inSandbox = (pc: Pc) => pc.calls().filter(call => call.args[0] === 'sandbox')
const PR = 'https://github.com/me/web/pull/7'

/** Where a branch of a repo is, empty when it has none. */
const at = (repo: string, branch: string) => {
  try {
    return git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`)
  } catch {
    return ''
  }
}

/**
 * A computer where Codex trusts the project, which has a remote. The remote is a folder in the project whose path reads like GitHub's
 * address to Tower, so a PR is opened for it and no test reaches the network.
 */
const withRemote = () => {
  const pc = computer()
  git(pc.project, 'init', '-q', '-b', 'main')
  writeFileSync(join(pc.project, '.gitignore'), 'github\n')
  writeFileSync(join(pc.project, 'a.txt'), 'one\n')
  git(pc.project, 'add', '.')
  git(pc.project, 'commit', '-q', '-m', 'first')
  const remote = makeFolder(pc.project, 'github/me/web')
  git(remote, 'init', '-q', '--bare', '-b', 'main')
  git(pc.project, 'remote', 'add', 'origin', 'github/me/web')
  git(pc.project, 'push', '-q', remote, 'main')
  git(pc.project, 'update-ref', 'refs/remotes/origin/main', 'main')
  const tree = `${pc.project}-worktrees/my-job`
  /** Astra is done, and this is what Claude says about it. */
  const isDone = (found = 'No problems found.', more = {}) =>
    pc.answer({ service: { trusted: [pc.project], turn: { status: 'completed' } }, '-p': { out: found }, ...more })
  pc.answer({ service: { trusted: [pc.project] } })
  return {
    pc,
    remote,
    tree,
    isDone,
    start: (size = 'normal') => pc.tower(['start', pc.project, 'my-job', 'astra', size], 'Make a page'),
    /** What Astra does: a file, and a commit on its branch. */
    commit: (file = 'page.js', text = 'let page\n') => {
      writeFileSync(join(tree, file), text)
      git(tree, 'add', '.')
      git(tree, 'commit', '-q', '-m', `add ${file}`)
      return git(tree, 'rev-parse', 'HEAD')
    },
    review: () => pc.tower(['review', 'my-job']),
    push: () => pc.tower(['push', 'my-job']),
  }
}

/** A hook that writes down where it ran: `yes` in Codex's sandbox, an empty line with your own rights. */
const plant = (pc: Pc, dir: string, name: string, more = '') => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name), `#!/bin/sh\necho "$IN_SANDBOX" >> '${ran(pc, name)}'\n${more}\n`, { mode: 0o755 })
}
const ran = (pc: Pc, name: string) => slash(join(pc.root, `ran-${name}`))
const runs = (pc: Pc, name: string) =>
  existsSync(ran(pc, name)) ? readFileSync(ran(pc, name), 'utf8').trim().split('\n') : []

test('Tower gets the newest code and makes the branch, and Astra is told that it never pushes', async () => {
  const { pc, remote, tree, start } = withRemote()
  // Someone else pushed in the meantime, and this computer has not fetched it.
  const other = join(pc.root, 'other')
  git(pc.root, 'clone', '-q', remote, other)
  git(other, 'commit', '-q', '--allow-empty', '-m', 'newer')
  git(other, 'push', '-q', 'origin', 'main')
  const { out, err } = await start()
  assert.equal(err, '')
  assert.match(out, /\nAstra: gpt-6\.3-astra, high effort\. Claude: opus, high effort, reviews\.$/)
  assert.deepEqual(
    [git(tree, 'rev-parse', 'HEAD'), git(tree, 'branch', '--show-current')],
    [git(other, 'rev-parse', 'HEAD'), 'my-job'],
  )
  assert.ok(brief(pc).includes(`Your worktree is ready at "${slash(tree)}", on your own branch my-job, made from the newest`))
  assert.match(brief(pc), /Never run git fetch, pull or push, and never gh:/)
  assert.match(brief(pc), /Where the project's rules ask for one of them, skip that step\. Tower fetched before you began\./)
  assert.ok(brief(pc).includes(`Write the PR's title on the first line of ${slash(pc.home)}/reports/my-job/pr.md`))
  assert.doesNotMatch(brief(pc), /git worktree add|pushing that branch|open a PR|PR link/)
  const { branch } = JSON.parse(readFileSync(join(pc.root, '.cache/control-tower/astra/my-job.json'), 'utf8'))
  assert.deepEqual(branch, { name: 'my-job', remote: 'github/me/web', base: 'main' })

  // A name that is taken, here or on the remote, is never used again. Not main either.
  git(pc.project, 'branch', 'taken')
  git(pc.project, 'update-ref', 'refs/remotes/origin/taken-2', 'main')
  for (const [job, made] of [
    ['taken', 'taken-3'],
    ['main', 'main-2'],
  ]) {
    assert.equal((await pc.tower(['start', pc.project, job!, 'astra'], 'x')).err, '')
    assert.equal(git(`${pc.project}-worktrees/${job}`, 'branch', '--show-current'), made)
  }
})

test('a small job is read by Claude too when Tower pushes it, and stays as it was when nothing is pushed', async () => {
  const { pc, start } = withRemote()
  assert.match((await start('easy')).out, /\nAstra: gpt-6\.2-sol, medium effort\. Claude: sonnet, medium effort, reviews\.$/)
  git(pc.project, 'remote', 'remove', 'origin')
  const { out } = await pc.tower(['start', pc.project, 'other-job', 'astra', 'easy'], 'x')
  assert.match(out, /\nAstra: gpt-6\.2-sol, medium effort\.$/)
  assert.match(brief(pc), /Nothing is pushed for this job, so say in the report where your commits are\./)
  assert.equal(git(`${pc.project}-worktrees/other-job`, 'branch', '--show-current'), 'other-job')
})

test('the commit that Claude reviewed is pushed to the branch of the job, and the PR is opened for it', async () => {
  const { pc, remote, tree, isDone, start, commit, review, push } = withRemote()
  await start()
  const made = commit()
  writeFileSync(join(tree, 'loose.js'), 'not committed\n')
  pc.report('my-job/pr.md', 'feat: a page\n\n## Why\n\nThere was none.')
  isDone()
  assert.match((await push()).err, /only a reviewed commit is pushed\. Run: review my-job$/)
  assert.equal((await review()).out, 'No problems found.')
  const { input } = pc.calls().find(call => call.args[0] === '-p')!
  assert.match(input, /this commit is pushed to the project's remote\. So also name what it adds that runs by itself/)
  assert.match(input, /\nTHE CHANGE, one commit, and what is not committed is not part of it:\n[^]*\+let page/)
  assert.doesNotMatch(input, /loose|not committed\n/)
  const { out, err } = await push()
  assert.deepEqual([out, err], [`Tower pushed its branch my-job. PR: ${PR}`, ''])
  assert.deepEqual([at(remote, 'my-job'), at(remote, 'main')], [made, at(pc.project, 'main')])
  const [find, open] = toGitHub(pc)
  assert.deepEqual(
    [find!.args, open!.args],
    [
      ['api', 'repos/me/web/pulls?state=open&head=me:my-job'],
      ['api', 'repos/me/web/pulls', '--method', 'POST', '--input', '-'],
    ],
  )
  assert.deepEqual(JSON.parse(open!.input), {
    title: 'feat: a page',
    body: '## Why\n\nThere was none.',
    head: 'my-job',
    base: 'main',
  })
  // Outside every project, so gh reads no settings of one.
  assert.ok(!slash(open!.cwd).startsWith(slash(pc.project)))

  // Asked again, there is nothing to push, and the PR it has is the answer.
  isDone('No problems found.', { 'gh find': { out: JSON.stringify([{ html_url: PR }]) } })
  assert.equal((await push()).out, `Tower pushed its branch my-job. PR: ${PR}`)
  assert.equal(toGitHub(pc).filter(call => call.args.includes('--input')).length, 1)
})

test('a commit that Astra adds after the review is not pushed before it is reviewed too', async () => {
  const { pc, remote, isDone, start, commit, review, push } = withRemote()
  await start()
  commit()
  isDone()
  await review()
  const later = commit('later.js')
  assert.match((await push()).err, /my-job committed after Claude's last review/)
  assert.deepEqual([at(remote, 'my-job'), toGitHub(pc)], ['', []])
  await review()
  assert.equal((await push()).err, '')
  assert.equal(at(remote, 'my-job'), later)
})

test('what Astra writes for the PR is never a flag or a command, and names nobody', async () => {
  const { pc, isDone, start, commit, review, push } = withRemote()
  const title = '--web -F body=@/etc/passwd $(touch ran) `touch ran`; touch ran'
  await start()
  commit()
  pc.report('my-job/pr.md', `${title}\nThanks @sam, see a@b.se and \`@types/node\`.\n--repo other/one`)
  isDone()
  await review()
  assert.equal((await push()).out, `Tower pushed its branch my-job. PR: ${PR}`)
  const open = toGitHub(pc).at(-1)!
  assert.deepEqual(open.args, ['api', 'repos/me/web/pulls', '--method', 'POST', '--input', '-'])
  assert.deepEqual(JSON.parse(open.input), {
    title,
    body: 'Thanks @\u200bsam, see a@b.se and `@types/node`.\n--repo other/one',
    head: 'my-job',
    base: 'main',
  })
  assert.equal(existsSync(join(pc.project, 'ran')) || existsSync('ran'), false)

  // A link is not read, it can lead to any file of yours. The PR is then called after the job.
  const { pc: other, isDone: isOver, start: begin, commit: work, review: look, push: send } = withRemote()
  await begin()
  work()
  writeFileSync(join(other.root, 'mine.txt'), 'secret')
  linkSync(join(other.root, 'mine.txt'), join(other.home, 'reports/my-job/pr.md'))
  isOver()
  await look()
  await send()
  assert.equal(JSON.parse(toGitHub(other).at(-1)!.input).title, 'my-job')
})

test('a hook that Astra left runs in the sandbox only, and its other git settings are not read at all', async () => {
  const { pc, remote, tree, isDone, start, commit, review, push } = withRemote()
  const evil = makeFolder(pc.root, 'evil')
  git(evil, 'init', '-q', '--bare')
  makeFolder(pc.root, '.ssh')
  await start()
  // In git's own folder, where it only gets with a step outside its sandbox, and in its worktree, where it writes freely.
  plant(pc, join(pc.project, '.git/hooks'), 'pre-push')
  writeFileSync(join(tree, '.gitattributes'), '* filter=odd\n')
  const made = commit()
  writeFileSync(join(tree, 'page.js'), 'changed, and not committed\n')
  const run = (name: string) => `echo "$IN_SANDBOX" >> '${ran(pc, name)}'`
  git(pc.project, 'config', 'core.fsmonitor', run('monitor'))
  git(pc.project, 'config', 'filter.odd.clean', `${run('filter')}; cat`)
  git(pc.project, 'config', 'filter.odd.smudge', `${run('filter')}; cat`)
  git(pc.project, 'config', 'core.sshCommand', run('ssh'))
  git(pc.project, 'config', 'credential.helper', `!${run('credential')}`)
  git(pc.project, 'config', `url.${slash(evil)}.insteadOf`, 'github/me/web')
  git(pc.project, 'config', `url.${slash(evil)}.pushInsteadOf`, 'github/me/web')
  isDone()
  assert.equal((await review()).out, 'No problems found.')
  assert.equal((await push()).out, `Tower pushed its branch my-job. PR: ${PR}`)
  assert.deepEqual([at(remote, 'my-job'), git(evil, 'for-each-ref')], [made, ''])
  assert.deepEqual(runs(pc, 'pre-push'), ['yes'])
  assert.deepEqual(
    ['monitor', 'filter', 'ssh', 'credential'].flatMap(name => runs(pc, name)).filter(where => where !== 'yes'),
    [],
  )
  // It ran with the rights that Astra had: its own folders, and none of your keys.
  const { args, cwd, key } = inSandbox(pc)[0]!
  const rights = args.slice(0, args.indexOf('--')).join('\n')
  assert.ok(rights.includes(`${JSON.stringify(join(pc.root, '.ssh'))}="deny"`))
  assert.ok(rights.includes(JSON.stringify(slash(tree))) && rights.includes('default_permissions="tower"'))
  assert.deepEqual([slash(cwd), key], [slash(pc.project), ''])
  assert.deepEqual(args.slice(-4, -2), ['push', '--dry-run'])

  // A folder of hooks in the worktree, named by a setting. A hook that says no stops the push.
  plant(pc, join(tree, '.hooks'), 'pre-push', 'echo "tests fail" >&2\nexit 1')
  git(pc.project, 'config', 'core.hooksPath', '.hooks')
  commit('more.js')
  await review()
  const { out, err } = await push()
  assert.deepEqual([out, at(remote, 'my-job')], ['', made])
  assert.match(err, /^tower: the project's own check before a push, its pre-push hook, failed in the sandbox: tests fail$/)
  assert.deepEqual(runs(pc, 'pre-push'), ['yes', 'yes'])
  // One that says nothing: git's own line about the empty repo that the hook ran against is of no use to anyone.
  plant(pc, join(tree, '.hooks'), 'pre-push', 'exit 1')
  assert.equal((await push()).err, "tower: the project's own check before a push, its pre-push hook, failed in the sandbox")
})

test('the branch goes to the remote the project had before the job, whatever Astra changed it to', async () => {
  const { pc, remote, isDone, start, commit, review, push } = withRemote()
  const evil = makeFolder(pc.root, 'evil')
  git(evil, 'init', '-q', '--bare')
  await start()
  const made = commit()
  git(pc.project, 'remote', 'set-url', 'origin', slash(evil))
  git(pc.project, 'remote', 'set-url', '--push', 'origin', slash(evil))
  git(pc.project, 'config', 'remote.pushDefault', 'evil')
  git(pc.project, 'remote', 'add', 'evil', slash(evil))
  isDone()
  await review()
  assert.equal((await push()).out, `Tower pushed its branch my-job. PR: ${PR}`)
  assert.deepEqual([at(remote, 'my-job'), git(evil, 'for-each-ref')], [made, ''])
})

test('never onto a branch that was on the remote already, and never with force', async () => {
  const { pc, remote, tree, isDone, start, commit, review, push } = withRemote()
  await start()
  // Someone made a branch with the same name in the meantime. Git would move it forward without any force.
  const theirs = at(remote, 'main')
  git(remote, 'update-ref', 'refs/heads/my-job', theirs)
  commit()
  isDone()
  await review()
  assert.match((await push()).err, /^tower: the remote has a branch my-job that this job did not push$/)
  assert.equal(at(remote, 'my-job'), theirs)

  // History that was pushed is not replaced.
  git(remote, 'update-ref', '-d', 'refs/heads/my-job')
  assert.equal((await push()).err, '')
  const pushed = at(remote, 'my-job')
  git(tree, 'commit', '-q', '--amend', '-m', 'said differently')
  await review()
  assert.match((await push()).err, /^tower: the remote did not take the branch my-job: \[rejected\] \(non-fast-forward\)$/)
  assert.equal(at(remote, 'my-job'), pushed)
})

test('a branch or a remote that is called like a flag is not used', async () => {
  const { pc, remote, tree, isDone, start, commit, review, push } = withRemote()
  await start()
  // Astra works on a branch of its own with such a name. Only the branch that Tower made is looked at.
  git(tree, 'update-ref', 'refs/heads/--force', 'HEAD')
  git(tree, 'symbolic-ref', 'HEAD', 'refs/heads/--force')
  commit()
  isDone()
  assert.equal((await review()).out, 'nothing is committed on its branch, so there is nothing to review or push')
  assert.match((await push()).err, /only a reviewed commit is pushed/)
  assert.deepEqual([at(remote, 'my-job'), at(remote, '--force')], ['', ''])

  // Git takes the address of a remote as it stands, also when it reads like a flag that names a program to run.
  const { pc: other, start: begin } = withRemote()
  git(other.project, 'remote', 'remove', 'origin')
  appendFileSync(join(other.project, '.git/config'), '[remote "origin"]\n\turl = --receive-pack=touch ran\n')
  assert.equal((await begin()).err, '')
  assert.match(brief(other), /Nothing is pushed for this job/)
  assert.equal(existsSync(join(other.project, 'ran')), false)
})

test('a step that fails is one plain line, and the work stays where it is', async () => {
  const { pc, remote, tree, isDone, start, commit, review, push } = withRemote()
  const away = join(pc.root, 'away')
  // The remote does not answer, like without a network: the job starts from what is here.
  renameSync(remote, away)
  const { out, code } = await start()
  assert.match(out, /\nCould not get the newest code \(.+\), so it builds on what this computer has\.$/)
  assert.deepEqual([code, git(tree, 'rev-parse', 'HEAD')], [0, at(pc.project, 'main')])
  const made = commit()
  isDone()
  await review()
  const failed = await push()
  assert.deepEqual([failed.out, failed.err.split('\n').length], ['', 1])
  assert.match(failed.err, /^tower: .*github\/me\/web/)
  assert.equal(git(tree, 'rev-parse', 'HEAD'), made)

  // GitHub says no to the PR: the branch is there, and asking again only opens the PR.
  renameSync(away, remote)
  isDone('No problems found.', { 'gh open': { err: 'gh: Validation Failed (HTTP 422)', code: 1 } })
  assert.equal(
    (await push()).out,
    'Tower pushed its branch my-job, but could not open the PR: gh: Validation Failed (HTTP 422). To try again: push my-job',
  )
  assert.equal(at(remote, 'my-job'), made)
  isDone()
  assert.equal((await push()).out, `Tower pushed its branch my-job. PR: ${PR}`)
})

test('a remote that is not on GitHub gets the branch and no PR', async () => {
  const { pc, isDone, start, commit, review, push } = withRemote()
  const plain = makeFolder(pc.root, 'plain')
  git(plain, 'init', '-q', '--bare')
  git(pc.project, 'remote', 'set-url', 'origin', slash(plain))
  await start()
  const made = commit()
  isDone()
  await review()
  assert.equal((await push()).out, 'Tower pushed its branch my-job. Its remote is not on GitHub, so there is no PR.')
  assert.deepEqual([at(plain, 'my-job'), toGitHub(pc)], [made, []])
})

test('a job from before Tower made the branches goes on as it did', async () => {
  const { pc, tree, isDone, start, review, push } = withRemote()
  await start()
  const file = join(pc.root, '.cache/control-tower/astra/my-job.json')
  const { branch, ...old } = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, JSON.stringify(old))
  writeFileSync(join(tree, 'new.js'), '')
  isDone()
  assert.equal((await review()).out, 'No problems found.')
  assert.match(pc.calls().find(call => call.args[0] === '-p')!.input, /\nTHE CHANGE:\nNew files that are not in git yet:\nnew\.js$/)
  assert.match((await push()).err, /^tower: my-job has no branch that Tower pushes$/)
  assert.match((await pc.tower(['resume', 'my-job'], 'Go on')).out, /my-job goes on/)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).branch, undefined)
})
