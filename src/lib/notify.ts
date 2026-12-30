import {nativeBridge} from './native'
import {openRoute, type Route} from './nav'
import {isNative, withSystemUi} from './platform'
import {settings} from './settings'
import type {Space} from './space'
import {createStore} from './store'
import {uid} from './util'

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
  tag?: string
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
            ts: opts?.ts ?? Date.now()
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
      const n = new Notification(title, {body, icon: 'icon.svg', tag: opts?.tag ?? route?.focus ?? opts?.pairId ?? 'onepair'})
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

// ntfy wake-up pings: optional, content-free, when partner is offline or stale.

export const ntfyTopicFor = async (space: Space, device: string) => `onepair-${await space.derive(`ntfy:${device}`, 12)}`

const lastPing = new Map<string, number>()

export const pingPartner = async (space: Space, title: string, urgent = false) => {
  const s = settings.get()
  if (!s.ntfyEnabled) return
  if (space.online && !space.isPeerStale()) return
  const last = lastPing.get(space.pair.id) ?? 0
  if (!urgent && Date.now() - last < 30_000) return
  lastPing.set(space.pair.id, Date.now())
  try {
    const topic = await ntfyTopicFor(space, space.peer)
    await fetch(`${s.ntfyServer.replace(/\/$/, '')}/${topic}`, {
      method: 'POST',
      body: 'Open OnePair to sync 💫',
      headers: {Title: title, Tags: urgent ? 'telephone_receiver' : 'sparkles', Priority: urgent ? '5' : '4'}
    })
  } catch {
    /* offline */
  }
}
