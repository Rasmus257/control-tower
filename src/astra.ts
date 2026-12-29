// Astra: a GPT model, run through OpenAI's own program Codex on the user's own plan.
import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { modelsFor, type Size } from './models.ts'
import { findCodex, Stop } from './programs.ts'

const SANDBOX = { review: 'read-only', build: 'workspace-write' }

export const astra = (dir: string, mode: string | undefined, size: Size, images: string[], prompt: string) => {
  if (mode !== 'review' && mode !== 'build') throw new Stop('mode must be review or build')
  const missing = images.find(image => !existsSync(image))
  if (missing) throw new Stop(`no such image: ${missing}`)
  const codex = findCodex()
  if (!codex) throw new Stop('Codex not found, so there is no Astra on this computer')
  const [file, ...before] = codex, [model, effort] = modelsFor(size).astra
  // Without these, all of it comes from the plan and a key lying around is never billed.
  const { OPENAI_API_KEY: _, CODEX_API_KEY: __, ...env } = process.env
  const own = mkdtempSync(join(tmpdir(), 'tower-')), answer = join(own, 'answer'), log = join(own, 'log'), out = openSync(log, 'w')
  try {
    const { status, error } = spawnSync(file, [
      ...before, 'exec', ...images.flatMap(image => ['-i', resolve(image)]), '--sandbox', SANDBOX[mode],
      '-c', 'sandbox_workspace_write.network_access=true', '-c', 'web_search="live"',
      '--skip-git-repo-check', '-C', resolve(dir), '-m', model, '-c', `model_reasoning_effort=${effort}`, '-o', answer, '-',
    ], { input: prompt, env, stdio: ['pipe', out, out], windowsHide: true })
    const text = existsSync(answer) ? readFileSync(answer, 'utf8').trim() : ''
    if (status === 0 && text) return text
    const last = readFileSync(log, 'utf8').trim().split('\n').slice(-40).join('\n')
    throw new Stop(`Astra failed\n${error?.message ?? last}`)
  } finally {
    closeSync(out)
    rmSync(own, { recursive: true, force: true })
  }
}
