// Astra: a GPT model, run through OpenAI's own program Codex on the user's own plan.
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, parse, relative, resolve } from 'node:path'

import { workerFolders } from './chats.ts'
import { askOnce, codexEnv, needCodex } from './codex.ts'
import { HOME, real } from './home.ts'
import { isForClaude, modelsFor, type Size } from './models.ts'
import { type Program, Stop } from './programs.ts'
import { isInside, originalOf, topOf } from './project.ts'
import { asFlags, canClose, rights, TOO_OLD, type Windows, withoutProject } from './rights.ts'

const programs = () =>
  [process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME].filter(own => !!own).map(own => real(own!))

/** Your whole home, Tower's folder, and all that has a folder with settings in it. */
const holdsMore = (dir: string) => {
  const path = real(dir)
  // \\localhost\C$ is the same disk under another name, so no network paths.
  return (
    path === parse(path).root ||
    path.startsWith('\\\\') ||
    isInside(path, real(HOME)) ||
    [real(homedir()), real(HOME), ...programs()].some(own => isInside(own, path))
  )
}

/** Where programs keep their settings. */
const isSettings = (dir: string) => {
  const path = real(dir)
  const home = real(homedir())
  return (
    (isInside(path, home) && /^(\.|(AppData|Library)([\\/]|$))/i.test(relative(home, path))) ||
    programs().some(own => isInside(path, own))
  )
}

/** A build has internet and is not watched, so it stays inside a git project, a folder Tower has a worker in, or one that Codex may work in. */
export const mayBuildIn = async (dir: string, isTrusted = false) => {
  const isFine = (path: string) => path !== '' && !holdsMore(path) && !isSettings(path)
  const holds = (project: string) => isFine(project) && isInside(real(dir), real(project))
  const top = topOf(dir)
  // Of the folders with settings only where programs keep worktrees: ~/.codex/worktrees or ~/.config/superpowers/worktrees.
  // Anywhere else in there, what Astra writes could be loaded as settings.
  const isPlaced =
    !isSettings(top) ||
    /^\.(\w[^\\/]*|config[\\/][^\\/]+)[\\/]worktrees[\\/]/i.test(relative(real(homedir()), real(top)))
  const isWorktree =
    top !== '' && isPlaced && !holdsMore(top) && isInside(real(dir), real(top)) && isFine(await originalOf(top))
  return isWorktree || (isFine(dir) && (isTrusted || holds(top) || (await workerFolders()).some(holds)))
}

const isStrong = async (codex: Program) => {
  if (process.platform !== 'win32') return true
  const settings = await askOnce<{ config: { windows?: Windows } }>(codex, 'config/read', {})
  return canClose(settings?.config.windows)
}

export const astra = async (dir: string, mode: string | undefined, size: Size, images: string[], prompt: string) => {
  if (mode !== 'review' && mode !== 'build') throw new Stop('mode must be review or build')
  if (mode === 'build' && isForClaude(size))
    throw new Stop('security work is for Claude, Astra only reviews it. Build this part yourself')
  if (mode === 'build' && !(await mayBuildIn(dir)))
    throw new Stop(
      `Astra only builds inside one project: a git repo, a worktree of one, or a folder Tower started a worker in, and never between the settings of programs. Not in ${dir}`,
    )
  const missing = images.find(image => !existsSync(image))
  if (missing) throw new Stop(`no such image: ${missing}`)
  const codex = needCodex()
  const [file, ...before] = codex
  const isClosed = await isStrong(codex)
  // An older Codex skips settings it does not know, and would give it more.
  if (isClosed && !(await askOnce(codex, 'permissionProfile/list', {}))) throw new Stop(TOO_OLD)
  const may = rights(mode, isClosed)
  const [model, effort] = modelsFor(size).astra
  const own = mkdtempSync(join(tmpdir(), 'tower-'))
  const answer = join(own, 'answer')
  const log = join(own, 'log')
  const out = openSync(log, 'w')
  try {
    const { status, error } = spawnSync(
      file,
      [
        ...before,
        'exec',
        ...images.flatMap(image => ['-i', resolve(image)]),
        ...asFlags({ ...withoutProject(dir), ...may, web_search: 'live', model_reasoning_effort: effort }),
        '--skip-git-repo-check',
        '-C',
        resolve(dir),
        '-m',
        model,
        '-o',
        answer,
        '-',
      ],
      { input: prompt, env: codexEnv(), stdio: ['pipe', out, out], windowsHide: true },
    )
    const text = existsSync(answer) ? readFileSync(answer, 'utf8').trim() : ''
    if (status === 0 && text) return text
    const last = readFileSync(log, 'utf8').trim().split('\n').slice(-40).join('\n')
    throw new Stop(
      `${status === 0 ? 'Astra finished without an answer, so look at what it changed' : 'Astra failed'}\n${error?.message ?? last}`,
    )
  } finally {
    closeSync(out)
    rmSync(own, { recursive: true, force: true })
  }
}
