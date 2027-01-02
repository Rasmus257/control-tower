import { statSync } from 'node:fs'
import { resolve } from 'node:path'

import { asked } from './asks.ts'
import { astra } from './astra.ts'
import { isPlace } from './board.ts'
import { asWanted, isSize } from './models.ts'
import { plans } from './plans.ts'
import { Stop } from './programs.ts'
import { pickModel, settings } from './settings.ts'
import { status } from './status.ts'
import { tokens } from './tokens.ts'
import { mayWatch, unwatch, watch } from './watch.ts'
import { ask, askTrust, logs, moveRow, openChat, follow, push, resume, review, start, stop } from './workers.ts'

const HELP = `Prompts come in on stdin. A size (easy, clear, normal, hard, audit, security, fable) picks the models, normal when left out.
With a colon behind it you pick the builder's model yourself: easy:luna, easy:haiku, normal:gpt-6.2-astra.
  start <project-dir> <job-name> claude|astra [size[:model]] [what]   start a background worker, and put what it does on the board
  resume <job-name> [size[:model]] [anyway]            give a worker that has stopped an answer, or more to do, and Astra also while it works
  review <job-name>                                    let Claude look for problems in what Astra built, read-only
  wait <job-name>                                      wait for its new report, let Claude review what Astra built, push that, and print it all
  watch <job-name>                                     watch its PR, and give failed checks and clashes back to its worker
  push <job-name>                                      push the commit of Astra's that Claude reviewed and open its PR, when wait did not
  row <place> <job-name or row> [note]                 put a row under needs, working, dates, done or cancelled on the board, the last two also close its worker
  astra <dir> review|build [size] [image ...]          ask Astra one thing in <dir> and print its answer, for Claude's workers
  status [folder] [--json]                             workers, chats, open PRs and the board, for that folder's project
  plans [claude|codex]                                 how much is left of the Claude and the Codex plan
  tokens [folder]                                      new tokens today in that project, and per open Claude chat
  settings [size claude|astra model]                   your folder, rules and models, and with words behind it another model for that size
  settings rights tower|codex                          Tower's rights or my own Codex setup for the next GPT build or resume
  ask <job-name>                                       ask the user for the permission that worker waits for
  open <session-id>                                    open that worker in a terminal window
  trust <project-dir>                                  open a window where Codex asks the user if they trust that project
  logs <job-name>                                      the last things that worker did
  stop <job-name>                                      close that worker, resume opens it again`

const folder = (path = process.cwd()) => {
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new Stop(`no such folder: ${path}`)
  return resolve(path)
}

const readPrompt = async () => {
  const text = process.stdin.isTTY
    ? ''
    : Buffer.concat(await Array.fromAsync(process.stdin))
        .toString()
        .replace(/^\uFEFF/, '')
        .trimEnd()
  if (!text.trim()) throw new Stop('no prompt on stdin')
  return text
}

const main = async ([command, ...args]: string[]): Promise<string | void> => {
  const usage = (enough: boolean) => {
    if (!enough) throw new Stop(`usage:${HELP.split('\n').find(line => line.startsWith(`  ${command} `))}`)
  }
  switch (command) {
    case 'start':
      usage(args.length >= 3 && args.length <= 5)
      return start(folder(args[0]), args[1]!, args[2], asWanted(args[3] ?? 'normal'), await readPrompt(), args[4]).then(
        said => (mayWatch(args[1]!), said),
      )
    case 'resume': {
      const isAnyway = args.length > 1 && args.at(-1) === 'anyway'
      const [name = '', size, ...more] = isAnyway ? args.slice(0, -1) : args
      usage(name !== '' && more.length === 0)
      const prompt = await readPrompt()
      const said = await resume(name, size === undefined ? undefined : asWanted(size), prompt, prompt, isAnyway)
      mayWatch(name)
      return said
    }
    case 'wait':
      usage(args.length === 1)
      return follow(args[0]!, undefined, console.log)
    case 'watch':
      usage(args.length === 1)
      return watch(args[0]!)
    case 'row': {
      const [place = '', row = '', note] = args
      usage(isPlace(place) && row.trim() !== '' && args.length <= 3)
      return isPlace(place) ? moveRow(place, row, note) : undefined
    }
    case 'review':
      usage(args.length === 1)
      return review(args[0]!)
    case 'push':
      usage(args.length === 1)
      return (await push(args[0]!)).words
    case 'astra': {
      usage(args.length >= 2)
      const [dir, mode, size, ...images] = args
      return astra(
        folder(dir),
        mode,
        isSize(size) ? size : 'normal',
        isSize(size) || size === undefined ? images : [size, ...images],
        await readPrompt(),
      )
    }
    case 'status':
      return status(folder(args.find(arg => arg !== '--json')), args.includes('--json'))
    case 'plans':
      return JSON.stringify(await plans(args[0]))
    case 'tokens':
      return JSON.stringify(await tokens(folder(args[0])))
    case 'settings': {
      if (args[0] === 'rights' && args.length === 2) return JSON.stringify(await settings(args[1]))
      usage(args.length === 0 || args.length === 3)
      const [size = '', builder = '', model = ''] = args
      return JSON.stringify(await (args.length === 0 ? settings() : pickModel(size, builder, model)))
    }
    case 'ask':
      usage(args.length === 1 || (args.length === 2 && args[1] === '--json'))
      return ask(args[0]!, args[1] === '--json')
    // Claude Code runs this one, inside a worker.
    case 'asked':
      return asked(await readPrompt())
    case 'open':
      return openChat(args[0] ?? '', args[1] === '--read-only')
    case 'trust':
      return askTrust(folder(args[0]))
    case 'logs':
      usage(args.length === 1)
      return logs(args[0]!)
    case 'stop':
      usage(args.length === 1)
      unwatch(args[0]!)
      return stop(args[0]!)
    default:
      throw new Stop(HELP)
  }
}

try {
  const text = await main(process.argv.slice(2))
  if (text) console.log(text)
} catch (error) {
  // A Stop is meant to be read by a person. Anything else is a mistake in Tower, and its trace helps to find it.
  // As text, because Bun puts lines of source code above an error that it prints itself.
  console.error(error instanceof Stop ? `tower: ${error.message}` : ((error as Error).stack ?? error))
  process.exitCode = 1
}
