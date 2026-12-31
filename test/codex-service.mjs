// Plays Codex's service: answers Tower over a WebSocket, and holds sessions as long as it runs.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'

/** A frame of text, both ways. Enough for what Tower sends, there is no need for a whole library. */
const frame = text => {
  const body = Buffer.from(text)
  const head =
    body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
  if (body.length > 65_535) throw Error('too long for this stand-in')
  return Buffer.concat([head, body])
}
const read = (buffer, onText, onClose) => {
  for (;;) {
    if (buffer.length < 2) return buffer
    const kind = buffer[1] & 127
    const at = kind === 126 ? 4 : kind === 127 ? 10 : 2
    if (buffer.length < at) return buffer
    const length = kind === 126 ? buffer.readUInt16BE(2) : kind === 127 ? Number(buffer.readBigUInt64BE(2)) : kind
    if (buffer.length < at + 4 + length) return buffer
    const mask = buffer.subarray(at, at + 4)
    const body = Buffer.from(buffer.subarray(at + 4, at + 4 + length)).map((byte, i) => byte ^ mask[i % 4])
    if ((buffer[0] & 15) === 1) onText(body.toString())
    if ((buffer[0] & 15) === 8) onClose()
    buffer = buffer.subarray(at + 4 + length)
  }
}

export const MODELS = [
  ...['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-luna', 'gpt-5.6-luna'].map(id => ({
    id,
    displayName: id.toUpperCase(),
    hidden: false,
  })),
  { id: 'gpt-secret', displayName: 'Secret', hidden: true },
]

/** What Codex says its settings are. On Windows it has more than one sandbox. */
export const configOf = ({ trusted = [], sandbox = 'elevated', config } = {}) => ({
  projects: Object.fromEntries(trusted.map(path => [path, { trust_level: 'trusted' }])),
  windows: { sandbox },
  ...config,
})

// Codex 0.132.0 rejects the method while decoding the request.
export const profileError = service =>
  service?.isOld
    ? {
        code: -32600,
        message:
          'Invalid request: unknown variant `permissionProfile/list`, expected one of `initialize`, `thread/start`, `thread/resume`',
      }
    : service?.profileError

/** `answers()` is what the test wants right now: { slowToStart: ms, trusted: [folders], sandbox, isOld, isLoaded, flags, turn: { status, error, items }, fails: { method: message } } */
export const serve = (address, keyFile, answers, log) => {
  const threads = new Map()
  const key = readFileSync(keyFile, 'utf8')
  const reply = (method, params, notify) => {
    const {
      isOld,
      isLoaded,
      chatOpen,
      beforeReload,
      flags = [],
      turn,
      fails = {},
      unloadOnInterrupt,
      effectiveSandbox,
      effectiveProfile,
      runtimeWorkspaceRoots,
    } = answers()
    if (fails[method]) throw Error(fails[method])
    const thread = threads.get(params.threadId) ?? { turns: [] }
    const current = thread.turns.at(-1)
    const last = current && (!turn?.id || turn.id === current.id) ? { ...current, ...turn } : current
    const loaded = one =>
      isLoaded ?? (!one.unloaded && !(one.immediate && turn?.status && turn.status !== 'inProgress'))
    const reload =
      method === 'thread/resume' &&
      params.config &&
      !chatOpen &&
      !beforeReload &&
      !isOld &&
      last?.status !== 'inProgress'
    const profile =
      effectiveProfile === undefined
        ? (!reload && loaded(thread) && thread.profile) || params.config?.default_permissions
        : effectiveProfile
    const mode = (!reload && loaded(thread) && thread.mode) || params.config?.sandbox_mode
    const rights = {
      runtimeWorkspaceRoots,
      activePermissionProfile: profile ? { id: profile } : null,
      sandbox: effectiveSandbox ?? {
        type:
          profile === ':danger-full-access' || mode === 'danger-full-access'
            ? 'dangerFullAccess'
            : profile === ':read-only' || mode === 'read-only'
              ? 'readOnly'
              : 'workspaceWrite',
      },
    }
    switch (method) {
      case 'initialize':
        return { userAgent: `control-tower/${isOld ? '0.132.0' : beforeReload ? '0.134.0' : '0.180.0'} (test)` }
      case 'config/read':
        return { config: configOf(answers()) }
      case 'permissionProfile/list': {
        const error = profileError(answers())
        if (error) throw error
        return { data: [] }
      }
      case 'thread/start': {
        const id = `01a2c200-0000-7000-8000-${String(threads.size + 1).padStart(12, '0')}`
        threads.set(id, {
          turns: [],
          profile,
          mode,
          profiles: params.config.permissions,
          immediate: params.config.thread_unload_delay_secs === 0,
        })
        return { thread: { id }, ...rights }
      }
      case 'thread/resume':
        if (reload && loaded(thread))
          notify({
            method: 'thread/status/changed',
            params: { threadId: params.threadId, status: { type: 'notLoaded' } },
          })
        if (reload || !loaded(thread)) thread.profiles = params.config.permissions
        thread.profile = profile
        thread.mode = mode
        return { ...rights, model: thread.model, reasoningEffort: thread.effort }
      case 'thread/settings/update':
        if (params.permissions && !params.permissions.startsWith(':') && !thread.profiles?.[params.permissions])
          throw Object.assign(new Error('undefined profile'), { code: -32600 })
        thread.profile = params.sandboxPolicy?.type === 'dangerFullAccess' ? ':danger-full-access' : params.permissions
        return {}
      case 'turn/interrupt':
        if (unloadOnInterrupt) thread.unloaded = true
        return {}
      case 'thread/backgroundTerminals/clean':
        if (!loaded(thread)) throw Error('thread not found')
        return {}
      case 'model/list':
        return { data: MODELS }
      case 'turn/start':
        thread.turns.push({ id: `turn-${thread.turns.length + 1}`, status: 'inProgress', items: [] })
        Object.assign(thread, { model: params.model ?? thread.model, effort: params.effort ?? thread.effort })
        return {}
      case 'thread/loaded/list':
        return { data: [...threads.keys()].filter(id => loaded(threads.get(id))) }
      case 'thread/read':
        return {
          thread: {
            status:
              last?.status === 'inProgress'
                ? { type: 'active', activeFlags: flags }
                : { type: loaded(thread) ? 'idle' : 'notLoaded' },
          },
        }
      case 'thread/turns/list':
        return { data: last ? [last] : [] }
      default:
        return {}
    }
  }
  const { hostname, port } = new URL(address)
  const server = createServer((_, response) => response.writeHead(404).end()).on('upgrade', (request, socket) => {
    if (request.headers.authorization !== `Bearer ${key}`) return socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
    const accept = createHash('sha1')
      .update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64')
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
    let rest = Buffer.alloc(0)
    socket
      .on('error', () => {})
      .on('data', data => {
        rest = read(
          Buffer.concat([rest, data]),
          text => {
            const { id, method, params } = JSON.parse(text)
            if (id === undefined) return
            log(method, params)
            if (answers().hang === method) return socket.pause()
            try {
              const send = message => socket.write(frame(JSON.stringify(message)))
              send({ id, result: reply(method, params, send) })
            } catch (error) {
              socket.write(frame(JSON.stringify({ id, error: { code: error.code, message: error.message } })))
            }
          },
          () => socket.end(Buffer.from([0x88, 0])),
        )
      })
  })
  setTimeout(() => server.listen(Number(port), hostname), answers().slowToStart ?? 0)
  // A test that is cut off must not leave it running.
  setInterval(() => {
    if (!existsSync(keyFile)) process.exit()
  }, 500)
}
