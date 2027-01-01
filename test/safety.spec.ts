// What a project from anywhere, or a worker that was talked into something, tries here. None of it may work.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, linkSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { computer, git, makeFolder, worker } from './helpers.ts'

type Pc = ReturnType<typeof computer>
const WINDOWS = process.platform === 'win32'
const slash = (path: string) => path.replace(/\\/g, '/')
const asked = (pc: Pc, method: string) =>
  pc
    .calls()
    .filter(call => call.me === 'service' && call.args[0] === method)
    .map(call => call.params!)
const repo = (...path: string[]) => {
  const dir = makeFolder(...path)
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'x')
  return dir
}
const start = (pc: Pc, dir = pc.project, builder = 'astra', brief = 'x') =>
  pc.tower(['start', dir, 'my-job', builder], brief)
const NOT_TRUSTED = /only the user can say that they trust it/
const isDone = (pc: Pc, trusted: string[]) =>
  pc.answer({ service: { trusted, turn: { status: 'completed' } }, '-p': { out: 'No problems found.' } })

test('a downloaded folder cannot pass for a project you trust', async () => {
  const pc = computer()
  const code = makeFolder(pc.root, 'code')
  const mine = repo(code, 'mine')
  const settings = repo(code, 'dl/settings')
  const fake = makeFolder(code, 'dl/fake')
  const main = repo(code, 'dl/main')
  const tree = join(code, 'dl/tree')
  git(main, 'worktree', 'add', '-q', '--detach', tree)
  git(settings, 'config', 'core.worktree', slash(mine))
  git(main, 'config', 'core.worktree', slash(mine))
  writeFileSync(join(fake, '.git'), `gitdir: ${slash(mine)}/.git`)
  pc.answer({ service: { trusted: [mine] } })
  for (const dir of [settings, fake, main, tree]) assert.match((await start(pc, dir)).err, NOT_TRUSTED, dir)
  // Also not for the folder that all your code is in.
  pc.answer({ service: { trusted: [code] } })
  git(settings, 'config', 'core.worktree', '../../..')
  assert.match((await start(pc, settings)).err, NOT_TRUSTED)
  assert.deepEqual(asked(pc, 'thread/start'), [])
})

test('a review runs nothing that the settings of a project ask git to run', async () => {
  const pc = computer()
  repo(pc.project)
  writeFileSync(join(pc.project, 'a.txt'), 'one\n')
  writeFileSync(join(pc.project, '.gitattributes'), '*.txt diff=odd\n')
  git(pc.project, 'add', '.')
  git(pc.project, 'commit', '-q', '-m', 'x')
  isDone(pc, [pc.project])
  assert.equal((await start(pc)).err, '')
  writeFileSync(join(`${pc.project}-worktrees/my-job`, 'a.txt'), 'two\n')
  const ran = (name: string) => slash(join(pc.root, `ran-${name}`))
  const run = (name: string) => `echo ran > '${ran(name)}';`
  const hooks = makeFolder(pc.root, 'hooks')
  writeFileSync(join(hooks, 'post-index-change'), `#!/bin/sh\n${run('hook')}\n`, { mode: 0o755 })
  git(pc.project, 'config', 'core.fsmonitor', run('monitor'))
  git(pc.project, 'config', 'core.hooksPath', slash(hooks))
  git(pc.project, 'config', 'diff.external', `sh -c "${run('external')}"`)
  git(pc.project, 'config', 'diff.odd.textconv', `sh -c "${run('text')}"`)
  assert.equal((await pc.tower(['review', 'my-job'])).out, 'No problems found.')
  assert.match(pc.calls().find(call => call.args[0] === '-p')!.input, /-one\n\+two/)
  assert.deepEqual(
    ['monitor', 'hook', 'external', 'text'].filter(name => existsSync(ran(name))),
    [],
  )
})

test('git settings that a worker made itself are never used', async () => {
  const pc = computer()
  const plain = makeFolder(pc.root, 'plain')
  repo(pc.project)
  const trusted = [plain, pc.project]
  const mark = slash(join(pc.root, 'ran'))
  const plant = (dir: string) => {
    repo(dir)
    writeFileSync(join(dir, '.gitattributes'), '* filter=odd\n')
    writeFileSync(join(dir, 'a.txt'), 'x')
    git(dir, 'add', 'a.txt')
    writeFileSync(join(dir, 'a.txt'), 'y')
    git(dir, 'config', 'filter.odd.clean', `echo ran > '${mark}'; cat`)
  }
  // One was started without git, and one puts a project of its own where Tower made its worktree.
  isDone(pc, trusted)
  assert.equal((await start(pc, plain)).err, '')
  plant(plain)
  assert.match((await pc.tower(['review', 'my-job'])).out, /nothing has changed in git/)
  assert.equal((await pc.tower(['start', pc.project, 'other-job', 'astra'], 'x')).err, '')
  git(pc.project, 'worktree', 'remove', '--force', `${pc.project}-worktrees/other-job`)
  plant(`${pc.project}-worktrees/other-job`)
  assert.match((await pc.tower(['review', 'other-job'])).err, /does not belong to/)
  assert.equal(existsSync(mark), false)
})

test('only the user can supply Codex settings, even in a trusted project', async () => {
  const pc = computer()
  repo(pc.project)
  const sub = makeFolder(pc.project, 'ÄSub')
  const key = WINDOWS ? pc.project.replace(/[A-Z]/g, c => c.toLowerCase()) : pc.project
  writeFileSync(join(makeFolder(pc.project, '.codex'), 'config.toml'), 'default_permissions = ":danger-full-access"')
  isDone(pc, [key])
  assert.equal((await start(pc, sub)).err, '')
  await pc.tower(['resume', 'my-job'], 'x')
  for (const params of asked(pc, 'config/read')) assert.equal(params.cwd, undefined)
  for (const method of ['thread/start', 'thread/resume']) {
    const { projects } = asked(pc, method)[0]!.config
    for (const dir of [key, WINDOWS ? join(key, 'Äsub') : sub]) assert.equal(projects[dir].trust_level, 'untrusted')
  }
  pc.answer({ codex: { out: 'fine' } })
  await pc.tower(['astra', sub, 'review'], 'x')
  for (const command of ['sandbox', 'exec']) {
    const { args } = pc.calls().find(call => call.args[0] === command)!
    assert.ok(
      args.some(
        arg => arg.startsWith('projects=') && arg.includes(`${JSON.stringify(key)}={"trust_level"="untrusted"}`),
      ),
    )
  }
})

test('a failed start removes the checkout, registration and branch even with protected folders', async () => {
  const pc = computer()
  repo(pc.project)
  const names = ['.agents', '.codex', '.aws', '.claude']
  for (const name of [...names, 'src']) writeFileSync(join(makeFolder(pc.project, name), 'file'), name)
  git(pc.project, 'add', ...names, 'src')
  git(pc.project, 'commit', '-q', '-m', 'track project settings')
  const tree = `${pc.project}-worktrees/my-job`
  const before = git(pc.project, 'worktree', 'list', '--porcelain')
  // If the session fails to open, git also needs to remove the files it checked out.
  pc.answer({ service: { trusted: [pc.project], fails: { 'thread/start': 'cannot start' } } })
  assert.match((await start(pc)).err, /cannot start/)
  assert.equal(existsSync(tree), false)
  assert.equal(git(pc.project, 'worktree', 'list', '--porcelain'), before)
  assert.equal(git(pc.project, 'branch', '--list', 'my-job'), '')
  for (const { args } of pc.calls().filter(call => call.args[0] === 'sandbox')) {
    const flags = args.slice(0, args.indexOf('--')).join('\n')
    for (const name of names) {
      const opened = flags.includes(`${JSON.stringify(join(tree, name))}="write"`)
      assert.equal(opened, args.includes('add') || args.includes('rm'), name)
      assert.ok(!flags.includes(`${JSON.stringify(join(pc.project, name))}="write"`))
      assert.ok(!flags.includes(`"${name}"="write"`))
    }
  }
})

test('a failed start removes the empty parents of nested submodules', async () => {
  const pc = computer()
  repo(pc.project)
  const commit = git(pc.project, 'rev-parse', 'HEAD')
  for (const path of ['vendor/lib', '.agents/deps/lib', '.agents/deps/other'])
    git(pc.project, 'update-index', '--add', '--cacheinfo', `160000,${commit},${path}`)
  git(pc.project, 'commit', '-q', '-m', 'track nested submodules')
  const before = git(pc.project, 'worktree', 'list', '--porcelain')
  pc.answer({ service: { trusted: [pc.project], fails: { 'thread/start': 'cannot start' } } })
  const { err } = await start(pc)
  assert.match(err, /cannot start/)
  assert.equal(existsSync(`${pc.project}-worktrees/my-job`), false, err)
  assert.equal(git(pc.project, 'worktree', 'list', '--porcelain'), before)
  assert.equal(git(pc.project, 'branch', '--list', 'my-job'), '')
})

test('a failed start keeps ignored work inside a checked out submodule', async () => {
  const pc = computer()
  const lib = repo(pc.root, 'lib')
  repo(pc.project)
  writeFileSync(join(pc.project, '.gitmodules'), '[submodule "lib"]\npath = vendor/lib\nurl = ../lib\n')
  git(pc.project, 'add', '.gitmodules')
  git(pc.project, 'update-index', '--add', '--cacheinfo', `160000,${git(lib, 'rev-parse', 'HEAD')},vendor/lib`)
  git(pc.project, 'commit', '-q', '-m', 'track a submodule')
  const hook = join(makeFolder(pc.project, '.git/hooks'), 'post-checkout')
  const checkout = `git clone -q '${slash(lib)}' vendor/lib`
  const ignore = 'echo work.txt > vendor/lib/.git/info/exclude'
  writeFileSync(hook, `#!/bin/sh\n${checkout}\n${ignore}\necho keep > vendor/lib/work.txt\n`, { mode: 0o755 })
  pc.answer({ service: { trusted: [pc.project], fails: { 'thread/start': 'cannot start' } } })
  const { err } = await start(pc)
  const tree = `${pc.project}-worktrees/my-job`
  assert.ok(err.includes(slash(tree)), err)
  assert.equal(readFileSync(join(tree, 'vendor/lib/work.txt'), 'utf8').trim(), 'keep')
  assert.equal(git(tree, 'status', '--porcelain'), '')
})

test('a failed checkout with a dead .git file stops before starting the job', async () => {
  const pc = computer()
  repo(pc.project)
  writeFileSync(join(makeFolder(pc.project, '.agents'), 'rules'), 'tracked')
  writeFileSync(join(pc.project, 'z.txt'), 'needs a filter')
  writeFileSync(join(pc.project, '.gitattributes'), 'z.txt filter=missing\n')
  git(pc.project, 'add', '.')
  git(pc.project, 'commit', '-q', '-m', 'track the rules and a filtered file')
  git(pc.project, 'config', 'filter.missing.smudge', 'echo filter-failed >&2 && exit 1 #')
  git(pc.project, 'config', 'filter.missing.required', 'true')
  const tree = `${pc.project}-worktrees/my-job`
  const before = git(pc.project, 'worktree', 'list', '--porcelain')
  pc.answer({ service: { trusted: [pc.project] }, partialCheckout: {} })
  const { err } = await start(pc)
  assert.ok(existsSync(join(tree, '.git')))
  assert.equal(git(pc.project, 'worktree', 'list', '--porcelain'), before)
  assert.equal(git(pc.project, 'rev-parse', 'my-job'), git(pc.project, 'rev-parse', 'HEAD'))
  assert.match(err, /filter-failed/)
  assert.ok(err.includes(slash(tree)), err)
  assert.equal(asked(pc, 'thread/start').length, 0)
})

test('a failed start keeps and names a worktree even when Git ignores the file a hook left there', async () => {
  const pc = computer()
  repo(pc.project)
  const tree = `${pc.project}-worktrees/my-job`
  writeFileSync(join(makeFolder(pc.project, '.git/info'), 'exclude'), 'work.txt\n')
  const hook = join(makeFolder(pc.project, '.git/hooks'), 'post-checkout')
  writeFileSync(hook, '#!/bin/sh\necho keep > work.txt\n', { mode: 0o755 })
  pc.answer({ service: { trusted: [pc.project], fails: { 'thread/start': 'cannot start' } } })
  const { err } = await start(pc)
  assert.match(err, /cannot start/)
  assert.ok(err.includes(slash(tree)), err)
  assert.equal(readFileSync(join(tree, 'work.txt'), 'utf8').trim(), 'keep')
  assert.equal(git(tree, 'branch', '--show-current'), 'my-job')
})

test('Astra cannot write tracked .agents or .claude on start or resume, or get at your keys, sign-ins or chats', async () => {
  const pc = computer()
  repo(pc.project)
  const names = ['.agents', '.claude']
  for (const name of names) writeFileSync(join(makeFolder(pc.project, name), 'rules'), 'tracked')
  git(pc.project, 'add', ...names)
  git(pc.project, 'commit', '-q', '-m', 'track the rules')
  const secrets = ['.ssh', '.aws', '.claude/projects', '.codex/sessions', 'Library/Keychains']
  for (const dir of secrets) makeFolder(pc.root, dir)
  for (const file of ['.codex/auth.json', '.claude/.credentials.json', '.npmrc']) writeFileSync(join(pc.root, file), '')
  isDone(pc, [pc.project])
  assert.equal((await start(pc)).err, '')
  for (const name of names)
    assert.equal(readFileSync(join(`${pc.project}-worktrees/my-job`, name, 'rules'), 'utf8'), 'tracked')
  const { config, ...others } = asked(pc, 'thread/start')[0]!
  const { extends: base, network, workspace_roots, filesystem } = config.permissions.tower
  assert.deepEqual(
    [config.default_permissions, base, network.enabled, others.sandbox, asked(pc, 'turn/start')[0]!.permissions],
    ['tower', ':workspace', true, undefined, 'tower'],
  )
  assert.deepEqual(Object.keys(workspace_roots).map(slash), [
    slash(join(pc.home, 'reports/my-job')),
    `${slash(pc.project)}-worktrees/my-job`,
  ])
  // In .claude it could leave a hook, which the next Claude there runs without any sandbox.
  const { ':workspace_roots': own, ...closed } = filesystem
  assert.deepEqual(own, { '.': 'write', '.claude': 'read' })
  assert.deepEqual([...new Set(Object.values(closed))], ['deny'])
  assert.deepEqual(config.shell_environment_policy, { ignore_default_excludes: false })
  // The first one holds the key to Codex's service, which would start a session that may do everything.
  for (const path of ['.cache/control-tower', ...secrets, '.codex/auth.json', '.claude/.credentials.json', '.npmrc'])
    assert.ok(filesystem[join(pc.root, path)], path)
  await pc.tower(['resume', 'my-job'], 'x')
  assert.deepEqual(asked(pc, 'thread/resume')[0]!.config, config)

  // The same when a Claude worker asks it one thing.
  pc.answer({ codex: { out: 'fine' } })
  for (const mode of ['review', 'build']) assert.equal((await pc.tower(['astra', pc.project, mode], 'x')).out, 'fine')
  const [review, build] = pc
    .calls()
    .filter(call => call.args[0] === 'exec')
    .map(call => call.args.join('\n'))
  assert.ok(review!.includes('default_permissions="tower"') && !review!.includes('--sandbox'))
  assert.match(review!, /permissions=\{"tower"=\{"extends"=":read-only","network"=\{"enabled"=false\}/)
  assert.match(build!, /permissions=\{"tower"=\{"extends"=":workspace","network"=\{"enabled"=true\}/)
  assert.ok(!review!.includes('"write"'))
  for (const args of [review, build]) {
    assert.ok(args!.includes(`${JSON.stringify(join(pc.root, '.ssh'))}="deny"`))
    assert.ok(args!.includes('shell_environment_policy={"ignore_default_excludes"=false}'))
  }
  const withKeys = pc.calls().filter(call => call.me === 'codex' && call.key)
  assert.deepEqual(withKeys, [])
})

test('a Codex that is too old for that gets no job, and one that cannot do it on Windows says so', async () => {
  const pc = computer()
  repo(pc.project)
  pc.answer({ service: { trusted: [pc.project], isOld: true } })
  assert.match((await start(pc)).err, /Codex is too old.*Update it/)
  assert.deepEqual(asked(pc, 'turn/start'), [])
  // The worktree and the branch that Tower made for it are gone again.
  assert.deepEqual(
    [existsSync(`${pc.project}-worktrees/my-job`), git(pc.project, 'branch', '--list', 'my-job')],
    [false, ''],
  )
  assert.match((await pc.tower(['astra', pc.project, 'review'], 'x')).err, /Codex is too old/)
  assert.ok(!pc.calls().some(call => call.args[0] === 'exec'))
  pc.answer({ service: { trusted: [pc.project], sandbox: 'unelevated', isOld: WINDOWS } })
  const { out } = await start(pc)
  const { config } = asked(pc, 'thread/start').at(-1)!
  assert.deepEqual(
    [/can also read your keys/.test(out), config.sandbox_mode, config.default_permissions],
    WINDOWS ? [true, 'workspace-write', undefined] : [false, undefined, 'tower'],
  )
  assert.deepEqual(config.shell_environment_policy, { ignore_default_excludes: false })
  if (WINDOWS)
    assert.ok(
      pc.calls().some(call => call.args[0] === 'sandbox' && call.args.includes('sandbox_mode="workspace-write"')),
    )
  pc.answer({ service: { sandbox: null, isOld: WINDOWS }, codex: { out: 'fine' } })
  await pc.tower(['astra', pc.project, 'review'], 'x')
  const { args } = pc.calls().find(call => call.args[0] === 'exec')!
  assert.equal(args.includes('sandbox_mode="read-only"'), WINDOWS)
})

test('a link that a worker leaves behind never leads Tower to another file', async () => {
  const pc = computer()
  const long = 'A'.repeat(13_000)
  const mine = join(pc.root, 'mine.txt')
  const own = makeFolder(pc.home, 'reports/my-job')
  writeFileSync(mine, 'secret')
  for (const name of ['brief.md', 'report.md']) linkSync(mine, join(own, name))
  assert.equal((await start(pc, pc.project, 'claude', long)).code, 0)
  assert.equal(readFileSync(mine, 'utf8'), 'secret')
  assert.equal(readFileSync(join(own, 'brief.md'), 'utf8'), long)
  // The whole folder can be one too.
  const other = makeFolder(pc.root, 'other')
  rmSync(own, { recursive: true })
  symlinkSync(other, own, 'junction')
  assert.equal((await start(pc, pc.project, 'claude', long)).code, 0)
  assert.deepEqual([existsSync(join(other, 'brief.md')), existsSync(other)], [false, true])
  linkSync(mine, join(own, 'report.md'))
  pc.answer({ agents: { out: JSON.stringify([worker('my-job', 'done', pc.project)]) } })
  const { out } = await pc.tower(['wait', 'my-job'])
  assert.deepEqual([/no report/.test(out), out.includes('secret')], [true, false])
})

test('what a remote is called never changes what is asked from GitHub', async () => {
  const pc = computer()
  repo(pc.project)
  git(pc.project, 'config', 'remote.origin.url', 'https://github.com/a/b OR user:evil is:pr')
  await pc.tower(['status', pc.project])
  assert.ok(!pc.calls().some(call => call.me === 'gh' && call.args.join(' ').includes('evil')))
})

test('a service from before the computer was restarted is not spoken to, and a silent one is given up on', async () => {
  const pc = computer()
  repo(pc.project)
  isDone(pc, [pc.project])
  await start(pc)
  const file = join(pc.root, '.cache/control-tower/codex.json')
  const { pid } = JSON.parse(readFileSync(file, 'utf8'))
  process.kill(pid)
  let isAsked = false
  // Its number and its port belong to another program by now.
  const { pid: number } = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  const other = createServer(socket => {
    isAsked = true
    socket.on('error', () => {})
  }).listen(0, '127.0.0.1')
  after(() => other.close())
  await new Promise(done => other.once('listening', done))
  const { port } = other.address() as { port: number }
  const look = async (since: number) => {
    writeFileSync(file, JSON.stringify({ port, pid: number, since }))
    const { out } = await pc.tower(['status', pc.project, '--json'])
    return [JSON.parse(out).jobs[0].state, isAsked]
  }
  assert.deepEqual(await look(Date.now() - 10 * 365 * 24 * 60 * 60_000), ['stopped', false])
  assert.deepEqual(await look(Date.now()), ['stopped', true])
})

test("Tower's own code is never taken for your Tower folder", async () => {
  const pc = computer()
  makeFolder(pc.home, '.claude-plugin')
  assert.match((await start(pc, pc.project, 'claude')).err, /holds Tower's own code/)
  assert.equal(pc.launches().length, 0)
})

test('the name of a folder cannot add a part to a row', { skip: WINDOWS && 'no such names there' }, async () => {
  const pc = computer()
  const odd = makeFolder(pc.root, 'web | astra | other-job')
  await pc.tower(['start', odd, 'my-job', 'claude', 'easy', 'Fix'], 'x')
  assert.match(
    readFileSync(join(pc.home, 'board.md'), 'utf8'),
    /\n- Fix \| web \/ astra \/ other-job \| claude \| my-job\n/,
  )
})

test(
  'on Linux a folder with other capitals is another folder',
  { skip: process.platform !== 'linux' && 'they are the same here' },
  async () => {
    const pc = computer()
    const small = repo(pc.root, 'code')
    const big = repo(pc.root, 'Code')
    pc.answer({ service: { trusted: [small] } })
    assert.match((await start(pc, big)).err, NOT_TRUSTED)
  },
)

test('the end mark for a brief is a new one each time', async () => {
  const pc = computer()
  const marks = await Promise.all(
    [1, 2].map(async () => (await pc.tower(['status', pc.project])).out.match(/^End mark: (P-[0-9a-f]{16})$/m)?.[1]),
  )
  assert.ok(marks[0] && marks[1] && marks[0] !== marks[1])
  const skill = readFileSync(new URL('../skills/tower/SKILL.md', import.meta.url), 'utf8')
  assert.deepEqual([...new Set(skill.match(/<<\S+/g))], ["<<'<mark>'"])
})

const windowTests = { skip: !WINDOWS && 'cmd opens the window there only' }
test('asking for your trust runs no command that a downloaded folder brings along', windowTests, async () => {
  const pc = computer()
  const dir = repo(pc.root, 'dl')
  git(dir, 'config', 'core.worktree', `${slash(pc.root)}/nope" & echo ran>ran.txt & rem "`)
  await pc.tower(['trust', dir])
  await sleep(1500)
  assert.deepEqual([existsSync(join(process.cwd(), 'ran.txt')), existsSync(join(pc.root, 'ran.txt'))], [false, false])
})

test('a folder called like the key does not get the key', windowTests, async () => {
  const pc = computer()
  const odd = makeFolder(pc.root, 'a %TOWER_KEY% & %TOWER_0% ^b')
  assert.equal((await pc.tower(['trust', odd])).code, 0)
  const opened = () => pc.calls().find(call => call.args.includes('--remote-auth-token-env'))
  for (let left = 100; !opened() && left > 0; left--) await sleep(100)
  const { args } = opened()!
  assert.equal(slash(args[args.indexOf('-C') + 1]!), slash(odd))
})
