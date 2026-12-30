import {useSyncExternalStore} from 'react'
import {hasMedia, idbGet, idbPut, putMedia} from './idb'
import {normalizeImportedSticker} from './media'
import {nativeBridge} from './native'
import {fromB64} from './util'

const KV_KEY = 'sticker-library-v1'
const BATCH_SIZE = 12

export type ImportedSticker = {
  id: string // 'wa-' + hash.slice(0, 16)
  mediaId: string // matches id so media store keys are deterministic & deduped
  hash: string
  mime: string
  pack: string
  label?: string
  animated?: boolean
  srcKey?: string // uri + '|' + size for instant skip on re-sync
  ts: number
}

export type ImportProgress = {
  done: number
  total: number
  added: number
  skipped: number
}

let list: ImportedSticker[] = []
let loaded = false
let loadPromise: Promise<void> | null = null
const listeners = new Set<() => void>()

const emit = () => listeners.forEach(fn => fn())

const persist = () => idbPut('kv', KV_KEY, list).catch(() => {})

export const ensureStickerLibrary = (): Promise<void> => {
  if (loaded) return Promise.resolve()
  if (loadPromise) return loadPromise
  loadPromise = idbGet<ImportedSticker[]>('kv', KV_KEY)
    .then(stored => {
      if (Array.isArray(stored)) list = stored
      loaded = true
      emit()
    })
    .catch(() => {
      loaded = true
      emit()
    })
  return loadPromise
}

export const useStickerLibrary = (): ImportedSticker[] => {
  if (!loaded && !loadPromise) ensureStickerLibrary()
  return useSyncExternalStore(
    fn => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    () => list
  )
}

export const getImportedSticker = (id: string) => list.find(s => s.id === id)

export const removeImportedSticker = async (id: string) => {
  await ensureStickerLibrary()
  list = list.filter(s => s.id !== id)
  await persist()
  emit()
}

export const removeImportedPack = async (pack: string) => {
  await ensureStickerLibrary()
  list = list.filter(s => s.pack !== pack)
  await persist()
  emit()
}

const cleanPackName = (raw: string, fallback = 'WhatsApp Stickers') => {
  const s = raw.replace(/\.(wastickers|zip)$/i, '').replace(/[_-]+/g, ' ').trim()
  return s ? s.slice(0, 40) : fallback
}

const isImageName = (name: string) => {
  const lower = name.toLowerCase()
  return !lower.startsWith('.') && (lower.endsWith('.webp') || lower.endsWith('.png') || lower.endsWith('.gif') || lower.endsWith('.jpg') || lower.endsWith('.jpeg'))
}

const sha256Hex = async (bytes: Uint8Array): Promise<string> => {
  const dig = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
  return Array.from(new Uint8Array(dig), b => b.toString(16).padStart(2, '0')).join('')
}

const inflateRaw = async (data: Uint8Array): Promise<Uint8Array> => {
  const ds = new DecompressionStream('deflate-raw')
  const writer = ds.writable.getWriter()
  writer.write(data as BufferSource)
  writer.close()
  const buf = await new Response(ds.readable).arrayBuffer()
  return new Uint8Array(buf)
}

type ZipEntry = {name: string; bytes: Uint8Array; pack: string}

/** Lightweight offline ZIP / .wastickers extractor using Central Directory + native DecompressionStream. */
const extractZipStickers = async (file: File): Promise<{pack: string; entries: ZipEntry[]}> => {
  const buf = new Uint8Array(await file.arrayBuffer())
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let pack = cleanPackName(file.name, 'WhatsApp Pack')
  const entries: ZipEntry[] = []

  // Locate End of Central Directory (0x06054b50) scanning backwards from the tail.
  let eocd = -1
  const minOff = Math.max(0, buf.length - 65557)
  for (let i = buf.length - 22; i >= minOff; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return {pack, entries}

  const totalEntries = view.getUint16(eocd + 10, true)
  let off = view.getUint32(eocd + 16, true)
  const dec = new TextDecoder('utf-8')

  const rawEntries: {name: string; method: number; compSize: number; localOff: number}[] = []
  for (let i = 0; i < totalEntries && off + 46 <= buf.length; i++) {
    if (view.getUint32(off, true) !== 0x02014b50) break
    const method = view.getUint16(off + 10, true)
    const compSize = view.getUint32(off + 20, true)
    const nameLen = view.getUint16(off + 28, true)
    const extraLen = view.getUint16(off + 30, true)
    const commentLen = view.getUint16(off + 32, true)
    const localOff = view.getUint32(off + 42, true)
    const name = dec.decode(buf.subarray(off + 46, off + 46 + nameLen))
    rawEntries.push({name, method, compSize, localOff})
    off += 46 + nameLen + extraLen + commentLen
  }

  const readEntry = async (re: (typeof rawEntries)[number]): Promise<Uint8Array | null> => {
    if (re.localOff + 30 > buf.length || view.getUint32(re.localOff, true) !== 0x04034b50) return null
    const lName = view.getUint16(re.localOff + 26, true)
    const lExtra = view.getUint16(re.localOff + 28, true)
    const start = re.localOff + 30 + lName + lExtra
    const slice = buf.subarray(start, start + re.compSize)
    if (re.method === 0) return slice
    if (re.method === 8) {
      if (typeof DecompressionStream === 'undefined') return null
      return await inflateRaw(slice)
    }
    return null
  }

  // Check for WhatsApp Sticker Maker `title.txt` pack name.
  for (const re of rawEntries) {
    const base = re.name.split('/').pop()?.toLowerCase()
    if (base === 'title.txt') {
      const b = await readEntry(re).catch(() => null)
      if (b) {
        const title = dec.decode(b).trim()
        if (title) pack = cleanPackName(title, pack)
      }
      break
    }
  }

  for (const re of rawEntries) {
    if (re.name.endsWith('/')) continue
    const base = re.name.split('/').pop() ?? ''
    if (!base || base.startsWith('.') || base.startsWith('__MACOSX') || !isImageName(base)) continue
    // Skip tiny tray icon inside .wastickers packs when named tray.*
    if (/^tray\.(png|webp|jpg)$/i.test(base)) continue
    const bytes = await readEntry(re).catch(() => null)
    if (!bytes || bytes.length === 0 || bytes.length > 2_500_000) continue
    entries.push({name: base, bytes, pack})
  }

  return {pack, entries}
}

/**
 * Bulk-import all static & animated stickers from a persisted Android SAF folder URI
 * (e.g. `WhatsApp Stickers`), skipping already-synced items in O(1).
 */
export const importFromNativeFolder = async (
  treeUri: string,
  defaultPack: string,
  onProgress?: (p: ImportProgress) => void,
  signal?: AbortSignal
): Promise<ImportProgress> => {
  if (!nativeBridge) throw new Error('Native folder access requires the Android app')
  await ensureStickerLibrary()

  const {files} = await nativeBridge.listStickerFolder({treeUri})
  const existingHashes = new Set(list.map(s => s.hash))
  const existingSrc = new Set(list.map(s => s.srcKey).filter(Boolean) as string[])
  const prog: ImportProgress = {done: 0, total: files.length, added: 0, skipped: 0}
  onProgress?.({...prog})

  const todo = files.filter(f => {
    const sk = `${f.uri}|${f.size}`
    if (existingSrc.has(sk)) {
      prog.done++
      prog.skipped++
      return false
    }
    return true
  })
  onProgress?.({...prog})

  const addedItems: ImportedSticker[] = []
  let sincePersist = 0

  for (let i = 0; i < todo.length; i += BATCH_SIZE) {
    if (signal?.aborted) break
    const batch = todo.slice(i, i + BATCH_SIZE)
    const {items} = await nativeBridge.readStickerBatch({
      items: batch.map(f => ({uri: f.uri, name: f.name, mime: f.mime, pack: f.pack || defaultPack}))
    })
    const metaByUri = new Map(batch.map(b => [b.uri, b]))
    for (const item of items) {
      if (signal?.aborted) break
      const meta = metaByUri.get(item.uri)
      const srcKey = meta ? `${meta.uri}|${meta.size}` : item.uri
      if (existingHashes.has(item.hash)) {
        prog.skipped++
        prog.done++
        continue
      }
      const bytes = fromB64(item.data)
      const mediaId = `wa-${item.hash.slice(0, 16)}`
      if (!(await hasMedia(mediaId))) {
        await putMedia(mediaId, new Blob([bytes as BlobPart], {type: item.mime}), item.name)
      }
      const entry: ImportedSticker = {
        id: mediaId,
        mediaId,
        hash: item.hash,
        mime: item.mime,
        pack: cleanPackName(item.pack || defaultPack, defaultPack),
        animated: item.animated,
        srcKey,
        ts: Date.now() + addedItems.length
      }
      existingHashes.add(item.hash)
      existingSrc.add(srcKey)
      addedItems.push(entry)
      prog.added++
      prog.done++
      sincePersist++
    }
    // Account for any unreadable items omitted by readStickerBatch
    const unaccounted = batch.length - items.length
    if (unaccounted > 0) {
      prog.done += unaccounted
      prog.skipped += unaccounted
    }

    if (addedItems.length > 0 && (sincePersist >= 24 || i + BATCH_SIZE >= todo.length || signal?.aborted)) {
      list = [...addedItems.reverse(), ...list]
      addedItems.length = 0
      sincePersist = 0
      await persist()
      emit()
    }
    onProgress?.({...prog})
  }

  if (addedItems.length > 0) {
    list = [...addedItems.reverse(), ...list]
    await persist()
    emit()
  }
  onProgress?.({...prog})
  return prog
}

/**
 * Import stickers from multiple selected files, a desktop folder (`webkitdirectory`),
 * or WhatsApp `.wastickers` / `.zip` sticker pack archives.
 */
export const importStickerFiles = async (
  files: File[],
  defaultPack = 'WhatsApp Stickers',
  onProgress?: (p: ImportProgress) => void,
  signal?: AbortSignal
): Promise<ImportProgress> => {
  await ensureStickerLibrary()
  const existingHashes = new Set(list.map(s => s.hash))

  type WorkItem = {name: string; pack: string; getBytes: () => Promise<Uint8Array>}
  const work: WorkItem[] = []

  for (const f of files) {
    const lower = f.name.toLowerCase()
    if (lower.endsWith('.wastickers') || lower.endsWith('.zip')) {
      const {entries} = await extractZipStickers(f)
      for (const e of entries) {
        work.push({name: e.name, pack: e.pack, getBytes: async () => e.bytes})
      }
    } else if (isImageName(f.name)) {
      const rel = (f as File & {webkitRelativePath?: string}).webkitRelativePath || ''
      const parts = rel.split('/').filter(Boolean)
      const pack = parts.length >= 2 ? cleanPackName(parts[parts.length - 2], defaultPack) : cleanPackName(defaultPack)
      work.push({name: f.name, pack, getBytes: async () => new Uint8Array(await f.arrayBuffer())})
    }
  }

  const prog: ImportProgress = {done: 0, total: work.length, added: 0, skipped: 0}
  onProgress?.({...prog})
  const addedItems: ImportedSticker[] = []
  let sincePersist = 0

  for (let i = 0; i < work.length; i++) {
    if (signal?.aborted) break
    const w = work[i]
    try {
      const bytes = await w.getBytes()
      if (!bytes.length || bytes.length > 2_500_000) {
        prog.skipped++
        prog.done++
        onProgress?.({...prog})
        continue
      }
      const hash = await sha256Hex(bytes)
      if (existingHashes.has(hash)) {
        prog.skipped++
        prog.done++
        onProgress?.({...prog})
        continue
      }
      const mimeGuess = w.name.toLowerCase().endsWith('.gif') ? 'image/gif' : w.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/webp'
      const norm = await normalizeImportedSticker(new Blob([bytes as BlobPart], {type: mimeGuess}), bytes)
      const mediaId = `wa-${hash.slice(0, 16)}`
      if (!(await hasMedia(mediaId))) {
        await putMedia(mediaId, norm.blob, w.name)
      }
      const entry: ImportedSticker = {
        id: mediaId,
        mediaId,
        hash,
        mime: norm.mime,
        pack: w.pack,
        animated: norm.animated,
        ts: Date.now() + addedItems.length
      }
      existingHashes.add(hash)
      addedItems.push(entry)
      prog.added++
      prog.done++
      sincePersist++
    } catch {
      prog.skipped++
      prog.done++
    }

    if (addedItems.length > 0 && (sincePersist >= 20 || i === work.length - 1 || signal?.aborted)) {
      list = [...addedItems.reverse(), ...list]
      addedItems.length = 0
      sincePersist = 0
      await persist()
      emit()
    }
    onProgress?.({...prog})
  }

  if (addedItems.length > 0) {
    list = [...addedItems.reverse(), ...list]
    await persist()
    emit()
  }
  onProgress?.({...prog})
  return prog
}
