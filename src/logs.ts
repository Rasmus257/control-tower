// The log Claude Code keeps of every chat, a line for each step: <project>/<session>.jsonl
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const CHAT_LOGS = join(homedir(), '.claude/projects')
const END = 1 << 19

/** The last half megabyte of a chat's log, empty when there is none. */
export const endOfLog = (session: string): string => {
  const file = existsSync(CHAT_LOGS) && readdirSync(CHAT_LOGS).map(dir => join(CHAT_LOGS, dir, `${session}.jsonl`)).find(path => existsSync(path))
  if (!file) return ''
  const { size } = statSync(file), part = Buffer.alloc(Math.min(size, END)), open = openSync(file, 'r')
  try {
    return part.toString('utf8', 0, readSync(open, part, 0, part.length, size - part.length))
  } finally {
    closeSync(open)
  }
}
