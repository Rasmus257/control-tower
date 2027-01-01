// Your open PRs on GitHub: one project's, or those of every account your projects here come from.
import { mkdirSync } from 'node:fs'

import type { Pr, PrState } from '../types/index.d.ts'
import { CACHE } from './home.ts'
import { findGh, parse, run, Stop } from './programs.ts'
import { ownersNear, type Scope } from './project.ts'
import { WEEK } from './shared.ts'

type Node = {
  title: string
  url: string
  isDraft: boolean
  updatedAt: string
  mergeable: string
  reviewDecision: string | null
  repository: { name: string }
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] }
}
type Answer = {
  merged: { issueCount: number }
  search: { nodes: (Node | null)[] }
  [key: `linked${number}`]: (Node & { state: string }) | null
}

const SEARCH = `query($open: String!, $merged: String!) {
  merged: search(query: $merged, type: ISSUE) { issueCount }
  search(query: $open, type: ISSUE, first: 60) { nodes { ...pr } }`
const query = (search: boolean, links: string[]) => `${search ? SEARCH : 'query {'}
  ${links.map((url, i) => `linked${i}: resource(url: ${JSON.stringify(url)}) { ...pr }`).join('\n')}
}
fragment pr on PullRequest {
  title url state isDraft updatedAt mergeable reviewDecision repository { name }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}`

const TESTS: Record<string, PrState> = {
  SUCCESS: 'pass',
  FAILURE: 'fail',
  ERROR: 'fail',
  PENDING: 'running',
  EXPECTED: 'running',
}

/** What stands in the way first, so a PR never looks ready when it is not. */
export const prState = (pr: Pick<Node, 'isDraft' | 'mergeable' | 'reviewDecision' | 'commits'>): PrState => {
  if (pr.isDraft) return 'draft'
  if (pr.mergeable === 'CONFLICTING') return 'clash'
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return 'changes'
  return TESTS[pr.commits.nodes[0]?.commit.statusCheckRollup?.state ?? ''] ?? 'untested'
}

export const openPrs = async (
  scope: Scope,
  folder: string,
  linked: string[] = [],
): Promise<{ prs: Pr[]; merged: number }> => {
  const search = !scope.name || !!scope.repo
  // Board text is hand-written. Only a complete PR URL may go into the query.
  const links = [...new Set(linked)].filter(url => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(url))
  if (!search && !links.length) return { prs: [], merged: 0 }
  const gh = findGh()
  if (!gh) throw new Stop("GitHub's program gh is not installed, so PRs are left out")
  const from = scope.name ? [`repo:${scope.repo}`] : (await ownersNear(folder)).map(owner => `user:${owner}`)
  const mine = ['is:pr archived:false author:@me', ...from].join(' ')
  const weekAgo = new Date(Date.now() - WEEK).toISOString().slice(0, 10)
  const got = await run(gh, [
    'api',
    'graphql',
    '-f',
    `query=${query(search, links)}`,
    ...(search
      ? ['-f', `open=${mine} is:open sort:updated-desc`, '-f', `merged=${mine} is:merged merged:>=${weekAgo}`]
      : []),
  ])
  const data = parse<{ data: Answer }>(got.out)?.data
  // A stale link can fail while GitHub still answers the project search or other links.
  const partial = links.length && (search ? data?.search : links.some((_, i) => data?.[`linked${i}`]))
  if (!got.ok && !partial) throw new Stop(got.err || 'GitHub did not answer')
  if (!data || (search && !data.search)) throw new Stop('GitHub gave an answer that makes no sense')
  const nodes = search ? data.search.nodes : []
  links.forEach((url, i) => {
    const pr = data[`linked${i}`]
    if (pr?.state === 'OPEN' && pr.url === url && !nodes.some(node => node?.url === url)) nodes.push(pr)
  })
  return {
    merged: data.merged?.issueCount ?? 0,
    prs: nodes
      .filter((pr): pr is Node => !!pr?.url)
      .map(pr => ({
        project: pr.repository.name,
        title: pr.title,
        url: pr.url,
        state: prState(pr),
        updated: pr.updatedAt,
      })),
  }
}

/**
 * Opens the PR for a branch that is on GitHub, or finds the one it has, and gives its link. The title and the text are a worker's,
 * so they go to GitHub as data and are never a word of the command. From a folder that is closed to a worker, so gh finds no project
 * there and reads no settings of one.
 */
export const openPr = async (repo: string, branch: string, base: string, title: string, body: string) => {
  const gh = findGh()
  if (!gh) throw new Stop("GitHub's program gh is not installed")
  mkdirSync(CACHE, { recursive: true, mode: 0o700 })
  const ask = async <T>(path: string, send?: object) => {
    // Said here, or a GH_HOST in your environment would send it to another server than the remote's.
    const where = [path, '--hostname', 'github.com']
    const { ok, out, err } = await run(gh, ['api', ...where, ...(send ? ['--method', 'POST', '--input', '-'] : [])], {
      cwd: CACHE,
      input: send && JSON.stringify(send),
    })
    const answer = ok ? parse<T>(out) : null
    if (!answer) throw new Stop(err || 'GitHub gave an answer that makes no sense')
    return answer
  }
  const head = `${repo.split('/')[0]}:${branch}`
  const [open] = [(await ask<{ html_url: string }[]>(`repos/${repo}/pulls?state=open&head=${head}`))[0]]
  if (open) return open.html_url
  const into = base || (await ask<{ default_branch: string }>(`repos/${repo}`)).default_branch
  return (await ask<{ html_url: string }>(`repos/${repo}/pulls`, { title, body, head: branch, base: into })).html_url
}

type Check = {
  name?: string
  context?: string
  workflowName?: string
  status?: string
  conclusion?: string
  state?: string
  startedAt?: string
  detailsUrl?: string
}
/** One PR as it is now: `bad` is what stands in its way, and is only known when all its checks have ended. */
export type Look = { state: string; head: string; bad?: '' | 'fail' | 'clash'; failed: Check[] }
const nameOf = ({ name, context }: Check) => name ?? context ?? ''

// Not one that was cancelled: a newer commit does that, and there is nothing to fix.
const FAILED = ['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ERROR']
const isRunning = ({ status, state }: Check) =>
  status ? status !== 'COMPLETED' : state === 'PENDING' || state === 'EXPECTED'

export const lookAtPr = async (url: string): Promise<Look> => {
  const gh = findGh()
  if (!gh) throw new Stop("GitHub's program gh is not installed")
  const { ok, out, err } = await run(gh, ['pr', 'view', url, '--json', 'state,mergeable,headRefOid,statusCheckRollup'])
  type Answer = { state: string; mergeable: string; headRefOid: string; statusCheckRollup: Check[] | null }
  const pr = ok ? parse<Answer>(out) : null
  if (!pr) throw new Stop(err || 'GitHub gave an answer that makes no sense')
  // A check that ran again is in the list twice, and only its last run counts.
  const last = new Map<string, Check>()
  for (const check of (pr.statusCheckRollup ?? []).toSorted((a, b) =>
    (a.startedAt ?? '').localeCompare(b.startedAt ?? ''),
  ))
    last.set(`${check.workflowName} ${nameOf(check)}`, check)
  const checks = [...last.values()]
  const failed = checks.filter(({ conclusion, state }) => FAILED.includes(conclusion || state || ''))
  const isKnown = pr.mergeable !== 'UNKNOWN' && !checks.some(isRunning)
  // GitHub starts no checks for a PR that clashes, so that one does not wait for them.
  const bad = pr.mergeable === 'CONFLICTING' ? 'clash' : !isKnown ? undefined : failed.length > 0 ? 'fail' : ''
  return { state: pr.state, head: pr.headRefOid, bad, failed }
}

/** So much of the logs goes along, for all failed checks together. */
const MAX_LOG = 6000
const MAX_CHECKS = 3
/** What the failed checks said last, so the worker does not have to look for it. Only GitHub's own have a log that can be read. */
export const logsOf = async (url: string, failed: Check[]) => {
  const repo = url.split('/').slice(3, 5).join('/')
  const some = failed.slice(0, MAX_CHECKS)
  const logs = await Promise.all(
    some.map(async check => {
      const [, from, job] =
        check.detailsUrl?.match(
          /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/\d+\/job\/(\d+)(?:[?#].*)?$/,
        ) ?? []
      const gh = findGh()
      // An app that reports a check writes the link itself, and it could lead to any repo.
      const got =
        from?.toLowerCase() === repo.toLowerCase() &&
        gh &&
        (await run(gh, ['run', 'view', '--job', job!, '--log-failed', '--repo', repo]))
      if (!got || !got.ok) return `${nameOf(check)}: no log here, see ${check.detailsUrl ?? 'GitHub'}`
      const lines = got.out
        .split(/\r?\n/)
        .map(line => line.replace(/^[^\t]*\t[^\t]*\t\uFEFF?\S+Z ?|\x1b\[[\d;]*m/g, ''))
      // After the last error GitHub only cleans up.
      const end = lines.findLastIndex(line => line.startsWith('##[error]')) + 1 || lines.length
      return `${nameOf(check)}:\n${lines
        .slice(0, end)
        .join('\n')
        .slice(-Math.floor(MAX_LOG / some.length))}`
    }),
  )
  const more = failed.slice(MAX_CHECKS).map(nameOf)
  return [...logs, more.length > 0 && `Also failed: ${more.join(', ')}`].filter(Boolean).join('\n\n')
}
