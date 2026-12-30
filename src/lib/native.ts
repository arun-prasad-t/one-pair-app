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

/** Bridge to android/app/src/main/java/app/onepair/p2p/OnePairNativePlugin.java */
type OnePairNative = {
  show(o: {id: number; title: string; body: string; route?: string}): Promise<void>
  showCall(o: {name: string; video: boolean}): Promise<void>
  cancelCall(): Promise<void>
  clearMessages(): Promise<void>
  startKeepAlive(o?: {callAudio?: boolean; callVideo?: boolean}): Promise<void>
  stopKeepAlive(): Promise<void>
  batteryStatus(): Promise<{unrestricted: boolean; serviceRunning: boolean}>
  requestBatteryExemption(): Promise<void>
  /** Opens the system "Save as" picker; `data` is base64. */
  saveFile(o: {name: string; mime: string; data: string}): Promise<{saved: boolean}>
  /** Persisted SAF sticker folders (e.g. WhatsApp Stickers) the user previously granted. */
  getStickerFolders(): Promise<{folders: NativeStickerFolder[]}>
  /** Opens the Android folder picker pre-pointed at WhatsApp / WhatsApp Business stickers. */
  pickStickerFolder(o?: {source?: 'whatsapp' | 'whatsapp_business' | 'custom'}): Promise<{granted: boolean; treeUri?: string; label?: string; source?: string}>
  /** Lists `.webp`, `.png`, and `.gif` sticker files inside a persisted SAF tree URI. */
  listStickerFolder(o: {treeUri: string}): Promise<{files: NativeStickerEntry[]}>
  /** Reads a batch of sticker URIs and returns base64 payloads, SHA-256 hashes, mime types, and animation flags. */
  readStickerBatch(o: {items: Pick<NativeStickerEntry, 'uri' | 'name' | 'mime' | 'pack'>[]}): Promise<{items: NativeStickerData[]}>
  addListener(event: 'callAction', fn: (e: {action: 'answer' | 'decline' | 'show'}) => void): Promise<PluginListenerHandle>
  addListener(event: 'openRoute', fn: (e: {route: string}) => void): Promise<PluginListenerHandle>
}

const plugin = registerPlugin<OnePairNative>('OnePairNative')

/** null on web, where these native capabilities don't exist. */
export const nativeBridge: OnePairNative | null = isNative ? plugin : null
