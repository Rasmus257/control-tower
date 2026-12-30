// Plays claude, codex or gh in the tests, so nothing real is started and nothing costs anything.
// Its folder holds answers.json, what it should say, and calls.jsonl, how it was called.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

import { configOf, MODELS, serve } from './codex-service.mjs'

const dir = process.env.STAND_IN
const args = process.argv.slice(2)
const me = args.includes('graphql') ? 'gh' : args[0] === 'exec' || args[0] === 'app-server' ? 'codex' : 'claude'
const readAnswers = () =>
  existsSync(join(dir, 'answers.json')) ? JSON.parse(readFileSync(join(dir, 'answers.json'), 'utf8')) : {}
const answers = readAnswers()
const input = args[0] === 'exec' || args[0] === '-p' ? readFileSync(0, 'utf8') : ''
const keep = call => appendFileSync(join(dir, 'calls.jsonl'), `${JSON.stringify(call)}\n`)
keep({
  me,
  args,
  input,
  cwd: process.cwd(),
  key: ['OPENAI_API_KEY', 'CODEX_API_KEY', 'PGPASSWORD'].map(name => process.env[name] ?? '').join(''),
})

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
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method } = JSON.parse(line)
    if (method === 'account/rateLimits/read' && !answers.limits) process.exit(1)
    if (method === 'permissionProfile/list' && answers.service?.isOld)
      console.log(JSON.stringify({ id, error: { message: 'unknown method' } }))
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

const what = me === 'claude' ? (args.includes('--bg') ? 'launch' : args[0]) : me
const { out = '', err = '', code = 0, trusts } = answers[what] ?? {}
if (trusts !== undefined && process.cwd() !== trusts) {
  console.error('Workspace not trusted')
  process.exit(1)
}
if (what === 'codex' && code === 0) writeFileSync(args[args.indexOf('-o') + 1], out)
if (out) console.log(out)
if (err) console.error(err)
process.exit(code)
