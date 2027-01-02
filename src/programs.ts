// Finding and running the programs Tower leans on: claude, codex, gh and git.
import { execFile, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir as homeAtStart } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** An error in plain words, printed without a stack trace. */
export class Stop extends Error {}

/** A program, and what always comes before its own arguments when it is a script. */
export type Program = [file: string, ...before: string[]]
type Ran = { ok: boolean; out: string; err: string }

const WINDOWS = process.platform === 'win32'
// By full path, always: Windows looks for a bare name in the current folder first, and that can be a project from anywhere.
const SYSTEM = join(process.env.SystemRoot ?? 'C:/Windows', 'System32')
export const CMD = join(SYSTEM, 'cmd.exe')
export const TASKKILL = join(SYSTEM, 'taskkill.exe')

/** Bun's own homedir() keeps the folder from when it started, so a test that moves HOME would write in the real one. */
export const homedir = () => process.env[WINDOWS ? 'USERPROFILE' : 'HOME'] || homeAtStart()

const BUN_SETTINGS = fileURLToPath(new URL('../bunfig.toml', import.meta.url))
/** Runs a script with the Bun or Node that runs Tower. The flags keep Bun from reading the settings and the .env of the project it stands in. */
export const script = (file: string): Program =>
  process.versions.bun ? [process.execPath, '--env-file=', `--config=${BUN_SETTINGS}`, file] : [process.execPath, file]

const asProgram = (file: string): Program => (/\.[cm]?js$/i.test(file) ? script(file) : [file])

// On Windows npm puts a .cmd file on the PATH. Node cannot start those safely, so it starts what the file runs: the last
// path in it, after the node.exe it looks for first.
const behindCmd = (file: string): Program | null => {
  const target = [...readFileSync(file, 'utf8').matchAll(/"%(?:~dp0|dp0%)\\?([^"]+?\.(?:[cm]?js|exe))"/gi)].at(-1)?.[1]
  return target ? asProgram(join(dirname(file), target)) : null
}

const onPath = (name: string): Program | null => {
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    for (const file of (WINDOWS ? [`${name}.exe`, `${name}.cmd`] : [name]).map(base => join(dir, base))) {
      const program = !existsSync(file) ? null : file.endsWith('.cmd') ? behindCmd(file) : asProgram(file)
      if (program) return program
    }
  }
  return null
}

// The VS Code extension ships the whole program, in a folder that gets a new name with every update.
const claudeInVsCode = (): Program | null => {
  const dir = join(homedir(), '.vscode/extensions')
  if (!existsSync(dir)) return null
  const file = readdirSync(dir)
    .filter(name => name.startsWith('anthropic.claude-code-'))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map(name => join(dir, name, 'resources/native-binary', WINDOWS ? 'claude.exe' : 'claude'))
    .find(existsSync)
  return file ? [file] : null
}

// The Codex app from the Microsoft Store is not on the PATH.
const codexFromStore = (): Program | null => {
  if (!WINDOWS) return null
  const { stdout } = spawnSync(
    join(SYSTEM, 'WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-Command', '(Get-AppxPackage OpenAI.Codex).InstallLocation'],
    { encoding: 'utf8', windowsHide: true },
  )
  const file = join(stdout?.trim() ?? '', 'app/resources/codex.exe')
  return stdout?.trim() && existsSync(file) ? [file] : null
}

/** TOWER_CLAUDE and TOWER_CODEX hold the program's path when it is somewhere unusual. */
const fromSettings = (variable: string): Program | null => {
  const file = process.env[variable]
  if (file && !existsSync(file)) throw new Stop(`${variable} points to a file that is not there: ${file}`)
  return file ? asProgram(file) : null
}

// VS Code updates its own Claude Code, so the one in the terminal can be much older.
const newestClaude = (): Program | null => {
  const inTerminal = onPath('claude')
  const inVsCode = claudeInVsCode()
  if (!inTerminal || !inVsCode) return inTerminal ?? inVsCode
  const [file, ...before] = inTerminal
  const version = (text: string) => text.match(/\d+\.\d+\.\d+/)?.[0] ?? ''
  const { stdout } = spawnSync(file, [...before, '--version'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
  return version(inVsCode[0].split('claude-code-').at(-1)!).localeCompare(version(stdout ?? ''), 'en', {
    numeric: true,
  }) > 0
    ? inVsCode
    : inTerminal
}

let claude: Program | null = null
export const findClaude = (): Program => {
  claude ??= fromSettings('TOWER_CLAUDE') ?? newestClaude()
  if (!claude) throw new Stop('Claude Code not found')
  return claude
}
/** For a question to Claude Code itself. Without settings, so none of the user's plugins, hooks or servers start for it. */
export const ALONE = [
  '--output-format',
  'stream-json',
  '--verbose',
  '--no-session-persistence',
  '--strict-mcp-config',
  '--setting-sources',
  '',
]

export const findCodex = () => fromSettings('TOWER_CODEX') ?? onPath('codex') ?? codexFromStore()
export const findGh = () => onPath('gh')
export const findGit = () => onPath('git')
export const findNode = () => onPath('node')

/** Runs a program to its end. Never throws, so one that fails cannot take the rest down with it. */
export const run = (
  [file, ...before]: Program,
  args: string[],
  { input = '', ...options }: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv; input?: string } = {},
) =>
  new Promise<Ran>(done => {
    const child = execFile(
      file,
      [...before, ...args],
      { encoding: 'utf8', maxBuffer: 1 << 26, windowsHide: true, timeout: 25_000, ...options },
      (error, stdout, stderr) =>
        done({ ok: !error, out: stdout.trim(), err: firstLine(stderr) || firstLine(error?.message ?? '') }),
    )
    child.stdin?.on('error', () => {}).end(input)
  })

export const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

/** A line that nobody can guess, so a text with something like it in it does not end early. */
export const newMark = () => `P-${randomBytes(8).toString('hex')}`

export const firstLine = (text: string) => text.trim().split(/\r?\n/)[0]!

/** What a program printed as JSON, or null when it was something else. */
export const parse = <T>(text: string): T | null => {
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}
