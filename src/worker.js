import { DurableObject } from 'cloudflare:workers'
import { createGame, ensureFamily, joinGame, play, viewGame, GameError } from './game.js'

const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (x) => alphabet[x % 32]).join('')
const expiry = 6 * 3600 * 1000
const authWindow = 15000
const json = (body, status = 200) =>
  Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  })
const fail = (error, status = 400) => json({ error }, status)
const expired = 'Room unavailable. Check the code or start a new game.'
const byteCount = (s) => new TextEncoder().encode(s).length

async function readBody(request) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') return null
  const reader = request.body?.getReader()
  if (!reader) return null
  const buffer = new Uint8Array(2048)
  let n = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    if (n + value.length > buffer.length) {
      await reader.cancel()
      return null
    }
    buffer.set(value, n)
    n += value.length
  }
  try {
    return JSON.parse(new TextDecoder().decode(buffer.subarray(0, n)))
  } catch {
    return null
  }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      url.protocol = 'https:'
      return Response.redirect(url.href, 308)
    }
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request)
    const route = url.pathname.match(/^\/api\/rooms(?:\/([A-Z2-9]{6})\/(join|ws))?$/)
    if (!route) return fail('Not found.', 404)
    const [, code, action] = route
    if (request.headers.get('Origin') !== url.origin) return fail('Open the game in your browser.', 403)
    const upgrade = request.headers.get('Upgrade')?.toLowerCase() === 'websocket'
    if (action === 'ws' ? !upgrade || request.method !== 'GET' : upgrade || request.method !== 'POST')
      return fail('Invalid method.', 405)
    const ip = request.headers.get('CF-Connecting-IP') || 'local'
    const limiter = code ? env.JOIN_LIMIT : env.CREATE_LIMIT
    if (!(await limiter.limit({ key: ip })).success)
      return fail('Too many requests. Try again in a minute.', 429)
    const stub = (key) => env.ROOMS.get(env.ROOMS.idFromName(key))
    if (action === 'ws') return stub(code).fetch('https://room/socket', { headers: { Upgrade: 'websocket' } })
    const body = await readBody(request)
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('Invalid request.')
    if (action === 'join')
      return stub(code).fetch('https://room/join', {
        method: 'POST',
        body: JSON.stringify({ name: body.name }),
      })
    for (let i = 0; i < 4; i++) {
      const label = newCode()
      const response = await stub(label).fetch('https://room/create', {
        method: 'POST',
        body: JSON.stringify({ code: label }),
      })
      if (response.status !== 409) return response
    }
    return fail('Can’t open a room just now. Please try again.', 503)
  },
}
const getClient = (ws) => ws.deserializeAttachment()
function close(ws, code = 4001) {
  try {
    ws.close(code, 'Session ended')
  } catch {}
}
function send(ws, payload) {
  try {
    ws.send(JSON.stringify(payload))
  } catch {
    close(ws, 1011)
  }
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.store = ctx.storage
    ctx.blockConcurrencyWhile(async () => {
      this.data = await this.store.get('room')
      // Upgrade active rooms once without extending their original expiry.
      if (this.active() && ensureFamily(this.data.game)) await this.store.put('room', this.data)
    })
  }
  sockets() {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === 1)
  }
  active() {
    return this.data && Date.now() < this.data.until
  }
  online() {
    return new Set(
      this.sockets()
        .map((ws) => getClient(ws)?.id)
        .filter(Boolean),
    )
  }
  schedule() {
    if (!this.data) return
    let when = this.data.until
    for (const ws of this.sockets()) {
      const peer = getClient(ws)
      if (peer && !peer.id) when = Math.min(when, peer.deadline)
    }
    return this.store.setAlarm(when)
  }
  async alarm() {
    if (!this.active()) {
      this.data = null
      for (const ws of this.sockets()) close(ws)
      await this.store.deleteAll()
      return
    }
    for (const ws of this.sockets()) {
      const peer = getClient(ws)
      if (!peer?.id && peer?.deadline <= Date.now()) close(ws)
    }
    await this.schedule()
  }
  save(next) {
    next.until = Date.now() + expiry
    this.data = next
    return Promise.all([this.store.put('room', next), this.schedule()])
  }
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === '/socket' && request.headers.get('Upgrade') === 'websocket') {
      const [client, ws] = Object.values(new WebSocketPair())
      if (!this.active()) {
        ws.accept()
        close(ws)
      } else {
        const peers = this.sockets()
        if (peers.length >= 56) {
          const waiting = peers
            .filter((s) => !getClient(s)?.id)
            .sort((a, b) => getClient(a).deadline - getClient(b).deadline)
          if (!waiting.length) return fail('Room is full.', 429)
          close(waiting[0], 4010)
        }
        this.ctx.acceptWebSocket(ws)
        ws.serializeAttachment({ deadline: Date.now() + authWindow })
        await this.schedule()
      }
      return new Response(null, { status: 101, webSocket: client })
    }
    const body = await request.json()
    if (path === '/create') {
      if (this.data) return fail('Already in use.', 409)
      const token = crypto.randomUUID()
      const game = createGame(body.code)
      await this.save({ game, keys: { host: token } })
      return json({ code: body.code, token })
    }
    if (path !== '/join' || !this.active()) return fail(expired, 404)
    try {
      const next = structuredClone(this.data)
      const id = joinGame(next.game, body.name)
      const token = crypto.randomUUID()
      next.keys[id] = token
      await this.save(next)
      this.broadcast()
      return json({ token })
    } catch (e) {
      if (e instanceof GameError) return fail(e.message)
      throw e
    }
  }
  broadcast() {
    if (!this.active()) return
    const online = this.online()
    for (const ws of this.sockets()) {
      const id = getClient(ws)?.id
      if (!id) continue
      if (!Object.hasOwn(this.data.keys, id)) {
        close(ws)
        continue
      }
      send(ws, viewGame(this.data.game, id, online))
    }
  }
  async webSocketMessage(ws, raw) {
    if (!this.active() || typeof raw !== 'string' || raw.length > 4096 || byteCount(raw) > 4096)
      return close(ws)
    let msg
    try {
      msg = JSON.parse(raw)
    } catch {
      return close(ws)
    }
    if (!msg || typeof msg.type !== 'string' || Array.isArray(msg)) return close(ws)
    const peer = getClient(ws)
    const now = Date.now()
    if (!peer.id) {
      if (peer.deadline < now || msg.type !== 'auth' || typeof msg.token !== 'string') return close(ws)
      const id = Object.keys(this.data.keys).find((id) => this.data.keys[id] === msg.token)
      if (!id) return close(ws)
      const same = this.sockets().filter((s) => getClient(s)?.id === id)
      if (same.length >= 2) close(same[0], 4002)
      ws.serializeAttachment({ id, from: now, count: 0 })
      this.broadcast()
      return
    }
    if (!Object.hasOwn(this.data.keys, peer.id)) return close(ws)
    if (now - peer.from > 10000) {
      peer.from = now
      peer.count = 0
    }
    peer.count++
    ws.serializeAttachment(peer)
    if (peer.count > 40) return close(ws, 4008)
    if (peer.count > 25) return send(ws, { type: 'error', error: 'Slow down for a few seconds.' })
    try {
      const next = structuredClone(this.data)
      play(next.game, peer.id, msg, this.online())
      if (msg.type === 'remove') delete next.keys[msg.id]
      await this.save(next)
      this.broadcast()
    } catch (e) {
      if (e instanceof GameError) return send(ws, { type: 'error', error: e.message })
      throw e
    }
  }
  webSocketClose(ws) {
    close(ws, 1000)
    if (getClient(ws)?.id) this.broadcast()
  }
  webSocketError(ws) {
    close(ws, 1011)
    if (getClient(ws)?.id) this.broadcast()
  }
}
