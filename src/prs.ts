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
type Answer = { data: { merged: { issueCount: number }; search: { nodes: (Node | null)[] } } }

const QUERY = `query($open: String!, $merged: String!) {
  merged: search(query: $merged, type: ISSUE) { issueCount }
  search(query: $open, type: ISSUE, first: 60) { nodes { ... on PullRequest {
    title url isDraft updatedAt mergeable reviewDecision repository { name }
    commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  } } }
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

export const openPrs = async (scope: Scope, folder: string): Promise<{ prs: Pr[]; merged: number }> => {
  if (scope.name && !scope.repo) return { prs: [], merged: 0 }
  const gh = findGh()
  if (!gh) throw new Stop("GitHub's program gh is not installed, so PRs are left out")
  const from = scope.repo ? [`repo:${scope.repo}`] : (await ownersNear(folder)).map(owner => `user:${owner}`)
  const mine = ['is:pr archived:false author:@me', ...from].join(' ')
  const weekAgo = new Date(Date.now() - WEEK).toISOString().slice(0, 10)
  const got = await run(gh, [
    'api',
    'graphql',
    '-f',
    `query=${QUERY}`,
    '-f',
    `open=${mine} is:open sort:updated-desc`,
    '-f',
    `merged=${mine} is:merged merged:>=${weekAgo}`,
  ])
  if (!got.ok) throw new Stop(got.err || 'GitHub did not answer')
  const data = parse<Answer>(got.out)?.data
  if (!data?.search) throw new Stop('GitHub gave an answer that makes no sense')
  return {
    merged: data.merged?.issueCount ?? 0,
    prs: data.search.nodes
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
