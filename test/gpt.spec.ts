import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import type { Overview } from '../types/index.d.ts'
import { computer, git, openPr, prs, readPanel, upFor, worker } from './helpers.ts'

type Pc = ReturnType<typeof computer>
const slash = (path: string) => path.replace(/\\/g, '/')
const asked = (pc: Pc, method: string) =>
  pc
    .calls()
    .filter(call => call.me === 'service' && call.args[0] === method)
    .map(call => call.params!)
const services = (pc: Pc) => pc.calls().filter(call => call.args.includes('--listen'))
const readers = (pc: Pc) => pc.calls().filter(call => call.args[0] === 'app-server' && !call.args.includes('--listen'))
const jobIn = async (pc: Pc) => (await readPanel(pc)).jobs[0]!

/** A computer where Codex trusts the project, which is in git. */
const withCodex = () => {
  const pc = computer()
  git(pc.project, 'init', '-q', '-b', 'main')
  git(pc.project, 'commit', '-q', '--allow-empty', '-m', 'x')
  const service = (more = {}, answers = {}) => pc.answer({ service: { trusted: [pc.project], ...more }, ...answers })
  service()
  return { pc, service }
}
const start = (pc: Pc, name = 'my-job', size = 'normal') =>
  pc.tower(['start', pc.project, name, 'astra', size], 'Fix "it" åäö 🚀')

test("Astra's job is a session of its own in Codex, and no Claude is started for it", async () => {
  const { pc } = withCodex()
  const { code, out, err } = await start(pc)
  const tree = `${slash(pc.project)}-worktrees/my-job`
  assert.deepEqual([code, err], [0, ''])
  assert.match(out, /^started 01a2c200-\S+\nAstra: gpt-6\.3-astra, high effort\. Claude: opus, high effort, reviews\.$/)
  const [thread] = asked(pc, 'thread/start')
  const [turn] = asked(pc, 'turn/start')
  const text = turn!.input[0].text
  assert.deepEqual(
    [slash(thread!.cwd), thread!.model, turn!.effort, thread!.approvalPolicy, thread!.approvalsReviewer],
    [slash(pc.project), 'gpt-6.3-astra', 'high', 'on-request', 'auto_review'],
  )
  assert.ok(text.endsWith('THE JOB:\nFix "it" åäö 🚀'))
  assert.ok(text.includes(`Your worktree is ready at "${tree}", on your own branch my-job`))
  assert.match(text, /Never merge\. Never send a message to a person\./)
  assert.equal(asked(pc, 'thread/name/set')[0]!.name, 'my-job (open from Tower)')
  assert.deepEqual([pc.launches().length, services(pc).map(call => call.key)], [0, ['']])
  await start(pc, 'small', 'easy')
  assert.deepEqual([services(pc).length, asked(pc, 'turn/start')[1]!.model], [1, 'gpt-6.2-sol'])
  assert.match(asked(pc, 'turn/start')[1]!.input[0].text, /do not ask for a review/)
})

test('full access needs a personal choice and changes only at the next idle resume', async () => {
  const { pc, service } = withCodex()
  const config = { default_permissions: ':danger-full-access' }
  service({ config })
  const pick = (choice: string) => pc.tower(['settings', 'rights', choice])
  const resume = () => pc.tower(['resume', 'my-job'], 'x')
  const turns = () => asked(pc, 'turn/start').map(turn => turn.permissions)
  const warning = /your own Codex setup.*full access/i
  assert.doesNotMatch((await start(pc)).out, warning)
  assert.equal(asked(pc, 'thread/start')[0]!.config.thread_unload_delay_secs, undefined)
  assert.equal((await pick('codex')).code, 0)
  assert.match((await resume()).out, /still working/)
  assert.deepEqual(asked(pc, 'thread/settings/update'), [])
  service({ config, turn: { status: 'completed' }, chatOpen: true })
  assert.match((await resume()).out, warning)
  assert.match((await start(pc, 'other')).out, warning)
  await pick('tower')
  assert.doesNotMatch((await resume()).out, warning)
  assert.deepEqual(turns(), ['tower', ':danger-full-access', ':danger-full-access', 'tower'])
  assert.deepEqual(
    asked(pc, 'thread/settings/update').map(p => p.permissions ?? p.sandboxPolicy.type),
    ['dangerFullAccess', 'tower'],
  )
})

test('Tower can still review Git approvals when personal full access needs none', async () => {
  const { pc, service } = withCodex()
  const config = { sandbox_mode: 'danger-full-access', approval_policy: 'never', approvals_reviewer: 'user' }
  service({ config })
  assert.equal((await start(pc)).code, 0)
  service({ config, turn: { status: 'completed' }, chatOpen: true })
  await pc.tower(['settings', 'rights', 'codex'])
  const resume = () => pc.tower(['resume', 'my-job'], 'x')
  assert.equal((await resume()).code, 0)
  await pc.tower(['settings', 'rights', 'tower'])
  assert.equal((await resume()).code, 0)
  assert.deepEqual(
    asked(pc, 'turn/start').map(p => [p.approvalPolicy, p.approvalsReviewer]),
    [
      ['on-request', 'auto_review'],
      ['never', 'user'],
      ['on-request', 'auto_review'],
    ],
  )
  assert.deepEqual(
    asked(pc, 'thread/settings/update').map(p => p.approvalPolicy),
    ['never', 'on-request'],
  )
})

test('restricted approval policies stay in force and explain a blocked or waiting commit', async () => {
  const { pc, service } = withCodex()
  service({ config: { sandbox_mode: 'workspace-write', approval_policy: 'never' } })
  assert.match((await start(pc)).out, /cannot approve.*commit/)
  assert.equal(asked(pc, 'turn/start')[0]!.approvalPolicy, 'never')
  service({ config: { sandbox_mode: 'workspace-write', approvals_reviewer: 'user' }, turn: { status: 'completed' } })
  assert.match((await pc.tower(['resume', 'my-job'], 'x')).out, /wait for you.*commit/)
  assert.equal(asked(pc, 'turn/start')[1]!.approvalsReviewer, 'user')
})

test('granular sandbox approvals control the commit and read-only warnings on start and resume', async () => {
  const { pc, service } = withCodex()
  const policy = (sandbox_approval: boolean) => ({ granular: { sandbox_approval, rules: true } })
  const setup = (allowed: boolean) => ({
    config: { approval_policy: policy(allowed), approvals_reviewer: 'user', sandbox_mode: 'read-only' },
    effectiveSandbox: { type: 'readOnly' },
  })
  service(setup(false))
  const first = await start(pc)
  const resume = async (allowed: boolean) => {
    service({ ...setup(allowed), turn: { status: 'completed' } })
    return pc.tower(['resume', 'my-job'], 'next')
  }
  for (const result of [first, await resume(false)]) {
    assert.match(result.out, /may be unable to commit/)
    assert.match(result.out, /cannot write edits or a report/)
    assert.doesNotMatch(result.out, /need approval|may wait for you/)
  }
  const allowed = await resume(true)
  assert.match(allowed.out, /need approval[^]*may wait for you/)
  assert.doesNotMatch(allowed.out, /may be unable to commit/)
  assert.deepEqual(
    asked(pc, 'turn/start').map(p => p.approvalPolicy),
    [policy(false), policy(false), policy(true)],
  )
})

test('a loaded job never resumes with earlier file rules, even if the personal profile keeps its name', async () => {
  const { pc, service } = withCodex()
  const config = (path: string) => ({
    default_permissions: 'local',
    permissions: {
      local: { extends: ':workspace', filesystem: { [path]: 'deny' } },
    },
  })
  const resume = () => pc.tower(['resume', 'my-job'], 'x')
  service({ config: config('~/old') })
  await start(pc)
  const update = { turn: { status: 'completed' }, config: config('~/new') }
  service({ ...update, isLoaded: true, chatOpen: true })
  assert.match((await resume()).err, /earlier permissions.*chat/i)
  assert.equal(asked(pc, 'turn/start').length, 1)
  service({ ...update, isLoaded: true, chatOpen: false })
  assert.equal((await resume()).code, 0)
  const next = asked(pc, 'thread/resume').at(-1)!.config
  assert.equal(next.permissions[next.default_permissions].filesystem['~/new'], 'deny')
  assert.equal(asked(pc, 'turn/start').at(-1)!.permissions, next.default_permissions)
})

test('on Codex before idle reload, retries leave the 30 minute timer alone', async () => {
  const { pc, service } = withCodex()
  service({ beforeReload: true })
  await start(pc)
  const update = { beforeReload: true, turn: { status: 'completed' }, config: { sandbox_mode: 'read-only' } }
  service(update)
  const resume = () => pc.tower(['resume', 'my-job'], 'x')
  for (let i = 0; i < 2; i++) assert.match((await resume()).err, /30 minutes.*no chat/i)
  assert.deepEqual(asked(pc, 'thread/resume'), [])
  assert.equal(asked(pc, 'turn/start').length, 1)
  service({ ...update, isLoaded: false })
  assert.equal((await resume()).code, 0)
  const next = asked(pc, 'thread/resume')[0]!.config
  assert.equal(next.permissions[next.default_permissions].extends, ':read-only')
  service(update)
  assert.equal((await resume()).code, 0)
})

test('a change to web search needs a reload even when full access keeps the same name', async () => {
  const { pc, service } = withCodex()
  const config = { sandbox_mode: 'danger-full-access' }
  service({ config })
  await pc.tower(['settings', 'rights', 'codex'])
  await start(pc)
  const update = { turn: { status: 'completed' }, config: { ...config, web_search: 'disabled' } }
  const resume = () => pc.tower(['resume', 'my-job'], 'x')
  service({ ...update, chatOpen: true })
  assert.match((await resume()).err, /earlier permissions.*chat/i)
  assert.equal(asked(pc, 'turn/start').length, 1)
  service(update)
  assert.equal((await resume()).code, 0)
  assert.equal(asked(pc, 'thread/resume').at(-1)!.config.web_search, 'disabled')
  assert.equal(asked(pc, 'turn/start').length, 2)
})

// Run the same preparation as the Chat button without opening a terminal.
const interactive = (pc: Pc) => {
  const gpt = new URL('../src/gpt.ts', import.meta.url)
  const code = `import { wakeGpt, gptCalled } from ${JSON.stringify(gpt.href)}; console.log(await wakeGpt(gptCalled('my-job')))`
  return execFileSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', code], {
    env: pc.env,
    encoding: 'utf8',
  }).trim()
}

for (const [requested, actual, opens, effectiveProfile] of [
  ['workspace-write', 'readOnly', true],
  ['danger-full-access', 'workspaceWrite', true],
  ['workspace-write', 'workspaceWrite', true],
  ['read-only', 'workspaceWrite', false],
  ['workspace-write', 'dangerFullAccess', false],
  ['workspace-write', 'externalSandbox', false],
  ['workspace-write', undefined, false],
  [':workspace', 'readOnly', true, ':read-only'],
  [':danger-full-access', 'dangerFullAccess', true, null],
  [':danger-full-access', 'workspaceWrite', true, null],
  [':read-only', 'workspaceWrite', false, ':read-only'],
  [':workspace', undefined, false, ':workspace'],
] as const) {
  test(`Chat and resume check the sandbox for ${requested} when Codex reports ${actual}`, async () => {
    const { pc, service } = withCodex()
    const config = requested.startsWith(':') ? { default_permissions: requested } : { sandbox_mode: requested }
    const setup = { isOld: true, config }
    service(setup)
    await pc.tower(['settings', 'rights', 'codex'])
    assert.equal((await start(pc)).code, 0)
    service({ ...setup, turn: { status: 'completed' }, effectiveSandbox: { type: actual }, effectiveProfile })
    assert.equal(interactive(pc), String(opens), 'idle')
    assert.equal((await pc.tower(['stop', 'my-job'])).code, 0)
    assert.equal(interactive(pc), String(opens), 'closed')
    const result = await pc.tower(['resume', 'my-job'], 'next')
    assert.equal(result.code, opens ? 0 : 1, result.err)
    if (!opens) assert.match(result.err, /could not confirm.*sandbox/i)
    if (!opens && actual === 'dangerFullAccess') assert.match(result.err, /full access/)
    assert.equal(asked(pc, 'turn/start').length, opens ? 2 : 1)
  })
}

test('a current Codex can limit personal full access on start, Chat and resume', async () => {
  const { pc, service } = withCodex()
  const config = { default_permissions: ':danger-full-access', approval_policy: 'never' }
  const limited = { config, effectiveProfile: null, effectiveSandbox: { type: 'readOnly', networkAccess: false } }
  service(limited)
  await pc.tower(['settings', 'rights', 'codex'])
  const first = await start(pc)
  assert.equal(first.code, 0, first.err)
  assert.match(first.out, /your own Codex setup[^]*read-only[^]*unable to commit/)
  assert.doesNotMatch(first.out, /with full access/)
  const idle = { ...limited, turn: { status: 'completed' }, chatOpen: true }
  service(idle)
  assert.equal(interactive(pc), 'true')
  assert.deepEqual(asked(pc, 'thread/settings/update'), [])
  assert.equal((await pc.tower(['resume', 'my-job'], 'next')).code, 0)
  assert.deepEqual(asked(pc, 'turn/start').at(-1)!.sandboxPolicy, limited.effectiveSandbox)
  assert.equal((await pc.tower(['stop', 'my-job'])).code, 0)
  service({ ...idle, effectiveProfile: ':workspace', effectiveSandbox: { type: 'workspaceWrite' } })
  assert.equal(interactive(pc), 'true')
  const resumed = await pc.tower(['resume', 'my-job'], 'next')
  assert.equal(resumed.code, 0, resumed.err)
  assert.match(resumed.out, /your own Codex setup[^]*workspace[^]*unable to commit/)
  assert.doesNotMatch(resumed.out, /with full access/)
  assert.deepEqual(
    asked(pc, 'thread/settings/update').map(p => p.permissions),
    [':read-only'],
  )
  const turns = asked(pc, 'turn/start')
  assert.ok(turns.every(p => p.permissions === undefined))
  assert.equal(turns[2]!.sandboxPolicy, undefined, 'keep the active profile and its file rules')
  service({ ...idle, effectiveSandbox: { type: 'externalSandbox' } })
  assert.equal(interactive(pc), 'false')
  assert.match((await pc.tower(['resume', 'my-job'], 'next')).err, /could not confirm.*sandbox/i)
  assert.equal(asked(pc, 'turn/start').length, 3)
})

test('Chat checks extra workspace access with or without a profile name', async () => {
  const { pc, service } = withCodex()
  const setup = { isOld: true, config: { default_permissions: ':workspace' } }
  service(setup)
  await pc.tower(['settings', 'rights', 'codex'])
  assert.equal((await start(pc)).code, 0)
  const opens = (
    effectiveSandbox: object,
    effectiveProfile: string | null = null,
    runtimeWorkspaceRoots?: string[],
  ) => {
    service({ ...setup, turn: { status: 'completed' }, effectiveProfile, effectiveSandbox, runtimeWorkspaceRoots })
    return interactive(pc)
  }
  assert.equal(opens({ type: 'readOnly', networkAccess: true }), 'false')
  assert.equal(opens({ type: 'workspaceWrite', writableRoots: 'unknown' }), 'false')
  assert.equal(opens({ type: 'workspaceWrite', writableRoots: [pc.root] }), 'false')
  assert.equal(opens({ type: 'workspaceWrite', writableRoots: [pc.project] }), 'true')
  assert.equal(opens({ type: 'workspaceWrite' }, ':workspace', [pc.root]), 'false')
  assert.equal(opens({ type: 'workspaceWrite' }, ':workspace', [pc.project]), 'true')
})

test('Chat requires the custom profile because read-only alone cannot confirm its denied paths', async () => {
  const { pc, service } = withCodex()
  const config = { default_permissions: 'local', permissions: { local: { filesystem: { '~/private': 'deny' } } } }
  const setup = { isOld: true, config }
  service(setup)
  await pc.tower(['settings', 'rights', 'codex'])
  assert.equal((await start(pc)).code, 0)
  const idle = { ...setup, turn: { status: 'completed' }, effectiveSandbox: { type: 'readOnly' } }
  service({ ...idle, effectiveProfile: null })
  assert.equal(interactive(pc), 'false')
  service({ ...idle, effectiveProfile: 'local' })
  assert.equal(interactive(pc), 'true')
  assert.equal((await pc.tower(['resume', 'my-job'], 'next')).code, 0)
  assert.equal(asked(pc, 'turn/start').at(-1)!.sandboxPolicy, undefined)
})

test('Chat joins a loaded idle job without the overrides that stop its background commands', async () => {
  const { pc, service } = withCodex()
  await start(pc)
  service({ turn: { status: 'completed' } })
  assert.equal(interactive(pc), 'true')
  const [join] = asked(pc, 'thread/resume')
  assert.deepEqual(join, { threadId: asked(pc, 'turn/start')[0]!.threadId, excludeTurns: true })
  assert.deepEqual(asked(pc, 'thread/settings/update'), [])
  service({ turn: { status: 'completed' }, isLoaded: false })
  assert.equal(interactive(pc), 'true')
  assert.equal(asked(pc, 'thread/resume').at(-1)!.config.default_permissions, 'tower')
  service({ turn: { status: 'completed' }, config: { approval_policy: 'never' } })
  assert.equal(interactive(pc), 'true')
  assert.equal(asked(pc, 'thread/resume').at(-1)!.approvalPolicy, 'never')
})

test('Chat leaves a running job alone but takes full access away when it is idle', async () => {
  const { pc, service } = withCodex()
  const config = { sandbox_mode: 'danger-full-access' }
  service({ config })
  await pc.tower(['settings', 'rights', 'codex'])
  await start(pc)
  await pc.tower(['settings', 'rights', 'tower'])
  interactive(pc)
  assert.deepEqual(asked(pc, 'thread/resume'), [])
  service({ config, chatOpen: true, turn: { status: 'completed' } })
  const live = interactive(pc)
  assert.equal(asked(pc, 'thread/settings/update').at(-1)?.permissions, 'tower')
  assert.equal(live, 'true')
  assert.equal(asked(pc, 'turn/start').length, 1)
})

test('Chat can show a closed job without restoring old build rights', async () => {
  const { pc, service } = withCodex()
  await start(pc)
  service({ turn: { status: 'completed' } })
  await pc.tower(['stop', 'my-job'])
  service({ turn: { status: 'completed' }, config: { web_search: 'disabled' }, chatOpen: true })
  assert.equal(interactive(pc), 'false')
  assert.equal(asked(pc, 'thread/settings/update').at(-1)!.permissions, ':read-only')
  assert.equal(asked(pc, 'turn/start').length, 1)
})

test('Chat shows text only if stop could not take full access away and Codex still has the old rules', async () => {
  const { pc, service } = withCodex()
  const old = { isOld: true, sandbox: 'unelevated', fails: { 'thread/settings/update': 'unknown method' } }
  service({ ...old, config: { sandbox_mode: 'danger-full-access' } })
  await pc.tower(['settings', 'rights', 'codex'])
  assert.equal((await start(pc)).code, 0)
  const turn = {
    status: 'completed',
    items: [
      { type: 'userMessage', content: [{ type: 'text', text: 'Original question' }] },
      { type: 'agentMessage', text: 'The answer\x1b[2J' },
    ],
  }
  service({ ...old, config: { sandbox_mode: 'danger-full-access' }, turn })
  await pc.tower(['stop', 'my-job'])
  service({ ...old, config: { sandbox_mode: 'read-only' }, turn })
  assert.equal(interactive(pc), 'false')
  const view = await pc.tower(['open', '01a2c200-0000-7000-8000-000000000001', '--read-only'])
  assert.match(view.out, /Read-only[^]*Original question[^]*The answer/)
  assert.ok(!view.out.includes('\x1b'))
  assert.deepEqual(asked(pc, 'thread/resume'), [])
  assert.equal(asked(pc, 'turn/start').length, 1)
})

test('a different invalid request cannot turn off the profile checks', async () => {
  const { pc, service } = withCodex()
  service({
    profileError: { code: -32600, message: 'Invalid request: unknown variant `other`, expected one of `a`, `b`' },
  })
  await pc.tower(['settings', 'rights', 'codex'])
  assert.match((await start(pc)).err, /could not check which permissions/)
  assert.match((await pc.tower(['astra', pc.project, 'build'], 'x')).err, /could not read your Codex permissions/)
  assert.deepEqual(asked(pc, 'thread/start'), [])
  assert.ok(!pc.calls().some(call => call.args[0] === 'exec'))
})

test('a personal legacy sandbox still works with a warning when Codex has no profiles', async () => {
  const { pc, service } = withCodex()
  service({ isOld: true, config: { sandbox_mode: 'read-only' } }, { codex: { out: 'ok' } })
  const warning = /cannot protect your GitHub sign-in/
  assert.match((await pc.tower(['settings', 'rights', 'codex'])).err, warning)
  const job = await start(pc)
  assert.equal(job.code, 0)
  assert.match(job.out, warning)
  assert.match(job.out, /read-only.*report/i)
  assert.equal(asked(pc, 'thread/start')[0]!.config.sandbox_mode, 'read-only')
  assert.equal(asked(pc, 'turn/start')[0]!.sandboxPolicy, undefined)
  const sandbox = { type: 'readOnly', networkAccess: false }
  service(
    { isOld: true, config: { sandbox_mode: 'read-only' }, turn: { status: 'completed' }, effectiveSandbox: sandbox },
    { codex: { out: 'ok' } },
  )
  assert.equal((await pc.tower(['resume', 'my-job'], 'next')).code, 0)
  assert.deepEqual(asked(pc, 'turn/start')[1]!.sandboxPolicy, sandbox)
  assert.match((await pc.tower(['astra', pc.project, 'build'], 'x')).err, warning)
  assert.match((await pc.tower(['astra', pc.project, 'review'], 'x')).err, /too old/)
})

test('a one-off build follows the choice but a review keeps its read-only profile', async () => {
  const { pc, service } = withCodex()
  service({ config: { sandbox_mode: 'danger-full-access' } }, { codex: { out: 'ok' } })
  await pc.tower(['settings', 'rights', 'codex'])
  const run = (mode: string) => pc.tower(['astra', pc.project, mode], 'x')
  assert.match((await run('build')).err, /your own Codex setup with full access/)
  assert.equal((await run('review')).err, '')
  const [build, review] = pc
    .calls()
    .filter(call => call.args[0] === 'exec')
    .map(call => call.args)
  assert.ok(build!.includes('default_permissions=":danger-full-access"'))
  assert.ok(review!.includes('default_permissions="tower"'))
  assert.match(review!.join(' '), /":read-only"/)
})

test('a stricter custom profile can also request more writes without widening Tower', async () => {
  const { pc, service } = withCodex()
  const config = {
    default_permissions: 'local',
    permissions: {
      local: { extends: 'base', workspace_roots: { '/extra': true }, filesystem: { '/elsewhere': 'write' } },
      base: {
        extends: ':read-only',
        filesystem: { '/private': 'deny', ':workspace_roots': { '.env': 'deny' } },
        network: { enabled: false },
      },
      tower: { extends: ':workspace', filesystem: { ':root': 'write' } },
    },
  }
  service({ config })
  assert.equal((await start(pc)).code, 0)
  const { config: given } = asked(pc, 'thread/start')[0]!
  const selected = given.permissions[given.default_permissions]
  assert.notEqual(given.default_permissions, 'tower')
  assert.equal(selected.extends, ':read-only')
  assert.equal(selected.filesystem['/private'], 'deny')
  assert.equal(selected.workspace_roots['/extra'], undefined)
  assert.equal(selected.filesystem[join('/extra', '.env')], 'deny')
  assert.ok(!JSON.stringify(selected).includes('"write"'))
})

test('a read-only base can allow workspace writes without making temporary folders writable', async () => {
  const { pc, service } = withCodex()
  service({
    config: {
      default_permissions: 'local',
      permissions: {
        local: { extends: ':read-only', filesystem: { ':workspace_roots': { '.': 'write', '.env': 'deny' } } },
      },
    },
  })
  assert.equal((await start(pc)).code, 0)
  const { config } = asked(pc, 'thread/start')[0]!
  const profile = config.permissions[config.default_permissions]
  assert.deepEqual(profile.filesystem[':workspace_roots'], { '.': 'write', '.claude': 'read', '.env': 'deny' })
  assert.equal(profile.network.enabled, false)
  for (const dir of [':tmpdir', ':slash_tmp']) assert.equal(profile.filesystem[dir], 'read')
})

test('Tower caps root writes at its own folders and preserves explicit temporary writes', async () => {
  const { pc, service } = withCodex()
  const profile = async (name: string, local: object) => {
    service({ config: { default_permissions: 'local', permissions: { local } } })
    const result = await start(pc, name)
    assert.equal(result.code, 0, result.err)
    const config = asked(pc, 'thread/start').at(-1)!.config
    return config.permissions[config.default_permissions]
  }
  const wide = await profile('wide', { filesystem: { ':root': 'write', ':slash_tmp': 'deny', '/private': 'deny' } })
  assert.equal(wide.extends, ':workspace')
  assert.equal(wide.filesystem[':root'], 'read')
  assert.equal(wide.filesystem[':workspace_roots']['.claude'], 'read')
  assert.equal(wide.filesystem[':slash_tmp'], 'deny')
  assert.equal(wide.filesystem['/private'], 'deny')
  const bare = await profile('bare', { filesystem: { ':tmpdir': 'write' } })
  assert.equal(bare.filesystem[':tmpdir'], 'write')
  assert.equal(bare.filesystem[':root'], 'deny')
  assert.equal(bare.filesystem[':slash_tmp'], 'deny')
  const local = {
    extends: ':read-only',
    filesystem: { ':workspace_roots': { '.': 'write' }, ':tmpdir': 'write' },
  }
  const scoped = await profile('scoped', local)
  assert.equal(scoped.filesystem[':tmpdir'], 'write')
  assert.equal(scoped.filesystem[':slash_tmp'], 'read')

  if (process.platform !== 'win32') return
  const restricted = { extends: 'local', filesystem: { '~/private': 'deny', ':workspace_roots': { '.env': 'deny' } } }
  service({
    sandbox: 'unelevated',
    config: {
      default_permissions: 'restricted',
      permissions: { restricted, local },
      approval_policy: 'never',
      web_search: 'disabled',
    },
  })
  const simple = await start(pc, 'simple')
  assert.match(simple.out, /restricted.*read-only.*~\/private.*\.env.*web search.*approval/)
  const { config, approvalPolicy } = asked(pc, 'thread/start').at(-1)!
  assert.deepEqual(
    [config.sandbox_mode, config.sandbox_workspace_write.network_access, config.web_search, approvalPolicy],
    ['workspace-write', true, 'live', 'on-request'],
  )
  assert.equal(asked(pc, 'turn/start').at(-1)!.sandboxPolicy, undefined)
})

test('a scoped network rule never turns into unrestricted shell internet', async () => {
  const { pc, service } = withCodex()
  service({
    config: {
      default_permissions: 'local',
      permissions: {
        local: { extends: ':workspace', network: { enabled: true, domains: { 'example.org': 'allow' } } },
      },
    },
  })
  const { code, out } = await start(pc)
  assert.equal(code, 0)
  assert.match(out, /turned off shell internet/)
  const { config } = asked(pc, 'thread/start')[0]!
  assert.equal(config.permissions[config.default_permissions].network.enabled, false)
})

test('an unreadable profile explains why it stopped and leaves no worktree behind', async () => {
  const { pc, service } = withCodex()
  service({ config: { default_permissions: 'missing' } })
  assert.match((await start(pc)).err, /could not read your Codex permission profile/)
  assert.equal(asked(pc, 'thread/start').length, 0)
  assert.equal(git(pc.project, 'branch', '--list', 'my-job'), '')
})

test('a read-only or offline Codex stays that way under Tower', async () => {
  const { pc, service } = withCodex()
  service({ config: { sandbox_mode: 'read-only', web_search: 'disabled', approval_policy: 'never' } })
  assert.equal((await start(pc)).code, 0)
  const first = asked(pc, 'thread/start')[0]!
  const profile = first.config.permissions[first.config.default_permissions]
  assert.equal(profile.extends, ':read-only')
  assert.equal(profile.network.enabled, false)
  assert.equal(first.approvalPolicy, 'never')
  assert.equal(first.config.web_search, 'disabled')
  assert.ok(!JSON.stringify(profile).includes('"write"'))
  service({
    config: {
      sandbox_mode: 'workspace-write',
      sandbox_workspace_write: { network_access: false, exclude_slash_tmp: true },
    },
  })
  assert.equal((await start(pc, 'offline')).code, 0)
  const next = asked(pc, 'thread/start')[1]!.config
  const offline = next.permissions[next.default_permissions]
  assert.equal(offline.network.enabled, false)
  assert.equal(offline.filesystem[':slash_tmp'], 'read')
})

test('an extra denial survives both choices and only the build may open other keys', async () => {
  const { pc, service } = withCodex()
  const key = join(pc.root, '.aws')
  const gh = join(pc.root, '.config/gh')
  for (const dir of [key, gh]) mkdirSync(dir, { recursive: true })
  const config = {
    default_permissions: 'local',
    permissions: {
      local: {
        extends: ':workspace',
        filesystem: { '~/private': 'deny', ':workspace_roots': { '.env': 'deny' } },
        network: { enabled: false },
      },
    },
  }
  service({ config }, { codex: { out: 'ok' } })
  assert.equal((await start(pc)).code, 0)
  const current = () => {
    const c = asked(pc, 'thread/start').at(-1)!.config
    return c.permissions[c.default_permissions]
  }
  assert.equal(current().filesystem[key], 'deny')
  assert.equal(current().filesystem['~/private'], 'deny')
  assert.equal(current().filesystem[':workspace_roots']['.env'], 'deny')
  assert.equal(current().network.enabled, false)
  await pc.tower(['settings', 'rights', 'codex'])
  assert.match((await start(pc, 'own')).out, /your own Codex setup/i)
  assert.equal(current().extends, 'local')
  assert.equal(current().filesystem[key], undefined)
  const cache = join(pc.root, '.cache/control-tower')
  for (const path of [gh, cache, join(cache, 'codex.key'), join(cache, 'gpt-rights.json')])
    assert.equal(current().filesystem[path], 'deny')
  await pc.tower(['astra', pc.project, 'review'], 'x')
  for (const mode of ['exec', 'sandbox']) {
    const args = pc
      .calls()
      .filter(c => c.args[0] === mode)
      .at(-1)!
      .args.join(' ')
    assert.ok(args.includes(`${JSON.stringify(key)}="deny"`))
    assert.ok(args.includes('default_permissions="tower"'))
    if (mode === 'exec') assert.ok(args.includes('":read-only"'))
  }
})

test('any model Codex has can be named, short or in full, and keeps the effort of the size', async () => {
  const { pc, service } = withCodex()
  const last = () => {
    const turn = asked(pc, 'turn/start').at(-1)!
    return [turn.model, turn.effort]
  }
  assert.match((await start(pc, 'my-job', 'easy:Luna')).out, /\nAstra: gpt-6-luna, medium effort\.$/)
  assert.deepEqual([asked(pc, 'thread/start')[0]!.model, ...last()], ['gpt-6-luna', 'gpt-6-luna', 'medium'])
  // While it works it cannot change, and later it can.
  assert.match(
    (await pc.tower(['resume', 'my-job', 'easy:sol'], 'x')).err,
    /only gets another size or model when it has stopped/,
  )
  service({ turn: { status: 'completed' } })
  assert.equal((await pc.tower(['resume', 'my-job', 'hard:gpt-5.6-luna'], 'x')).code, 0)
  assert.deepEqual(last(), ['gpt-5.6-luna', 'xhigh'])
  const before = asked(pc, 'thread/start').length
  for (const model of ['haiku', 'una', 'gpt-7'])
    assert.match(
      (await start(pc, 'other', `easy:${model}`)).err,
      new RegExp(`no model called ${model} here\\. It has: gpt-6\\.3-astra, .*gpt-6-luna`),
    )
  assert.match((await start(pc, 'other', 'easy:')).err, /no model after the colon/)
  assert.match((await start(pc, 'other', 'security:luna')).err, /security work is for Claude/)
  assert.equal(asked(pc, 'thread/start').length, before)
})

test('two that start at the same moment share one service, and none is lost', async () => {
  const { pc, service } = withCodex()
  service({ slowToStart: 1500 })
  const done = await Promise.all(['one', 'two', 'three'].map(name => start(pc, name)))
  assert.deepEqual(
    done.map(({ err }) => err),
    ['', '', ''],
  )
  assert.equal(services(pc).length, 1)
  const { jobs } = JSON.parse((await pc.tower(['status', pc.project, '--json'])).out)
  assert.deepEqual(jobs.map((job: { name: string }) => job.name).sort(), ['one', 'three', 'two'])
})

test('only you can say that a project is trusted, so before that nothing starts', async () => {
  const { pc, service } = withCodex()
  const fix = join(pc.root, 'fix')
  git(pc.project, 'worktree', 'add', '-q', fix)
  for (const trusted of [[], [pc.root], [join(pc.root, 'my project 2')]]) {
    service({ trusted })
    assert.match((await start(pc)).err, /only the user can say that they trust it\. Run: trust "/)
  }
  assert.deepEqual([asked(pc, 'thread/start'), pc.has('../.cache/control-tower/astra/my-job.json')], [[], false])
  // Codex keeps folders in small letters on Windows. A worktree belongs to its project.
  service({ trusted: [process.platform === 'win32' ? pc.project.toLowerCase() : pc.project] })
  assert.equal((await pc.tower(['start', fix, 'my-job', 'astra'], 'x')).code, 0)
  assert.match(
    asked(pc, 'turn/start')[0]!.input[0].text,
    /Work right in the folder you were started in, without a new worktree/,
  )
})

test('trusted or not, Astra never works in your whole home, in settings or in the Tower folder', async () => {
  const { pc, service } = withCodex()
  const settings = join(pc.root, '.claude/skills/mine')
  mkdirSync(settings, { recursive: true })
  const dirs = [pc.root, settings, pc.home]
  service({ trusted: dirs })
  for (const dir of dirs)
    assert.match((await pc.tower(['start', dir, 'my-job', 'astra'], 'x')).err, /only builds inside one project/)
  assert.deepEqual(services(pc), [])
})

test('security work never goes to Astra', async () => {
  const { pc, service } = withCodex()
  for (const size of ['security', 'audit'])
    assert.match((await start(pc, 'my-job', size)).err, /security work is for Claude/)
  await start(pc)
  service({ turn: { status: 'completed' } })
  for (const size of ['security', 'audit'])
    assert.match((await pc.tower(['resume', 'my-job', size], 'x')).err, /security work is for Claude/)
  assert.equal(asked(pc, 'turn/start').length, 1)
})

test('the panel sees how it is doing', async () => {
  const { pc, service } = withCodex()
  const items = [
    { type: 'userMessage' },
    { type: 'agentMessage', text: 'I found the bug.\nMore.', startedAtMs: new Date(2026, 11, 29, 14, 5).getTime() },
    { type: 'commandExecution', command: 'git status' },
  ]
  await start(pc)
  const looks: [object, string, string, string][] = [
    [{ turn: { items } }, 'working', '', 'I found the bug.'],
    [{ flags: ['waitingOnApproval'] }, 'blocked', 'permission prompt', ''],
    [{ flags: ['waitingOnUserInput'] }, 'blocked', 'input needed', ''],
    [{ turn: { status: 'completed' } }, 'done', '', ''],
    [
      { turn: { status: 'failed', error: { message: 'You have hit your usage limit' } } },
      'failed',
      '',
      'You have hit your usage limit',
    ],
    [{ turn: { status: 'interrupted' } }, 'stopped', '', ''],
  ]
  for (const [more, ...right] of looks) {
    service(more)
    const { state, waitingFor, now, builder, isOpen, session } = await jobIn(pc)
    assert.deepEqual(
      [state, waitingFor, now, builder, isOpen, session],
      [...right, 'astra', true, '01a2c200-0000-7000-8000-000000000001'],
    )
  }
  service({ turn: { items } })
  assert.equal((await pc.tower(['logs', 'my-job'])).out, '14:05 I found the bug.')
  assert.equal((await jobIn(pc)).worktree, 'my-job')
})

test('a late failure stays visible after the turn ends', async () => {
  const { pc, service } = withCodex()
  await start(pc)
  const then = new Date(Date.now() - 2 * 60 * 60_000)
  utimesSync(join(pc.root, '.cache/control-tower/astra/my-job.json'), then, then)
  service({ turn: { status: 'failed', error: { message: 'usage limit' } } })
  const { state, now } = await jobIn(pc)
  assert.deepEqual([state, now], ['failed', 'usage limit'])
  service({ isLoaded: false, turn: { status: 'failed', error: { message: 'usage limit' } } })
  assert.equal((await jobIn(pc)).isOpen, false, 'a panel read must not make an old job recent again')
  const reads = asked(pc, 'thread/turns/list').length
  assert.equal((await jobIn(pc)).now, 'usage limit')
  assert.equal(asked(pc, 'thread/turns/list').length, reads)
  process.kill(JSON.parse(readFileSync(join(pc.root, '.cache/control-tower/codex.json'), 'utf8')).pid)
  const before = readers(pc).length
  assert.equal((await jobIn(pc)).now, 'usage limit')
  assert.equal(readers(pc).length, before)
})

test('it gets a message while it works, and more to do when it is done', async () => {
  const { pc, service } = withCodex()
  const resume = (...size: string[]) => pc.tower(['resume', 'my-job', ...size], 'Use blue')
  await start(pc)
  pc.report('my-job/report.md', 'first')
  assert.match((await resume()).out, /still working and has it now/)
  assert.deepEqual(
    asked(pc, 'turn/steer').map(call => [call.expectedTurnId, call.input[0].text]),
    [['turn-1', 'Use blue']],
  )
  assert.match((await resume('hard')).err, /only gets another size or model when it has stopped/)
  assert.match((await resume('normal')).out, /still working and has it now/)
  assert.equal(pc.has('my-job/report.md'), true)

  service({ turn: { status: 'completed' }, fails: { 'turn/start': 'usage limit' } })
  assert.match((await resume()).err, /usage limit/)
  assert.equal(readFileSync(join(pc.home, 'reports/my-job/report.md'), 'utf8'), 'first')
  service({ turn: { status: 'completed' }, isLoaded: false })
  // The same model that thinks longer is not another model, and only the program knows which one it was.
  assert.equal(
    (await resume('hard')).out,
    'my-job goes on\nAstra: gpt-6.3-astra, xhigh effort. Before: gpt-6.3-astra, high effort.',
  )
  assert.deepEqual([pc.has('my-job/report.md'), pc.has('my-job/report.old.md')], [false, true])
  const again = asked(pc, 'thread/resume').at(-1)!
  const turn = asked(pc, 'turn/start').at(-1)!
  // Codex forgets these when it puts a session away.
  assert.deepEqual(
    [again.approvalsReviewer, again.config],
    [asked(pc, 'thread/start')[0]!.approvalsReviewer, asked(pc, 'thread/start')[0]!.config],
  )
  assert.equal(turn.effort, 'xhigh')
  assert.match(
    turn.input[0].text,
    /^Use blue\n\nFrom Tower: when you are done, write a new report, as .*\/reports\/my-job\/report\.md\./,
  )
})

test('a folder without a remote sees its Astra job and linked PR without searching all projects', async () => {
  const { pc, service } = withCodex()
  const here = join(pc.root, 'notes')
  mkdirSync(here)
  const started = await pc.tower(['start', pc.project, 'my-job', 'astra', 'easy', 'Fix login'], 'go', {}, here)
  assert.equal(started.code, 0, started.err)
  const pr = { ...openPr, state: 'OPEN' }
  service({ flags: ['waitingOnApproval'] }, { gh: { out: JSON.stringify({ data: { linked0: pr } }) } })
  await pc.tower(['row', 'needs', `Fix login | my project | astra | my-job | ${pr.url}`])
  const seen = await readPanel(pc, here)
  assert.deepEqual([seen.jobs[0]?.waitingFor, seen.prs[0]?.url, seen.merged], ['permission prompt', pr.url, 0])
  const query = pc
    .calls()
    .find(call => call.me === 'gh')!
    .args.join(' ')
  assert.doesNotMatch(query, /search\(|author:@me/)
  assert.ok(query.includes(pr.url))
  await pc.tower(['row', 'done', 'my-job'])
  const closed = await readPanel(pc, here)
  assert.deepEqual([closed.jobs, closed.prs, closed.board.done], [[], [], []])
})

test('it is stopped by its name, and a name that works is not used twice', async () => {
  const { pc } = withCodex()
  await start(pc)
  assert.match((await start(pc)).err, /not finished yet/)
  assert.equal((await pc.tower(['stop', 'my-job'])).out, 'my-job is closed')
  assert.deepEqual(asked(pc, 'turn/interrupt'), [
    { threadId: '01a2c200-0000-7000-8000-000000000001', turnId: 'turn-1' },
  ])
  assert.equal((await jobIn(pc)).isOpen, false)
})

test('a closed job can be opened in other Codex apps, which do not know the rights Tower gives', async () => {
  const { pc, service } = withCodex()
  const stop = () => pc.tower(['stop', 'my-job'])
  const given = () => asked(pc, 'thread/settings/update').map(({ permissions }) => permissions)
  const title = () => asked(pc, 'thread/name/set').at(-1)!.name
  await start(pc)
  assert.deepEqual(given(), [])
  await stop()
  assert.deepEqual(given(), [':read-only'])
  assert.equal(title(), 'my-job')
  // Codex has put it away, so it is opened for this, with Tower's rights and not with wider ones.
  service({ turn: { status: 'completed' }, isLoaded: false })
  await stop()
  assert.equal(asked(pc, 'thread/resume').at(-1)!.config.default_permissions, 'tower')
  assert.equal(given().length, 2)
  // More to do: it works with Tower's rights again.
  await pc.tower(['resume', 'my-job'], 'x')
  assert.equal(asked(pc, 'turn/start').at(-1)!.permissions, 'tower')
  assert.equal(title(), 'my-job (open from Tower)')
  // An older Codex cannot do this, and closing works all the same.
  service({ turn: { status: 'completed' }, fails: { 'thread/settings/update': 'unknown method' } })
  assert.deepEqual([(await stop()).code, (await jobIn(pc)).isOpen], [0, false])
  // The simple sandbox on Windows has no rights with a name.
  if (process.platform !== 'win32') return
  const before = given().length
  service({ sandbox: 'unelevated', turn: { status: 'completed' } })
  await stop()
  assert.equal(given().length, before)
})

test('a job that unloads during interrupt still closes and gets read-only rights', async () => {
  const { pc, service } = withCodex()
  await start(pc)
  service({ unloadOnInterrupt: true })
  assert.equal((await pc.tower(['stop', 'my-job'])).code, 0)
  assert.equal((await jobIn(pc)).isOpen, false)
  assert.equal(asked(pc, 'thread/settings/update').at(-1)?.permissions, ':read-only')
})

test('Chat restores the Tower hint when it reopens a closed job, loaded or put away', async () => {
  const { pc, service } = withCodex()
  await start(pc)
  for (const isLoaded of [true, false]) {
    service({ isLoaded, turn: { status: 'completed' } })
    await pc.tower(['stop', 'my-job'])
    assert.equal(asked(pc, 'thread/name/set').at(-1)!.name, 'my-job')
    assert.equal(interactive(pc), 'true')
    assert.equal(asked(pc, 'thread/name/set').at(-1)!.name, 'my-job (open from Tower)')
  }
})

test('what a job left running, like a dev server, ends when it is stopped', async () => {
  const { pc, service } = withCodex()
  const ended = () => asked(pc, 'thread/backgroundTerminals/clean').length
  await start(pc)
  await pc.tower(['stop', 'my-job'])
  assert.equal(ended(), 1)
  service({ turn: { status: 'completed' } })
  await pc.tower(['stop', 'my-job'])
  assert.deepEqual([ended(), asked(pc, 'turn/interrupt').length], [2, 1])
  // Codex ended everything itself when it put the session away, and refuses to be asked then.
  service({
    turn: { status: 'completed' },
    isLoaded: false,
    fails: { 'thread/backgroundTerminals/clean': 'thread not found' },
  })
  assert.equal((await pc.tower(['stop', 'my-job'])).code, 0)
})

test('a Claude and an Astra with the same name in two projects are never mixed up', async () => {
  const { pc, service } = withCodex()
  await start(pc)
  service({}, { agents: { out: JSON.stringify([worker('my-job', 'done', pc.root)]) } })
  assert.match((await pc.tower(['resume', 'my-job'], 'yes, delete it')).err, /two workers are called my-job/)
})

test('looking never starts the service, and says so when a job was cut off with it', async () => {
  const { pc, service } = withCodex()
  const file = join(pc.root, '.cache/control-tower/codex.json')
  await pc.tower(['status', pc.project])
  assert.equal(services(pc).length, 0)
  await start(pc)
  process.kill(JSON.parse(readFileSync(file, 'utf8')).pid)
  assert.deepEqual([(await jobIn(pc)).state, services(pc).length], ['stopped', 1])
  // The next message brings both back.
  service({ turn: { status: 'interrupted' } })
  await pc.tower(['resume', 'my-job'], 'go on')
  assert.equal(services(pc).length, 2)
})

const panel = (pc: Pc, more = {}): Overview => {
  const cli = fileURLToPath(new URL('../tower.mjs', import.meta.url))
  return JSON.parse(
    execFileSync(process.execPath, ['--experimental-strip-types', cli, 'status', pc.home, '--json'], {
      env: { ...pc.env, ...more },
      encoding: 'utf8',
      timeout: 10_000,
    }),
  )
}

test('a live Codex that stops answering cannot take the rest of the panel down', async () => {
  const { pc, service } = withCodex()
  await start(pc)
  service({ flags: ['waitingOnApproval'] })
  assert.equal((await jobIn(pc)).state, 'blocked')
  pc.board('## Working\n- Fix login | my project | claude | other\n')
  const others = {
    agents: { out: JSON.stringify([worker('other', 'working', pc.project)]) },
    gh: { out: prs([openPr]) },
  }
  for (const hang of ['thread/loaded/list', 'thread/read', 'thread/turns/list']) {
    service({ hang }, others)
    const seen = panel(pc)
    assert.equal(seen.jobs.find(job => job.name === 'my-job')?.state, 'blocked')
    assert.equal(seen.jobs.find(job => job.name === 'other')?.state, 'working')
    assert.equal(seen.prs[0]?.url, openPr.url)
    assert.equal(seen.board.working[0]?.what, 'Fix login')
  }
  service({ turn: { status: 'completed' } })
  assert.equal((await jobIn(pc)).state, 'done')
  assert.equal(services(pc).length, 1)
})

test('a timed-out reader ends the process behind its launcher too', async t => {
  const { askEach } = await import('../src/codex.ts')
  const { isAlive } = await import('../src/programs.ts')
  const pc = computer()
  const file = join(pc.root, 'reader.pid')
  const launcher = join(pc.root, 'launch.mjs')
  const reader = `require('node:fs').writeFileSync(process.argv[1],String(process.pid));setTimeout(()=>{},60000)`
  writeFileSync(
    launcher,
    `import { spawn } from 'node:child_process'
    spawn(process.execPath, ['-e', ${JSON.stringify(reader)}, process.argv[2]], {stdio: 'inherit'})`,
  )
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const answer = askEach([process.execPath, launcher, file], 'thread/turns/list', [{}], { timeoutMs: 2000 })
  for (let i = 0; i < 1200 && !(existsSync(file) && readFileSync(file, 'utf8')); i++) await sleep(50)
  t.mock.timers.tick(2000)
  t.mock.timers.reset()
  assert.deepEqual(await answer, [])
  const pid = Number(readFileSync(file, 'utf8'))
  assert.ok(Number.isInteger(pid) && pid > 1)
  try {
    for (let i = 0; i < 40 && isAlive(pid); i++) await sleep(50)
    assert.equal(isAlive(pid), false)
  } finally {
    if (isAlive(pid)) process.kill(pid)
  }
})

test('one silent Codex cannot hold up the panel or hide the last known result', async () => {
  const pc = computer()
  const trusted = [pc.project]
  pc.answer({ service: { trusted } })
  await start(pc, 'known')
  pc.answer({ service: { trusted, flags: ['waitingOnApproval'] } })
  assert.equal((await jobIn(pc)).state, 'blocked')
  for (const name of ['one', 'two', 'three']) assert.equal((await start(pc, name)).code, 0)
  process.kill(JSON.parse(readFileSync(join(pc.root, '.cache/control-tower/codex.json'), 'utf8')).pid)
  pc.board('## Working\n- Fix login | my project | claude | other\n')
  pc.answer({
    agents: { out: JSON.stringify([worker('other', 'working', pc.project)]) },
    gh: { out: prs([openPr]) },
    service: { silent: true },
  })
  const before = readers(pc).length
  const began = performance.now()
  const seen = panel(pc)
  // The deadline can even expire before the stand-in writes its first log line.
  assert.ok(performance.now() - began >= 1900)
  assert.ok(readers(pc).length <= before + 1)
  assert.deepEqual(
    seen.prs.map(pr => pr.url),
    [openPr.url],
  )
  assert.equal(seen.board.working[0]?.what, 'Fix login')
  assert.deepEqual(Object.fromEntries(seen.jobs.map(job => [job.name, [job.state, job.now]])), {
    other: ['working', ''],
    known: ['blocked', ''],
    one: ['stopped', ''],
    two: ['stopped', ''],
    three: ['stopped', ''],
  })
  assert.equal(seen.jobs.find(job => job.name === 'known')?.waitingFor, 'permission prompt')
  const missing = panel(pc, { TOWER_CODEX: join(pc.root, 'gone') })
  assert.deepEqual(missing.jobs, seen.jobs)
  assert.equal(missing.jobError, undefined)
  const thread = asked(pc, 'turn/start')[0]!.threadId
  pc.answer({ service: { savedTurns: { [thread]: { status: 'completed' } } } })
  const attempts = readers(pc).length
  const next = await readPanel(pc, pc.home)
  assert.equal(readers(pc).length, attempts + 1)
  assert.equal(next.jobs.find(job => job.name === 'known')?.state, 'done')
})

test('after a reboot the panel reads saved turns without reopening jobs or trusting their reports', async () => {
  const pc = computer()
  const trusted = [pc.project]
  pc.answer({ service: { trusted } })
  const savedTurns: Record<string, object> = {}
  let missing = ''
  for (const status of ['completed', 'failed', 'interrupted', 'missing']) {
    assert.equal((await start(pc, status)).code, 0)
    pc.report(status + '/report.md')
    const id = asked(pc, 'turn/start').at(-1)!.threadId
    if (status !== 'missing')
      savedTurns[id] = { status, error: status === 'failed' ? { message: 'usage limit' } : null }
    else missing = id
  }
  pc.answer({ service: { trusted, savedTurns, isOld: true } })
  const file = join(pc.root, '.cache/control-tower/codex.json')
  const old = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, JSON.stringify({ ...old, since: Date.now() - 10 * 60_000 }))
  const look = async () => {
    const { jobs } = await readPanel(pc, pc.project, upFor(120))
    return Object.fromEntries(jobs.map(({ name, state, isOpen, now }) => [name, [state, isOpen, now]]))
  }
  const first = await look()
  assert.deepEqual(first, {
    completed: ['done', false, ''],
    failed: ['failed', false, 'usage limit'],
    interrupted: ['stopped', false, ''],
    missing: ['stopped', false, ''],
  })
  // Only the missing turn needs another look. Once known, none needs a new process.
  pc.answer({ service: { savedTurns: { [missing]: { status: 'completed' } } } })
  const next = { ...first, missing: ['done', false, ''] }
  assert.deepEqual(await look(), next)
  const count = readers(pc).length
  assert.deepEqual(await look(), next)
  assert.equal(readers(pc).length, count)
  assert.equal(services(pc).length, 1)
  assert.deepEqual(asked(pc, 'thread/resume'), [])
})

test('a resumed job needs its new saved turn, including when Chat can send it', async () => {
  const { pc, service } = withCodex()
  await start(pc)
  const thread = asked(pc, 'turn/start')[0]!.threadId
  const afterExit = async (status: string) => {
    process.kill(JSON.parse(readFileSync(join(pc.root, '.cache/control-tower/codex.json'), 'utf8')).pid)
    service({ savedTurns: { [thread]: { status } } })
    return (await jobIn(pc)).state
  }
  assert.equal(await afterExit('completed'), 'done')
  assert.equal((await pc.tower(['resume', 'my-job'], 'next')).code, 0)
  assert.equal(await afterExit('failed'), 'failed')
  service({ isLoaded: false })
  assert.equal(interactive(pc), 'true')
  assert.equal(await afterExit('interrupted'), 'stopped')
})

test('an idle Chat can start an unseen turn after the panel sees a completed one', async () => {
  const { pc, service } = withCodex()
  await start(pc)
  const thread = asked(pc, 'turn/start')[0]!.threadId
  service({ chatOpen: true, turn: { status: 'completed' } })
  assert.equal(interactive(pc), 'true')
  assert.equal((await jobIn(pc)).state, 'done')
  process.kill(JSON.parse(readFileSync(join(pc.root, '.cache/control-tower/codex.json'), 'utf8')).pid)
  service({ savedTurns: { [thread]: { id: 'later', status: 'interrupted' } } })
  assert.equal((await jobIn(pc)).state, 'stopped')
  const count = readers(pc).length
  assert.equal((await jobIn(pc)).state, 'stopped')
  assert.equal(readers(pc).length, count)
})

test('the service goes away by itself when it holds no session any more', async () => {
  const { pc, service } = withCodex()
  const file = join(pc.root, '.cache/control-tower/codex.json')
  await start(pc)
  const { pid, ...rest } = JSON.parse(readFileSync(file, 'utf8'))
  const runs = () => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }
  const look = async (isLoaded: boolean, minutes: number) => {
    writeFileSync(file, JSON.stringify({ ...rest, pid, since: Date.now() - minutes * 60_000 }))
    service({ isLoaded, turn: { status: 'completed' } })
    await jobIn(pc)
    await new Promise(done => setTimeout(done, 200))
    return runs()
  }
  assert.deepEqual([await look(true, 60), await look(false, 1), await look(false, 60)], [true, true, false])
})

test(
  'nobody else on the computer can read the key',
  { skip: process.platform === 'win32' && 'your user folder is closed to others there' },
  async () => {
    const { pc } = withCodex()
    const dir = join(pc.root, '.cache/control-tower')
    await start(pc)
    assert.deepEqual([statSync(dir).mode & 0o77, statSync(join(dir, 'codex.key')).mode & 0o77], [0, 0])
  },
)

test(
  'the Chat button shows how to join it, without the key in sight',
  { skip: (process.platform === 'win32' || process.platform === 'darwin') && 'it opens a window there' },
  async () => {
    const { pc } = withCodex()
    await start(pc)
    const { err } = await pc.tower(['open', '01a2c200-0000-7000-8000-000000000001'])
    const key = readFileSync(join(pc.root, '.cache/control-tower/codex.key'), 'utf8')
    assert.match(
      err,
      /TOWER_KEY="\$\(cat '.*codex\.key'\)" .*'resume' '01a2c200-0000-7000-8000-000000000001' '--remote' 'ws:\/\/127\.0\.0\.1:\d+'/,
    )
    assert.ok(!err.includes(key))
    // It was closed and has other rights since then, so it gets Tower's back before you are in it.
    await pc.tower(['stop', 'my-job'])
    await pc.tower(['open', '01a2c200-0000-7000-8000-000000000001'])
    assert.equal(asked(pc, 'thread/settings/update').at(-1)!.permissions, 'tower')
  },
)

test('Claude reviews what Astra made, can only read, and gets the job and the change', async () => {
  const { pc, service } = withCodex()
  const tree = `${pc.project}-worktrees/my-job`
  const review = () => pc.tower(['review', 'my-job'])
  await start(pc)
  service({ turn: { status: 'completed' } }, { '-p': { out: 'a.js:1, crashes on an empty list' } })
  assert.match((await review()).out, /nothing has changed/)
  writeFileSync(join(tree, 'a.js'), 'let a = list[1]\n')
  writeFileSync(join(tree, 'pnpm-lock.yaml'), 'long\n')
  git(tree, 'add', '.')
  git(tree, 'commit', '-q', '-m', 'fix')
  writeFileSync(join(tree, 'new.js'), '')
  assert.equal((await review()).out, 'a.js:1, crashes on an empty list')
  const { args, input, cwd } = pc.calls().find(call => call.args[0] === '-p')!
  assert.deepEqual(
    [args[args.indexOf('--tools') + 1], args[args.indexOf('--model') + 1], slash(cwd).toLowerCase()],
    ['Read,Grep,Glob', 'opus', slash(tree).toLowerCase()],
  )
  assert.match(
    input,
    /THE JOB:\nFix "it" åäö 🚀\n\nTHE CHANGE:\n[^]*\+let a = list\[1\][^]*New files that are not in git yet:\nnew\.js$/,
  )
  assert.ok(!input.includes('+long'))
  service({ turn: { status: 'completed' } }, { '-p': { err: 'usage limit', code: 1 } })
  assert.match((await review()).err, /Claude did not finish its review: usage limit/)
  service({ turn: { status: 'completed' } }, { '-p': { out: 'Not logged in', code: 1 } })
  assert.match((await review()).err, /Claude did not finish its review: Not logged in/)
  service({}, { agents: { out: JSON.stringify([worker('other', 'done', pc.project)]) } })
  assert.match((await pc.tower(['review', 'other'])).err, /built by Claude/)
})

test('the review knows what was added to the job later, so nothing you asked for is taken out again', async () => {
  const { pc, service } = withCodex()
  await start(pc)
  assert.match((await pc.tower(['resume', 'my-job'], 'Also add a max')).out, /has it now/)
  service({ turn: { status: 'completed' } }, { '-p': { out: 'No problems found.' } })
  assert.match((await pc.tower(['resume', 'my-job'], 'And a min')).out, /goes on/)
  writeFileSync(join(`${pc.project}-worktrees/my-job`, 'a.js'), '')
  await pc.tower(['review', 'my-job'])
  const { input } = pc.calls().find(call => call.args[0] === '-p')!
  assert.match(input, /THE JOB:\nFix "it"[^]*Also add a max[^]*And a min[^]*THE CHANGE/)
})

test('a new worktree goes where the project has the others', async () => {
  const { pc } = withCodex()
  for (const path of ['trees/one', 'trees/two', '.codex/worktrees/3'])
    git(pc.project, 'worktree', 'add', '-q', '--detach', join(pc.root, path))
  mkdirSync(join(pc.root, 'trees/my-job'))
  assert.equal((await start(pc)).err, '')
  assert.ok(
    asked(pc, 'turn/start')[0]!.input[0].text.includes(`Your worktree is ready at "${slash(pc.root)}/trees/my-job-2"`),
  )
  assert.equal(git(join(pc.root, 'trees/my-job-2'), 'branch', '--show-current'), 'my-job')
})
