// Only a build can use the user's own Codex permissions. Git and reviews always use Tower's.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'

import { askOnce, KEY } from './codex.ts'
import { CACHE, readCache, real, writeCache } from './home.ts'
import { type Program, Stop } from './programs.ts'

const PROFILE = 'tower'

/** Codex merges project settings into named profiles. Skip each project layer for this session only. */
export const withoutProject = (cwd: string) => {
  const projects: Record<string, { trust_level: string }> = {}
  for (let dir = real(cwd); dir !== dirname(dir); dir = dirname(dir)) {
    // Codex folds only ASCII letters in Windows trust keys.
    const key = process.platform === 'win32' ? dir.replace(/[A-Z]/g, c => c.toLowerCase()) : dir
    projects[key] = { trust_level: 'untrusted' }
  }
  return { projects }
}

/** Codex's name for what it uses on Windows to keep a session inside its rights. */
export type Windows = { sandbox?: string | null } | null

const under = (dir: string, ...names: string[]) => names.map(name => join(dir, name))

/** The service key, job records and rights setting live together, outside any project. */
const FILE = 'gpt-rights.json'
const PRIVATE = [
  CACHE,
  KEY,
  join(CACHE, FILE),
  ...under(
    homedir(),
    '.ssh',
    '.config/gh',
    '.netrc',
    '_netrc',
    '.git-credentials',
    '.config/git/credentials',
    'AppData/Roaming/GitHub CLI',
    'Library/Keychains',
  ),
  ...(process.env.GH_CONFIG_DIR && isAbsolute(process.env.GH_CONFIG_DIR) ? [process.env.GH_CONFIG_DIR] : []),
  ...(process.env.XDG_CONFIG_HOME && isAbsolute(process.env.XDG_CONFIG_HOME)
    ? under(process.env.XDG_CONFIG_HOME, 'gh', 'git/credentials')
    : []),
]
const CLOSED = [
  ...PRIVATE,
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
    '.claude.json',
    '.gnupg',
    '.aws',
    '.azure',
    '.kube',
    '.docker',
    '.config/gcloud',
    '.npmrc',
    '.pypirc',
    'AppData/Roaming/gcloud',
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
const deny = (paths: string[]) =>
  Object.fromEntries(
    paths
      .filter(path => path === CACHE || existsSync(path))
      .flatMap(path => [
        [path, 'deny'],
        [real(path), 'deny'],
      ]),
  )
const roots = (dirs: string[]) => Object.fromEntries(dirs.map(dir => [dir, true]))
const towerProfile = (
  write: boolean,
  more: string[],
  network = { enabled: write },
  files: Files = {},
  workspace: Record<string, string> = {},
) => ({
  extends: write ? ':workspace' : ':read-only',
  network,
  workspace_roots: roots(more),
  filesystem: {
    // A hook left in .claude would run without a sandbox the next time Claude opens there.
    ...((write || Object.keys(workspace).length) && {
      ':workspace_roots': { ...(write && { '.': 'write', '.claude': 'read' }), ...workspace },
    }),
    ...files,
    ...deny(CLOSED),
  },
})

const unusedName = (config: Config, id: string) => {
  while (Object.hasOwn(config.permissions ?? {}, id)) id += '-job'
  return id
}

/** Git and reviews always get Tower's sandbox, whatever the build uses. */
export const rights = (mode: 'review' | 'build', { config, hasProfiles }: Setup, more: string[] = []) => {
  const isBuild = mode === 'build'
  if (!canClose(config.windows))
    return {
      ...ENVIRONMENT,
      sandbox_mode: isBuild ? 'workspace-write' : 'read-only',
      sandbox_workspace_write: { network_access: true, writable_roots: more },
    }
  if (!hasProfiles) throw new Stop(TOO_OLD)
  const name = unusedName(config, PROFILE)
  return {
    ...ENVIRONMENT,
    default_permissions: name,
    permissions: { [name]: towerProfile(isBuild, more) },
  }
}

export const pickedRights = () => {
  try {
    const file = lstatSync(join(CACHE, FILE))
    if (file.isFile() && file.nlink === 1 && readCache<unknown>(FILE) === 'codex') return 'codex'
  } catch {
    // Missing or unreadable.
  }
  return 'tower'
}
export const saveRights = (choice: string) => {
  if (choice !== 'tower' && choice !== 'codex') throw new Stop('choose tower or codex for GPT rights')
  writeCache(FILE, choice)
}

type Files = Record<string, string | Record<string, string> | number | null>
type Profile = {
  extends?: string | null
  filesystem?: Files | null
  workspace_roots?: Record<string, boolean> | null
  network?: { enabled?: boolean | null; [key: string]: unknown } | null
}
type Selectors = { default_permissions?: string | null; sandbox_mode?: string | null }
export type Config = Selectors & {
  projects?: Record<string, { trust_level?: string }>
  project_doc_fallback_filenames?: string[] | null
  windows?: Windows
  permissions?: Record<string, Profile> | null
  sandbox_workspace_write?: {
    network_access?: boolean
    writable_roots?: string[]
    exclude_slash_tmp?: boolean
    exclude_tmpdir_env_var?: boolean
  } | null
  approval_policy?: string | { granular: { sandbox_approval: boolean } } | null
  approvals_reviewer?: string | null
  web_search?: string | null
}
export type ConfigRead = { config: Config; layers?: { config: Selectors; disabledReason?: string }[] }
type Setup = ConfigRead & { hasProfiles: boolean }

/** Leave out cwd so only personal settings count. A failed check is different from an older Codex without profiles. */
export const readPermissions = async (codex: Program): Promise<Setup> => {
  const [answer, profiles] = await Promise.all([
    askOnce<ConfigRead>(codex, 'config/read', { includeLayers: true }),
    askOnce<unknown>(codex, 'permissionProfile/list', {}, false),
  ])
  if (!answer?.config || profiles === undefined)
    throw new Stop('Tower could not read your Codex permissions. Check your Codex settings and try again')
  return { ...answer, hasProfiles: profiles !== false }
}

/** When different layers use different selectors, Codex returns both in the merged config. */
export const userConfig = ({ config, layers }: ConfigRead) => {
  if (!config.default_permissions || !config.sandbox_mode) return config
  const layer = layers?.find(one => !one.disabledReason && (one.config.default_permissions || one.config.sandbox_mode))
  if (!layer) throw new Stop('Codex did not say which of your two permission settings applies')
  return layer.config.default_permissions ? { ...config, sandbox_mode: null } : { ...config, default_permissions: null }
}

export const FULL = ':danger-full-access'
export const fullAccess = (config: Config) =>
  config.default_permissions === FULL || config.sandbox_mode === 'danger-full-access'

const NO_PROTECTION = "Codex cannot protect your GitHub sign-in or Tower's key and settings"

export const rightsWarning = (config?: Config, hasProfiles = false) => {
  const web = 'It reads the web while nobody is watching.'
  if (config && !fullAccess(config) && hasProfiles && canClose(config.windows))
    return `With your own setup a job may read keys and sign-ins. ${web}`
  const why = !config
    ? 'Tower could not check for full access'
    : fullAccess(config)
      ? 'With your own setup, a job gets full access'
      : NO_PROTECTION
  return `${why}. It can read keys and sign-ins, push code and change this setting. ${web}`
}

/** Copy only restrictions. Inheriting a profile wholesale here could add writable folders. */
const limits = (config: Config, base: Config['default_permissions'], chain: Profile[]) => {
  const legacy = config.default_permissions ? null : config.sandbox_workspace_write
  if (
    (base && ![':workspace', ':read-only', FULL].includes(base)) ||
    (config.sandbox_mode && !['workspace-write', 'read-only', 'danger-full-access'].includes(config.sandbox_mode))
  )
    throw new Stop('Tower cannot combine this Codex permission profile with its own')
  const readOnly = base === ':read-only' || config.sandbox_mode === 'read-only'
  const explicit = config.default_permissions || config.sandbox_mode || legacy
  const network = { enabled: !readOnly && (!explicit || fullAccess(config) || legacy?.network_access === true) }
  const files: Files = {}
  const workspace: Record<string, string> = Object.create(null)
  const warnings = new Set<string>()
  const skippedWrite = 'Tower left out extra write permissions that it could not safely combine with its own.'
  const restrict = (path: string, access: string) => {
    if (access === 'write' && ![':root', ':tmpdir', ':slash_tmp'].includes(path)) {
      warnings.add(skippedWrite)
      return
    }
    if (access === 'read' && !path.startsWith(':')) {
      // A read grant can reopen a path under a broader deny, and cannot cancel an equally specific write.
      files[path] = 'deny'
      warnings.add('Tower closed some read-only paths because it could not safely combine your Codex file rules.')
    } else files[path] = access
  }
  if (legacy?.exclude_slash_tmp) files[':slash_tmp'] = 'read'
  if (legacy?.exclude_tmpdir_env_var) files[':tmpdir'] = 'read'
  for (const profile of chain) {
    if (profile.network?.enabled != null) network.enabled = profile.network.enabled
    for (const [path, rule] of Object.entries(profile.filesystem ?? {})) {
      if (rule == null) continue
      if (typeof rule === 'number') files[path] = rule
      else if (path === ':workspace_roots') {
        const scoped = typeof rule === 'string' ? { '.': rule } : rule
        for (const [child, access] of Object.entries(scoped)) {
          if (child === '.' || access !== 'write') workspace[child] = access
          else warnings.add(skippedWrite)
        }
      } else if (typeof rule === 'object') {
        for (const [child, access] of Object.entries(rule)) restrict(join(path, child), access)
      } else restrict(path, rule)
    }
  }
  // Keep the denials on the user's extra roots without adding them to Tower's writable workspace.
  for (const profile of chain) {
    for (const [path, enabled] of Object.entries(profile.workspace_roots ?? {})) {
      if (enabled) for (const [child, access] of Object.entries(workspace)) restrict(join(path, child), access)
    }
  }
  if (
    network.enabled &&
    chain.some(profile =>
      Object.entries(profile.network ?? {}).some(([key, value]) => key !== 'enabled' && value != null),
    )
  ) {
    network.enabled = false
    warnings.add('Tower turned off shell internet because it could not safely combine your Codex network rules.')
  }
  const bare = chain.length > 0 && !base
  // A writable root includes the workspace and temp folders. Tower only reads the rest.
  const rootWrite = files[':root'] === 'write'
  if (rootWrite) files[':root'] = 'read'
  const write = workspace['.'] === 'write' || (!workspace['.'] && (rootWrite || (!readOnly && !bare)))
  if (bare) files[':root'] ??= 'deny'
  if (bare || (readOnly && write) || rootWrite) {
    for (const root of [':tmpdir', ':slash_tmp'])
      files[root] ??= rootWrite ? 'write' : files[':root'] === 'deny' ? 'deny' : 'read'
  }
  if (workspace['.'] === 'write') delete workspace['.']
  return { write, network, files, workspace, warning: [...warnings].join(' ') }
}

const skippedRules = (config: Config, chain: Profile[]) => {
  const names = [
    config.default_permissions ?? config.sandbox_mode,
    ...chain.flatMap(p => [
      p.extends,
      p.network && (p.network.enabled === false ? 'network off' : 'network rules'),
      p.workspace_roots && 'workspace folders',
      ...Object.entries(p.filesystem ?? {}).flatMap(([path, rule]) =>
        rule && typeof rule === 'object'
          ? Object.entries(rule).map(
              ([file, access]) => `${access} ${path === ':workspace_roots' ? file : path + '/' + file}`,
            )
          : rule && `${rule} ${path}`,
      ),
    ]),
    config.sandbox_workspace_write && 'workspace write and network settings',
    config.web_search && `web search ${config.web_search}`,
    config.approval_policy && 'approval policy',
    config.approvals_reviewer && 'approval reviewer',
  ].filter(Boolean)
  return names.length ? `\nTower skips these Codex rules here (${names.join(', ')}).` : ''
}

/** A connected chat can switch profiles, but Codex ignores new definitions until it reloads the thread. */
export const buildRights = (config: Config, more: string[], hasProfiles: boolean) => {
  const own = pickedRights() === 'codex'
  const full = fullAccess(config)
  const strong = canClose(config.windows) && hasProfiles
  let base = config.default_permissions
  const chain: Profile[] = []
  while (base && !base.startsWith(':')) {
    const profile = config.permissions && Object.hasOwn(config.permissions, base) && config.permissions[base]
    if (!profile || chain.includes(profile)) {
      if (strong) throw new Stop('Tower could not read your Codex permission profile')
      break
    }
    chain.unshift(profile)
    base = profile.extends
  }
  const legacy = config.default_permissions ? null : config.sandbox_workspace_write
  const review =
    config.approval_policy || config.approvals_reviewer ? [config.approval_policy, config.approvals_reviewer] : []
  const definition = [config.default_permissions, config.sandbox_mode, legacy, chain, config.web_search, ...review]
  // An old definition must never match after the user edits a profile, including one it inherits.
  const version =
    (!full && (config.default_permissions || config.sandbox_mode || legacy)) || config.web_search || review.length
      ? '-' + createHash('sha256').update(JSON.stringify(definition)).digest('hex').slice(0, 20)
      : ''
  const common = { ...ENVIRONMENT, web_search: config.web_search ?? 'live' }
  // Full access has no Git sandbox to approve. Tower's sandbox still needs its usual reviewer.
  const policy = !own && (full || !strong) ? {} : config
  const approvals = {
    approvalPolicy: policy.approval_policy ?? 'on-request',
    approvalsReviewer: policy.approvals_reviewer ?? 'auto_review',
  }
  const notice = `This job uses your own Codex setup${full ? ' with full access' : ''}.`
  if (!strong) {
    // Without an explicit selector, Codex can restore full access from the previous turn.
    const native = config.default_permissions
      ? { default_permissions: config.default_permissions }
      : { sandbox_mode: config.sandbox_mode ?? 'workspace-write' }
    return {
      revision: own ? 'personal-' + (full ? FULL : 'workspace') + version : 'simple',
      // Codex applies the user's workspace rules to these folders, including read-only and deny rules.
      workspaceRoots: own && !full ? more : undefined,
      settings: own
        ? { ...common, ...native }
        : { ...rights('build', { config, hasProfiles }, more), web_search: 'live' },
      permissions: undefined,
      approvals,
      full: own && full,
      warning: own
        ? [notice, !full && (hasProfiles ? CANNOT_CLOSE : NO_PROTECTION)].filter(Boolean).join('\n')
        : CANNOT_CLOSE + skippedRules(config, chain),
    }
  }

  const { write, network, files, workspace, warning } = limits(config, base, chain)
  const tower = towerProfile(write, more, network, files, workspace)
  const personal = {
    extends: config.default_permissions ?? (config.sandbox_mode === 'read-only' ? ':read-only' : ':workspace'),
    workspace_roots: roots([...more, ...(legacy?.writable_roots ?? [])]),
    ...(!config.default_permissions && {
      network: { enabled: config.sandbox_mode !== 'read-only' && legacy?.network_access === true },
    }),
    filesystem: {
      ...(legacy?.exclude_slash_tmp && { ':slash_tmp': 'read' }),
      ...(legacy?.exclude_tmpdir_env_var && { ':tmpdir': 'read' }),
      ...deny(PRIVATE),
    },
  }
  const standard = unusedName(config, PROFILE + version)
  const custom = unusedName(config, 'tower-own' + version)
  const permissions = own ? (full ? FULL : custom) : standard
  return {
    revision: full ? FULL + version : standard,
    settings: {
      ...common,
      default_permissions: permissions,
      permissions: { [standard]: tower, ...(!full && { [custom]: personal }) },
    },
    permissions,
    approvals,
    full: own && full,
    warning: own ? notice : warning,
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
