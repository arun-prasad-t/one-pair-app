import * as Y from 'yjs'
import {IndexeddbPersistence} from 'y-indexeddb'
import {getRelaySockets, joinRoom, resumeRelayReconnection, type Room, type MessageAction} from 'trystero'
import {hkdf, hkdfHex, hmacHex, timingSafeEqual} from './crypto'
import {identity, type PairRecord, type Profile} from './identity'
import {iceServers, settings} from './settings'
import {getMedia, hasMedia, putMedia} from './idb'
import {fromB64, todayKey, toHex, uid} from './util'
import {dayMediaIds} from './days'
import {CallController} from './call'
import type {
  CaffeineEntry,
  CustomSticker,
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
  readonly profiles = this.doc.getMap<Profile & {ts: number}>('profiles')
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
  }
  private typingTimer?: ReturnType<typeof setTimeout>
  private needTimer?: ReturnType<typeof setTimeout>
  private retryTimer?: ReturnType<typeof setInterval>
  private hbProbeTimer?: ReturnType<typeof setTimeout>
  private healthInterval?: ReturnType<typeof setInterval>
  private reconnectInFlight: Promise<void> | null = null
  private requested = new Set<string>()
  private transferAt = new Map<string, number>()
  private sendQueue: string[] = []
  private activeSendId: string | null = null
  private sendPumping = false
  private myPresence: Presence = {}

  constructor(pair: PairRecord) {
    this.pair = pair
    this.secret = fromB64(pair.secret)
    this.persistence = new IndexeddbPersistence(`onepair-${pair.id}`, this.doc)
    this.ready = this.persistence.whenSynced.then(() => undefined)
    this.call = new CallController(this)

    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== 'remote' && this.peerId) {
        this.act?.up.send(update, {target: this.peerId}).catch(() => this.probeOrReconnect())
      }
      if (origin === 'remote') this.scheduleNeedCheck()
      this.bump()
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
      hb: room.makeAction<{t: 'p' | 'a'; ts: number}>('hb')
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
      this.requested.delete(m.id)
      // Reject empty or truncated payloads so corrupt files never overwrite or get stuck locally.
      if (bytes.byteLength === 0 || (typeof m.size === 'number' && m.size > 0 && bytes.byteLength !== m.size)) {
        this.bump()
        this.scheduleNeedCheck(1500)
        return
      }
      await putMedia(m.id, new Blob([bytes as BlobPart], {type: m.mime || ''}), m.name ?? undefined)
      this.bump()
    }
    this.act.need.onMessage = ids => {
      this.touchPeer()
      for (const id of ids.slice(0, 200)) this.enqueueSend(id, false)
    }
    this.act.typing.onMessage = t => {
      this.touchPeer()
      this.peerTyping = t
      clearTimeout(this.typingTimer)
      if (t) this.typingTimer = setTimeout(() => ((this.peerTyping = false), this.bump()), 6000)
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

    room.onPeerJoin = peerId => {
      this.peerId = peerId
      this.conn = 'online'
      this.touchPeer()
      this.resetTransferState()
      this.act.sv.send(Y.encodeStateVector(this.doc), {target: peerId}).catch(() => {})
      this.act.presence.send(this.myPresence, {target: peerId}).catch(() => {})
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
    this.requested.clear()
    this.sendQueue = []
    this.activeSendId = null
  }

  private forceReconnect(minCooldownMs: number) {
    if (Date.now() - this.lastReconnectAt < minCooldownMs) return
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
      return
    }

    let openRelays = 0
    try {
      const socks = (getRelaySockets() ?? {}) as Record<string, WebSocket | undefined>
      openRelays = Object.values(socks).filter(s => s && s.readyState === 1).length
    } catch {
      openRelays = 0
    }
    const forceReasons = reason === 'network' || reason === 'resume' || reason === 'ntfy' || reason === 'screen'
    if (forceReasons || openRelays === 0 || Date.now() - this.lastReconnectAt > 120_000) {
      try {
        resumeRelayReconnection()
      } catch {
        /* ignore */
      }
      this.forceReconnect(reason === 'tick' ? 8000 : 2000)
    }
  }

  /** Called when the partner re-paired from a new install (same space, new device id). */
  updatePair(p: PairRecord) {
    this.pair = p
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
  }

  setPresence(p: Presence) {
    this.myPresence = {...this.myPresence, ...p}
    if (this.peerId) this.act.presence.send(this.myPresence, {target: this.peerId}).catch(() => {})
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
    if (!rec) return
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
    this.enqueueSend(id, true)
    return id
  }

  /** Streams an already-stored local blob (e.g. an imported WhatsApp sticker) to the peer when online. */
  shareMedia(id: string) {
    this.enqueueSend(id, true)
  }

  /** Manually re-request a missing or stalled media blob from the connected peer. */
  requestMedia(id: string): boolean {
    if (!this.peerId) return false
    this.requested.delete(id)
    if (this.activeSendId !== id) {
      this.transfers.delete(id)
      this.transferAt.delete(id)
    }
    this.requested.add(id)
    this.act.need.send([id], {target: this.peerId}).catch(() => {
      this.requested.delete(id)
    })
    setTimeout(() => this.requested.delete(id), 15_000)
    this.bump()
    return true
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
        this.requested.delete(id)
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
      if (this.requested.has(id) || this.transfers.has(id)) continue
      if (!(await hasMedia(id))) missing.push(id)
    }
    if (missing.length && this.peerId) {
      missing.forEach(id => this.requested.add(id))
      this.act.need.send(missing, {target: this.peerId}).catch(() => {
        missing.forEach(id => this.requested.delete(id))
      })
      setTimeout(() => missing.forEach(id => this.requested.delete(id)), 15_000)
    }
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
    const last = this.messages.length ? this.messages.get(this.messages.length - 1).ts : 0
    if ((this.reads.get(this.me) ?? 0) < last) this.reads.set(this.me, last)
  }

  unreadCount() {
    const r = this.reads.get(this.me) ?? 0
    let n = 0
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages.get(i)
      if (m.ts <= r) break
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
    const cur = this.daily.get(key) ?? {q: question, answers: {}}
    this.daily.set(key, {...cur, answers: {...cur.answers, [this.me]: {text, ts: Date.now()}}})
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
    this.profiles.set(this.me, {...p, ts: Date.now()})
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
    await this.disconnect()
    await this.persistence.destroy()
    this.doc.destroy()
  }
}
