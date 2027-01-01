import * as Y from 'yjs'
import {IndexeddbPersistence} from 'y-indexeddb'
import {getRelaySockets, joinRoom, resumeRelayReconnection, type Room, type MessageAction} from 'trystero'
import {hkdf, hkdfHex, hmacHex, timingSafeEqual} from './crypto'
import {identity, type PairRecord, type Profile} from './identity'
import {iceServers, settings} from './settings'
import {getMedia, hasMedia, idbGet, idbPut, putMedia} from './idb'
import {fromB64, toB64, todayKey, toHex, uid} from './util'
import {dayMediaIds} from './days'
import {CallController} from './call'
import {Mailbox, type Live, type PendingMedia} from './mailbox'
import {photoPreview} from './media'
import {RelayPool} from './relayPool'
import {digestKey, digestOf, isStalled, peerHasAll, svCovers, type Digest} from './syncState'
import type {
  CaffeineEntry,
  CustomSticker,
  DailyAnswer,
  DailyEntry,
  DailyPhoto,
  ListItem,
  Loc,
  Mood,
  Msg,
  Note,
  Presence,
  SpaceMeta,
  SpecialDay,
  Stroke
} from './types'

export const APP_ID = 'onepair-p2p-v1'

export type ConnState = 'offline' | 'searching' | 'online'
export type HealthReason = 'tick' | 'network' | 'resume' | 'ntfy' | 'screen'

/** Delivery state of one of my messages. */
export type Delivery = 'pending' | 'sent' | 'delivered' | 'seen'

/** Bumped when phones gain a sync ability the other side must understand before we use it. */
export const PROTOCOL = 2

/** One set of relay sockets shared by every pair. */
export const relayPool = new RelayPool()

const RELAY_PHOTO_MAX = 150_000
const RELAY_FILE_MAX = 400_000
const OFFER_LIFETIME = 12 * 86_400_000

type Outgoing = PendingMedia & {at?: number}

/** What we know about the partner's copy. Survives restarts so nothing is assumed delivered by mistake. */
type SyncRecord = {
  sv?: string
  ds?: string
  ts: number
  sentTs: number
  deliveredTs: number
  outbox: Outgoing[]
  got: string[]
}

type WireDigest = {sv: string; ds: string; ts: number; got: string[]}

type Listener = () => void
type IncomingListener = (m: Msg) => void

export class Space {
  pair: PairRecord
  readonly doc = new Y.Doc()
  readonly persistence: IndexeddbPersistence
  readonly ready: Promise<void>
  readonly call: CallController

  // shared collections
  readonly meta = this.doc.getMap<unknown>('meta')
  readonly profiles = this.doc.getMap<Profile & {ts: number; v?: number}>('profiles')
  readonly messages = this.doc.getArray<Msg>('messages')
  readonly reactions = this.doc.getMap<Record<string, string>>('reactions')
  readonly deleted = this.doc.getMap<boolean>('deleted')
  readonly reads = this.doc.getMap<number>('reads')
  readonly lastSeen = this.doc.getMap<number>('lastSeen')
  readonly days = this.doc.getMap<SpecialDay>('days')
  readonly lists = this.doc.getMap<ListItem>('lists')
  readonly notes = this.doc.getMap<Note>('notes')
  readonly moods = this.doc.getMap<Mood>('moods')
  readonly moodLog = this.doc.getArray<Mood & {by: string}>('moodLog')
  readonly daily = this.doc.getMap<DailyEntry>('daily')
  readonly answers = this.doc.getMap<DailyAnswer>('answers')
  readonly photos = this.doc.getMap<DailyPhoto>('photos')
  readonly stickers = this.doc.getMap<CustomSticker>('stickers')
  readonly games = this.doc.getMap<unknown>('games')
  readonly doodle = this.doc.getArray<Stroke>('doodle')
  readonly locations = this.doc.getMap<Loc>('locations')
  readonly caffeine = this.doc.getMap<CaffeineEntry>('caffeine')

  // live (non-persisted) state
  conn: ConnState = 'offline'
  peerId: string | null = null
  peerTyping = false
  peerPresence: Presence = {}
  transfers = new Map<string, number>() // mediaId -> progress 0..1
  lastPeerTrafficAt = 0
  lastReconnectAt = 0
  /** Last time the partner was heard live through the relay (used when no direct link is possible). */
  relayPeerAt = 0
  version = 0

  private room: Room | null = null
  private secret: Uint8Array
  private listeners = new Set<Listener>()
  private incoming = new Set<IncomingListener>()
  private act!: {
    sv: MessageAction<Uint8Array>
    up: MessageAction<Uint8Array>
    media: MessageAction<Uint8Array>
    need: MessageAction<string[]>
    typing: MessageAction<boolean>
    presence: MessageAction<Presence>
    call: MessageAction<Record<string, string | boolean | number>>
    hb: MessageAction<{t: 'p' | 'a'; ts: number}>
    dg: MessageAction<WireDigest>
  }
  private typingTimer?: ReturnType<typeof setTimeout>
  private needTimer?: ReturnType<typeof setTimeout>
  private retryTimer?: ReturnType<typeof setInterval>
  private hbProbeTimer?: ReturnType<typeof setTimeout>
  private healthInterval?: ReturnType<typeof setInterval>
  private reconnectInFlight: Promise<void> | null = null
  /** Backoff per missing file, so ones the partner no longer has can't crowd out the rest. */
  private wants = new Map<string, {tries: number; at: number}>()
  private sync: SyncRecord = {ts: 0, sentTs: 0, deliveredTs: 0, outbox: [], got: []}
  private peerState: Digest | null = null
  private unconfirmedSince = 0
  private digestTimer?: ReturnType<typeof setTimeout>
  private repairTimer?: ReturnType<typeof setTimeout>
  private saveTimer?: ReturnType<typeof setTimeout>
  private repairs = {key: '', n: 0, at: 0}
  private mailbox: Mailbox | null = null
  private lastLiveAt = 0
  private liveTimer?: ReturnType<typeof setTimeout>
  private unrelayable = new Set<string>()
  private transferAt = new Map<string, number>()
  private sendQueue: string[] = []
  private activeSendId: string | null = null
  private sendPumping = false
  private myPresence: Presence = {}

  constructor(pair: PairRecord) {
    this.pair = pair
    this.secret = fromB64(pair.secret)
    this.persistence = new IndexeddbPersistence(`onepair-${pair.id}`, this.doc)
    this.ready = this.persistence.whenSynced.then(() => this.loadSync())
    this.call = new CallController(this)

    this.doc.on('update', (update: Uint8Array, origin: unknown, _doc: Y.Doc, tr: Y.Transaction) => {
      if (origin === this.persistence) return this.bump()
      if (origin === 'remote') {
        this.scheduleNeedCheck()
        this.scheduleDigest() // confirms receipt, or exposes a gap so the partner fills it
      } else this.onLocalUpdate(update, tr)
      this.bump()
    })

    // Both people answering offline write the same daily entry and one version wins. Put ours back if it lost.
    this.daily.observe(ev => {
      if (ev.transaction.local) return
      const days = [...ev.changes.keys.keys()]
      setTimeout(() => days.forEach(day => this.restoreDailyAnswer(day)))
    })

    this.messages.observe(ev => {
      if (ev.transaction.origin !== 'remote') return
      ev.changes.added.forEach(item => item.content.getContent().forEach(m => this.incoming.forEach(f => f(m as Msg))))
    })
  }

  get me() {
    return identity.get().deviceId
  }

  get peer() {
    return this.pair.peerDevice
  }

  get peerProtocol() {
    return this.profiles.get(this.peer)?.v ?? 1
  }

  /** Partner is around right now, directly or through the relay. */
  get reachable() {
    return this.online || Date.now() - this.relayPeerAt < 75_000
  }

  // ---------- what the partner has ----------

  private get syncKey() {
    return `sync:${this.pair.id}:${this.peer}`
  }

  private lastOwnTs() {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages.get(i)
      if (m.from === this.me) return m.ts
    }
    return 0
  }

  private async loadSync() {
    const rec = await idbGet<SyncRecord>('kv', this.syncKey).catch(() => undefined)
    this.sync = rec ?? {ts: 0, sentTs: this.lastOwnTs(), deliveredTs: 0, outbox: [], got: []}
    this.peerState = this.sync.sv && this.sync.ds ? {sv: fromB64(this.sync.sv), ds: this.sync.ds} : null
    for (const o of this.sync.outbox) if (o.at && Date.now() - o.at > OFFER_LIFETIME) delete o.offer
    if (!peerHasAll(this.peerState, digestOf(this.doc))) this.unconfirmedSince = Date.now()
  }

  private saveSync() {
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => idbPut('kv', this.syncKey, this.sync).catch(() => {}), 250)
  }

  private onLocalUpdate(update: Uint8Array, tr: Y.Transaction) {
    const touched = [...tr.changed.keys()] as unknown[]
    const housekeeping = touched.length > 0 && touched.every(t => t === this.lastSeen)
    if (!housekeeping) this.unconfirmedSince ||= Date.now()
    if (this.peerId) {
      const ts = this.lastOwnTs()
      this.act?.up
        .send(update, {target: this.peerId})
        .then(() => this.markSent(ts))
        .catch(() => {
          this.probeOrReconnect()
          this.scheduleDigest()
        })
    }
    if (housekeeping) return
    this.mailbox?.schedule(touched.length > 0 && touched.every(t => t === this.reads) ? 5000 : 900)
  }

  private markSent(ts = this.lastOwnTs()) {
    if (ts <= this.sync.sentTs) return
    this.sync.sentTs = ts
    this.saveSync()
    this.bump()
  }

  private onPeerDigest(d: Digest, ts: number, got: string[]) {
    const before = this.sync.outbox.length
    this.sync.outbox = this.sync.outbox.filter(o => !got.includes(o.id))
    if (ts < this.sync.ts) {
      if (before !== this.sync.outbox.length) this.saveSync()
      return
    }
    this.peerState = d
    this.sync.sv = toB64(d.sv)
    this.sync.ds = d.ds
    this.sync.ts = ts
    const mine = digestOf(this.doc)
    if (peerHasAll(d, mine)) {
      this.unconfirmedSince = 0
      this.sync.deliveredTs = this.lastOwnTs()
      this.sync.sentTs = Math.max(this.sync.sentTs, this.sync.deliveredTs)
    } else if (this.online) this.scheduleRepair()
    else this.mailbox?.schedule(600)
    if (this.online && !svCovers(mine.sv, d.sv)) this.scheduleDigest(900)
    this.saveSync()
    this.bump()
  }

  private sendDigest() {
    if (!this.peerId) return
    if (this.peerProtocol < 2) {
      // Older app: asking with our state vector makes it send whatever we're missing.
      this.act.sv.send(Y.encodeStateVector(this.doc), {target: this.peerId}).catch(() => {})
      return
    }
    const d = digestOf(this.doc)
    this.act.dg.send({sv: toB64(d.sv), ds: d.ds, ts: Date.now(), got: this.sync.got}, {target: this.peerId}).catch(() => {})
  }

  private scheduleDigest(delay = 250) {
    if (this.digestTimer || !this.peerId) return
    // An older app can't tell an acknowledgement from a request, so only ask it when something is really missing.
    if (this.peerProtocol < 2 && !isStalled(this.doc)) return
    this.digestTimer = setTimeout(() => {
      this.digestTimer = undefined
      this.sendDigest()
    }, delay)
  }

  /** Resend exactly what the partner is missing. Waits a moment, since it is often still in flight. */
  private scheduleRepair() {
    if (this.repairTimer) return
    this.repairTimer = setTimeout(() => {
      this.repairTimer = undefined
      const mine = digestOf(this.doc)
      if (!this.peerId || !this.peerState || peerHasAll(this.peerState, mine)) return
      const key = `${digestKey(mine)}>${digestKey(this.peerState)}`
      if (key !== this.repairs.key) this.repairs = {key, n: 0, at: 0}
      if (this.repairs.n >= 3 && Date.now() - this.repairs.at < 20_000) return
      this.repairs.n++
      this.repairs.at = Date.now()
      const ts = this.lastOwnTs()
      this.act.up
        .send(Y.encodeStateAsUpdate(this.doc, this.peerState.sv), {target: this.peerId})
        .then(() => this.markSent(ts))
        .catch(() => this.probeOrReconnect())
    }, 700)
  }

  delivery(m: Msg): Delivery {
    // A late message can be older than the partner's read mark, so it must have arrived before it counts as seen.
    const arrived = this.peerProtocol < 2 || this.sync.deliveredTs >= m.ts
    if (arrived && (this.reads.get(this.peer) ?? 0) >= m.ts) return 'seen'
    if (this.sync.deliveredTs >= m.ts) return 'delivered'
    return this.sync.sentTs >= m.ts ? 'sent' : 'pending'
  }

  /** 'synced': partner has everything. 'sent': waiting for them on the relay. 'pending': still only on this phone. */
  syncStatus(): 'synced' | 'sent' | 'pending' {
    if (!this.unconfirmedSince && !this.sync.outbox.length) return 'synced'
    return this.sync.sentTs >= this.lastOwnTs() && this.relayedAt >= this.unconfirmedSince ? 'sent' : 'pending'
  }

  // ---------- encrypted relay mailbox ----------

  private relayedAt = 0

  /** Start or stop the mailbox to match the setting. */
  syncMailbox() {
    if (!settings.get().mailbox) {
      this.mailbox?.stop()
      this.mailbox = null
      return
    }
    if (this.mailbox) return
    relayPool.start()
    const space = this
    const box = new Mailbox({
      doc: this.doc,
      transport: relayPool,
      get me() {
        return space.me
      },
      get peer() {
        return space.peer
      },
      key: (info, len) => hkdf(this.secret, info, len),
      peerDigest: () => this.peerState,
      onPeerDigest: (d, ts, got) => this.onPeerDigest(d, ts, got),
      applyRemote: u => Y.applyUpdate(this.doc, u, 'remote'),
      onLive: l => this.onRelayLive(l),
      onStored: () => {
        this.relayedAt = Date.now()
        this.markSent()
        this.bump()
      },
      shouldRelay: () => this.shouldRelay(),
      receivedMedia: () => this.sync.got,
      pendingMedia: () => {
        if (!this.sync.outbox.length) return []
        const used = this.collectMediaIds()
        return this.sync.outbox.filter(o => used.has(o.id))
      },
      packMedia: id => this.packMedia(id),
      setOffer: (id, offer) => {
        const o = this.sync.outbox.find(x => x.id === id)
        if (!o) return
        o.offer = offer
        o.at = Date.now()
        this.saveSync()
      },
      hasMedia: async (id, full) => (full ? hasMedia(id) : !!(await getMedia(id))),
      ackMedia: id => this.ackMedia(id),
      saveMedia: async (id, blob, name, full) => {
        if (await hasMedia(id)) return
        await putMedia(id, blob, name, !full)
        this.bump()
      }
    })
    this.mailbox = box
    void box.start()
  }

  private shouldRelay() {
    const direct = this.online && !this.isPeerStale()
    if (!direct) return true
    return this.peerProtocol >= 2 && this.unconfirmedSince > 0 && Date.now() - this.unconfirmedSince > 7000
  }

  private ackMedia(id: string) {
    if (this.sync.got.includes(id)) return false
    this.sync.got = [...this.sync.got, id].slice(-40)
    this.saveSync()
    return true
  }

  private async packMedia(id: string) {
    if (this.unrelayable.has(id)) return null
    const rec = await getMedia(id)
    const mime = rec?.mime || rec?.blob.type || 'application/octet-stream'
    const still = /^image\/(?!gif)/.test(mime)
    let blob = rec && !rec.preview ? rec.blob : null
    let full = true
    if (blob && blob.size > (still ? RELAY_PHOTO_MAX : RELAY_FILE_MAX)) {
      blob = still ? await photoPreview(blob, RELAY_PHOTO_MAX).catch(() => null) : null
      full = false
    }
    if (!blob) {
      this.unrelayable.add(id)
      return null
    }
    return {bytes: new Uint8Array(await blob.arrayBuffer()), mime: blob.type || mime, name: rec?.name, full}
  }

  private onRelayLive(l: Live) {
    const wasAway = Date.now() - this.relayPeerAt > 75_000
    this.relayPeerAt = Date.now()
    if (l.presence) this.peerPresence = l.presence
    if (l.typing !== undefined) this.showTyping(l.typing)
    clearTimeout(this.liveTimer)
    this.liveTimer = setTimeout(this.bump, 76_000)
    if (wasAway) this.announceLive(true)
    this.bump()
  }

  /** Lets the partner see us as around when no direct link exists. */
  private announceLive(now = false) {
    if (this.online || !this.mailbox || !this.myPresence.visible) return
    if (Date.now() - this.lastLiveAt < (now ? 4000 : 40_000)) return
    this.lastLiveAt = Date.now()
    void this.mailbox.live({presence: this.myPresence})
  }

  private showTyping(t: boolean) {
    this.peerTyping = t
    clearTimeout(this.typingTimer)
    if (t) this.typingTimer = setTimeout(() => ((this.peerTyping = false), this.bump()), 6000)
  }

  private touchPeer() {
    this.lastPeerTrafficAt = Date.now()
  }

  isPeerStale() {
    return !this.online || (this.lastPeerTrafficAt > 0 && Date.now() - this.lastPeerTrafficAt > 40_000)
  }

  // ---------- subscriptions ----------

  bump = () => {
    this.version++
    this.listeners.forEach(f => f())
  }

  subscribe = (f: Listener) => {
    this.listeners.add(f)
    return () => {
      this.listeners.delete(f)
    }
  }

  onIncoming(f: IncomingListener) {
    this.incoming.add(f)
    return () => this.incoming.delete(f)
  }

  // ---------- networking ----------

  async connect() {
    if (this.room) return
    await this.ready
    const roomId = await hkdfHex(this.secret, 'room', 20)
    const password = await hkdfHex(this.secret, 'sdp', 32)
    const authKey = await hkdf(this.secret, 'auth')
    const me = this.me
    const peer = this.peer

    this.conn = 'searching'
    // Counts as an attempt: without this the first health tick tore down a handshake still in progress.
    this.lastReconnectAt = Date.now()
    this.bump()

    const room = joinRoom(
      {appId: APP_ID, password, rtcConfig: {iceServers: iceServers()}, maxReceiveBytes: 512 * 1024 ** 2},
      roomId,
      {
        handshakeTimeoutMs: 15000,
        // Mutual challenge-response: only the device holding the pair secret can join.
        onPeerHandshake: async (_pid, send, receive) => {
          const myNonce = toHex(crypto.getRandomValues(new Uint8Array(16)))
          await send({nonce: myNonce, device: me})
          const {data: hello} = await receive()
          const h = hello as {nonce: string; device: string}
          if (!h || h.device !== peer) throw new Error('unknown device')
          await send({mac: await hmacHex(authKey, `${h.nonce}|${me}`)})
          const {data: proof} = await receive()
          const expected = await hmacHex(authKey, `${myNonce}|${peer}`)
          if (!timingSafeEqual((proof as {mac: string}).mac ?? '', expected)) throw new Error('bad proof')
        }
      }
    )
    this.room = room

    this.act = {
      sv: room.makeAction<Uint8Array>('sv'),
      up: room.makeAction<Uint8Array>('up'),
      media: room.makeAction<Uint8Array>('media'),
      need: room.makeAction<string[]>('need'),
      typing: room.makeAction<boolean>('typing'),
      presence: room.makeAction<Presence>('presence'),
      call: room.makeAction<Record<string, string | boolean | number>>('call'),
      hb: room.makeAction<{t: 'p' | 'a'; ts: number}>('hb'),
      dg: room.makeAction<WireDigest>('dg')
    }

    const bin = (d: unknown) => (d instanceof Uint8Array ? d : new Uint8Array(d as ArrayBuffer))

    this.act.sv.onMessage = (sv, {peerId}) => {
      this.touchPeer()
      this.act.up.send(Y.encodeStateAsUpdate(this.doc, bin(sv)), {target: peerId}).catch(() => {})
    }
    this.act.up.onMessage = up => {
      this.touchPeer()
      Y.applyUpdate(this.doc, bin(up), 'remote')
    }

    this.act.media.onReceiveProgress = (p, {metadata}) => {
      this.touchPeer()
      const id = (metadata as {id?: string})?.id
      if (id) {
        this.transfers.set(id, p)
        this.transferAt.set(id, Date.now())
        this.bump()
      }
    }
    this.act.media.onMessage = async (data, {metadata}) => {
      this.touchPeer()
      const m = metadata as {id: string; mime?: string; name?: string | null; size?: number}
      const bytes = bin(data)
      this.transfers.delete(m.id)
      this.transferAt.delete(m.id)
      // Reject empty or truncated payloads so corrupt files never overwrite or get stuck locally.
      if (bytes.byteLength === 0 || (typeof m.size === 'number' && m.size > 0 && bytes.byteLength !== m.size)) {
        this.bump()
        this.scheduleNeedCheck(1500)
        return
      }
      await putMedia(m.id, new Blob([bytes as BlobPart], {type: m.mime || ''}), m.name ?? undefined)
      this.wants.delete(m.id)
      this.ackMedia(m.id)
      this.scheduleDigest()
      this.bump()
    }
    this.act.need.onMessage = ids => {
      this.touchPeer()
      for (const id of ids.slice(0, 200)) this.enqueueSend(id, false)
    }
    this.act.typing.onMessage = t => {
      this.touchPeer()
      this.showTyping(t)
      this.bump()
    }
    this.act.presence.onMessage = p => {
      this.touchPeer()
      this.peerPresence = p
      this.bump()
    }
    this.act.call.onMessage = msg => {
      this.touchPeer()
      this.call.onSignal(msg)
    }
    this.act.hb.onMessage = msg => {
      this.touchPeer()
      if (msg?.t === 'p' && this.peerId) {
        this.act.hb.send({t: 'a', ts: msg.ts}, {target: this.peerId}).catch(() => {})
      }
    }

    this.act.dg.onMessage = d => {
      this.touchPeer()
      if (typeof d?.sv === 'string') this.onPeerDigest({sv: fromB64(d.sv), ds: String(d.ds)}, Number(d.ts) || 0, Array.isArray(d.got) ? d.got : [])
    }

    room.onPeerJoin = peerId => {
      this.peerId = peerId
      this.conn = 'online'
      this.touchPeer()
      this.resetTransferState()
      this.repairs = {key: '', n: 0, at: 0}
      this.act.sv.send(Y.encodeStateVector(this.doc), {target: peerId}).catch(() => {})
      this.act.presence.send(this.myPresence, {target: peerId}).catch(() => {})
      this.scheduleDigest(1500)
      this.scheduleNeedCheck(1200)
      clearInterval(this.retryTimer)
      this.retryTimer = setInterval(() => this.sweepAndRetryMedia(), 15_000)
      this.bump()
    }
    room.onPeerLeave = peerId => {
      if (peerId !== this.peerId) return
      this.peerId = null
      this.peerTyping = false
      this.conn = 'searching'
      this.resetTransferState()
      this.lastSeen.set(this.peer, Date.now())
      this.call.onPeerLeft()
      this.mailbox?.schedule(500)
      this.announceLive(true)
      this.bump()
    }
    room.onPeerStream = stream => this.call.onRemoteStream(stream)

    clearInterval(this.healthInterval)
    this.healthInterval = setInterval(() => this.checkHealth('tick'), 25_000)
  }

  private resetTransferState() {
    clearTimeout(this.needTimer)
    clearTimeout(this.hbProbeTimer)
    this.hbProbeTimer = undefined
    clearInterval(this.retryTimer)
    this.retryTimer = undefined
    this.transfers.clear()
    this.transferAt.clear()
    this.wants.clear()
    clearTimeout(this.digestTimer)
    clearTimeout(this.repairTimer)
    this.digestTimer = this.repairTimer = undefined
    this.sendQueue = []
    this.activeSendId = null
  }

  private forceReconnect(minCooldownMs: number) {
    if (Date.now() - this.lastReconnectAt < minCooldownMs) return
    // The library keeps the old connection and would hand it straight back, dead or not. Close it for real.
    const room = this.room
    if (room && this.peerId) {
      try {
        room.getPeers()[this.peerId]?.close()
      } catch {
        /* already gone */
      }
    }
    this.reconnect()
  }

  private probeOrReconnect() {
    if (!this.peerId) return
    const before = this.lastPeerTrafficAt
    clearTimeout(this.hbProbeTimer)
    this.hbProbeTimer = setTimeout(() => {
      if (this.online && this.lastPeerTrafficAt === before) this.forceReconnect(5000)
    }, 6000)
    this.act?.hb.send({t: 'p', ts: Date.now()}, {target: this.peerId}).catch(() => this.forceReconnect(2000))
  }

  /** Keeps carrier NAT mappings alive and recovers zombie WebRTC links or dead relay sockets. */
  checkHealth(reason: HealthReason = 'tick') {
    this.announceLive(reason !== 'tick')
    if (reason !== 'tick') this.mailbox?.schedule(700)
    if (this.online && this.peerId) {
      const idleMs = this.lastPeerTrafficAt > 0 ? Date.now() - this.lastPeerTrafficAt : 0
      if (reason === 'network' || reason === 'screen' || reason === 'ntfy') {
        this.probeOrReconnect()
        return
      }
      if (idleMs > 55_000) {
        this.forceReconnect(20_000)
        return
      }
      this.act?.hb.send({t: 'p', ts: Date.now()}, {target: this.peerId}).catch(() => this.forceReconnect(5000))
      this.sendDigest() // regular cross-check, so a silent gap never outlives one tick
      return
    }

    let openRelays = 0
    try {
      const socks = (getRelaySockets() ?? {}) as Record<string, WebSocket | undefined>
      openRelays = Object.values(socks).filter(s => s && s.readyState === 1).length
    } catch {
      openRelays = 0
    }
    const urgent = reason !== 'tick'
    if (urgent || openRelays === 0 || Date.now() - this.lastReconnectAt > 120_000) {
      try {
        resumeRelayReconnection()
      } catch {
        /* ignore */
      }
      // While signalling works, a restart only aborts a handshake in progress. Give each attempt time to finish.
      this.forceReconnect(reason === 'network' ? 4000 : openRelays > 0 ? 30_000 : urgent ? 3000 : 12_000)
    }
  }

  /** Called when the partner re-paired from a new install (same space, new device id). */
  async updatePair(p: PairRecord) {
    this.pair = p
    this.mailbox?.stop()
    this.mailbox = null
    await this.loadSync()
    this.syncMailbox()
    this.reconnect()
  }

  async disconnect() {
    clearInterval(this.healthInterval)
    this.healthInterval = undefined
    const r = this.room
    this.room = null
    this.peerId = null
    this.conn = 'offline'
    this.resetTransferState()
    await r?.leave()
    this.bump()
  }

  async reconnect() {
    if (this.reconnectInFlight) return this.reconnectInFlight
    this.lastReconnectAt = Date.now()
    this.reconnectInFlight = (async () => {
      await this.disconnect()
      await this.connect()
    })().finally(() => {
      this.reconnectInFlight = null
    })
    return this.reconnectInFlight
  }

  get online() {
    return this.conn === 'online' && !!this.peerId
  }

  /** Derive a purpose-bound value from the pair secret (e.g. ntfy topics). */
  derive(info: string, len = 16) {
    return hkdfHex(this.secret, info, len)
  }

  rtc() {
    return this.room
  }

  sendCallSignal(msg: Record<string, string | boolean | number>) {
    if (this.peerId) this.act.call.send(msg, {target: this.peerId}).catch(() => {})
  }

  setTyping(t: boolean) {
    if (this.peerId) this.act.typing.send(t, {target: this.peerId}).catch(() => {})
    else if (this.reachable) void this.mailbox?.live({typing: t})
  }

  setPresence(p: Presence) {
    this.myPresence = {...this.myPresence, ...p}
    if (this.peerId) this.act.presence.send(this.myPresence, {target: this.peerId}).catch(() => {})
    else if (p.visible === false && this.reachable) void this.mailbox?.live({presence: this.myPresence})
    else this.announceLive()
  }

  sendTouch(kind: string) {
    this.addMessage({kind: 'touch', text: kind})
  }

  // ---------- media ----------

  private enqueueSend(id: string, priority = false) {
    if (!this.peerId || this.activeSendId === id) return
    const existing = this.sendQueue.indexOf(id)
    if (existing >= 0) this.sendQueue.splice(existing, 1)
    if (priority) this.sendQueue.unshift(id)
    else this.sendQueue.push(id)
    this.pumpSendQueue()
  }

  private async pumpSendQueue() {
    if (this.sendPumping) return
    this.sendPumping = true
    try {
      while (this.peerId && this.sendQueue.length > 0) {
        const id = this.sendQueue.shift()!
        await this.pushMediaNow(id)
      }
    } finally {
      this.sendPumping = false
    }
  }

  private async pushMediaNow(id: string) {
    if (!this.peerId) return
    const rec = await getMedia(id)
    if (!rec || rec.preview) return
    this.activeSendId = id
    try {
      const buf = new Uint8Array(await rec.blob.arrayBuffer())
      this.transfers.set(id, 0)
      this.transferAt.set(id, Date.now())
      this.bump()
      await this.act.media.send(buf, {
        target: this.peerId,
        metadata: {id, mime: rec.mime || rec.blob.type || 'application/octet-stream', name: rec.name ?? null, size: buf.byteLength},
        onProgress: p => {
          this.transfers.set(id, p)
          this.transferAt.set(id, Date.now())
          if (p >= 1) {
            this.transfers.delete(id)
            this.transferAt.delete(id)
          }
          this.bump()
        }
      })
    } catch {
      /* failed send is retried when peer requests again */
    } finally {
      this.activeSendId = null
      this.transfers.delete(id)
      this.transferAt.delete(id)
      this.bump()
    }
  }

  /** Stores a blob locally and, if the peer is online, queues it for reliable serial delivery. */
  async addMedia(blob: Blob, name?: string) {
    const id = uid(16)
    await putMedia(id, blob, name)
    this.queueOutgoing(id)
    return id
  }

  /** Streams an already-stored local blob (e.g. an imported WhatsApp sticker) to the peer when online. */
  shareMedia(id: string) {
    this.queueOutgoing(id)
  }

  /** Remember the file until the partner confirms it, across restarts and whichever route delivers it. */
  private queueOutgoing(id: string) {
    if (!this.sync.outbox.some(o => o.id === id)) this.sync.outbox = [...this.sync.outbox, {id}].slice(-200)
    this.saveSync()
    this.enqueueSend(id, true)
    this.mailbox?.schedule(1500)
  }

  /** Manually re-request a missing or stalled media blob from the connected peer. */
  requestMedia(id: string): boolean {
    if (!this.peerId) return false
    if (this.activeSendId !== id) {
      this.transfers.delete(id)
      this.transferAt.delete(id)
    }
    this.want([id])
    this.bump()
    return true
  }

  private want(ids: string[]) {
    if (!this.peerId) return
    for (const id of ids) {
      const tries = (this.wants.get(id)?.tries ?? 0) + 1
      this.wants.set(id, {tries, at: Date.now() + Math.min(600_000, 20_000 * 2 ** (tries - 1))})
    }
    this.act.need.send(ids, {target: this.peerId}).catch(() => ids.forEach(id => this.wants.delete(id)))
  }

  private collectMediaIds() {
    const ids = new Set<string>()
    // Collect newest-first so recent chat attachments download before historical media.
    const arr = this.messages.toArray()
    for (let i = arr.length - 1; i >= 0; i--) {
      const m = arr[i]
      if (m.mediaId && !this.deleted.get(m.id)) ids.add(m.mediaId)
    }
    for (const d of this.days.values()) for (const mid of dayMediaIds(d)) ids.add(mid)
    for (const p of this.photos.values()) ids.add(p.mediaId)
    for (const s of this.stickers.values()) ids.add(s.mediaId)
    const wp = this.meta.get('wallpaper')
    if (typeof wp === 'string' && wp) ids.add(wp)
    return ids
  }

  private sweepAndRetryMedia() {
    if (!this.peerId) return
    const now = Date.now()
    let evicted = false
    for (const [id, at] of this.transferAt.entries()) {
      if (id !== this.activeSendId && now - at > 25_000) {
        this.transfers.delete(id)
        this.transferAt.delete(id)
        evicted = true
      }
    }
    if (evicted) this.bump()
    this.requestMissingMedia()
  }

  private async requestMissingMedia() {
    if (!this.peerId) return
    const missing: string[] = []
    for (const id of this.collectMediaIds()) {
      if (missing.length >= 16) break
      if ((this.wants.get(id)?.at ?? 0) > Date.now() || this.transfers.has(id)) continue
      if (!(await hasMedia(id))) missing.push(id)
    }
    if (missing.length) this.want(missing)
  }

  private scheduleNeedCheck(delay = 1200) {
    clearTimeout(this.needTimer)
    this.needTimer = setTimeout(() => {
      this.requestMissingMedia()
    }, delay)
  }

  // ---------- data helpers ----------

  getMeta(): SpaceMeta {
    return this.meta.toJSON() as SpaceMeta
  }

  addMessage(m: Omit<Msg, 'id' | 'from' | 'ts'> & Partial<Pick<Msg, 'ts'>>) {
    const msg: Msg = {id: uid(), from: this.me, ts: Date.now(), ...m}
    this.messages.push([msg])
    return msg
  }

  addSticker(mediaId: string, mime: string, label?: string, shape?: 'rounded' | 'circle' | 'square') {
    const id = uid()
    const item: CustomSticker = {id, mediaId, mime, label: label?.trim() || undefined, shape, by: this.me, ts: Date.now()}
    this.stickers.set(id, item)
    return item
  }

  removeSticker(id: string) {
    this.stickers.delete(id)
  }

  markRead() {
    // Messages written offline are merged in between others, so the newest isn't always the last one.
    let last = 0
    for (let i = this.messages.length - 1, n = 0; i >= 0 && n < 300; i--, n++) last = Math.max(last, this.messages.get(i).ts)
    if ((this.reads.get(this.me) ?? 0) < last) this.reads.set(this.me, last)
  }

  unreadCount() {
    const r = this.reads.get(this.me) ?? 0
    let n = 0
    for (let i = this.messages.length - 1, older = 0; i >= 0 && older < 300; i--) {
      const m = this.messages.get(i)
      if (m.ts <= r) {
        older++
        continue
      }
      if (m.from !== this.me && m.kind !== 'system') n++
    }
    return n
  }

  react(msgId: string, emoji: string | null) {
    const cur = {...(this.reactions.get(msgId) ?? {})}
    if (emoji && cur[this.me] !== emoji) cur[this.me] = emoji
    else delete cur[this.me]
    this.reactions.set(msgId, cur)
  }

  setMood(mood: Mood) {
    this.doc.transact(() => {
      this.moods.set(this.me, mood)
      this.moodLog.push([{...mood, by: this.me}])
      if (this.moodLog.length > 500) this.moodLog.delete(0, this.moodLog.length - 500)
    })
  }

  answerDaily(question: string, text: string) {
    const key = todayKey()
    const ts = Date.now()
    const cur = this.daily.get(key) ?? {q: question, answers: {}}
    this.doc.transact(() => {
      this.answers.set(`${key}|${this.me}`, {q: question, text, ts})
      this.daily.set(key, {...cur, answers: {...cur.answers, [this.me]: {text, ts}}})
    })
  }

  private restoreDailyAnswer(day: string) {
    const mine = this.answers.get(`${day}|${this.me}`)
    const cur = this.daily.get(day)
    if (!mine || !cur || cur.answers[this.me]) return
    this.daily.set(day, {...cur, answers: {...cur.answers, [this.me]: {text: mine.text, ts: mine.ts}}})
  }

  getCaffeine(dayKey: string, deviceId = this.me): CaffeineEntry | undefined {
    return this.caffeine.get(`${dayKey}|${deviceId}`)
  }

  setCaffeine(dayKey: string, count: number, mgPerCup = settings.get().caffeineMgPerCup) {
    const next = Math.max(0, Math.min(50, Math.round(count)))
    const cur = this.getCaffeine(dayKey, this.me)
    const prevCount = cur?.count ?? 0
    const logs = [...(cur?.logs ?? [])]
    const now = Date.now()
    if (next > prevCount) {
      for (let i = 0; i < next - prevCount; i++) logs.push(now)
    } else if (next < prevCount) {
      logs.splice(Math.max(0, logs.length - (prevCount - next)))
    }
    const trimmedLogs = logs.slice(-32)
    this.caffeine.set(`${dayKey}|${this.me}`, {
      count: next,
      mg: next * mgPerCup,
      logs: trimmedLogs,
      by: this.me,
      ts: now
    })
  }

  adjustCaffeine(dayKey: string, delta: number, mgPerCup = settings.get().caffeineMgPerCup) {
    const cur = this.getCaffeine(dayKey, this.me)
    this.setCaffeine(dayKey, (cur?.count ?? 0) + delta, mgPerCup)
  }

  myProfile() {
    return this.profiles.get(this.me) ?? {...identity.get().profile, ts: 0}
  }

  peerProfile(): Profile {
    return this.profiles.get(this.peer) ?? {name: this.pair.peerName || 'Partner', emoji: '💫'}
  }

  publishProfile(p: Profile) {
    this.profiles.set(this.me, {...p, v: PROTOCOL, ts: Date.now()})
  }

  /** Full encrypted-at-rest-agnostic backup of the shared document. */
  exportUpdate() {
    return Y.encodeStateAsUpdate(this.doc)
  }

  importUpdate(u: Uint8Array) {
    Y.applyUpdate(this.doc, u, 'import')
  }

  async destroy() {
    this.call.hangup()
    this.mailbox?.stop()
    this.mailbox = null
    await this.disconnect()
    await this.persistence.destroy()
    this.doc.destroy()
  }
}
