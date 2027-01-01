import {describe, expect, it, vi} from 'vitest'
import * as Y from 'yjs'
import {Mailbox, type Live, type MailboxHost, type PendingMedia} from '../src/lib/mailbox'
import type {Filter, NostrEvent, Transport} from '../src/lib/relayPool'
import {hkdf} from '../src/lib/crypto'
import {digestOf, isStalled, peerHasAll, type Digest} from '../src/lib/syncState'

/** In-memory relay with NIP-33 semantics: newest event per author + d tag wins. */
class Relay {
  stored = new Map<string, NostrEvent>()
  subs = new Set<{filters: () => Filter[]; cb: (e: NostrEvent) => void}>()
  wire: string[] = []
  tagOf = (e: NostrEvent) => e.tags.find(t => t[0] === 'd')?.[1] ?? ''
  match = (f: Filter, e: NostrEvent) => f.kinds.includes(e.kind) && f.authors.includes(e.pubkey) && (!f['#d'] || f['#d'].includes(this.tagOf(e)))
  push(e: NostrEvent) {
    this.wire.push(JSON.stringify(e))
    for (const s of this.subs) if (s.filters().some(f => this.match(f, e))) queueMicrotask(() => s.cb(e))
  }
  put(e: NostrEvent) {
    const k = `${e.pubkey}:${this.tagOf(e)}`
    const cur = this.stored.get(k)
    if (cur && cur.created_at >= e.created_at) return
    this.stored.set(k, e)
    this.push(e)
  }
}

class Client implements Transport {
  up = true
  private st = new Set<() => void>()
  private mine = new Set<{filters: () => Filter[]; cb: (e: NostrEvent) => void}>()
  constructor(private relay: Relay) {}
  get connected() {
    return this.up ? 1 : 0
  }
  async publish(e: NostrEvent) {
    if (!this.up) return 0
    this.relay.put(e)
    return 1
  }
  send(e: NostrEvent) {
    if (this.up) this.relay.push(e)
  }
  subscribe(_: string, filters: () => Filter[], cb: (e: NostrEvent) => void) {
    const s = {filters, cb}
    this.mine.add(s)
    if (this.up) this.attach(s)
    return () => {
      this.mine.delete(s)
      this.relay.subs.delete(s)
    }
  }
  private attach(s: {filters: () => Filter[]; cb: (e: NostrEvent) => void}) {
    this.relay.subs.add(s)
    for (const e of this.relay.stored.values()) if (s.filters().some(f => this.relay.match(f, e))) queueMicrotask(() => s.cb(e))
  }
  async fetch(f: Filter) {
    return this.up ? [...this.relay.stored.values()].filter(e => this.relay.match(f, e)) : []
  }
  onStatus(f: () => void) {
    this.st.add(f)
    return () => void this.st.delete(f)
  }
  setUp(up: boolean) {
    this.up = up
    for (const s of this.mine) up ? this.attach(s) : this.relay.subs.delete(s)
    this.st.forEach(f => f())
  }
}

const secret = new Uint8Array(32).fill(7)

const phone = (me: string, peer: string, relay: Relay) => {
  const doc = new Y.Doc()
  const net = new Client(relay)
  let digest: Digest | null = null
  let digestTs = 0
  const media = new Map<string, {blob: Blob; full: boolean}>()
  const pending: PendingMedia[] = []
  const got: string[] = []
  const live: Live[] = []
  const host: MailboxHost = {
    doc, me, peer, transport: net,
    key: (i, l) => hkdf(secret, i, l),
    peerDigest: () => digest,
    onPeerDigest: (d, ts, g) => {
      if (ts >= digestTs) [digest, digestTs] = [d, ts]
      for (const id of g) {
        const i = pending.findIndex(p => p.id === id)
        if (i >= 0) pending.splice(i, 1)
      }
      if (!peerHasAll(digest, digestOf(doc))) box.schedule(50)
    },
    applyRemote: u => Y.applyUpdate(doc, u, 'remote'),
    onLive: l => live.push(l),
    onStored: () => {},
    shouldRelay: () => true,
    receivedMedia: () => got,
    pendingMedia: () => pending,
    packMedia: async id => ({bytes: new Uint8Array(await media.get(id)!.blob.arrayBuffer()), mime: 'image/webp', full: true}),
    setOffer: (id, offer) => void (pending.find(p => p.id === id)!.offer = offer),
    hasMedia: async id => media.has(id),
    saveMedia: async (id, blob, _n, full) => void media.set(id, {blob, full}),
    ackMedia: id => !got.includes(id) && !!got.push(id)
  }
  const box = new Mailbox(host)
  doc.on('update', (_u, origin) => origin !== 'remote' && box.schedule(50))
  return {doc, net, box, media, pending, live, digest: () => digest, msgs: doc.getArray<string>('m'), map: doc.getMap('k')}
}

const wait = (f: () => void, timeout = 8000) => vi.waitFor(f, {timeout, interval: 30})

describe('sync fingerprint', () => {
  it('detects a lost update that hides every later edit (the old live-sync bug)', () => {
    const a = new Y.Doc()
    const b = new Y.Doc()
    const updates: Uint8Array[] = []
    a.on('update', u => updates.push(u))
    for (const t of ['one', 'two', 'three']) a.getArray('m').push([t])
    Y.applyUpdate(b, updates[0])
    Y.applyUpdate(b, updates[2]) // 'two' was dropped on the wire
    expect(b.getArray('m').toArray()).toEqual(['one']) // 'three' arrived, yet is invisible
    expect(isStalled(b)).toBe(true)
    expect(peerHasAll(digestOf(b), digestOf(a))).toBe(false)
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a, digestOf(b).sv)) // what a repair sends
    expect(b.getArray('m').toArray()).toEqual(['one', 'two', 'three'])
    expect(peerHasAll(digestOf(b), digestOf(a))).toBe(true)
  })

  it('notices deletions, which state vectors alone miss', () => {
    const a = new Y.Doc()
    const b = new Y.Doc()
    a.getMap('k').set('x', 1)
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
    expect(peerHasAll(digestOf(b), digestOf(a))).toBe(true)
    a.getMap('k').delete('x')
    expect(peerHasAll(digestOf(b), digestOf(a))).toBe(false)
  })
})

describe('mailbox', () => {
  it('delivers to a partner who was offline when it was sent, after the sender has gone', async () => {
    const relay = new Relay()
    const a = phone('A', 'B', relay)
    a.map.set('coffee', 2)
    a.msgs.push(['hi'])
    await a.box.start()
    await wait(() => expect(relay.stored.size).toBeGreaterThan(0))
    a.box.stop()
    a.net.setUp(false)
    const b = phone('B', 'A', relay)
    await b.box.start()
    await wait(() => expect(b.msgs.toArray()).toEqual(['hi']))
    expect(b.map.get('coffee')).toBe(2)
    b.box.stop()
  })

  it('merges edits made by both while apart and confirms delivery', async () => {
    const relay = new Relay()
    const a = phone('A', 'B', relay)
    const b = phone('B', 'A', relay)
    a.net.setUp(false)
    b.net.setUp(false)
    await Promise.all([a.box.start(), b.box.start()])
    a.msgs.push(['from a'])
    b.msgs.push(['from b'])
    a.net.setUp(true)
    await new Promise(r => setTimeout(r, 700))
    b.net.setUp(true)
    await wait(() => {
      expect(a.msgs.toArray().sort()).toEqual(['from a', 'from b'])
      expect(b.msgs.toArray()).toEqual(a.msgs.toArray())
      expect(peerHasAll(a.digest(), digestOf(a.doc))).toBe(true)
      expect(peerHasAll(b.digest(), digestOf(b.doc))).toBe(true)
    })
    // and then goes quiet instead of ping-ponging acknowledgements
    await new Promise(r => setTimeout(r, 2500))
    const n = relay.wire.length
    await new Promise(r => setTimeout(r, 3000))
    expect(relay.wire.length).toBe(n)
    a.box.stop()
    b.box.stop()
  }, 20_000)

  it('splits large updates and photos, and reassembles them intact', async () => {
    const relay = new Relay()
    const a = phone('A', 'B', relay)
    const big = Array.from({length: 120}, () => crypto.randomUUID() + crypto.randomUUID().repeat(20) + toNoise(900))
    a.msgs.push(big)
    const photo = new Uint8Array(100_000).map((_, i) => (i * 31 + (i >> 7)) & 255)
    a.media.set('pic', {blob: new Blob([photo]), full: true})
    a.pending.push({id: 'pic'})
    await a.box.start()
    await wait(() => expect(a.pending[0]?.offer?.[0]).toBe(4))
    await new Promise(r => setTimeout(r, 300))
    const b = phone('B', 'A', relay)
    await b.box.start()
    await wait(() => expect(b.media.has('pic')).toBe(true))
    expect(b.msgs.toArray()).toEqual(big)
    expect(new Uint8Array(await b.media.get('pic')!.blob.arrayBuffer())).toEqual(photo)
    await wait(() => expect(a.pending).toHaveLength(0)) // confirmed, so no longer queued
    a.box.stop()
    b.box.stop()
  }, 20_000)

  it('never puts readable content or device ids on the wire', async () => {
    const relay = new Relay()
    const a = phone('device-alpha', 'device-beta', relay)
    a.msgs.push(['a very private message'])
    await a.box.start()
    await wait(() => expect(relay.wire.length).toBeGreaterThan(0))
    await a.box.live({typing: true})
    a.box.stop()
    expect(relay.wire.join()).not.toMatch(/private|device-|typing/)
  })
})

function toNoise(n: number) {
  return [...crypto.getRandomValues(new Uint8Array(n))].map(x => String.fromCharCode(33 + (x % 90))).join('')
}
