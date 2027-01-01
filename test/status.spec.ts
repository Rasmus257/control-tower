import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { test } from 'node:test'

import type { Overview } from '../types/index.d.ts'
import { githubName } from '../src/project.ts'
import { prState } from '../src/prs.ts'
import { computer, git, openPr, prs, worker } from './helpers.ts'

type Computer = ReturnType<typeof computer>
const look = async (pc: Computer, folder = pc.project, more = {}) => {
  const { code, out, err } = await pc.tower(['status', folder, '--json'], '', more)
  assert.equal(code, 0, err)
  return JSON.parse(out) as Overview
}
const repo = (dir: string, remote: string) => {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init')
  git(dir, 'remote', 'add', 'origin', remote)
}

test('the first look on a new computer makes the folder and an empty board', async () => {
  const pc = computer()
  const { code, out } = await pc.tower(['status', pc.project], '', { TOWER_HOME: join(pc.root, 'new') })
  assert.equal(code, 0)
  assert.match(out, /^Home: .*\/new\nScope: only my project/)
  assert.match(out, /board\.md, only what is about my project:\n# Board\n## Needs you\n## Working/)
})

test('a project shows its own jobs, also from another checkout, and nothing of the others', async () => {
  const pc = computer()
  const web = join(pc.root, 'code/web')
  const copy = join(pc.root, 'code/trees/fix')
  const mod = join(pc.root, 'code/mod')
  repo(web, 'https://github.com/me/web.git')
  repo(copy, 'git@github.com:Me/Web.git')
  repo(mod, 'https://github.com/me/mod')
  pc.answer({
    agents: {
      out: JSON.stringify([
        worker('web-a', 'working', join(web, 'src')),
        worker('web-b', 'done', copy),
        worker('mod-a', 'done', mod),
        { ...worker('Chat', '', web), kind: 'interactive', status: 'idle' },
      ]),
    },
    gh: { out: prs([openPr], 3) },
  })
  pc.board('## Needs you\n- One | web | web-a\n- Two | mod | mod-a\n- Three | Web\n')
  const one = await look(pc, web)
  const all = await look(pc, join(pc.root, 'code'))
  assert.deepEqual(
    [
      one.scope,
      one.repo,
      one.merged,
      one.prs.length,
      one.jobs.map(job => job.name),
      one.board.needs.map(row => row.what),
    ],
    ['web', 'me/web', 3, 1, ['web-a', 'web-b'], ['One', 'Three']],
  )
  assert.deepEqual([all.scope, all.jobs.length, all.board.needs.length], ['', 3, 3])
  assert.match(
    pc
      .calls()
      .find(call => call.me === 'gh')!
      .args.join(' '),
    /author:@me repo:me\/web is:open/,
  )
  assert.deepEqual(
    (await look(pc, copy)).board.needs.map(row => row.what),
    ['One', 'Three'],
  )
  for (const dir of [pc.home, join(pc.home, 'reports'), pc.root]) assert.equal((await look(pc, dir)).scope, '')
  assert.equal((await look(pc, relative(process.cwd(), pc.project))).scope, 'my project')
  assert.equal((await look(pc, relative(process.cwd(), pc.root))).scope, '')
})

test('a job follows the project that sent it, with only its own row, notes and PR', async () => {
  const pc = computer()
  const web = join(pc.root, 'web')
  const copy = join(pc.root, 'copy')
  const mod = join(pc.root, 'mod')
  repo(web, 'https://github.com/me/web')
  repo(pc.project, 'https://github.com/me/mod')
  repo(copy, 'git@github.com:Me/Mod.git')
  repo(mod, 'https://github.com/other/mod')
  const start = await pc.tower(['start', web, 'web-fix', 'claude', 'easy', 'Fix login'], 'go', {}, pc.project)
  assert.equal(start.code, 0, start.err)
  const linked = { ...openPr, state: 'OPEN', title: 'Login' }
  const mine = { ...openPr, url: 'https://github.com/me/mod/pull/2', repository: { name: 'mod' } }
  const job = worker('web-fix', 'blocked', web, { pid: 5, waitingFor: 'permission prompt' })
  const agents = [job, worker('web-other', 'working', web), { ...job, kind: 'interactive', status: 'waiting' }]
  pc.answer({
    agents: { out: JSON.stringify(agents) },
    gh: { out: prs([mine], 3, { linked0: linked }) },
  })
  assert.equal((await look(pc)).board.working[0]?.what, 'Fix login')
  pc.board(
    `## Needs you\n- Fix login | web | claude | web-fix | ${linked.url}\n  keep me\n- Other | web | web-other | ${linked.url}2\n  private note\n`,
  )
  const seen = await look(pc, copy)
  assert.deepEqual(
    seen.jobs.map(j => [j.session, j.waitingFor]),
    [[job.sessionId, 'permission prompt']],
  )
  assert.deepEqual(
    seen.board.needs.map(row => row.job),
    ['web-fix'],
  )
  assert.deepEqual(
    seen.prs.map(pr => pr.url),
    [mine.url, linked.url],
  )
  assert.equal(seen.merged, 3)
  const query = pc
    .calls()
    .filter(call => call.me === 'gh')
    .at(-1)!
    .args.join(' ')
  assert.ok(query.includes(linked.url) && !query.includes(linked.url + '2'))
  assert.doesNotMatch(query, /repo:me\/web/)
  const text = (await pc.tower(['status', pc.project])).out
  assert.match(text, /worker \| web-fix \| blocked \| permission prompt/)
  assert.match(text, /keep me/)
  assert.doesNotMatch(text, /private note|web-other/)
  assert.equal((await look(pc, mod)).jobs.length, 0)
  for (const dir of [web, pc.home]) assert.equal((await look(pc, dir)).jobs.length, 3)
  pc.answer({ gh: { out: prs([], 0, { linked0: { ...linked, state: 'MERGED' } }) } })
  const later = await look(pc)
  assert.deepEqual([later.board.needs.length, later.prs.length], [1, 0])
  await pc.tower(['row', 'cancelled', 'web-fix'])
  pc.answer({ agents: { out: JSON.stringify([job]) } })
  const closed = await look(pc)
  assert.deepEqual([closed.jobs.length, closed.board.done.length, closed.prs.length], [0, 0, 0])
})

test('one inaccessible link leaves the other PR visible in a folder without a remote', async () => {
  const pc = computer()
  const web = join(pc.root, 'web')
  mkdirSync(web)
  for (const job of ['web-old', 'web-new'])
    assert.equal((await pc.tower(['start', web, job, 'claude'], 'go', {}, pc.project)).code, 0)
  pc.board(`## Working\n- Old | web | web-old | ${openPr.url}2\n- New | web | web-new | ${openPr.url}\n`)
  const err = 'Could not resolve to a PullRequest'
  const data = { linked0: null, linked1: { ...openPr, state: 'OPEN' } }
  pc.answer({ gh: { code: 1, err, out: JSON.stringify({ data, errors: [{ path: ['linked0'], message: err }] }) } })
  const seen = await look(pc)
  assert.deepEqual([seen.prError, seen.prs.map(pr => [pr.url, pr.state])], [undefined, [[openPr.url, 'pass']]])
  pc.answer({ gh: { code: 1, err: 'Not signed in', out: '{"data":null}' } })
  assert.equal((await look(pc)).prError, 'Not signed in')
})

test('an older worker joins each project that successfully resumes it, even without a row', async () => {
  const pc = computer()
  const other = join(pc.root, 'other')
  const third = join(pc.root, 'third')
  mkdirSync(other)
  mkdirSync(third)
  const agents = { out: JSON.stringify([worker('old-job', 'done', other)]) }
  pc.answer({ agents, launch: { code: 1, err: 'failed' } })
  assert.equal((await pc.tower(['resume', 'old-job'], 'go', {}, pc.project)).code, 1)
  assert.deepEqual((await look(pc)).jobs, [])
  pc.answer({ agents })
  for (const dir of [pc.project, third]) assert.equal((await pc.tower(['resume', 'old-job'], 'go', {}, dir)).code, 0)
  pc.answer({
    agents: { out: JSON.stringify([worker('old-job', 'working', other), worker('old-job', 'working', third)]) },
  })
  assert.deepEqual(
    (await look(pc)).jobs.map(job => job.project),
    ['other'],
  )
  assert.equal((await look(pc, third)).jobs.length, 2)
  pc.answer({ agents })
  await pc.tower(['start', other, 'old-job', 'claude'], 'new', {}, pc.home)
  assert.deepEqual((await look(pc)).jobs, [])
})

test('all projects means PRs from the accounts the projects here come from, and not from everywhere', async () => {
  const pc = computer()
  const code = join(pc.root, 'code')
  const tower = { TOWER_HOME: join(code, 'tower') }
  const asked = async (folder: string, more = {}) => {
    await look(pc, folder, more)
    return pc
      .calls()
      .filter(call => call.me === 'gh')
      .at(-1)!
      .args.filter(arg => /^(open|merged)=/.test(arg))
      .map(arg => arg.match(/ user:\S+/g)?.join('') ?? '')
  }
  mkdirSync(join(code, 'tower/reports'), { recursive: true })
  repo(join(pc.root, 'dotfiles'), 'https://github.com/dots/files')
  assert.deepEqual(await asked(code, tower), ['', ''], 'no projects there, so nothing to go by')
  repo(join(code, 'web'), 'https://github.com/Me/web.git')
  repo(join(code, 'mod'), 'git@github-work:me/mod.git')
  repo(join(code, 'other'), 'https://gitlab.com/someone/other')
  repo(join(code, 'fork'), 'https://github.com/me/fork')
  git(join(code, 'fork'), 'remote', 'add', 'upstream', 'https://github.com/original/fork')
  mkdirSync(join(code, 'local/.git'), { recursive: true })
  const both = ' user:me user:original'
  for (const folder of [code, join(code, 'tower'), join(code, 'tower/reports')])
    assert.deepEqual(await asked(folder, tower), [both, both], folder)
  assert.deepEqual(await asked(code), [both, both], 'also with the Tower folder somewhere else')
  assert.deepEqual(await asked(pc.home), ['', ''], 'the home folder says nothing about where projects lie')
  git(join(code, 'web'), '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '--allow-empty', '-m', 'x')
  mkdirSync(join(pc.root, 'trees'))
  git(join(code, 'web'), 'worktree', 'add', join(pc.root, 'trees/fix'))
  assert.deepEqual(
    await asked(join(pc.root, 'trees')),
    [' user:me', ' user:me'],
    'a worktree has its settings somewhere else',
  )
})

test('two projects can have a job with the same name, a copy of one worker is shown once', async () => {
  const pc = computer()
  const other = join(pc.root, 'other')
  mkdirSync(other)
  pc.answer({
    agents: {
      out: JSON.stringify([
        worker('fix', 'done', pc.project),
        worker('fix', 'working', pc.project, { startedAt: 5 }),
        worker('fix', 'done', other),
      ]),
    },
  })
  assert.deepEqual(
    (await look(pc, pc.home)).jobs.map(job => [job.name, job.project, job.state]),
    [
      ['fix', 'my project', 'working'],
      ['fix', 'other', 'done'],
    ],
  )
})

test('when one part fails, the rest is still there and says which part it was', async () => {
  const pc = computer()
  const web = join(pc.root, 'web')
  const jobs = JSON.stringify([worker('web-a', 'working', web)])
  repo(web, 'https://github.com/me/web')
  const cases: [Parameters<Computer['answer']>[0], RegExp | null, RegExp | null][] = [
    [
      { gh: { err: 'To get started, please run: gh auth login\nmore', code: 4 } },
      null,
      /^To get started, please run: gh auth login$/,
    ],
    [{ gh: { out: '<html>502 Bad Gateway</html>' } }, null, /makes no sense/],
    [{ gh: { out: '{"data":null}' } }, null, /makes no sense/],
    [{ gh: { out: prs([null, {}, openPr]) } }, null, null],
    [{ agents: { out: 'A new version is available!' } }, /list of chats/, null],
    [{ agents: { out: 'null' } }, /list of chats/, null],
    [{ agents: { err: 'not logged in', code: 1 } }, /^not logged in$/, null],
  ]
  for (const [answers, jobError, prError] of cases) {
    pc.answer({ agents: { out: jobs }, gh: { out: prs([openPr]) }, ...answers })
    const seen = await look(pc, web)
    assert.match(seen.jobError ?? '', jobError ?? /^$/)
    assert.match(seen.prError ?? '', prError ?? /^$/)
    assert.deepEqual([seen.jobs.length, seen.prs.length], [jobError ? 0 : 1, prError ? 0 : 1])
    assert.equal((await pc.tower(['status', web])).code, 0)
  }
})

test(
  'VS Code can have a newer Claude Code than the terminal, and the newest is used',
  { skip: process.platform === 'win32' && 'needs a real claude.exe' },
  async () => {
    const pc = computer()
    const usesOne = async () => (await look(pc, pc.home, { TOWER_CLAUDE: '' })).jobs[0]?.name
    const install = (file: string, version: string, name: string) => {
      mkdirSync(join(pc.root, file, '..'), { recursive: true })
      writeFileSync(
        join(pc.root, file),
        `#!${process.execPath}\nconsole.log(process.argv[2] === '--version' ? '${version} (Claude Code)' : '${JSON.stringify([worker(name, 'working', pc.project)])}')\n`,
      )
      chmodSync(join(pc.root, file), 0o755)
    }
    const inCode = (version: string) =>
      install(
        `.vscode/extensions/anthropic.claude-code-${version}-darwin-arm64/resources/native-binary/claude`,
        version,
        `code-${version}`,
      )
    install('bin/claude', '2.1.316', 'terminal')
    assert.equal(await usesOne(), 'terminal')
    inCode('2.1.99')
    assert.equal(await usesOne(), 'terminal')
    inCode('2.1.358')
    assert.equal(await usesOne(), 'code-2.1.358')
    install('bin/claude', '2.1.358', 'terminal')
    assert.equal(await usesOne(), 'terminal', 'the same version, so the one you installed yourself')
  },
)

test('in one project Tower is not even told about the others', async () => {
  const pc = computer()
  pc.board(
    "# Board\n## Working\n- Mine | my project\n  my note\n- Theirs | secret\n  their note\n- Nobody's\n## Done\n- Also theirs | secret\n",
  )
  const one = (await pc.tower(['status', pc.project])).out
  const all = (await pc.tower(['status', pc.home])).out
  assert.ok(
    one.endsWith(
      "only what is about my project:\n# Board\n## Working\n- Mine | my project\n  my note\n- Nobody's\n## Done",
    ),
  )
  assert.match(all, /- Theirs \| secret\n {2}their note/)
})

test('a worker that is closed is called that, so Tower knows how to reach it', async () => {
  const pc = computer()
  pc.answer({
    agents: { out: JSON.stringify([worker('a', 'done', pc.project, { pid: 5 }), worker('b', 'done', pc.project)]) },
  })
  assert.match(
    (await pc.tower(['status', pc.project])).out,
    /worker \| a \| done \| my project\nworker \| b \| done \| closed \| my project/,
  )
})

test('Tower reads what is left of each plan with the overview, when the panel saw it lately', async () => {
  const pc = computer()
  const dir = join(pc.root, '.cache/control-tower')
  const inDays = (days: number) => new Date(Date.now() + days * 864e5).toISOString()
  mkdirSync(dir, { recursive: true })
  const keep = (maker: string, age: number, plan: object) =>
    writeFileSync(join(dir, `plan-${maker}.json`), JSON.stringify({ at: Date.now() - age, plan }))
  keep('claude', 60_000, { name: 'Claude', left: 60, resets: inDays(3), others: [{ name: 'Fable', left: 82 }] })
  keep('codex', 60_000, { name: 'Codex', left: 90, resets: inDays(0.2), others: [] })
  assert.match(
    (await pc.tower(['status', pc.project])).out,
    /\nPlans: Claude 60% left, 20% for each day until it resets, Fable 82%\. Codex 90% left, 90% for each day until it resets\n/,
  )
  keep('claude', 2 * 36e5, { name: 'Claude', left: 60, resets: inDays(3), others: [] })
  const old = await pc.tower(['status', pc.project])
  assert.match(old.out, /\nPlans: Codex/)
  assert.ok(!old.out.includes('Next to build'))
})

test('Tower is told who builds next, from both plans and all projects on the board', async () => {
  const pc = computer()
  const dir = join(pc.root, '.cache/control-tower')
  mkdirSync(dir, { recursive: true })
  const resets = new Date(Date.now() + 6 * 864e5).toISOString()
  const keep = (name: string, size: number) =>
    writeFileSync(
      join(dir, `plan-${name.toLowerCase()}.json`),
      JSON.stringify({ at: Date.now(), plan: { name, left: 90, resets, others: [], size } }),
    )
  keep('Claude', 200)
  keep('Codex', 100)
  const next = async () => JSON.parse((await pc.tower(['status', pc.project, '--json'])).out).next
  assert.deepEqual(await next(), ['claude', 'astra', 'claude', 'claude'])
  pc.board('## Working\n- A | shop | claude | shop-a\n- B | web | claude | web-b\n- C | web | claude | web-c\n')
  assert.deepEqual(await next(), ['astra', 'astra', 'claude', 'claude'])
  assert.match((await pc.tower(['status', pc.project])).out, /\nNext to build: astra, astra, claude, claude\n/)
})

test('only names on GitHub are used on GitHub', () => {
  for (const remote of [
    'https://github.com/me/web.git',
    'https://token@github.com/me/web',
    'git@github.com:me/web.git',
    'git@github-work:me/web',
    'ssh://git@ssh.github.com:443/me/web.git',
    'https://www.github.com/me/web/',
  ])
    assert.equal(githubName(remote), 'me/web', remote)
  for (const remote of [
    '',
    'https://git.internal/team/private.git',
    'git@gitlab.com:team/private',
    'https://github.company.com/team/private',
    'https://example.com/github/team/private',
    '/srv/git/web',
  ])
    assert.equal(githubName(remote), '', remote)
})

test("the text names board lines the panel cannot show, and the user's own rules", async () => {
  const pc = computer()
  pc.board('# Board\n\n## Working\n- Fine | web\nLoose words\n  Details under a row\n')
  pc.report('../AGENTS.md', 'Claude gets two of three builds.\n')
  const { out } = await pc.tower(['status', pc.project])
  assert.match(out, /rewrite them as rows: 5\n/)
  assert.match(out, /they win over yours:\nClaude gets two of three builds\./)
})

test('a PR never looks ready when it is not', () => {
  const state = (tests: string | null, more = {}) =>
    prState({
      ...openPr,
      commits: { nodes: [{ commit: { statusCheckRollup: tests ? { state: tests } : null } }] },
      ...more,
    })
  assert.deepEqual(
    [state('SUCCESS'), state('FAILURE'), state('PENDING'), state(null)],
    ['pass', 'fail', 'running', 'untested'],
  )
  assert.deepEqual(
    [
      state('SUCCESS', { isDraft: true }),
      state('SUCCESS', { mergeable: 'CONFLICTING' }),
      state('SUCCESS', { reviewDecision: 'CHANGES_REQUESTED' }),
    ],
    ['draft', 'clash', 'changes'],
  )
  assert.equal(prState({ ...openPr, commits: { nodes: [] } }), 'untested')
})

test('a worker is shown with what it does and the worktree it works in, never with one that others work in', async () => {
  const pc = computer()
  const web = join(pc.root, 'web')
  const trees = ['fix', 'fix-2', 'old'].map(name => join(pc.root, 'trees', name))
  const [fix, fix2] = trees as [string, string]
  repo(web, 'https://github.com/me/web')
  git(web, '-c', 'user.name=a', '-c', 'user.email=a@b.c', 'commit', '--allow-empty', '-m', 'x')
  for (const tree of trees) git(web, 'worktree', 'add', tree)
  const slashes = (path: string) => path.replaceAll('\\', '/')
  const logs = join(pc.root, '.claude/projects/some-project')
  mkdirSync(logs, { recursive: true })
  const list = trees.map(slashes).join('\n')
  const log = (name: string, ...lines: object[]) =>
    writeFileSync(join(logs, `session-of-${name}.jsonl`), lines.map(line => `${JSON.stringify(line)}\n`).join(''))
  const got = (content: string) => ({ type: 'user', message: { content: [{ type: 'tool_result', content }] } })
  const ran = (command: string, description = 'Run the tests') => ({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name: 'Bash', input: { command, description } }] },
  })
  // A program, a shell and Git Bash each write a path in their own way.
  const ways = [fix2, slashes(fix2), slashes(fix2).replace(/^(\w):/, (_, drive: string) => `/${drive.toLowerCase()}`)]
  log(
    'busy',
    got(list),
    ...ways.map(way => ran(way)),
    ran('cd ~/trees/fix-2'),
    ran('cd ~/trees/fix-2 && git push', 'Push the branch'),
    ran(`cat ${fix}/a.ts`),
    { type: 'assistant', message: { content: [{ type: 'text', text: 'It waits for its turn to push.\n\nMore.' }] } },
    // Another worker holds the line, and is named again and again. One picture is bigger than half a megabyte.
    ...Array.from({ length: 30 }, () => got(`still waiting for ${fix}`)),
    got('x'.repeat(700_000)),
  )
  log('looking', got(list), got(list), ran('git worktree list'))
  const names = ['busy', 'looking', 'new']
  pc.answer({ agents: { out: JSON.stringify(names.map(name => worker(name, 'working', web))) } })
  assert.deepEqual(
    (await look(pc, web)).jobs.map(job => [job.name, job.worktree]),
    [
      ['busy', 'fix-2'],
      ['looking', ''],
      ['new', ''],
    ],
  )
  assert.deepEqual(
    (await look(pc, web)).jobs.map(job => job.now),
    ['It waits for its turn to push.', 'Run the tests', ''],
  )
  assert.match(
    (await pc.tower(['status', web])).out,
    /worker \| busy \| working \| closed \| web \| worktree fix-2 \| now: It waits for its turn to push\.\n/,
  )
})

test('many programs can change the board at once, and one that was killed halfway does not lock it', async () => {
  const pc = computer()
  const all = Array.from({ length: 12 }, (_, i) => `web-${i}`)
  const lock = join(pc.home, 'board.md.lock')
  await pc.tower(['status', pc.project])
  mkdirSync(lock)
  utimesSync(lock, new Date(0), new Date(0))
  await Promise.all(all.map(name => pc.tower(['row', 'working', `Job | web | claude | ${name}`])))
  const board = readFileSync(join(pc.home, 'board.md'), 'utf8')
  assert.deepEqual(
    all.filter(name => !new RegExp(`\\| ${name}\\n`).test(board)),
    [],
  )
  assert.equal(existsSync(lock), false)
})
