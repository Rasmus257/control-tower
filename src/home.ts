// Where Tower keeps your things: the board, the reports and your own rules. Never inside the plugin, an update replaces that.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const EMPTY_BOARD = '# Board\n\n## Needs you\n\n## Working\n\n## Dates\n\n## Done\n'

/** With forward slashes, which every program and shell on Windows takes too. */
export const slash = (path: string) => path.replace(/\\/g, '/').replace(/(?<=.)\/+$/, '')

const chosen = process.env.TOWER_HOME?.replace(/^~(?=$|[\\/])/, homedir())
export const HOME = slash(chosen ? resolve(chosen) : join(homedir(), 'control-tower'))
export const REPORTS = `${HOME}/reports`
export const BOARD = `${HOME}/board.md`

/** A file in your Tower folder, or nothing when it is not there. */
export const readHome = (name: string) => (existsSync(`${HOME}/${name}`) ? readFileSync(`${HOME}/${name}`, 'utf8') : '')

export const makeHome = () => {
  mkdirSync(REPORTS, { recursive: true })
  if (existsSync(BOARD)) return
  try {
    writeFileSync(BOARD, EMPTY_BOARD, { flag: 'wx' })
  } catch {
    // Another chat made it in the meantime.
  }
}

// Not the shared temp folder: on Linux other people could read it there.
export const CACHE = join(homedir(), '.cache/control-tower')

/** What was saved last time, or null when there is nothing or it is broken. */
export const readCache = <T>(name: string): T | null => {
  try {
    return JSON.parse(readFileSync(join(CACHE, name), 'utf8')) as T
  } catch {
    return null
  }
}

/** Swapped in whole, so another panel never reads half of it. When that fails, the next look just takes longer. */
export const saveCache = (name: string, data: unknown) => {
  const file = join(CACHE, name), next = `${file}.${process.pid}`
  try {
    mkdirSync(CACHE, { recursive: true, mode: 0o700 })
    writeFileSync(next, JSON.stringify(data))
    renameSync(next, file)
  } catch {
    // Another panel has it open.
  }
}
