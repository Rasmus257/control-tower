// Git inside Codex's sandbox, for the steps where it runs what a job could have left in a project: hooks, filters, other settings.
import { askOnce, codexEnv, needCodex } from './codex.ts'
import { findGit, run, Stop } from './programs.ts'
import { asFlags, canClose, PROFILE, rights, type Windows, withoutProject } from './rights.ts'

const GIT = findGit()

/**
 * Runs git with the rights a job of Astra's has: none of your keys, and writing only in the folder it runs in and in `roots`. `opened`
 * are folders that a job may not write in and this one command may, like the project's own .git.
 */
export const gitInSandbox = async (
  cwd: string,
  roots: string[],
  opened: string[],
  args: string[],
  timeout = 5 * 60_000,
) => {
  const codex = needCodex()
  if (!GIT) return { ok: false, out: '', err: 'git not found' }
  const onWindows = process.platform === 'win32'
  const asked = onWindows ? await askOnce<{ config: { windows?: Windows } }>(codex, 'config/read', {}) : undefined
  // A Codex that does not answer would get the simple sandbox of Windows, which keeps no folder closed.
  if (onWindows && !asked) throw new Stop('Codex did not say how its sandbox is set up. Try again')
  const settings = rights('build', canClose(asked?.config.windows), [...roots])
  const more = Object.fromEntries(opened.map(dir => [dir, 'write']))
  if ('permissions' in settings) Object.assign(settings.permissions[PROFILE]!.filesystem, more)
  else settings.sandbox_workspace_write.writable_roots.push(...opened)
  const flags = asFlags({ ...withoutProject(cwd), ...settings })
  return run(codex, ['sandbox', ...flags, '--', ...GIT, ...args], { cwd, env: codexEnv(), timeout })
}
