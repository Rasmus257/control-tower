// Plays claude, codex or gh in the tests, so nothing real is started and nothing costs anything.
// Its folder holds answers.json, what it should say, and calls.jsonl, how it was called.
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

import { configOf, MODELS, profileError, serve } from './codex-service.mjs'

const dir = process.env.STAND_IN
const args = process.argv.slice(2)
const me = ['api', 'pr', 'run'].includes(args[0])
  ? 'gh'
  : ['exec', 'app-server', 'sandbox'].includes(args[0])
    ? 'codex'
    : 'claude'
const readAnswers = (tries = 50) => {
  if (!existsSync(join(dir, 'answers.json'))) return {}
  try {
    return JSON.parse(readFileSync(join(dir, 'answers.json'), 'utf8'))
  } catch (error) {
    // A test can be writing it right now.
    if (tries === 0) throw error
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    return readAnswers(tries - 1)
  }
}
const answers = readAnswers()
const input = args[0] === 'exec' || args[0] === '-p' || args.includes('--input') ? readFileSync(0, 'utf8') : ''
const keep = call => appendFileSync(join(dir, 'calls.jsonl'), `${JSON.stringify(call)}\n`)
keep({
  me,
  args,
  input,
  cwd: process.cwd(),
  key: ['OPENAI_API_KEY', 'CODEX_API_KEY', 'PGPASSWORD'].map(name => process.env[name] ?? '').join(''),
})

// Codex's sandbox: the command runs as it is, and can see that it was started this way. With an answer, the sandbox does not work.
if (args[0] === 'sandbox') {
  if (answers.sandbox) {
    console.error(answers.sandbox.err)
    process.exit(1)
  }
  const [file, ...rest] = args.slice(args.indexOf('--') + 1)
  if (answers.oldGit && rest.includes('worktree') && rest.includes('list') && rest.includes('-z')) process.exit(129)
  const flags = args.slice(0, args.indexOf('--')).join('\n')
  const protectedNames = ['.agents', '.codex', '.aws', '.claude']
  const adding = rest.includes('worktree') && rest.includes('add')
  if (adding && flags.includes('permissions=')) {
    const closed = protectedNames.filter(name => !flags.includes(`${JSON.stringify(join(rest.at(-2), name))}="write"`))
    if (closed.length) {
      const paths = ['-C', rest[1], 'ls-tree', '--name-only', rest.at(-1), '--', ...closed]
      const tracked = spawnSync(file, paths, { encoding: 'utf8' }).stdout.trim()
      if (tracked) {
        console.error(`cannot create directory at '${tracked}': Operation not permitted`)
        process.exit(1)
      }
    }
  }
  // The Mac lets git empty a writable root, but not remove the root itself.
  const opened = path => existsSync(path) && flags.includes(JSON.stringify(path))
  if (rest.includes('worktree') && rest.includes('remove') && opened(rest.at(-1))) {
    console.error('failed to delete worktree: Operation not permitted')
    process.exit(1)
  }
  const roots = rest.includes('rm')
    ? protectedNames.map(name => join(rest[rest.indexOf('-C') + 1], name)).filter(opened)
    : []
  const result = spawnSync(file, rest, { stdio: 'inherit', env: { ...process.env, IN_SANDBOX: 'yes' } })
  if (adding && result.status && answers.partialCheckout) {
    // Git removed the registration but the Mac stopped it from removing the folder and .git file.
    const tree = rest.at(-2)
    mkdirSync(join(tree, '.agents'), { recursive: true })
    writeFileSync(join(tree, '.git'), `gitdir: ${join(rest[1], '.git/worktrees', rest.at(-3))}\n`)
  }
  for (const root of roots) if (!existsSync(root)) mkdirSync(root)
  process.exit(result.status ?? 1)
}

if (args.includes('--listen')) {
  serve(
    args[args.indexOf('--listen') + 1],
    args[args.indexOf('--ws-token-file') + 1],
    () => readAnswers().service ?? {},
    (method, params) => keep({ me: 'service', args: [method], params }),
  )
  await new Promise(() => {})
}

// Codex answers questions one line at a time, and stays open until it is stopped.
if (args[0] === 'app-server') {
  let experimental = false
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line)
    if (method === 'initialize') experimental = params.capabilities?.experimentalApi
    if (method === 'account/rateLimits/read' && !answers.limits) process.exit(1)
    const error = method === 'permissionProfile/list' && profileError(answers.service)
    if (method === 'thread/turns/list' && answers.service?.isOld && !experimental) {
      console.log(
        JSON.stringify({
          id,
          error: { code: -32600, message: 'thread/turns/list requires experimentalApi capability' },
        }),
      )
    } else if (method === 'thread/turns/list') {
      const last = answers.service?.savedTurns?.[params.threadId]
      console.log(JSON.stringify({ id, result: { data: last ? [last] : [] } }))
    } else if (error) console.log(JSON.stringify({ id, error }))
    else if (id)
      console.log(
        JSON.stringify({
          id,
          result: { rateLimits: answers.limits, config: configOf(answers.service), data: MODELS },
        }),
      )
  }
  process.exit(0)
}

// GitHub's own API has an answer for each of its four questions: the open PR of a branch, opening one, the notes on a check, and the repo.
const rest = args.includes('--input')
  ? 'gh open'
  : args[1]?.includes('/pulls?')
    ? 'gh find'
    : args[1]?.endsWith('/annotations')
      ? 'gh notes'
      : 'gh repo'
const what =
  me === 'claude'
    ? args.includes('--bg')
      ? 'launch'
      : args[0]
    : me === 'gh' && args[0] !== 'api'
      ? `gh ${args[0]}`
      : me === 'gh' && args[1] !== 'graphql'
        ? rest
        : me
const { out: said = '', err = '', code = 0, trusts } = answers[what] ?? {}
/** A worker that was stopped is open for two more looks, as in real life, until the test says something new about it. */
const closing = join(dir, 'closing.json')
const asClosing = () => {
  const { id, agents, left } = JSON.parse(readFileSync(closing, 'utf8'))
  if (agents !== said) return said
  writeFileSync(closing, JSON.stringify({ id, agents, left: left - 1 }))
  return left > 0 ? said : JSON.stringify(JSON.parse(said).map(one => (one.id === id ? { ...one, pid: undefined } : one)))
}
if (what === 'stop' && code === 0) writeFileSync(closing, JSON.stringify({ id: args[1], agents: answers.agents?.out, left: 2 }))
const out = what === 'agents' && existsSync(closing) ? asClosing() : said
if (trusts !== undefined && process.cwd() !== trusts) {
  console.error('Workspace not trusted')
  process.exit(1)
}
if (what === 'codex' && code === 0) writeFileSync(args[args.indexOf('-o') + 1], out)
if (out) console.log(out)
if (err) console.error(err)
process.exit(code)
