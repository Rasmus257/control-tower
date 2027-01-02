// The log Claude Code keeps of every chat, a line for each step: <project>/<session>.jsonl
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { firstLine, homedir, parse } from './programs.ts'

export const CHAT_LOGS = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects')
// One picture that a chat looked at can be a megabyte.
const END_BYTES = 4 * 1024 * 1024

/** The last part of a chat's log, empty when there is none. */
export const endOfLog = (session: string): string => {
  const file =
    existsSync(CHAT_LOGS) &&
    readdirSync(CHAT_LOGS)
      .map(dir => join(CHAT_LOGS, dir, `${session}.jsonl`))
      .find(path => existsSync(path))
  if (!file) return ''
  const { size } = statSync(file)
  const part = Buffer.alloc(Math.min(size, END_BYTES))
  const open = openSync(file, 'r')
  try {
    return part.toString('utf8', 0, readSync(open, part, 0, part.length, size - part.length))
  } finally {
    closeSync(open)
  }
}

type Part = { text?: string; input?: { description?: string } }
type Usage = { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }
type Line = { type: string; timestamp?: string; message?: { model?: string; content?: Part[]; usage?: Usage } }

const answersIn = (log: string) =>
  log.split('\n').flatMap(raw => {
    const line = raw.includes('"type":"assistant"') ? parse<Line>(raw) : null
    return line?.type === 'assistant' ? [line] : []
  })

/** What a chat wrote itself. What its commands answered is left out, that is full of what others do. */
export const ownParts = (log: string) =>
  answersIn(log).flatMap(({ message, timestamp = '' }) =>
    (message?.content ?? []).map(part => ({ part, at: timestamp })),
  )

/** The model that answered last, empty when that is not known. Claude Code's own words in a chat have no real one. */
export const modelIn = (log: string) =>
  answersIn(log)
    .map(({ message }) => message?.model ?? '')
    .findLast(model => model.startsWith('claude-')) ?? ''

type Call = { id?: string; tool_use_id?: string; input?: unknown }
/** A step with this input has ended or was refused since then. While it waits for the user the log only says that the chat wants it. */
export const hasEnded = (log: string, input: unknown, since: number) => {
  const calls = log.split('\n').flatMap(raw => {
    const line = /"tool_(use|result)"/.test(raw) ? parse<{ timestamp?: string; message?: { content?: Call[] } }>(raw) : null
    const content = line?.message?.content
    return Array.isArray(content) ? content.map(call => ({ ...call, at: Date.parse(line?.timestamp ?? '') })) : []
  })
  const ids = new Set(calls.flatMap(call => (call.id && isDeepStrictEqual(call.input, input) ? [call.id] : [])))
  return calls.some(call => call.at >= since && ids.has(call.tool_use_id ?? ''))
}

/** When a chat did its last step, and how many tokens it read for that. Nothing when its log does not say. */
export const lastRead = (log: string) =>
  answersIn(log)
    .map(({ message, timestamp = '' }) => {
      const { input_tokens = 0, cache_read_input_tokens = 0, cache_creation_input_tokens = 0 } = message?.usage ?? {}
      return { at: Date.parse(timestamp), tokens: input_tokens + cache_read_input_tokens + cache_creation_input_tokens }
    })
    .findLast(({ at, tokens }) => at > 0 && tokens > 0)

/** What it did, in its own words: what it said, and what it called its commands. */
export const stepsIn = (log: string) =>
  ownParts(log)
    .map(({ part, at }) => ({ at, text: firstLine(part.text ?? part.input?.description ?? '').slice(0, 200) }))
    .filter(step => step.text !== '')
