// Codex's own service, which holds Astra's sessions so they go on without a window. Tower has one running, on this computer only and behind a key.
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir, uptime } from 'node:os'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'

import { CACHE, readCache } from './home.ts'
import { findCodex, isAlive, parse, Stop, TASKKILL, type Program } from './programs.ts'

export type Codex = {
  call: <T>(method: string, params?: object) => Promise<T>
  reloadsIdle: boolean
  unloaded: Set<string>
}
type Service = { port: number; pid: number; since: number }
type Message = {
  id?: number
  method?: string
  params?: { threadId: string; status?: { type: string } }
  result?: unknown
  error?: { code?: number; message: string }
}

const SERVICE = 'codex.json'
const LOG = `${CACHE}/codex.log`
const LOCK = `${CACHE}/codex.lock`
/** Whoever has what is in this file can use the service. The folder it is in is only for you. */
export const KEY = `${CACHE}/codex.key`
const SLOW_MS = 30_000
const CONNECT_MS = 10_000
/** On a computer busy with tests a program can take 40 seconds. */
export const ANSWER_MS = 2 * 60_000
/** How Tower introduces itself to Codex. */
const CLIENT = {
  clientInfo: { name: 'control-tower', title: 'Tower', version: '1' },
  capabilities: { experimentalApi: true },
}
const addressOf = (port?: number) => `ws://127.0.0.1:${port}`

/**
 * Without the API keys all of it comes from the plan, and a key lying around is never billed. Without passwords, because a job
 * could read them. Without what a Claude chat sets, because the service goes on when that chat is long gone.
 */
export const codexEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !/^(OPENAI_API_KEY$|CODEX_API_KEY$|(?:GH|GITHUB)_(?:ENTERPRISE_)?TOKEN$|CLAUDE)|PASS|CREDENTIAL|_PAT$/i.test(
          name,
        ),
    ),
  )

const connect = (port: number) =>
  new Promise<Codex & { close: () => void }>((done, fail) => {
    const waiting = new Map<number, { done: (result: never) => void; fail: (error: Error) => void }>()
    const unloaded = new Set<string>()
    // Node takes headers here, the type from the browser does not know them.
    const socket = new WebSocket(addressOf(port), {
      headers: { Authorization: `Bearer ${readFileSync(KEY, 'utf8')}` },
    } as unknown as string[])
    const failAll = () => {
      clearTimeout(silent)
      const error = new Stop('the connection to Codex broke')
      fail(error)
      for (const one of waiting.values()) one.fail(error)
    }
    const call = <T>(method: string, params: object = {}) =>
      new Promise<T>((answered, failed) => {
        const id = waiting.size + 1
        const timer = setTimeout(() => failed(new Stop(`Codex did not answer (${method})`)), SLOW_MS)
        const end =
          <A>(then: (answer: A) => void) =>
          (answer: A) => {
            clearTimeout(timer)
            then(answer)
          }
        waiting.set(id, { done: end(answered), fail: end(failed) })
        socket.send(JSON.stringify({ id, method, params }))
      })
    // Another program can have this port by now, and say nothing at all.
    const silent = setTimeout(() => {
      failAll()
      socket.close()
    }, CONNECT_MS)
    socket.onerror = failAll
    socket.onclose = failAll
    socket.onmessage = ({ data }) => {
      const { id, method, params, result, error } = parse<Message>(String(data)) ?? {}
      if (method === 'thread/status/changed' && params?.status?.type === 'notLoaded') unloaded.add(params.threadId)
      const one = method ? undefined : waiting.get(id ?? 0)
      if (error) one?.fail(new Stop(`Codex: ${error.message}`, { cause: error }))
      else one?.done(result as never)
    }
    socket.onopen = async () => {
      try {
        const { userAgent } = await call<{ userAgent: string }>('initialize', CLIENT)
        // Since 0.135 a config override on resume reloads an idle thread with no subscribers.
        const version = /\/(\d+)\.(\d+)\./.exec(userAgent)
        const reloadsIdle = !!version && (Number(version[1]) > 0 || Number(version[2]) >= 135)
        socket.send(JSON.stringify({ method: 'initialized' }))
        clearTimeout(silent)
        done({ call, reloadsIdle, unloaded, close: () => socket.close() })
      } catch (error) {
        fail(error)
      }
    }
  })

export const activeService = () => {
  const kept = readCache<Service>(SERVICE)
  // After a restart of the computer its number and its port can belong to another program.
  return kept && kept.since > Date.now() - uptime() * 1000 && isAlive(kept.pid) ? kept : null
}

const join = async () => {
  const service = activeService()
  const until = Date.now() + CONNECT_MS
  // On a busy computer one try can fail, and a second service would not know the sessions of the first.
  for (let tries = 0; service && tries < 5 && Date.now() < until && isAlive(service.pid); tries++) {
    try {
      return { ...service, ...(await connect(service.port)) }
    } catch {
      await sleep(300)
    }
  }
  return null
}

const isUp = async () => {
  const joined = await join()
  joined?.close()
  return joined !== null
}

const freePort = () =>
  new Promise<number>((done, fail) => {
    const server = createServer()
      .on('error', fail)
      .listen(0, '127.0.0.1', () => {
        const { port } = server.address() as { port: number }
        server.close(() => done(port))
      })
  })

const launch = async ([file, ...before]: Program) => {
  const port = await freePort()
  const log = openSync(LOG, 'w', 0o600)
  writeFileSync(KEY, randomBytes(32).toString('base64url'), { mode: 0o600 })
  try {
    const child = spawn(
      file,
      [...before, 'app-server', '--listen', addressOf(port), '--ws-auth', 'capability-token', '--ws-token-file', KEY],
      { cwd: homedir(), env: codexEnv(), detached: true, windowsHide: true, stdio: ['ignore', log, log] },
    )
    child.on('error', () => {}).unref()
    writeFileSync(
      `${CACHE}/${SERVICE}`,
      JSON.stringify({ port, pid: child.pid ?? 0, since: Date.now() } satisfies Service),
    )
    return child
  } finally {
    closeSync(log)
  }
}

/** Two Tower chats can want it at the same moment. The first one makes the lock and starts it, the other waits for that. */
const start = async (codex: Program) => {
  mkdirSync(CACHE, { recursive: true, mode: 0o700 })
  if ((statSync(LOCK, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) < Date.now() - SLOW_MS)
    rmSync(LOCK, { recursive: true, force: true })
  let isMine = true
  try {
    mkdirSync(LOCK)
  } catch {
    isMine = false
  }
  try {
    // Another one can have started it between the look before this and the lock.
    const child = isMine && !(await isUp()) ? await launch(codex) : null
    for (const until = Date.now() + SLOW_MS; Date.now() < until && child?.exitCode == null; await sleep(100)) {
      const joined = await join()
      if (joined) return joined
    }
    child?.kill()
  } finally {
    if (isMine) rmSync(LOCK, { recursive: true, force: true })
  }
  throw new Stop(`Codex did not start:\n${readFileSync(LOG, 'utf8').trim().split('\n').slice(-5).join('\n')}`)
}

export const needCodex = () => {
  const codex = findCodex()
  if (!codex) throw new Stop('Codex not found, so there is no Astra on this computer. Let Claude build it')
  return codex
}

/** Older app servers reject an unknown method while decoding the request. */
export const unknownMethod = (method: string, error: Message['error']) =>
  error?.code === -32601 ||
  (error?.code === -32600 && error.message?.startsWith('Invalid request: unknown variant `' + method + '`,'))

/** One short-lived Codex for all the questions, without starting the background service. */
export const askEach = <T>(
  [file, ...before]: Program,
  method: string,
  params: (object | undefined)[],
  { timeoutMs = ANSWER_MS, ifUnsupported }: { timeoutMs?: number; ifUnsupported?: T } = {},
) =>
  new Promise<(T | undefined)[]>(done => {
    const answers: (T | undefined)[] = []
    const child = spawn(file, [...before, 'app-server'], {
      cwd: tmpdir(),
      env: codexEnv(),
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const say = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`)
    const end = () => {
      clearTimeout(timer)
      // A launcher can leave another process holding the pipes open past the deadline.
      child.stdin.destroy()
      child.stdout.destroy()
      child.kill()
      done(answers)
    }
    const timer = setTimeout(() => {
      // npm starts Codex as a child. Stop the whole reader before the launcher can exit.
      if (child.pid && child.pid > 1) {
        if (process.platform === 'win32')
          spawnSync(TASKKILL, ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: 1500 })
        else {
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch {
            // It exited as the timer fired.
          }
        }
      }
      end()
    }, timeoutMs)
    child.on('error', () => end()).on('exit', () => end())
    child.stdin.on('error', () => end())
    createInterface({ input: child.stdout }).on('line', line => {
      const got = parse<Message & { result?: T }>(line)
      if (!got || got.method) return
      if (got.id === 1) say({ method: 'initialized' })
      else if (got.id === answers.length + 2)
        answers.push(unknownMethod(method, got.error) ? ifUnsupported : got.result)
      else return
      if (answers.length === params.length) end()
      else say({ id: answers.length + 2, method, params: params[answers.length] })
    })
    say({ id: 1, method: 'initialize', params: CLIENT })
  })

export const askOnce = async <T>(codex: Program, method: string, params?: object, ifUnsupported?: T) =>
  (await askEach<T>(codex, method, [params], { ifUnsupported }))[0]

/** The sessions that Codex has open right now. */
export const loadedIn = async (codex: Codex) => (await codex.call<{ data: string[] }>('thread/loaded/list')).data

/** Does something with Astra's sessions, and starts the service first when it is not running. */
export const withCodex = async <T>(work: (codex: Codex) => Promise<T>): Promise<T> => {
  const codex = (await join()) ?? (await start(needCodex()))
  try {
    return await work(codex)
  } finally {
    codex.close()
  }
}

/** Only looks: gives null when the service is not running. It keeps hundreds of MB, so one that holds no session any more is stopped. */
export const lookAtCodex = async <T>(work: (codex: Codex, loaded: string[]) => Promise<T>): Promise<T | null> => {
  const codex = await join()
  if (!codex) return null
  try {
    const result = await work(codex, await loadedIn(codex))
    if (Date.now() - codex.since > 5 * 60_000 && (await loadedIn(codex)).length === 0) process.kill(codex.pid)
    return result
  } finally {
    codex.close()
  }
}

/** Where a terminal finds the service. */
export const serviceAt = () => addressOf(readCache<Service>(SERVICE)?.port)
