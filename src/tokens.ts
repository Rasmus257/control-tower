// How many tokens went into a project today, and into each open chat, from the logs both programs keep.
// Only new tokens: what a model reads again from its cache is over 90% of the raw number and says nothing.
import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, relative, sep } from 'node:path'

import type { Tokens } from '../types/index.d.ts'
import { readCache, saveCache } from './home.ts'
import { CHAT_LOGS } from './logs.ts'
import { parse } from './programs.ts'
import { belongs, repoOf, scopeOf } from './project.ts'
import { WEEK } from './shared.ts'

/** How far a log has been read, and what was in it so far. */
type Log = { at: number; total: number; last?: string; cwd?: string; model?: string }
/** folder > answer > tokens. A copied chat repeats old answers, and like this each counts once. */
export type Today = Record<string, Record<string, number>>
type Kept = { midnight: number; files: Record<string, Log>; repos: Record<string, string>; today: Today }
type Line = {
  type: string
  timestamp: string
  cwd?: string
  message?: {
    id: string
    model?: string
    usage?: { input_tokens?: number; cache_creation_input_tokens?: number; output_tokens?: number }
  }
  payload?: {
    type?: string
    cwd?: string
    model?: string
    info?: {
      total_token_usage: { total_tokens: number }
      last_token_usage: { input_tokens: number; cached_input_tokens: number; output_tokens: number }
    } | null
  }
}

const CACHE = 'tokens.json'
/** So much of a log is read at once. */
const CHUNK_BYTES = 32 * 1024 * 1024

/** claude-opus-5-6 is Opus, gpt-6-luna is Luna. */
export const modelName = (id = '') => {
  const name = /^(?:claude|gpt-[\d.]+)-([a-z]+)/.exec(id)?.[1]
  return name ? name[0]!.toUpperCase() + name.slice(1) : ''
}

/** One answer in a log, by a key that stays the same when the answer is written again. */
const answerIn = (line: Line, file: string): [key: string, tokens: number] | null => {
  const usage = line.type === 'assistant' ? line.message?.usage : undefined
  const info = line.payload?.info
  if (usage)
    return [
      line.message!.id,
      (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.output_tokens ?? 0),
    ]
  if (line.payload?.type !== 'token_count' || !info) return null
  const { input_tokens, cached_input_tokens, output_tokens } = info.last_token_usage
  return [
    `${basename(file)} ${info.total_token_usage.total_tokens}`,
    input_tokens - cached_input_tokens + output_tokens,
  ]
}

/** The logs are big and only ever grow, so each time only the new end is read. Adds what is from today to `today`. */
export const readMore = (file: string, before: Log | undefined, today: Today, midnight: number): Log => {
  const { size } = statSync(file)
  const log: Log = before && size >= before.at ? { ...before } : { at: 0, total: 0 }
  if (size === log.at) return log

  const add = (raw: string) => {
    if (!/"type":"(assistant|session_meta|turn_context|token_count)"/.test(raw)) return
    const line = parse<Line>(Buffer.from(raw, 'latin1').toString())
    if (!line) return
    log.cwd = (line.type === 'session_meta' ? line.payload?.cwd : line.cwd) ?? log.cwd
    const model = line.message?.model ?? line.payload?.model
    if (modelName(model)) log.model = model
    const [key, tokens] = answerIn(line, file) ?? []
    // One answer is spread over several lines that all carry its count.
    if (!key || !tokens || key === log.last) return
    log.last = key
    log.total += tokens
    if (log.cwd && Date.parse(line.timestamp) >= midnight) (today[log.cwd] ??= {})[key] = tokens
  }

  const open = openSync(file, 'r')
  const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, size - log.at))
  let at = log.at
  let rest = ''
  try {
    for (let read; at < size && (read = readSync(open, chunk, 0, chunk.length, at)) > 0; at += read) {
      // One letter per byte, so the place in the file stays right.
      const lines = (rest + chunk.toString('latin1', 0, read)).split('\n')
      rest = lines.pop()!
      lines.forEach(add)
    }
  } finally {
    closeSync(open)
  }
  log.at = at - rest.length
  return log
}

const logsIn = (dir: string) => {
  try {
    return readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter(name => name.endsWith('.jsonl'))
      .map(name => join(dir, name))
  } catch {
    return []
  }
}

const readKept = (midnight: number): Kept => {
  const kept = readCache<Kept>(CACHE)
  return kept?.midnight === midnight ? kept : { midnight, files: kept?.files ?? {}, repos: {}, today: {} }
}

export const tokens = async (folder: string): Promise<Tokens> => {
  const midnight = new Date().setHours(0, 0, 0, 0)
  const { files: before, repos, today } = readKept(midnight)
  const files: Kept['files'] = {}
  const sessions: Tokens['sessions'] = {}
  for (const file of [...logsIn(CHAT_LOGS), ...logsIn(join(homedir(), '.codex/sessions'))]) {
    try {
      const changed = statSync(file).mtimeMs
      const known = before[file]
      // A chat that waits since yesterday is not read again, but its model is still shown.
      if (changed >= midnight) files[file] = readMore(file, known, today, midnight)
      else if (known && changed >= midnight - WEEK) files[file] = known
      else continue
    } catch {
      continue // It is gone or locked, the next look gets it.
    }
    // <project>/<session>.jsonl, and <project>/<session>/subagents/... for its helpers. Codex ends the name of the file with the session.
    const session = file.startsWith(CHAT_LOGS)
      ? relative(CHAT_LOGS, file).split(sep)[1]!.replace('.jsonl', '')
      : file.slice(-42, -6)
    const chat = (sessions[session] ??= { model: '', tokens: 0 })
    chat.tokens += files[file].total
    if (file.endsWith(`${session}.jsonl`)) chat.model = modelName(files[file].model)
  }
  const scope = await scopeOf(folder)
  const repo = async (dir: string) => (repos[dir] ??= await repoOf(dir))
  let sum = 0
  for (const [cwd, answers] of Object.entries(today)) {
    if (await belongs(cwd, scope, repo)) sum += Object.values(answers).reduce((a, b) => a + b, 0)
  }
  saveCache(CACHE, { midnight, files, repos, today } satisfies Kept)
  return { today: sum, sessions }
}
