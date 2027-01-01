import {hkdf, seal} from './crypto'
import {identity} from './identity'
import {nativeBridge} from './native'
import {openRoute, type Route} from './nav'
import {isNative, withSystemUi} from './platform'
import {settings} from './settings'
import type {Space} from './space'
import {createStore} from './store'
import {fromB64, uid} from './util'

// In-app toasts
export type Toast = {id: string; title: string; body?: string; icon?: string; action?: () => void}
export const toasts = createStore({list: [] as Toast[]})

export const toast = (t: Omit<Toast, 'id'>, ms = 3800) => {
  const id = uid()
  toasts.set(s => ({list: [...s.list.slice(-2), {...t, id}]}))
  setTimeout(() => dismissToast(id), ms)
}
export const dismissToast = (id: string) => toasts.set(s => ({list: s.list.filter(t => t.id !== id)}))

// System notifications

export const ensureNotifyPermission = (openSettingsIfBlocked = false) =>
  withSystemUi(() => ensureNotifyPermissionRaw(openSettingsIfBlocked))

const ensureNotifyPermissionRaw = async (openSettingsIfBlocked: boolean): Promise<boolean> => {
  try {
    if (isNative) {
      const {LocalNotifications} = await import('@capacitor/local-notifications')
      let p = await LocalNotifications.checkPermissions()
      if (p.display !== 'granted') {
        p = await LocalNotifications.requestPermissions()
      }
      if (nativeBridge) {
        const st = await nativeBridge.notificationStatus().catch(() => null)
        const ok = !!st && st.permissionGranted && st.notificationsEnabled && st.messagesEnabled
        if (!ok && openSettingsIfBlocked) {
          await nativeBridge.openNotificationSettings().catch(() => {})
        }
        return st ? ok : p.display === 'granted'
      }
      return p.display === 'granted'
    } else if ('Notification' in window) {
      if (Notification.permission === 'default') await Notification.requestPermission()
      return Notification.permission === 'granted'
    }
  } catch {
    /* not supported */
  }
  return false
}

/** Nudge channel (quiet). Message/call/connection channels are created natively by OnePairNativePlugin. */
export const initChannels = async () => {
  if (!isNative) return
  try {
    const {LocalNotifications} = await import('@capacitor/local-notifications')
    await LocalNotifications.createChannel({id: 'nudges', name: 'Gentle nudges', description: 'Special days, daily question and reminders', importance: 3, visibility: 0, vibration: false})
  } catch {
    /* older plugin / web */
  }
}

export type NotifyOpts = {
  pairId?: string
  sender?: string
  kind?: 'message' | 'event'
  ts?: number
  /** Identifies the thing being announced, so it's shown once whichever route it arrives by. */
  tag?: string
}

/** Updates of these kinds replace the previous one instead of stacking up. */
const REPLACING = new Set(['coffee', 'mood', 'loc', 'ttt', 'wyr', 'tot', 'tod', 'react', 'daily', 'photo'])

export const slotOf = (tag?: string) => {
  const kind = tag?.split(':')[0] ?? ''
  return REPLACING.has(kind) ? kind : undefined
}

let nid = 4000
/** Show a notification now. Tapping it opens `route` (e.g. the chat, scrolled to the message). */
export const notifyNow = async (title: string, body: string, route?: Route, opts?: NotifyOpts): Promise<boolean> => {
  const routeJson = route ? JSON.stringify(route) : undefined
  try {
    if (isNative) {
      if (nativeBridge) {
        try {
          // Native path posts immediately with MessagingStyle, group summary & WakeLock burst.
          const res = await nativeBridge.show({
            title,
            body,
            route: routeJson,
            pairId: opts?.pairId,
            sender: opts?.sender ?? title,
            kind: opts?.kind ?? 'event',
            ts: opts?.ts ?? Date.now(),
            key: opts?.tag,
            slot: slotOf(opts?.tag)
          })
          // If native intentionally declined due to user-disabled permissions/channel, do NOT fall back to AlarmManager.
          return res?.shown !== false
        } catch {
          /* native bridge call threw unexpectedly – fall back below */
        }
      }
      const {LocalNotifications} = await import('@capacitor/local-notifications')
      await LocalNotifications.schedule({
        notifications: [{
          id: 4000 + (nid++ % 2000),
          title,
          body,
          channelId: 'messages_v2',
          smallIcon: 'ic_stat_heart',
          iconColor: '#6B3FA0',
          group: 'onepair-messages',
          extra: {route: routeJson}
        }]
      })
      return true
    } else if ('Notification' in window && Notification.permission === 'granted') {
      const tag = slotOf(opts?.tag) ?? opts?.tag ?? route?.focus ?? opts?.pairId ?? 'onepair'
      // Installed web apps on Android may only notify through their service worker.
      const sw = await navigator.serviceWorker?.getRegistration()
      if (sw?.active) {
        await sw.showNotification(title, {body, icon: 'icon.svg', badge: 'icon.svg', tag, data: {route: routeJson}})
        return true
      }
      const n = new Notification(title, {body, icon: 'icon.svg', tag})
      n.onclick = () => {
        window.focus()
        if (route) openRoute(route)
        n.close()
      }
      return true
    }
  } catch {
    /* ignore */
  }
  return false
}

export const sendTestAlert = async () => {
  if (nativeBridge) {
    try {
      const res = await nativeBridge.sendTestNotification()
      if (res.shown) {
        toast({title: 'Test notification sent', body: 'Check your notification shade'})
        return true
      }
      const msg =
        res.reason === 'channel_muted'
          ? 'The "Messages & alerts" channel is muted in Android settings.'
          : 'Notifications are blocked by Android. Tap Allow or open settings.'
      toast({title: 'Notification blocked', body: msg, action: () => nativeBridge!.openNotificationSettings().catch(() => {})})
      return false
    } catch (e) {
      toast({title: 'Test notification failed', body: (e as Error)?.message})
      return false
    }
  }
  if ('Notification' in window && Notification.permission !== 'granted') {
    await ensureNotifyPermission(false)
  }
  const ok = await notifyNow('OnePair test alert', 'Notifications are working properly ✓', undefined, {kind: 'event', tag: 'onepair-test'})
  toast(ok ? {title: 'Test notification sent'} : {title: 'Notifications blocked', body: 'Allow notifications in your browser settings'})
  return ok
}

const NUDGE_IDS = [1001, 1002, 1003]

export const scheduleNotifications = async (items: {at: Date; title: string; body: string; route?: Route}[]) => {
  if (!isNative) return
  try {
    const {LocalNotifications} = await import('@capacitor/local-notifications')
    await LocalNotifications.cancel({notifications: NUDGE_IDS.map(id => ({id}))})
    if (!items.length) return
    await LocalNotifications.schedule({
      notifications: items.slice(0, NUDGE_IDS.length).map((n, i) => ({
        id: NUDGE_IDS[i],
        title: n.title,
        body: n.body,
        schedule: {at: n.at, allowWhileIdle: true},
        channelId: 'nudges',
        smallIcon: 'ic_stat_heart',
        iconColor: '#6B3FA0',
        extra: {route: n.route ? JSON.stringify(n.route) : undefined}
      }))
    })
  } catch {
    /* permission denied */
  }
}

// ---------- Wake-up pings ----------
// Sent when the partner can't be reached directly. The text is encrypted for the partner's phone: the ntfy server
// sees a random topic and ciphertext. Android shows it even if the app was swiped away.

export type Ping = {key: string; title: string; body: string; route?: Route; kind: 'message' | 'event'; ts: number}

const MAX_SEALED = 3900 // ntfy turns bodies over 4096 bytes into attachments
const topicFor = async (space: Space, label: string, device: string) => `onepair-${await space.derive(`${label}:${device}`, 12)}`

export const ntfyTopicFor = (space: Space, device: string) => topicFor(space, 'ntfy2', device)
/** Topic used by app versions before 1.5, still listened to until both phones are updated. */
export const legacyTopicFor = (space: Space, device: string) => topicFor(space, 'ntfy', device)
export const pingKeyFor = (space: Space) => hkdf(fromB64(space.pair.secret), 'ntfy-key')

type PingQueue = {items: Ping[]; urgent: boolean; timer?: ReturnType<typeof setTimeout>; lastAt: number; fails: number}
const queues = new Map<string, PingQueue>()

export const pingPartner = (space: Space, ping: Ping, urgent = false) => {
  if (!settings.get().ntfyEnabled || (space.online && !space.isPeerStale())) return
  const q = queues.get(space.pair.id) ?? {items: [], urgent: false, lastAt: 0, fails: 0}
  queues.set(space.pair.id, q)
  const slot = slotOf(ping.key)
  q.items = [...q.items.filter(i => i.key !== ping.key && (!slot || slotOf(i.key) !== slot)), ping].slice(-8)
  q.urgent ||= urgent
  // Group a burst into one ping, but never throw any of it away.
  armPing(space, q, urgent ? 0 : Math.max(1500, 5000 - (Date.now() - q.lastAt)))
}

const armPing = (space: Space, q: PingQueue, delay: number) => {
  if (q.timer && delay > 0) return
  clearTimeout(q.timer)
  q.timer = setTimeout(() => {
    q.timer = undefined
    void flushPings(space, q)
  }, delay)
}

const sealPings = async (space: Space, items: Ping[]) => {
  const key = await pingKeyFor(space)
  let list = items.map(i => ({k: i.key, t: i.title.slice(0, 80), b: i.body.slice(0, 220), r: i.route && JSON.stringify(i.route), e: i.kind === 'event', ts: i.ts}))
  for (;;) {
    const payload = {p: space.pair.id, s: identity.get().profile.name || 'Your pair', i: list}
    const body = `1.${await seal(key, new TextEncoder().encode(JSON.stringify(payload)))}`
    if (body.length <= MAX_SEALED || list.length <= 1) return body
    list = list.slice(1)
  }
}

/** ntfy.sh refuses publishes made by web pages, so the web version can only ping through a self-hosted server. */
export const canPublishPings = () => isNative || !/^https?:\/\/(www\.)?ntfy\.sh\/?$/i.test(settings.get().ntfyServer.trim())

const publishPing = async (url: string, body: string, headers: Record<string, string>) => {
  const status = nativeBridge ? (await nativeBridge.publishPing({url, body, headers})).status : (await fetch(url, {method: 'POST', body, headers})).status
  if (status < 200 || status >= 300) throw new Error(String(status))
}

const flushPings = async (space: Space, q: PingQueue) => {
  q.items = q.items.filter(i => Date.now() - i.ts < 12 * 3600_000)
  const s = settings.get()
  if (!q.items.length || !s.ntfyEnabled || !canPublishPings()) return
  if (space.online && !space.isPeerStale()) {
    q.items = []
    return
  }
  const sending = q.items
  const urgent = q.urgent
  q.items = []
  q.urgent = false
  q.lastAt = Date.now()
  try {
    const modern = space.peerProtocol >= 2
    const topic = await (modern ? ntfyTopicFor : legacyTopicFor)(space, space.peer)
    await publishPing(
      `${s.ntfyServer.replace(/\/$/, '')}/${topic}`,
      modern ? await sealPings(space, sending) : 'Open OnePair to sync 💫',
      // Header values must be plain ASCII. Names with emoji or non-Latin letters here made the whole request fail.
      {Title: 'OnePair', Tags: urgent ? 'telephone_receiver' : 'sparkles', Priority: urgent ? '5' : '4'}
    )
    q.fails = 0
  } catch {
    const keys = new Set(q.items.map(i => i.key))
    q.items = [...sending.filter(i => !keys.has(i.key)), ...q.items].slice(-8)
    q.urgent ||= urgent
    q.fails++
    if (q.fails < 12) armPing(space, q, Math.min(300_000, 8000 * 2 ** Math.min(q.fails, 5)))
  }
}
