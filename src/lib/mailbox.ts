import * as Y from 'yjs'
import {open, seal} from './crypto'
import {KIND_LIVE, KIND_STORED, publicKeyOf, signEvent, type NostrEvent, type Transport} from './relayPool'
import {digestKey, digestOf, peerHasAll, type Digest} from './syncState'
import type {Presence} from './types'
import {fromB64, toB64, toHex} from './util'

/**
 * Encrypted store-and-forward for one pair.
 *
 * Each phone keeps one "state" document on public relays: a fingerprint of everything it has, plus every edit the
 * partner hasn't confirmed yet. It is always computed from the partner's last confirmed state, so a lost, repeated or
 * reordered event never leaves a gap, and newer versions replace older ones instead of piling up.
 */
const CHUNK = 30_000 // bytes before encryption; ~54 KB on the wire, under common 64 KB relay limits
const MAX_STATE_CHUNKS = 24
const DAY_S = 86_400
const STATE_TTL = 30 * DAY_S
const MEDIA_TTL = 14 * DAY_S

/** [media id, number of chunks, 1 = original file / 0 = reduced preview] */
type MediaOffer = [id: string, chunks: number, full: 0 | 1]

type Header = {
  dev: string
  ts: number
  sv: string
  ds: string
  got: string[]
  media: MediaOffer[]
  has: boolean // carries edits
  batch: number
  i: number
  n: number
}

export type Live = {typing?: boolean; presence?: Presence}

export type PendingMedia = {id: string; offer?: [number, 0 | 1]; seen?: boolean}

export interface MailboxHost {
  readonly doc: Y.Doc
  readonly me: string
  readonly peer: string
  readonly transport: Transport
  key(info: string, len?: number): Promise<Uint8Array>
  peerDigest(): Digest | null
  /** The partner told us what it has. `ts` is its clock, so stale copies can be ignored. */
  onPeerDigest(d: Digest, ts: number, got: string[]): void
  applyRemote(update: Uint8Array): void
  onLive(l: Live): void
  onStored(): void
  /** False while a healthy direct link is already delivering, to avoid sending everything twice. */
  shouldRelay(): boolean
  receivedMedia(): string[]
  pendingMedia(): PendingMedia[]
  /** The bytes to relay: the original when small, a reduced preview for photos, or null to wait for a direct link. */
  packMedia(id: string): Promise<{bytes: Uint8Array; mime: string; name?: string; full: boolean} | null>
  setOffer(id: string, offer: [number, 0 | 1]): void
  hasMedia(id: string, full: boolean): Promise<boolean>
  /** Confirm we hold this file, so the partner can stop offering it. Returns false if already confirmed. */
  ackMedia(id: string): boolean
  saveMedia(id: string, blob: Blob, name: string | undefined, full: boolean): Promise<void>
}

const pipe = async (bytes: Uint8Array, t: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(t as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)).arrayBuffer())

const pack = (header: object, body: Uint8Array) => {
  const h = new TextEncoder().encode(JSON.stringify(header))
  const out = new Uint8Array(4 + h.length + body.length)
  new DataView(out.buffer).setUint32(0, h.length)
  out.set(h, 4)
  out.set(body, 4 + h.length)
  return out
}

const unpack = <T>(buf: Uint8Array): {header: T; body: Uint8Array} => {
  const len = new DataView(buf.buffer, buf.byteOffset).getUint32(0)
  return {header: JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + len))) as T, body: buf.subarray(4 + len)}
}

const split = (b: Uint8Array) => {
  const out: Uint8Array[] = []
  for (let i = 0; i < b.length || i === 0; i += CHUNK) out.push(b.subarray(i, i + CHUNK))
  return out
}

type Keys = {box: Uint8Array; sign: Uint8Array; peerPub: string}

export class Mailbox {
  private keys: Keys | null = null
  private stops: (() => void)[] = []
  private timer?: ReturnType<typeof setTimeout>
  private dueAt = 0
  private running = false
  private again = false
  private fails = 0
  private lastKey = ''
  private announce = true // tell the partner where we are: at start, and after receiving something
  private lastCreated = 0
  private seen = new Set<string>()
  private parts = new Map<number, Map<number, Uint8Array>>()
  private newestBatch = 0
  private fetching = new Set<string>()
  private offers: MediaOffer[] = []
  private incoming: Promise<unknown> = Promise.resolve()
  private stopped = false

  constructor(private host: MailboxHost) {}

  async start() {
    const h = this.host
    const sign = await h.key(`mailbox-sign:${h.me}`)
    const keys: Keys = {box: await h.key('mailbox-box'), sign, peerPub: publicKeyOf(await h.key(`mailbox-sign:${h.peer}`))}
    const tags = await Promise.all(Array.from({length: MAX_STATE_CHUNKS}, (_, i) => this.tag(h.peer, `state:${i}`)))
    if (this.stopped) return
    this.keys = keys
    this.stops.push(
      h.transport.subscribe(
        `m${tags[0].slice(0, 12)}`,
        () => [
          {kinds: [KIND_STORED], authors: [keys.peerPub], '#d': tags},
          {kinds: [KIND_LIVE], authors: [keys.peerPub], since: Math.floor(Date.now() / 1000) - 20}
        ],
        ev => {
          // Strictly one at a time, so chunks and updates never interleave.
          this.incoming = this.incoming.then(() => this.receive(ev)).catch(() => {})
        }
      ),
      h.transport.onStatus(() => {
        if (!h.transport.connected) return
        this.schedule(400)
        void this.collectMedia()
      })
    )
    this.schedule(600)
  }

  stop() {
    this.stopped = true
    clearTimeout(this.timer)
    this.stops.forEach(f => f())
    this.stops = []
    this.keys = null
  }

  /** Publish soon. Calls coalesce; an earlier deadline wins. */
  schedule(delay = 900) {
    if (this.stopped) return
    const at = Date.now() + delay
    if (this.timer && this.dueAt <= at) return
    clearTimeout(this.timer)
    this.dueAt = at
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.flush()
    }, delay)
  }

  private async tag(dev: string, name: string) {
    return toHex(await this.host.key(`mailbox-tag:${dev}:${name}`, 16))
  }

  private createdAt() {
    this.lastCreated = Math.max(Math.floor(Date.now() / 1000), this.lastCreated + 1)
    return this.lastCreated
  }

  private async store(name: string, payload: Uint8Array, ttl: number) {
    const k = this.keys!
    const at = this.createdAt()
    const tags = [
      ['d', await this.tag(this.host.me, name)],
      ['expiration', String(at + ttl)]
    ]
    return this.host.transport.publish(await signEvent(k.sign, KIND_STORED, tags, await seal(k.box, payload), at))
  }

  /** Typing and presence while there is no direct link. Never stored. */
  async live(l: Live) {
    const k = this.keys
    if (!k || !this.host.transport.connected) return
    const body = pack({dev: this.host.me, ts: Date.now(), ...l}, new Uint8Array())
    this.host.transport.send(await signEvent(k.sign, KIND_LIVE, [], await seal(k.box, body), Math.floor(Date.now() / 1000)))
  }

  private async flush() {
    if (!this.keys) return
    if (this.running) {
      this.again = true
      return
    }
    this.running = true
    this.again = false
    try {
      const ok = (await this.publishState()) && (await this.uploadMedia()) && (await this.publishState())
      this.fails = ok ? 0 : this.fails + 1
      if (!ok) this.schedule(Math.min(60_000, 3000 * 2 ** Math.min(this.fails, 5)))
    } catch {
      this.fails++
      this.schedule(Math.min(60_000, 3000 * 2 ** Math.min(this.fails, 5)))
    } finally {
      this.running = false
      if (this.again) this.schedule(300)
    }
  }

  /** Returns false when it must be retried. */
  private async publishState(): Promise<boolean> {
    const h = this.host
    const mine = digestOf(h.doc)
    const need = !peerHasAll(h.peerDigest(), mine)
    const media = h.pendingMedia().flatMap(p => (p.offer && !p.seen ? [[p.id, p.offer[0], p.offer[1]] as MediaOffer] : []))
    if (!need && !media.length && !this.announce) return true
    if (!h.shouldRelay()) {
      this.schedule(4000) // the direct link should confirm shortly; check again in case it doesn't
      return true
    }
    const got = h.receivedMedia()
    const key = [digestKey(mine), media.join(';'), got.join()].join('#')
    const bigKey = `${key}!${digestKey(h.peerDigest())}`
    if (key === this.lastKey || bigKey === this.lastKey) {
      this.announce = false
      return true
    }
    if (!h.transport.connected) return false

    let chunks: Uint8Array[] = [new Uint8Array()]
    let has = false
    if (need) {
      const packed = split(await pipe(Y.encodeStateAsUpdate(h.doc, h.peerDigest()?.sv), new CompressionStream('gzip')))
      // Too much to relay (a first sync with a long history). Still announce our state; a direct link moves the rest.
      if (packed.length <= MAX_STATE_CHUNKS) {
        chunks = packed
        has = true
      }
    }
    const batch = Date.now()
    for (let i = 0; i < chunks.length; i++) {
      const header: Header = {dev: h.me, ts: batch, sv: toB64(mine.sv), ds: mine.ds, got, media, has, batch, i, n: chunks.length}
      if (!(await this.store(`state:${i}`, pack(header, chunks[i]), STATE_TTL))) return false
    }
    // If the edits were too big to include, try again as soon as the partner's state changes.
    this.lastKey = need && !has ? bigKey : key
    this.announce = false
    if (has) h.onStored()
    return true
  }

  private async uploadMedia(): Promise<boolean> {
    const h = this.host
    if (!h.shouldRelay()) return true
    for (const p of h.pendingMedia()) {
      if (p.offer || p.seen) continue
      const m = await h.packMedia(p.id)
      if (!m) continue
      const chunks = split(m.bytes)
      for (let i = 0; i < chunks.length; i++) {
        const header = {dev: h.me, mime: m.mime, name: m.name, i, n: chunks.length}
        if (!(await this.store(`media:${p.id}:${i}`, pack(header, chunks[i]), MEDIA_TTL))) return false
      }
      h.setOffer(p.id, [chunks.length, m.full ? 1 : 0])
    }
    return true
  }

  private async receive(ev: NostrEvent) {
    const k = this.keys
    if (!k || ev.pubkey !== k.peerPub || this.seen.has(ev.id)) return
    this.seen.add(ev.id)
    if (this.seen.size > 600) this.seen = new Set([...this.seen].slice(-300))
    // AES-GCM authenticates the sender: only the two paired phones hold this key.
    const plain = await open(k.box, ev.content)
    if (ev.kind === KIND_LIVE) {
      const {header} = unpack<Live & {dev: string; ts: number}>(plain)
      if (header.dev === this.host.peer && Math.abs(Date.now() - header.ts) < 120_000) this.host.onLive(header)
      return
    }
    const {header, body} = unpack<Header>(plain)
    if (header.dev !== this.host.peer || header.batch < this.newestBatch) return
    if (header.batch > this.newestBatch) {
      this.newestBatch = header.batch
      this.parts.clear()
      this.parts.set(header.batch, new Map())
      this.host.onPeerDigest({sv: fromB64(header.sv), ds: header.ds}, header.ts, header.got)
      this.offers = header.media.slice(0, 60)
      void this.collectMedia()
    }
    const got = this.parts.get(header.batch)
    if (!got || got.has(header.i)) return
    got.set(header.i, body.slice())
    if (got.size < header.n || !header.has) return
    const all = new Uint8Array(await new Blob(Array.from({length: header.n}, (_, i) => got.get(i)! as BlobPart)).arrayBuffer())
    this.host.applyRemote(await pipe(all, new DecompressionStream('gzip')))
    this.announce = true
    this.schedule(1200)
  }

  private async collectMedia() {
    for (const [id, n, full] of this.offers) {
      if (this.stopped || this.fetching.has(id) || n < 1 || n > 64) continue
      if (await this.host.hasMedia(id, !!full)) {
        if (this.host.ackMedia(id)) {
          this.announce = true
          this.schedule(1200)
        }
        continue
      }
      if (this.fetching.has(id)) continue
      this.fetching.add(id)
      try {
        await this.fetchMedia(id, n, !!full)
      } catch {
        /* still offered; retried on reconnect or with the partner's next state */
      } finally {
        this.fetching.delete(id)
      }
    }
  }

  private async fetchMedia(id: string, n: number, full: boolean) {
    const k = this.keys
    if (!k) return
    const tags = await Promise.all(Array.from({length: n}, (_, i) => this.tag(this.host.peer, `media:${id}:${i}`)))
    const parts = new Map<number, Uint8Array>()
    let meta: {mime: string; name?: string} | null = null
    for (let attempt = 0; attempt < 4 && parts.size < n && !this.stopped; attempt++) {
      if (attempt) await new Promise(r => setTimeout(r, 2000 * 2 ** attempt))
      for (const ev of await this.host.transport.fetch({kinds: [KIND_STORED], authors: [k.peerPub], '#d': tags})) {
        try {
          const {header, body} = unpack<{dev: string; mime: string; name?: string; i: number; n: number}>(await open(k.box, ev.content))
          if (header.dev !== this.host.peer || header.n !== n) continue
          meta = header
          parts.set(header.i, body.slice())
        } catch {
          /* damaged copy; another relay may have a good one */
        }
      }
    }
    if (!meta || parts.size < n) return
    this.host.ackMedia(id)
    await this.host.saveMedia(id, new Blob(Array.from({length: n}, (_, i) => parts.get(i)! as BlobPart), {type: meta.mime}), meta.name, full)
    this.announce = true
    this.schedule(1200)
  }
}
