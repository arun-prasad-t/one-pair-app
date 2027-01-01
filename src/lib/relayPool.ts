import {schnorr} from '@noble/secp256k1'
import {toHex} from './util'

/**
 * Minimal Nostr client used as an encrypted dead-drop: relays keep the newest event per (author, `d` tag),
 * so a phone that was offline can collect what it missed. Relays only ever see ciphertext and random ids.
 */
export type NostrEvent = {id: string; pubkey: string; created_at: number; kind: number; tags: string[][]; content: string; sig: string}
export type Filter = {kinds: number[]; authors: string[]; '#d'?: string[]; since?: number; limit?: number}

export const KIND_STORED = 30078 // NIP-78 application data: addressable, newest replaces older
export const KIND_LIVE = 20078 // ephemeral: forwarded to whoever is listening, never stored

/** Relays verified to store this kind without an account. Both phones must share some of these. */
export const MAILBOX_RELAYS = [
  'wss://nos.lol',
  'wss://relay.primal.net',
  'wss://offchain.pub',
  'wss://nostr.mom',
  'wss://relay.nostr.net',
  'wss://nostr.bitcoiner.social'
]

const enc = new TextEncoder()

export const publicKeyOf = (secretKey: Uint8Array) => toHex(schnorr.getPublicKey(secretKey))

export const signEvent = async (secretKey: Uint8Array, kind: number, tags: string[][], content: string, created_at: number): Promise<NostrEvent> => {
  const pubkey = publicKeyOf(secretKey)
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(JSON.stringify([0, pubkey, created_at, kind, tags, content]))))
  return {id: toHex(hash), pubkey, created_at, kind, tags, content, sig: toHex(await schnorr.signAsync(hash, secretKey))}
}

export interface Transport {
  /** Resolves with how many relays confirmed they stored the event. */
  publish(ev: NostrEvent): Promise<number>
  send(ev: NostrEvent): void
  subscribe(id: string, filters: () => Filter[], onEvent: (ev: NostrEvent) => void): () => void
  fetch(filter: Filter, timeoutMs?: number): Promise<NostrEvent[]>
  onStatus(f: () => void): () => void
  readonly connected: number
}

type Sub = {filters: () => Filter[]; onEvent: (ev: NostrEvent) => void; onEose?: (url: string) => void}

const ACK_TIMEOUT = 9000
const MAX_BACKOFF = 60_000
const SILENT_AFTER = 75_000

class Relay {
  ws: WebSocket | null = null
  open = false
  lastMsgAt = 0
  private tries = 0
  private timer?: ReturnType<typeof setTimeout>
  private wanted = false

  constructor(
    readonly url: string,
    private pool: RelayPool
  ) {}

  start() {
    this.wanted = true
    if (!this.ws && !this.timer) this.connect()
  }

  stop() {
    this.wanted = false
    clearTimeout(this.timer)
    this.timer = undefined
    this.drop()
  }

  /** Reconnect right away; `force` also replaces a socket that looks open (it may be dead after a network switch). */
  kick(force: boolean) {
    if (!this.wanted || (this.open && !force)) return
    if (this.ws && !this.open && !force) return
    this.tries = 0
    clearTimeout(this.timer)
    this.timer = undefined
    this.drop()
    this.connect()
  }

  send(msg: unknown[]) {
    if (!this.open) return false
    try {
      this.ws!.send(JSON.stringify(msg))
      return true
    } catch {
      return false
    }
  }

  private drop() {
    const ws = this.ws
    const wasOpen = this.open
    this.ws = null
    this.open = false
    if (ws) {
      ws.onopen = ws.onclose = ws.onerror = ws.onmessage = null
      try {
        ws.close()
      } catch {
        /* already closed */
      }
    }
    if (wasOpen) this.pool.statusChanged()
  }

  private retry() {
    this.drop()
    if (!this.wanted || this.timer) return
    const delay = Math.min(MAX_BACKOFF, 1000 * 2 ** this.tries++) * (0.75 + Math.random() * 0.5)
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.connect()
    }, delay)
  }

  private connect() {
    if (!this.wanted || this.ws) return
    let ws: WebSocket
    try {
      ws = new WebSocket(this.url)
    } catch {
      return this.retry()
    }
    this.ws = ws
    const opening = setTimeout(() => ws === this.ws && !this.open && this.retry(), 12_000)
    ws.onopen = () => {
      clearTimeout(opening)
      this.open = true
      this.tries = 0
      this.lastMsgAt = Date.now()
      this.pool.relayOpened(this)
    }
    ws.onclose = ws.onerror = () => {
      clearTimeout(opening)
      if (ws === this.ws) this.retry()
    }
    ws.onmessage = e => {
      this.lastMsgAt = Date.now()
      let msg: unknown[]
      try {
        msg = JSON.parse(String(e.data)) as unknown[]
      } catch {
        return
      }
      if (Array.isArray(msg)) this.pool.handle(this, msg)
    }
  }
}

export class RelayPool implements Transport {
  private relays: Relay[] = []
  private subs = new Map<string, Sub>()
  private acks = new Map<string, {ok: Set<string>; done: Set<string>; check: () => void}>()
  /** Newest stored event per address, re-sent to relays that were down when it was first published. */
  private outbox = new Map<string, {ev: NostrEvent; stored: Set<string>}>()
  private status = new Set<() => void>()
  private ping?: ReturnType<typeof setInterval>
  private seq = 0

  constructor(private urls: string[] = MAILBOX_RELAYS) {}

  get connected() {
    return this.relays.filter(r => r.open).length
  }

  start() {
    if (this.relays.length) return
    this.relays = this.urls.map(u => new Relay(u, this))
    this.relays.forEach(r => r.start())
    this.ping = setInterval(() => this.heartbeat(), 30_000)
  }

  stop() {
    clearInterval(this.ping)
    const list = this.relays
    this.relays = []
    list.forEach(r => r.stop())
    this.statusChanged()
  }

  kick(force = false) {
    this.relays.forEach(r => r.kick(force))
  }

  onStatus(f: () => void) {
    this.status.add(f)
    return () => {
      this.status.delete(f)
    }
  }

  statusChanged() {
    this.status.forEach(f => f())
  }

  /** Sockets can die silently on mobile. Ask for nothing; a healthy relay still answers. */
  private heartbeat() {
    const now = Date.now()
    for (const r of this.relays) {
      if (!r.open) continue
      if (now - r.lastMsgAt > SILENT_AFTER) r.kick(true)
      else if (now - r.lastMsgAt > 25_000) {
        r.send(['REQ', 'hb', {ids: ['0'.repeat(64)], limit: 1}])
        r.send(['CLOSE', 'hb'])
      }
    }
  }

  relayOpened(r: Relay) {
    for (const [id, s] of this.subs) r.send(['REQ', id, ...s.filters()])
    for (const {ev, stored} of this.outbox.values()) if (!stored.has(r.url)) r.send(['EVENT', ev])
    this.statusChanged()
  }

  handle(r: Relay, msg: unknown[]) {
    const [type, a, b] = msg
    if (type === 'EVENT') this.subs.get(a as string)?.onEvent(b as NostrEvent)
    else if (type === 'EOSE' || type === 'CLOSED') this.subs.get(a as string)?.onEose?.(r.url)
    else if (type === 'OK') {
      const good = b === true || /^duplicate/.test(String(msg[3] ?? ''))
      if (good) for (const o of this.outbox.values()) if (o.ev.id === a) o.stored.add(r.url)
      const w = this.acks.get(a as string)
      if (w) {
        w.done.add(r.url)
        if (good) w.ok.add(r.url)
        w.check()
      }
    }
  }

  send(ev: NostrEvent) {
    this.relays.forEach(r => r.send(['EVENT', ev]))
  }

  publish(ev: NostrEvent): Promise<number> {
    const d = ev.tags.find(t => t[0] === 'd')?.[1] ?? ev.id
    const key = `${ev.pubkey}:${d}`
    this.outbox.delete(key)
    this.outbox.set(key, {ev, stored: new Set()})
    while (this.outbox.size > 80) this.outbox.delete(this.outbox.keys().next().value!)
    return new Promise(resolve => {
      const ok = new Set<string>()
      const done = new Set<string>()
      let sent = 0
      const finish = () => {
        clearTimeout(timer)
        this.acks.delete(ev.id)
        resolve(ok.size)
      }
      // Two copies are enough to move on; the rest keep arriving in the background.
      const check = () => (ok.size >= 2 || done.size >= sent) && finish()
      const timer = setTimeout(finish, ACK_TIMEOUT)
      this.acks.set(ev.id, {ok, done, check})
      for (const r of this.relays) if (r.send(['EVENT', ev])) sent++
      if (!sent) finish()
    })
  }

  subscribe(id: string, filters: () => Filter[], onEvent: (ev: NostrEvent) => void) {
    this.subs.set(id, {filters, onEvent})
    this.relays.forEach(r => r.send(['REQ', id, ...filters()]))
    return () => {
      this.subs.delete(id)
      this.relays.forEach(r => r.send(['CLOSE', id]))
    }
  }

  /** One relay usually has everything, so ask them in turn rather than downloading each blob six times. */
  async fetch(filter: Filter, timeoutMs = 12_000): Promise<NostrEvent[]> {
    const want = filter['#d']?.length ?? Infinity
    const found = new Map<string, NostrEvent>()
    for (const r of this.relays.filter(x => x.open)) {
      const id = `f${++this.seq}`
      await new Promise<void>(resolve => {
        const end = () => {
          clearTimeout(timer)
          this.subs.delete(id)
          r.send(['CLOSE', id])
          resolve()
        }
        const timer = setTimeout(end, timeoutMs)
        this.subs.set(id, {
          filters: () => [filter],
          onEvent: ev => {
            const d = ev.tags?.find(t => t[0] === 'd')?.[1]
            if (!d) return
            const cur = found.get(d)
            if (!cur || cur.created_at < ev.created_at) found.set(d, ev)
          },
          onEose: end
        })
        if (!r.send(['REQ', id, filter])) end()
      })
      if (found.size >= want) break
    }
    return [...found.values()]
  }
}
