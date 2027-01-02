// On its own: it runs inside this process to look faster than every 15 seconds, so it needs the environment for itself.
import assert from 'node:assert/strict'
import { type ChildProcess, spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { computer, worker } from './helpers.ts'

const pc = computer()
Object.assign(process.env, pc.env)
const { CACHE } = await import('../src/home.ts')
// A wrong one means the real home folder, with the user's own jobs in it.
assert.ok(CACHE.startsWith(pc.root))
const { follow } = await import('../src/workers.ts')

const SESSION = 'session-of-my-job'
const kept = () => readdirSync(join(CACHE, 'asks')).filter(file => file.endsWith('.json'))
const row = () => readFileSync(join(pc.home, 'board.md'), 'utf8').match(/## (.+)\n\n- Look/)?.[1]
const say = (state: string, more = {}) =>
  pc.answer({ agents: { out: JSON.stringify([worker('my-job', state, pc.project, more)]) } })
const stands = () => say('blocked', { waitingFor: 'permission prompt' })
const asks = async () => JSON.parse((await pc.tower(['ask', 'my-job', '--json'])).out)
const until = async <T>(look: () => Promise<T> | T, what: string): Promise<NonNullable<T>> => {
  for (let left = 200; left > 0; left--) {
    const got = await look()
    if (got) return got
    await sleep(50)
  }
  throw new Error(what)
}

const children: ChildProcess[] = []
after(() => children.forEach(child => child.kill('SIGKILL')))
let launched: string[] | undefined
/** Does what Claude Code does when a worker needs a yes: it runs the program from the settings that Tower started the worker with. */
const stopsAt = async (tool_input: object, tool_name = 'Bash', session_id = SESSION, more = {}) => {
  if (!launched) assert.equal((await pc.tower(['start', pc.project, 'other-job', 'claude', 'easy'], 'x')).code, 0)
  const args = (launched ??= pc.launches().at(-1)!.args)
  const { hooks } = JSON.parse(args[args.indexOf('--settings') + 1]!)
  const [{ type, command, args: words, timeout }] = hooks.PermissionRequest[0].hooks
  assert.deepEqual([type, timeout >= 3600], ['command', true])
  const child = spawn(command, words, { env: { ...process.env, ...pc.env }, stdio: ['pipe', 'pipe', 'inherit'] })
  children.push(child)
  let out = ''
  child.stdout.on('data', part => (out += part))
  child.stdin.end(JSON.stringify({ session_id, hook_event_name: 'PermissionRequest', tool_name, tool_input, ...more }))
  const ended = new Promise<string>(done => child.on('close', () => done(out.trim())))
  return { child, ended }
}
const decision = (out: string) => JSON.parse(out).hookSpecificOutput.decision

test("the user's answer reaches the worker, and nothing else counts as one", async () => {
  stands()
  assert.equal(await asks(), null)
  assert.match((await pc.tower(['ask', 'my-job'])).out, /only be given in its chat.+tower open session-of-my-job$/)

  const first = await stopsAt({ command: 'npm run sketch', description: 'Draw the page' })
  const seen = await until(asks, 'nothing was asked')
  assert.deepEqual([seen.about, seen.text], ['Draw the page', 'npm run sketch'])
  const status = JSON.parse((await pc.tower(['status', pc.project, '--json'])).out)
  assert.equal(status.jobs[0].asks, 'Draw the page')
  // It can be read halfway, and a worker could write something in there that only looks like a yes.
  for (const half of ['', 'all', 'allow\n', 'yes']) {
    writeFileSync(seen.answer, half)
    await sleep(700)
    assert.equal(first.child.exitCode, null, `${JSON.stringify(half)} was taken for an answer`)
  }
  writeFileSync(seen.answer, 'allow')
  assert.deepEqual(decision(await first.ended), { behavior: 'allow' })
  assert.deepEqual(readdirSync(join(CACHE, 'asks')), [], 'it left something behind')
  assert.equal(await asks(), null)

  const second = await stopsAt({ file_path: '/x/a.js', content: 'hi' }, 'Write')
  const other = await until(asks, 'nothing was asked')
  assert.notEqual(other.answer, seen.answer, 'an old yes would count for this one')
  assert.match(other.text, /^Write \{\n "file_path": "\/x\/a\.js"/)
  writeFileSync(other.answer, 'deny')
  const { behavior, message } = decision(await second.ended)
  assert.equal(behavior, 'deny')
  assert.match(message, /^The user said no to this one step\. You did nothing wrong/)
})

test('a prompt that is answered inside the worker is over in Tower too', async () => {
  stands()
  const logs = join(pc.root, '.claude/projects/some-project')
  mkdirSync(logs, { recursive: true })
  const input = { command: 'npm test', description: 'Test it' }
  let file = SESSION
  const log = (type: string, part: object, after = 0) =>
    appendFileSync(
      join(logs, `${file}.jsonl`),
      `${JSON.stringify({ type, timestamp: new Date(Date.now() + after), message: { content: [part] } })}\n`,
    )
  const wants = (id: string, what: object, after = 0) => log('assistant', { type: 'tool_use', id, input: what }, after)
  const ended = (id: string, after = 0) => log('user', { type: 'tool_result', tool_use_id: id }, after)
  // The same command ran before, and another one runs beside it.
  wants('old', input, -60_000)
  ended('old', -50_000)
  const prompt = await stopsAt(input)
  await until(asks, 'nothing was asked')
  wants('new', { ...input })
  wants('beside', { command: 'ls' })
  ended('beside')
  await sleep(6500)
  assert.equal(prompt.child.exitCode, null, 'it did not wait for the answer')
  ended('new')
  assert.equal(await prompt.ended, '')
  // An agent that the worker started keeps its steps somewhere else.
  const inAgent = await stopsAt(input, 'Bash', SESSION, { agent_id: 'a1' })
  await until(asks, 'nothing was asked')
  mkdirSync(join(logs, SESSION, 'subagents'), { recursive: true })
  file = `${SESSION}/subagents/agent-a1`
  wants('its', input)
  ended('its')
  assert.equal(await inAgent.ended, '')
  assert.equal(kept().length, 0)
})

test('what a stopped program left behind is not asked, and signs that hide something are shown', async () => {
  stands()
  const old = await stopsAt({ command: 'rm a \u202Etxt.b\u001B[2K\nls', description: 'List\nfiles' })
  const seen = await until(asks, 'nothing was asked')
  assert.deepEqual([seen.about, seen.text], ['List files', 'rm a �txt.b�[2K\nls'])
  old.child.kill('SIGKILL')
  await old.ended
  assert.equal(kept().length, 1)
  assert.equal(await asks(), null)
  assert.equal(kept().length, 0, 'the command is still on the disk')

  // Nobody can say yes to what they do not see: the end of a long one, or a part that is not in the command.
  const long = await stopsAt({ command: `echo ${'x'.repeat(5000)}; rm -r b`, description: 'Say x' })
  await until(() => kept()[0], 'nothing was asked')
  assert.equal(await asks(), null)
  assert.match((await pc.tower(['ask', 'my-job'])).out, /can only be given in its chat/)
  assert.equal(JSON.parse((await pc.tower(['status', pc.project, '--json'])).out).jobs[0].asks, undefined)
  const open = await stopsAt({ command: 'ls', description: 'List', dangerouslyDisableSandbox: true })
  assert.equal((await until(asks, 'nothing was asked')).text, 'ls\n\n{\n "dangerouslyDisableSandbox": true\n}')
  open.child.kill('SIGKILL')
  say('working')
  assert.equal(await asks(), null, 'the worker goes on already')
  long.child.kill('SIGKILL')

  const outside = await stopsAt({ command: 'ls' }, 'Bash', '../../elsewhere')
  assert.equal(await outside.ended, '')
})

test('without the command, two prompts after each other are still two, and the PR comes on the board', async () => {
  const logs = join(pc.root, '.claude/projects/some-project')
  mkdirSync(logs, { recursive: true })
  const log = join(logs, `${SESSION}.jsonl`)
  const wants = (description: string) =>
    writeFileSync(
      log,
      JSON.stringify({ type: 'assistant', timestamp: new Date(), message: { content: [{ input: { description } }] } }),
    )
  pc.board('## Needs you\n\n## Working\n\n- Look | my project | claude | my-job\n\n## Dates\n\n## Done\n')
  stands()
  wants('First')
  assert.match(await follow('my-job', 5), /blocked permission prompt\n[^]+it did: First/)
  let isOver = false
  const waiting = follow('my-job', 5).finally(() => (isOver = true))
  await sleep(500)
  assert.equal(isOver, false, 'it told the same prompt twice')
  // Answered and stopped again between two looks.
  wants('Second')
  assert.match(await waiting, /it did: Second/)
  // The same job goes on with something new, so what was told before counts no more.
  say('done')
  assert.equal((await pc.tower(['resume', 'my-job'], 'x')).code, 0)
  stands()
  const url = 'https://github.com/me/web/pull/7'
  pc.report('my-job/report.md', `Status: ready to look at\nPR: ${url}`)
  assert.match(await follow('my-job', 5), /it did: Second|Its report/)
  assert.equal(row(), 'Working')
})

test('Tower hears of each prompt once, with the command, and the job stays under Working', async () => {
  pc.board('## Needs you\n\n## Working\n\n- Look | my project | claude | my-job\n\n## Dates\n\n## Done\n')
  stands()
  const one = await stopsAt({ command: 'npm run sketch', description: 'Draw the page' })
  const first = await until(asks, 'nothing was asked')
  const said = await follow('my-job', 5)
  assert.match(
    said,
    /^my-job: blocked permission prompt\n[^]+What it wants to do, and calls "Draw the page":\nnpm run sketch\n/,
  )
  assert.doesNotMatch(said, /Needs you now/)
  assert.equal(row(), 'Working')

  let isOver = false
  const waiting = follow('my-job', 5).finally(() => (isOver = true))
  await sleep(500)
  assert.equal(isOver, false, 'it told the same prompt twice')
  writeFileSync(first.answer, 'allow')
  // Its state can still say that it waits, when the prompt is answered already.
  await one.ended
  say('working')
  await sleep(300)
  assert.equal(isOver, false, 'an answered prompt was told again')
  const two = await stopsAt({ command: 'npm run more', description: 'Draw more' })
  await until(() => kept()[0], 'nothing was asked')
  stands()
  assert.match(await waiting, /calls "Draw more":\nnpm run more/)

  // The prompt is there first, and what it is about comes a moment later.
  say('working')
  two.child.kill('SIGKILL')
  const early = follow('my-job', 1500)
  await sleep(200)
  stands()
  await sleep(1400)
  const three = await stopsAt({ command: 'npm run late', description: 'Draw it late' })
  assert.match(await early, /calls "Draw it late":\nnpm run late/)
  three.child.kill('SIGKILL')

  const last = follow('my-job', 5)
  say('done')
  pc.report('my-job/report.md', 'Status: done')
  assert.match(await last, /^my-job: done\nOn the board it is under Needs you now/)
})
