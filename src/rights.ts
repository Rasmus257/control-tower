// What Astra may do in a job. It reads the web, and a page can try to talk it into things, so what opens other doors is closed to it.
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { CACHE, real } from './home.ts'

export const PROFILE = 'tower'

/** Codex merges project settings into named profiles. Skip each project layer for this session only. */
export const withoutProject = (cwd: string) => {
  const projects: Record<string, { trust_level: string }> = {}
  for (let dir = real(cwd); dir !== dirname(dir); dir = dirname(dir)) projects[dir] = { trust_level: 'untrusted' }
  return { projects }
}

/** Codex's name for what it uses on Windows to keep a session inside its rights. */
export type Windows = { sandbox?: string | null } | null

const under = (dir: string, ...names: string[]) => names.map(name => join(dir, name))

/** Keys, sign-ins and your chats. With the key in Tower's own folder it could start a session that may do everything. */
const CLOSED = [
  CACHE,
  ...under(
    process.env.CODEX_HOME || join(homedir(), '.codex'),
    ...['auth.json', '.credentials.json', 'config.toml', 'history.jsonl', 'sessions', 'archived_sessions'],
  ),
  ...under(
    process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
    ...['.credentials.json', '.claude.json', 'settings.json', 'settings.local.json', 'history.jsonl', 'projects'],
  ),
  ...under(
    homedir(),
    ...['.claude.json', '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.config/gcloud', '.config/gh'],
    ...['.netrc', '_netrc', '.npmrc', '.pypirc', '.git-credentials', '.config/git/credentials'],
    ...['AppData/Roaming/GitHub CLI', 'AppData/Roaming/gcloud', 'Library/Keychains'],
  ),
]

/** Windows has a simple sandbox too, for people who cannot give the stronger one an admin's yes. That one cannot close a folder. */
export const canClose = (windows?: Windows) =>
  process.platform !== 'win32' || ['elevated', 'mxc'].includes(windows?.sandbox ?? '')
export const CANNOT_CLOSE =
  "Codex's sandbox on this computer is the simple one, so a job for Astra can also read your keys and sign-ins, and with Tower's own key get out of the sandbox. Its stronger one keeps them closed: sandbox = \"elevated\" under [windows] in Codex's config.toml"

export const TOO_OLD = 'this Codex is too old to keep your keys closed to a job. Update it, and try again'

/** Codex hands all of your environment to what a job runs, unless it is told to leave out names with KEY, SECRET or TOKEN in them. */
const ENVIRONMENT = { shell_environment_policy: { ignore_default_excludes: false } }

/** As settings for Codex: a build writes in its own folder and in `more`, and has internet. A review only reads. */
export const rights = (mode: 'review' | 'build', isStrong: boolean, more: string[] = []) => {
  const isBuild = mode === 'build'
  if (!isStrong)
    return {
      ...ENVIRONMENT,
      sandbox_mode: isBuild ? 'workspace-write' : 'read-only',
      sandbox_workspace_write: { network_access: true, writable_roots: more },
    }
  const closed = CLOSED.filter(path => existsSync(path)).flatMap(path => [path, real(path)])
  return {
    ...ENVIRONMENT,
    default_permissions: PROFILE,
    permissions: {
      [PROFILE]: {
        extends: isBuild ? ':workspace' : ':read-only',
        network: { enabled: isBuild },
        workspace_roots: Object.fromEntries(more.map(dir => [dir, true])),
        filesystem: {
          // A hook left in .claude would run without a sandbox, the next time Claude is opened there.
          ...(isBuild && { ':workspace_roots': { '.': 'write', '.claude': 'read' } }),
          ...Object.fromEntries(closed.map(path => [path, 'deny'])),
        },
      },
    },
  }
}

const inToml = (value: unknown): string =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? `{${Object.entries(value)
        .map(([name, one]) => `${JSON.stringify(name)}=${inToml(one)}`)
        .join(',')}}`
    : JSON.stringify(value)
/** The same settings for a command. */
export const asFlags = (settings: object) =>
  Object.entries(settings).flatMap(([name, value]) => ['-c', `${name}=${inToml(value)}`])
