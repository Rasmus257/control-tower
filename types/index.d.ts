/** What a worker may only do with the user's yes, and the file that takes `allow` or `deny`. */
export type Ask = { about: string; text: string; answer: string }
export type Job = {
  kind: 'worker' | 'chat'
  name: string
  state: string
  waitingFor: string
  /** What its permission prompt is about, when Tower can pass on the answer. */
  asks?: string
  project: string
  /** This project sent the job to another folder. */
  away?: boolean
  started: number
  session: string
  isOpen: boolean
  /** Tower waits for it, and has its work checked when it is done. */
  isFollowed: boolean
  /** The folder name of its git worktree, empty when it has none or it is not clear yet. */
  worktree: string
  /** What a worker did last, in its own words. Empty for a chat of your own. */
  now: string
  /** claude or astra, empty for a chat of your own. */
  builder: string
}
export type PrState = 'pass' | 'fail' | 'running' | 'clash' | 'changes' | 'draft' | 'untested'
export type Pr = { project: string; title: string; url: string; state: PrState; updated: string }
export type Row = {
  what: string
  project: string
  away?: boolean
  builder: string
  date: string
  link: string
  job: string
  isCancelled: boolean
}
export type Board = { needs: Row[]; working: Row[]; dates: Row[]; done: Row[] }

/** What `status <folder> --json` prints. */
export type Overview = {
  /** The project's name, empty for all projects. */
  scope: string
  /** owner/name on GitHub, empty for all projects or a folder without one. */
  repo: string
  jobs: Job[]
  jobError?: string
  prs: Pr[]
  prError?: string
  /** Your PRs merged in the last seven days. */
  merged: number
  board: Board
  /** Who builds the next jobs, in order. Left out when it is not known what is left of both plans. */
  next?: ('claude' | 'astra')[]
}
/** The last good overview, when it was read, and why the newest try failed, if it did. */
export type Seen = { at: number; data: Overview | null; error: string }

/** What `plans` prints, one for each plan that answered: percent left, when it fills up again, and limits for single models. */
export type Plan = {
  name: 'Claude' | 'Codex'
  left: number
  resets: string
  others: { name: string; left: number }[]
  /** The limit that lasts longest, when a shorter one stops the work first. */
  week?: { left: number; resets: string }
  /** Which plan it is and its size, when Tower knows that one. */
  label?: string
  size?: number
}

/** What `tokens <folder>` prints: new tokens today in this scope, and model and tokens of each chat it has seen running in the last week. */
export type Sessions = Record<string, { model: string; tokens: number }>
export type Tokens = { today: number; sessions: Sessions }

/** The model that builds jobs of one size, and what else this account has. */
export type ModelRow = { size: string; model: string; effort: string; options: { value: string; label: string }[] }
/** What `settings` prints: your Tower folder, your own rules, and the models. No rows for astra without Codex. */
export type Settings = {
  home: string
  rules: string
  claude: ModelRow[]
  astra: ModelRow[]
  rights: { value: 'tower' | 'codex'; options: ModelRow['options']; warning: string }
}
/** The settings, or why they could not be read. */
export type SettingsSeen = { data: Settings | null; problem: string }

declare module 'claude-code' {
  interface PluginState {
    'control-tower': {
      seen: Shaped<Seen>
      view: Shaped<'new' | 'open' | 'closed'>
      plans: Shaped<Plan[]>
      tokens: Shaped<Tokens>
      expanded: Shaped<string[]>
      isTower: Shaped<boolean>
      isInSettings: Shaped<boolean>
      showsEmpty: Shaped<boolean>
      settings: Shaped<SettingsSeen>
    }
  }
}
