import {registerPlugin, type PluginListenerHandle} from '@capacitor/core'
import {isNative} from './platform'

export type NativeStickerFolder = {
  treeUri: string
  label: string
  source: string
}

export type NativeStickerEntry = {
  uri: string
  name: string
  mime: string
  size: number
  modified: number
  pack: string
}

export type NativeStickerData = {
  uri: string
  name: string
  mime: string
  pack: string
  hash: string
  animated: boolean
  data: string
}

export type NativeNotificationStatus = {
  permissionGranted: boolean
  notificationsEnabled: boolean
  messagesEnabled: boolean
  messagesImportance: number
  callsEnabled: boolean
  serviceRunning: boolean
  unrestrictedBattery: boolean
  hidden: boolean
}

/** Bridge to android/app/src/main/java/app/onepair/p2p/OnePairNativePlugin.java */
type OnePairNative = {
  show(o: {
    id?: number
    title: string
    body: string
    route?: string
    pairId?: string
    sender?: string
    kind?: 'message' | 'event'
    ts?: number
    key?: string
    slot?: string
  }): Promise<{shown?: boolean; reason?: string}>
  sendTestNotification(): Promise<{shown: boolean; reason?: string}>
  showCall(o: {name: string; video: boolean}): Promise<void>
  cancelCall(): Promise<void>
  clearMessages(o?: {pairId?: string}): Promise<void>
  notificationStatus(): Promise<NativeNotificationStatus>
  openNotificationSettings(): Promise<void>
  getVisibility(): Promise<{hidden: boolean}>
  configureBackground(o: {keepAlive: boolean; ntfyEnabled: boolean; ntfyServer: string; ntfyTopics: string[]; ntfyKeys: Record<string, string>; activityAlerts: boolean}): Promise<void>
  /** Sends a wake-up ping as a plain HTTP client; ntfy.sh refuses publishes that come from a web view. */
  publishPing(o: {url: string; body: string; headers: Record<string, string>}): Promise<{status: number}>
  updateKeepAliveStatus(o: {title: string; text: string}): Promise<void>
  startKeepAlive(o?: {callAudio?: boolean; callVideo?: boolean}): Promise<void>
  stopKeepAlive(): Promise<void>
  batteryStatus(): Promise<{unrestricted: boolean; serviceRunning: boolean}>
  requestBatteryExemption(): Promise<void>
  /** Opens the system "Save as" picker; `data` is base64. */
  saveFile(o: {name: string; mime: string; data: string}): Promise<{saved: boolean}>
  /** Opens the system "Save as" picker and returns a session id for chunked streaming writes. */
  startSaveFile(o: {name: string; mime: string}): Promise<{saved: boolean; id?: string}>
  /** Writes a base64 chunk to a streaming save session; set done=true to flush/close or abort=true to cancel. */
  writeSaveChunk(o: {id: string; data?: string; done?: boolean; abort?: boolean}): Promise<{ok: boolean}>
  /** Persisted SAF sticker folders (e.g. WhatsApp Stickers) the user previously granted. */
  getStickerFolders(): Promise<{folders: NativeStickerFolder[]}>
  /** Opens the Android folder picker pre-pointed at WhatsApp / WhatsApp Business stickers. */
  pickStickerFolder(o?: {source?: 'whatsapp' | 'whatsapp_business' | 'custom'}): Promise<{granted: boolean; treeUri?: string; label?: string; source?: string}>
  /** Lists `.webp`, `.png`, and `.gif` sticker files inside a persisted SAF tree URI. */
  listStickerFolder(o: {treeUri: string}): Promise<{files: NativeStickerEntry[]}>
  /** Reads a batch of sticker URIs and returns base64 payloads, SHA-256 hashes, mime types, and animation flags. */
  readStickerBatch(o: {items: Pick<NativeStickerEntry, 'uri' | 'name' | 'mime' | 'pack'>[]}): Promise<{items: NativeStickerData[]}>
  /** Pushes the latest caffeine snapshot to all Android home-screen widgets (1x1, 2x2, 4x4). */
  syncCaffeineWidgets(o: {snapshot: string}): Promise<void>
  /** Drains offline + / - taps made directly on the home-screen widgets. */
  drainCaffeineDeltas(): Promise<{deltas: {day: string; delta: number}[]}>
  /** Requests the launcher to pin the 1x1, 2x2, or 4x4 caffeine widget (Android 8+). */
  pinCaffeineWidget(o: {size: '1x1' | '2x2' | '4x4'}): Promise<{requested: boolean; supported: boolean}>
  addListener(event: 'callAction', fn: (e: {action: 'answer' | 'decline' | 'show'}) => void): Promise<PluginListenerHandle>
  addListener(event: 'openRoute', fn: (e: {route: string}) => void): Promise<PluginListenerHandle>
  addListener(event: 'visibilityChanged', fn: (e: {hidden: boolean}) => void): Promise<PluginListenerHandle>
  addListener(event: 'keepAliveTick', fn: (e: {reason: string}) => void): Promise<PluginListenerHandle>
  addListener(event: 'caffeineDelta', fn: (e: {day: string; delta: number}) => void): Promise<PluginListenerHandle>
}

const plugin = registerPlugin<OnePairNative>('OnePairNative')

/** null on web, where these native capabilities don't exist. */
export const nativeBridge: OnePairNative | null = isNative ? plugin : null
