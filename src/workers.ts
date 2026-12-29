// Starting workers, giving them answers, and waiting for them. A worker is a Claude Code chat that runs in the background.
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { isJobName, tooOld } from './board.ts'
import { findWorker, keepBuilder } from './chats.ts'
import { HOME, makeHome, readHome, REPORTS, slash } from './home.ts'
import { endOfLog, stepsIn } from './logs.ts'
import { modelsFor, type Size } from './models.ts'
import { CMD, findClaude, findCodex, run, Stop } from './programs.ts'
import { isInside } from './project.ts'

const TOWER = slash(fileURLToPath(new URL('../tower.mjs', import.meta.url)))
// Both would stop a worker on a question that can only be answered inside it. They ask through the report instead.
const NO_DIALOGS = ['--disallowedTools', 'AskUserQuestion,EnterWorktree']
// Windows takes 32,767 letters for a whole command, and a quote can count double.
const LONG = 12_000

const reportOf = (name: string) => `${REPORTS}/${name}.md`

const ROLES = {
  claude: 'You build this. Before you finish, have Astra review your diff, check each finding yourself and fix what is real.',
  astra: 'Astra builds this: you write its brief, it writes the code. You review its diff and run the result, and send real problems back to Astra instead of fixing them yourself.',
  alone: 'You build this. Before you finish, have a fresh subagent review your diff, check each finding yourself and fix what is real.',
}

// The end mark cannot be guessed, so a text with a line like it in a prompt never ends it and runs as commands.
const astraHelp = (size: Size, end = `P-${randomBytes(8).toString('hex')}`) => `
Calling Astra (GPT), always from the folder you are working in, with the prompt on stdin and exactly this end mark:
- Review, read-only: node "${TOWER}" astra . review ${size} <<'${end}' ... ${end}
- Build or edit files: node "${TOWER}" astra . build ${size} <<'${end}' ... ${end}
- Images: a build prompt that says $imagegen and which file to save. Add image paths after ${size} to show Astra pictures.
- ${size} decides how strong a model Astra gets: easy, normal or hard. Go one up if a step turns out harder than the job looked.
Astra has web search and, in build mode, internet in the shell. It does not see this conversation, so put what it needs in the prompt. It cannot use the browser tools, and git is your job: you look at the UI, commit and push. It can take many minutes: run it in the background and wait for it. If its usage limit is reached, do its part yourself (for a review, use a fresh subagent) and say so in the report.
`

const GROWS = (size: Size) => `
This was handed out as an ${size} job, and your model was picked for that. If it turns out clearly bigger or harder, do not push on: write what you found in the report with Status: needs a bigger size, and stop. You then get a stronger model and go on from there.`

const ownRules = () => readHome('AGENTS.md').trim() && `
The user's own rules are in ${HOME}/AGENTS.md. Read them before you start. Where they say something else than the rules here, they win. Some are only about Tower itself, leave those to Tower.
`

const instructions = (name: string, role: keyof typeof ROLES, size: Size) => `You are a worker for Tower, the user's manager chat. Job name: ${name}.
${ownRules()}
${ROLES[role]}
${role === 'alone' ? '' : astraHelp(size)}
Nobody sees this chat, so never wait for an answer in it. If you need something only the user can decide or allow, first do all you can without it. Then put the question in the report (what you want to do and why, the choices, what you recommend), with Status: needs a decision, and stop. Do the same if an action is blocked, never work around it. Tower asks the user, and the answer comes back here as a message.

In a git repo, work in your own worktree and commit there, and open a PR if it is on GitHub. Make it with git worktree add, in the place this project keeps its worktrees, and use its full path in every command and file edit. Never merge. Never send a message to a person. Do only this job.${size === 'easy' || size === 'normal' ? GROWS(size) : ''}
If the job has UI, look at it running and save screenshots as ${REPORTS}/${name}-<what>.png.
Report before you wait. When the result can be looked at and what is left takes more than a minute (tests, checks, a push that stands in a queue, the checks of a PR), first write the report with Status: ready to look at, and what is still running. Only then start or wait for it. Nobody can see that you are waiting, and like this the user can look meanwhile. Write the report again when you are done.
Last step, always, also if you are stuck: write ${reportOf(name)} with these lines, short and in plain words: Status (done, ready to look at, stuck or needs a decision), What changed, Where (folder, branch, PR link), How it was tested and what was not, What the review found, Screenshots, Needs from the user.

THE JOB:
`

/** A prompt too long for a command goes into a file that the worker reads first. */
const fitting = (name: string, prompt: string) => {
  if (prompt.length <= LONG) return prompt
  const file = `${REPORTS}/${name}.brief.md`
  writeFileSync(file, prompt)
  return `It is long, so it is in a file. Read all of it before you do anything: ${file}`
}

// Folder trust is matched on the exact spelling: VS Code saves c:\, a terminal saves C:\. So each one is tried.
const spellings = (dir: string) => {
  const paths = [resolve(dir), realpathSync.native(dir)]
  return process.platform !== 'win32' ? [paths[0]!]
    : [...new Set(paths.flatMap(path => [path[0]!.toLowerCase() + path.slice(1), path[0]!.toUpperCase() + path.slice(1)]))]
}

const launch = (dir: string, args: string[], prompt: string): string => {
  const [file, ...before] = findClaude()
  let problem = ''
  for (const cwd of spellings(dir)) {
    // After -- a prompt that starts with a dash is not read as a flag.
    const { status, stdout, stderr, error } = spawnSync(file, [...before, '--bg', ...args, '--', prompt], { cwd, encoding: 'utf8', windowsHide: true })
    if (status === 0) return stdout.trim()
    problem = error?.message ?? `${stderr}${stdout}`.trim()
    if (!/not trusted/i.test(problem)) break
  }
  throw new Stop(problem)
}

const inOrder = (models: string) => models.split(/\s*,\s*/)

const flagsFor = (name: string, size: Size) => {
  const [models, effort] = modelsFor(size).claude, [model, ...others] = inOrder(models)
  return [...NO_DIALOGS, '--model', model!, ...others.length ? ['--fallback-model', others.join()] : [], '--effort', effort, '--name', name]
}

const inWords = ([models, effort]: [string, string]) => {
  const [model, ...others] = inOrder(models)
  return `${model}${others.length ? ` (or ${others.join(' or ')}, if this account does not have it)` : ''}, ${effort} effort`
}

type File = { name: string; changed: number }
/** Never through a link: it can lead to a folder that is not Tower's. */
const filesIn = (dir: string, under = ''): File[] => readdirSync(join(dir, under), { withFileTypes: true }).flatMap(one => {
  const name = join(under, one.name)
  return one.isDirectory() ? filesIn(dir, name) : one.isFile() ? [{ name, changed: statSync(join(dir, name)).mtimeMs }] : []
})

/** Pictures and videos from finished jobs fill the disk. Written reports are tiny and stay. */
const tidy = () => {
  for (const name of tooOld(filesIn(REPORTS), readHome('board.md'), Date.now())) rmSync(join(REPORTS, name))
}

const checkName = (name: string) => {
  if (!isJobName(name)) throw new Stop('a job name has lowercase letters, digits and single dashes only, and is not a date')
}

/** Puts the last report aside, so it is never taken for the new one. When nothing started it is put back. */
const withNewReport = (name: string, begin: () => string) => {
  const report = reportOf(name), had = existsSync(report), old = `${REPORTS}/${name}.old.md`
  if (had) renameSync(report, old)
  try {
    return begin()
  } catch (error) {
    if (had) renameSync(old, report)
    throw error
  }
}

export const start = async (dir: string, name: string, builder: string | undefined, size: Size, prompt: string) => {
  checkName(name)
  if (builder !== 'claude' && builder !== 'astra') throw new Stop('builder must be claude or astra')
  const { claude, astra } = modelsFor(size), hasAstra = findCodex() !== null
  if (builder === 'astra' && !hasAstra) throw new Stop('Codex not found, so there is no Astra on this computer. Let Claude build it')
  const same = await findWorker(name)
  if (same?.state === 'working' || same?.state === 'blocked') throw new Stop(`${name} is not finished yet. Send it the extra work, or pick another name for a new job`)
  if (same && !isInside(same.cwd, dir)) throw new Stop(`there is a worker called ${name} in ${same.cwd} already. Pick another name`)
  makeHome()
  try {
    tidy()
  } catch {
    // Cleaning up must never stop a job.
  }
  keepBuilder(name, builder)
  const started = withNewReport(name, () =>
    launch(dir, flagsFor(name, size), instructions(name, hasAstra ? builder : 'alone', size) + fitting(name, prompt)))
  return `${started}\nClaude: ${inWords(claude)}.${hasAstra ? ` Astra: ${inWords(astra)}.` : ' No Astra on this computer.'}`
}

const existing = async (name: string) => {
  checkName(name)
  const worker = await findWorker(name)
  if (!worker) throw new Stop(`no worker called ${name}`)
  return worker
}

/** Without a size the same worker goes on with the models it had. With one, Claude Code starts a copy of it. */
export const resume = async (name: string, size: Size | undefined, prompt: string) => {
  const worker = await existing(name)
  if (worker.state === 'working') throw new Stop(`${name} is still working: use SendMessage, or wait until it stops`)
  if (!existsSync(worker.cwd)) throw new Stop(`the folder ${name} worked in is gone: ${worker.cwd}. Start a new job instead`)
  const flags = size ? flagsFor(name, size) : []
  makeHome()
  const text = [
    fitting(name, prompt),
    size && `From Tower: this is a ${size} job now, so call Astra with ${size} too.${size === 'security' ? ' From here on you build it yourself, Astra only reviews.' : ''}`,
    `From Tower: when you are done, write a new report. The last one is ${name}.old.md now.`,
  ].filter(Boolean).join('\n\n')
  // Resuming a worker that is still open would start a second copy of it.
  if (worker.pid) await stop(name)
  try {
    return withNewReport(name, () => launch(worker.cwd, [...flags, '--resume', worker.sessionId], text))
  } catch (error) {
    throw new Stop(`${name} did not go on: ${(error as Error).message}\nIt is closed now, nothing is lost. Run the same resume again.`)
  }
}

/** Closes a worker. Its chat stays, so resume opens it again. */
export const stop = async (name: string) => {
  const { ok, out, err } = await run(findClaude(), ['stop', (await existing(name)).id])
  if (!ok) throw new Stop(`${name} could not be closed: ${err}`)
  return out
}

export const logs = async (name: string) => {
  const steps = stepsIn(endOfLog((await existing(name)).sessionId)).slice(-20)
  return steps.map(({ at, text }) => `${new Date(at).toLocaleTimeString('sv', { timeStyle: 'short' })} ${text}`).join('\n') || 'nothing yet'
}

const writtenAt = (file: string) => statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0

/** Ends when the worker stops or writes a new report. Not on idle notices: a worker also goes idle while it waits for Astra. */
export const waitFor = async (name: string, every = 15_000) => {
  checkName(name)
  const report = reportOf(name), before = writtenAt(report)
  let worker: Awaited<ReturnType<typeof findWorker>>
  for (let misses = 0, hasNew = false; ;) {
    await sleep(every)
    try {
      worker = await findWorker(name)
      misses = 0
    } catch (error) {
      // One missed look is normal, five minutes of them is not.
      if (++misses === 20) throw new Stop(`cannot see how ${name} is doing: ${(error as Error).message}`)
      continue
    }
    if (worker?.state !== 'working' || hasNew) break
    // Most stop right after their report, so it gets one more look.
    hasNew = writtenAt(report) > before
  }
  const written = writtenAt(report), state = worker?.state === 'working' ? 'still working, but it wrote a report' : `${worker?.state ?? 'not found'} ${worker?.waitingFor ?? ''}`.trim()
  return `${name}: ${state}\n${written ? `report, written ${Math.round((Date.now() - written) / 60_000)} min ago: ${report}` : 'no report'}`
}

/** In a terminal window of its own. A VS Code tab would start a second Claude on the same chat instead of joining it. */
export const openChat = (session: string) => {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(session)) throw new Stop('usage: open <session-id>')
  const parts = [...findClaude(), 'attach', session]
  if (process.platform === 'win32') {
    const command = `start "" ${parts.map(part => `"${part}"`).join(' ')}`
    spawn(CMD, ['/d', '/s', '/c', `"${command}"`], { stdio: 'ignore', windowsVerbatimArguments: true, windowsHide: true })
  } else if (process.platform === 'darwin') {
    const command = parts.map(part => `'${part.replaceAll("'", `'\\''`)}'`).join(' ')
    const { status, stderr } = spawnSync('osascript', ['-e', `tell application "Terminal" to do script ${JSON.stringify(command)}`, '-e', 'tell application "Terminal" to activate'], { encoding: 'utf8' })
    if (status !== 0) throw new Stop(stderr.trim())
  } else {
    throw new Stop(`run this in a terminal: claude attach ${session}`)
  }
}
