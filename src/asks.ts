// What a Claude worker may only do with the user's yes. Claude Code shows its own prompt inside the worker, and runs `asked` beside it:
// that one writes down what it is about, and passes on the answer the user gives in the Tower chat. The first answer counts.
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

import type { Ask } from '../types/index.d.ts'
import { CACHE, readCache, slash, writeCache } from './home.ts'
import { endOfLog, hasEnded } from './logs.ts'
import { isAlive, parse, script } from './programs.ts'

type Kept = Ask & { pid: number; at: number }
type Prompt = { session_id?: string; agent_id?: string; tool_name?: string; tool_input?: Record<string, unknown> }

const DIR = 'asks'
const A_DAY = 24 * 60 * 60
const isSession = (session: string) => /^[\w-]+$/.test(session)

/**
 * The setting that makes Claude Code run `asked`. As a program with its arguments, so no shell reads the paths. And without tower.mjs,
 * because that one stands between the two on an older Node, and then `asked` cannot see that the worker is gone.
 */
export const askHook = () => {
  const cli = fileURLToPath(new URL('./cli.ts', import.meta.url))
  const program = process.versions.bun ? script(cli) : ([process.execPath, ...process.execArgv, cli] as const)
  const [command, ...args] = [...program, 'asked'] as const
  return { PermissionRequest: [{ hooks: [{ type: 'command', command, args, timeout: A_DAY }] }] }
}

/** Without signs that are not seen, because those can make a command look like another one. */
const visible = (text: string) => text.replace(/\r\n/g, '\n').replace(/(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '�')

const inFull = (input: object) => JSON.stringify(input, null, 1)
/** Everything the step does is in the text, because that is what the user says yes to. */
const write = (tool: string, input: Record<string, unknown>) => {
  const { command, description, ...others } = input
  const isShell = typeof command === 'string' && /^(Bash|PowerShell)$/.test(tool)
  const more = Object.keys(others).length ? `\n\n${inFull(others)}` : ''
  return {
    about:
      visible(typeof description === 'string' ? description : '')
        .replace(/\s+/g, ' ')
        .slice(0, 200) || `Use ${tool}`,
    text: visible(isShell ? command + more : `${tool} ${inFull(input)}`),
  }
}

const answers = {
  allow: { behavior: 'allow' },
  deny: {
    behavior: 'deny',
    message:
      'The user said no to this one step. You did nothing wrong by asking. Do not try it another way. Go on without it, and say in your report what is missing because of it.',
  },
}

const LOOKS_PER_LOG = 10
/** Ends with the user's answer, or with nothing when that was given inside the worker or the worker is gone. */
export const asked = async (input: string, every = 500): Promise<string> => {
  const {
    session_id: session = '',
    agent_id: agent,
    tool_name: tool = '',
    tool_input = {},
  } = parse<Prompt>(input) ?? {}
  if (!isSession(session) || !isSession(agent ?? '-') || !tool) return ''
  // An agent that the worker started has a log of its own.
  const log = agent ? `${session}/subagents/agent-${agent}` : session
  allKept() // Takes away what others left behind.
  const at = Date.now()
  const name = `${session}.${randomUUID()}`
  const answer = slash(`${CACHE}/${DIR}/${name}.answer`)
  writeCache(`${DIR}/${name}.json`, {
    ...write(tool, tool_input),
    answer,
    pid: process.pid,
    at,
  } satisfies Kept)
  const worker = process.ppid
  try {
    for (let look = 1; isAlive(worker); look++) {
      const said = readAnswer(answer)
      if (said)
        return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: answers[said] } })
      // Claude Code lets this program run on when the user answers inside the worker.
      if (look % LOOKS_PER_LOG === 0 && hasEnded(endOfLog(log), tool_input, at)) break
      await sleep(every)
    }
    return ''
  } finally {
    forget(answer)
  }
}

/** Only a whole answer counts, because it can be read while it is being written. */
const readAnswer = (file: string) => {
  try {
    const said = readFileSync(file, 'utf8')
    return said === 'allow' || said === 'deny' ? said : undefined
  } catch {
    return undefined
  }
}

const forget = (answer: string) => {
  for (const file of [answer, answer.replace(/answer$/, 'json')]) rmSync(file, { force: true })
}

/** Every prompt that still waits, by the name of its file. What a stopped program left behind is taken away. */
const allKept = () => {
  const dir = `${CACHE}/${DIR}`
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return readdirSync(dir)
    .filter(file => file.endsWith('.json'))
    .flatMap(file => {
      const kept = readCache<Kept>(`${DIR}/${file}`)
      if (!kept) return [] // Locked for a moment.
      if (isAlive(kept.pid)) return [{ file, ...kept }]
      forget(slash(`${dir}/${file.replace(/json$/, 'answer')}`))
      return []
    })
}

/** A longer one is not seen whole in the question, and nobody can say yes to what they do not see. */
export const fitsQuestion = ({ text }: Ask) => text.length <= 4000

/** What a worker that stands still asks for now, or nothing when that is not known. */
export const askOf = (session: string): Ask | undefined => {
  const [newest] = allKept()
    .filter(({ file }) => file.startsWith(`${session}.`))
    .sort((a, b) => b.at - a.at)
  return newest && { about: newest.about, text: newest.text, answer: newest.answer }
}
