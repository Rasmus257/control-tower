// Where Tower keeps your things: the board, the reports and your own rules. Never inside the plugin, an update replaces that.
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

import { Stop } from './programs.ts'

const EMPTY_BOARD = '# Board\n\n## Needs you\n\n## Working\n\n## Dates\n\n## Done\n'

/** With forward slashes, which every program and shell on Windows takes too. */
export const slash = (path: string) => path.replace(/\\/g, '/').replace(/(?<=.)\/+$/, '')

/** Where a path leads when it goes through links, or the path itself when nothing is there. */
export const real = (path: string) => (existsSync(path) ? realpathSync.native(path) : path)

const chosen = process.env.TOWER_HOME?.replace(/^~(?=$|[\\/])/, homedir())
export const HOME = slash(chosen ? resolve(chosen) : join(homedir(), 'control-tower'))
export const REPORTS = `${HOME}/reports`
const BOARD = `${HOME}/board.md`

/** A file in your Tower folder, or nothing when it is not there. */
export const readHome = (name: string) => (existsSync(`${HOME}/${name}`) ? readFileSync(`${HOME}/${name}`, 'utf8') : '')

export const makeHome = () => {
  // For someone who downloads the code to ~/control-tower: reports and rules would end up in it.
  if (existsSync(`${HOME}/.claude-plugin`))
    throw new Stop(`${HOME} holds Tower's own code. Move that somewhere else, or set TOWER_HOME to another folder`)
  mkdirSync(REPORTS, { recursive: true })
  if (existsSync(BOARD)) return
  try {
    writeFileSync(BOARD, EMPTY_BOARD, { flag: 'wx' })
  } catch {
    // Another chat made it in the meantime.
  }
}

/**
 * Each job has a folder of its own, because its worker writes there. A link to somewhere else is taken away: what Tower writes in the
 * folder would end up there.
 */
export const folderOf = (job: string) => {
  const dir = `${REPORTS}/${job}`
  if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === false) rmSync(dir)
  mkdirSync(dir, { recursive: true })
  return dir
}

const LOCK = `${BOARD}.lock`
const LEFT_BEHIND_MS = 5000
const GIVE_UP_MS = 15_000
/** Only one program at a time can make a folder, so the one that made it has the board. */
const lockBoard = () => {
  for (const start = Date.now(); ;) {
    try {
      return mkdirSync(LOCK)
    } catch (error) {
      // Windows says EPERM while the folder is on its way out.
      if (
        !['EEXIST', 'EPERM', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '') ||
        Date.now() - start > GIVE_UP_MS
      )
        throw error
      const since = statSync(LOCK, { throwIfNoEntry: false })?.mtimeMs
      if (since !== undefined && Date.now() - since > LEFT_BEHIND_MS) rmSync(LOCK, { recursive: true, force: true })
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
}

/** One at a time, because several jobs can start or end at the same moment. */
export const changeBoard = (change: (text: string) => string | null) => {
  makeHome()
  lockBoard()
  try {
    const next = change(readHome('board.md'))
    if (next !== null) writeFileSync(BOARD, next)
    return next !== null
  } finally {
    rmSync(LOCK, { recursive: true, force: true })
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

/** Swapped in whole, so another panel never reads half of it. */
export const writeCache = (name: string, data: unknown) => {
  const file = join(CACHE, name)
  const next = `${file}.${randomUUID()}`
  mkdirSync(CACHE, { recursive: true, mode: 0o700 })
  writeFileSync(next, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
  try {
    renameSync(next, file)
  } catch (error) {
    try {
      rmSync(next, { force: true })
    } catch {
      // Windows can still have it open. The next write uses a different name.
    }
    throw error
  }
}

export const saveCache = (name: string, data: unknown) => {
  try {
    writeCache(name, data)
  } catch {
    // Another panel has it open.
  }
}
