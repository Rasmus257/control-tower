import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { after } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import type { Overview } from '../types/index.d.ts'

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const STAND_IN = at('./stand-in.mjs')
const preload = (code: string) => `--import data:text/javascript,${encodeURIComponent(code)}`

export const upFor = (seconds: number) =>
  preload(
    `import os from 'node:os'; import { syncBuiltinESMExports } from 'node:module'; os.uptime = () => ${seconds}; syncBuiltinESMExports()`,
  )

const NPM_CMD = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\stand-in.mjs" %*
`

type Answer = { out?: string; err?: string; code?: number; trusts?: string }
type Call = { me: string; args: string[]; input: string; cwd: string; key: string; params?: Record<string, any> }

/** An empty computer: a Tower folder, a project, and stand-ins for claude, codex and gh. */
export const computer = () => {
  // The real path, because the Mac's temp folder is a link and Windows can shorten its name.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'tower test åäö ')))
  const home = join(root, 'tower')
  const project = join(root, 'my project')
  const bin = join(root, 'bin')
  after(async () => {
    const file = join(root, '.cache/control-tower/codex.json')
    const { pid } = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
    try {
      if (pid) process.kill(pid)
    } catch {
      // Gone already.
    }
    // Windows keeps the folder until the service is really gone, and maxRetries gives up at once.
    for (let left = 100; existsSync(root); await sleep(50)) {
      try {
        rmSync(root, { recursive: true, force: true })
      } catch (error) {
        if (--left === 0) throw error
      }
    }
  })
  for (const dir of [join(home, 'reports'), project, bin]) mkdirSync(dir, { recursive: true })
  // As npm installs a program: a .cmd file on Windows, a script everywhere else.
  writeFileSync(join(bin, 'stand-in.mjs'), `import ${JSON.stringify(new URL('./stand-in.mjs', import.meta.url).href)}`)
  writeFileSync(join(bin, 'gh.cmd'), NPM_CMD)
  writeFileSync(
    join(bin, 'gh'),
    `#!${process.execPath}\nimport(${JSON.stringify(new URL('./stand-in.mjs', import.meta.url).href)})\n`,
  )
  chmodSync(join(bin, 'gh'), 0o755)
  const env = {
    ...process.env,
    PATH: bin + delimiter + process.env.PATH,
    STAND_IN: root,
    TOWER_HOME: home,
    TOWER_CLAUDE: STAND_IN,
    TOWER_CODEX: STAND_IN,
    HOME: root,
    USERPROFILE: root,
    TMP: root,
    TEMP: root,
    TMPDIR: root,
    OPENAI_API_KEY: 'secret',
    CODEX_API_KEY: 'secret',
    PGPASSWORD: 'secret',
    CLAUDE_CONFIG_DIR: '',
    // Some tests use a service that started an hour ago, even on a freshly booted runner.
    NODE_OPTIONS: upFor(1e6),
  }
  const answer = (answers: Record<string, Answer | object>) =>
    writeFileSync(
      join(root, 'answers.json'),
      JSON.stringify({
        agents: { out: '[]' },
        launch: { out: 'started abc123' },
        gh: { out: prs() },
        'gh find': { out: '[]' },
        'gh open': { out: JSON.stringify({ html_url: 'https://github.com/me/web/pull/7' }) },
        'gh repo': { out: JSON.stringify({ default_branch: 'main' }) },
        ...answers,
      }),
    )
  answer({})
  return {
    root,
    home,
    project,
    env,
    answer,
    calls: (): Call[] =>
      existsSync(join(root, 'calls.jsonl'))
        ? readFileSync(join(root, 'calls.jsonl'), 'utf8')
            .trim()
            .split('\n')
            .map(line => JSON.parse(line))
        : [],
    launches() {
      return this.calls().filter(call => call.args.includes('--bg'))
    },
    board: (text: string) => writeFileSync(join(home, 'board.md'), text),
    /** A file in the folder for reports, like `my-job/report.md`. */
    report: (name: string, text = 'Status: done') => {
      mkdirSync(join(home, 'reports', name, '..'), { recursive: true })
      writeFileSync(join(home, 'reports', name), text)
    },
    has: (name: string) => existsSync(join(home, 'reports', name)),
    tower: (args: string[], input = '', more: Record<string, string> = {}, cwd = process.cwd()) =>
      new Promise<{ code: number; out: string; err: string }>(done => {
        const child = execFile(
          process.execPath,
          [at('../tower.mjs'), ...args],
          { cwd, env: { ...env, ...more }, encoding: 'utf8' },
          (error, out, err) => done({ code: error ? Number(error.code ?? 1) : 0, out: out.trim(), err: err.trim() }),
        )
        child.stdin!.end(input)
      }),
  }
}

// On busy runners even starting a stand-in can take 40 seconds. Deadline tests run the CLI directly.
export const readPanel = async (
  pc: ReturnType<typeof computer>,
  folder = pc.project,
  options = pc.env.NODE_OPTIONS,
): Promise<Overview> => {
  const clock = preload(`if (process.argv[2] === 'status') {
    const timer = globalThis.setTimeout
    globalThis.setTimeout = (fn, ms, ...args) => timer(fn, ms === 2000 ? 60000 : ms, ...args)
  }`)
  const { code, out, err } = await pc.tower(['status', folder, '--json'], '', { NODE_OPTIONS: options + ' ' + clock })
  assert.equal(code, 0, err)
  return JSON.parse(out)
}

/** A row of `claude agents --json --all`. */
export const worker = (name: string, state: string, cwd: string, more = {}) => ({
  kind: 'background',
  name,
  state,
  cwd,
  startedAt: 1,
  sessionId: `session-of-${name}`,
  id: `id-of-${name}`,
  ...more,
})

export const prs = (nodes: unknown[] = [], merged = 0, linked: object = {}) =>
  JSON.stringify({ data: { merged: { issueCount: merged }, search: { nodes }, ...linked } })

/** An open PR, as GitHub tells about it. */
export const openPr = {
  title: 'feat: more',
  url: 'https://github.com/me/web/pull/1',
  isDraft: false,
  updatedAt: '2026-12-28T10:00:00Z',
  mergeable: 'MERGEABLE',
  reviewDecision: null,
  repository: { name: 'web' },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
}

export const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=x', '-c', 'user.email=x', ...args], {
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim()

export const makeFolder = (...path: string[]) => {
  const dir = join(...path)
  mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * Gives a computer a GitHub that is a folder. The project's remote is git@github.com:me/web.git, and a stand-in for ssh runs git's own
 * program on that folder: a test fetches and pushes like the real thing, and reaches no network. Gives the folder.
 */
export const gitHub = (root: string, project: string) => {
  const remote = makeFolder(root, 'servers/github.com/me/web.git')
  git(remote, 'init', '-q', '--bare', '-b', 'main')
  const ssh = [process.execPath, fileURLToPath(new URL('ssh.mjs', import.meta.url)), join(root, 'servers')]
  const settings = join(root, '.gitconfig')
  git(root, 'config', '--file', settings, 'core.sshCommand', ssh.map(part => `'${part.replace(/\\/g, '/')}'`).join(' '))
  git(root, 'config', '--file', settings, 'ssh.variant', 'simple')
  git(project, 'remote', 'add', 'origin', 'git@github.com:me/web.git')
  return remote
}
