// Git inside Codex's sandbox, for the steps where it runs what a job could have left in a project: hooks, filters, other settings.
import { codexEnv, needCodex } from './codex.ts'
import { findGit, run } from './programs.ts'
import { asFlags, readPermissions, rights, withoutProject } from './rights.ts'

const GIT = findGit()

/**
 * Runs git with Tower's rights, writing only in the folder it runs in and in `roots`. `opened`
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
  const settings = rights('build', await readPermissions(codex), [...roots])
  const more = Object.fromEntries(opened.map(dir => [dir, 'write']))
  if ('permissions' in settings) Object.assign(settings.permissions[settings.default_permissions]!.filesystem, more)
  else settings.sandbox_workspace_write.writable_roots.push(...opened)
  const flags = asFlags({ ...withoutProject(cwd), ...settings })
  return run(codex, ['sandbox', ...flags, '--', ...GIT, ...args], { cwd, env: codexEnv(), timeout })
}
