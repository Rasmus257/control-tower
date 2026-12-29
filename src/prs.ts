// Your open PRs on GitHub: one project's, or those of every account your projects here come from.
import type { Pr, PrState } from '../types/index.d.ts'
import { findGh, parse, run, Stop } from './programs.ts'
import { ownersNear, type Scope } from './project.ts'

type Node = {
  title: string; url: string; isDraft: boolean; updatedAt: string; mergeable: string; reviewDecision: string | null; repository: { name: string }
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

const TESTS: Record<string, PrState> = { SUCCESS: 'pass', FAILURE: 'fail', ERROR: 'fail', PENDING: 'running', EXPECTED: 'running' }

export const WORDS: Record<PrState, string> = {
  draft: 'not finished', clash: 'clashes with newer code', changes: 'changes asked for', pass: 'tests pass', fail: 'tests fail', running: 'tests running', untested: 'no tests',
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
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)
  const got = await run(gh, ['api', 'graphql', '-f', `query=${QUERY}`, '-f', `open=${mine} is:open sort:updated-desc`, '-f', `merged=${mine} is:merged merged:>=${weekAgo}`])
  if (!got.ok) throw new Stop(got.err || 'GitHub did not answer')
  const data = parse<Answer>(got.out)?.data
  if (!data?.search) throw new Stop('GitHub gave an answer that makes no sense')
  return {
    merged: data.merged?.issueCount ?? 0,
    prs: data.search.nodes.filter(pr => pr?.url !== undefined && pr !== null)
      .map(pr => ({ project: pr!.repository.name, title: pr!.title, url: pr!.url, state: prState(pr!), updated: pr!.updatedAt })),
  }
}
