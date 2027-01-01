import {nativeBridge} from './native'
import {withSystemUi} from './platform'

const isWebpMagic = (b: Uint8Array) =>
  b.length >= 12 &&
  b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
  b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50

const isGifMagic = (b: Uint8Array) =>
  b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38

export const isAnimatedWebp = (bytes: Uint8Array): boolean => {
  if (!isWebpMagic(bytes)) return false
  const limit = Math.min(bytes.length - 4, 512)
  for (let i = 12; i < limit; i++) {
    if (bytes[i] === 0x41 && bytes[i + 1] === 0x4e && bytes[i + 2] === 0x49 && bytes[i + 3] === 0x4d) return true
  }
  return false
}

const loadImageDimensions = async (blob: Blob): Promise<{w: number; h: number}> => {
  try {
    const bmp = await createImageBitmap(blob)
    const out = {w: bmp.width, h: bmp.height}
    bmp.close()
    return out
  } catch {
    return await new Promise<{w: number; h: number}>((resolve, reject) => {
      const url = URL.createObjectURL(blob)
      const img = new Image()
      img.onload = () => {
        const w = img.naturalWidth || img.width || 512
        const h = img.naturalHeight || img.height || 512
        URL.revokeObjectURL(url)
        resolve({w, h})
      }
      img.onerror = () => {
        URL.revokeObjectURL(url)
        reject(new Error('Could not decode image'))
      }
      img.src = url
    })
  }
}

/** Reliable GIF detector using MIME type, filename extension, and GIF8 magic bytes. */
export const isGifBlob = async (blob: Blob): Promise<boolean> => {
  const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer())
  if (isGifMagic(head)) return true
  if (blob.type === 'image/gif') return true
  if (blob instanceof File && /\.gif$/i.test(blob.name)) return true
  return false
}

/** Detect animated GIF or animated WebP payloads so animations are preserved verbatim. */
export const isAnimatedMediaBlob = async (blob: Blob): Promise<{animated: boolean; mime: string}> => {
  if (await isGifBlob(blob)) return {animated: true, mime: 'image/gif'}
  const head = new Uint8Array(await blob.slice(0, 512).arrayBuffer())
  if (isAnimatedWebp(head)) return {animated: true, mime: 'image/webp'}
  return {animated: false, mime: blob.type || 'image/webp'}
}

/** Downscale + re-encode photos before sending; preserves GIFs verbatim so animations keep playing. */
export const compressImage = async (file: Blob, max = 1600, quality = 0.82): Promise<{blob: Blob; w: number; h: number}> => {
  if (await isGifBlob(file)) {
    const blob = file.type === 'image/gif' ? file : new Blob([file], {type: 'image/gif'})
    const {w, h} = await loadImageDimensions(blob)
    return {blob, w, h}
  }
  const bmp = await createImageBitmap(file)
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height))
  const w = Math.round(bmp.width * scale)
  const h = Math.round(bmp.height * scale)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h)
  bmp.close()
  const blob = await new Promise<Blob>((res, rej) => canvas.toBlob(b => (b ? res(b) : rej(new Error('encode failed'))), 'image/webp', quality))
  return {blob, w, h}
}

/** A reduced WebP that fits in `maxBytes`, for relaying a photo while the partner is offline. */
export const photoPreview = async (file: Blob, maxBytes: number): Promise<Blob | null> => {
  for (const [max, q] of [[1280, 0.74], [1080, 0.66], [800, 0.6], [600, 0.5]] as const) {
    const {blob} = await compressImage(file, max, q)
    if (blob.size <= maxBytes) return blob
  }
  return null
}

export const avatarFromFile = async (file: Blob) => {
  const {blob} = await compressImage(file, 160, 0.8)
  return new Promise<string>(res => {
    const r = new FileReader()
    r.onload = () => res(r.result as string)
    r.readAsDataURL(blob)
  })
}

export type StickerShape = 'rounded' | 'circle' | 'square'
export type StickerPalette = 'plum' | 'lilac' | 'rose' | 'midnight' | 'gold'

const encodeCanvas = (canvas: HTMLCanvasElement, quality = 0.88): Promise<Blob> =>
  new Promise((res, rej) => {
    canvas.toBlob(b => {
      if (b) return res(b)
      canvas.toBlob(p => (p ? res(p) : rej(new Error('encode failed'))), 'image/png')
    }, 'image/webp', quality)
  })

/** Convert an image/GIF into a WhatsApp/Telegram-style sticker; preserves GIF/animated WebP frames verbatim. */
export const compressSticker = async (
  file: Blob,
  opts?: {shape?: StickerShape; caption?: string}
): Promise<{blob: Blob; w: number; h: number; animated: boolean; mime: string}> => {
  const shape = opts?.shape ?? 'rounded'
  const caption = opts?.caption?.trim()
  const anim = await isAnimatedMediaBlob(file)
  if (anim.animated) {
    const limit = anim.mime === 'image/gif' ? 5 * 1024 * 1024 : 2.5 * 1024 * 1024
    if (file.size > limit) {
      throw new Error(anim.mime === 'image/gif' ? 'GIF is too large for a sticker (max 5 MB)' : 'Animated sticker is too large (max 2.5 MB)')
    }
    const bytes = new Uint8Array(await file.arrayBuffer())
    const blob = new Blob([bytes as BlobPart], {type: anim.mime})
    const {w, h} = await loadImageDimensions(blob)
    return {blob, w, h, animated: true, mime: anim.mime}
  }

  const bmp = await createImageBitmap(file)
  const size = 512
  const pad = 20
  const inner = size - pad * 2
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')!

  const clipPath = () => {
    ctx.beginPath()
    if (shape === 'circle') {
      ctx.arc(size / 2, size / 2, inner / 2, 0, Math.PI * 2)
    } else if (shape === 'rounded') {
      const r = 92
      const x = pad
      const y = pad
      ctx.roundRect(x, y, inner, inner, r)
    } else {
      ctx.rect(pad, pad, inner, inner)
    }
    ctx.closePath()
  }

  // Die-cut vinyl outline + soft shadow
  ctx.save()
  ctx.shadowColor = 'rgba(20, 12, 32, 0.28)'
  ctx.shadowBlur = 16
  ctx.shadowOffsetY = 6
  clipPath()
  ctx.fillStyle = '#fdfbff'
  ctx.fill()
  ctx.restore()

  // Clipped center-cropped image
  ctx.save()
  clipPath()
  ctx.clip()
  const srcSide = Math.min(bmp.width, bmp.height)
  const sx = (bmp.width - srcSide) / 2
  const sy = (bmp.height - srcSide) / 2
  ctx.drawImage(bmp, sx, sy, srcSide, srcSide, pad, pad, inner, inner)
  ctx.restore()
  bmp.close()

  // Crisp die-cut white border
  ctx.save()
  clipPath()
  ctx.strokeStyle = '#fdfbff'
  ctx.lineWidth = 14
  ctx.stroke()
  ctx.restore()

  if (caption) {
    ctx.save()
    ctx.font = '700 38px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const label = caption.slice(0, 28)
    const maxW = size - 64
    const textW = Math.min(maxW, ctx.measureText(label).width)
    const pillW = Math.max(120, textW + 46)
    const pillH = 66
    const px = (size - pillW) / 2
    const py = size - pillH - 28
    ctx.shadowColor = 'rgba(18, 12, 28, 0.35)'
    ctx.shadowBlur = 12
    ctx.shadowOffsetY = 4
    ctx.beginPath()
    ctx.roundRect(px, py, pillW, pillH, 33)
    ctx.fillStyle = '#1c1724'
    ctx.fill()
    ctx.lineWidth = 5
    ctx.strokeStyle = '#fdfbff'
    ctx.stroke()
    ctx.shadowColor = 'transparent'
    ctx.fillStyle = '#fdfbff'
    ctx.fillText(label, size / 2, py + pillH / 2 + 1, maxW)
    ctx.restore()
  }

  const blob = await encodeCanvas(canvas, 0.88)
  return {blob, w: size, h: size, animated: false, mime: blob.type || 'image/webp'}
}

const PALETTES: Record<StickerPalette, [string, string, string]> = {
  plum: ['#6b3fa0', '#965fd4', '#fdfbff'],
  lilac: ['#efe7fa', '#d8c5f4', '#2c1847'],
  rose: ['#b8427c', '#e06ea1', '#fdfbff'],
  midnight: ['#211538', '#48297a', '#f4effa'],
  gold: ['#f7e3b2', '#e9be63', '#2f1d06']
}

/** Render an offline illustrated badge sticker with an emoji and custom caption. */
export const renderTextSticker = async (opts: {emoji: string; text: string; palette: StickerPalette}): Promise<{blob: Blob; w: number; h: number}> => {
  const size = 512
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')!
  const [c1, c2, ink] = PALETTES[opts.palette]

  ctx.save()
  ctx.translate(size / 2, size / 2)
  ctx.rotate(-0.045)
  ctx.shadowColor = 'rgba(20, 12, 32, 0.28)'
  ctx.shadowBlur = 22
  ctx.shadowOffsetY = 10
  ctx.beginPath()
  ctx.roundRect(-210, -182, 420, 364, 72)
  ctx.fillStyle = '#fdfbff'
  ctx.fill()
  ctx.shadowColor = 'transparent'

  const grad = ctx.createLinearGradient(-192, -164, 192, 164)
  grad.addColorStop(0, c1)
  grad.addColorStop(1, c2)
  ctx.beginPath()
  ctx.roundRect(-192, -164, 384, 328, 58)
  ctx.fillStyle = grad
  ctx.fill()

  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = '144px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif'
  const text = opts.text.trim().slice(0, 28)
  ctx.fillText(opts.emoji || '💜', 0, text ? -44 : 6)

  if (text) {
    ctx.fillStyle = ink
    ctx.font = '800 44px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
    const words = text.split(/\s+/)
    const lines: string[] = []
    let line = ''
    for (const w of words) {
      const test = line ? `${line} ${w}` : w
      if (ctx.measureText(test).width > 320 && line) {
        lines.push(line)
        line = w
      } else {
        line = test
      }
    }
    if (line) lines.push(line)
    const shown = lines.slice(0, 2)
    const startY = shown.length === 1 ? 82 : 60
    shown.forEach((ln, idx) => ctx.fillText(ln, 0, startY + idx * 50, 336))
  }
  ctx.restore()

  const blob = await encodeCanvas(canvas, 0.9)
  return {blob, w: size, h: size}
}

export const pickFiles = (accept: string, multiple = false, capture?: 'user' | 'environment') =>
  withSystemUi(() => pickFilesRaw(accept, multiple, capture))

export const pickFolderFiles = () =>
  withSystemUi(
    () =>
      new Promise<File[]>(resolve => {
        const input = document.createElement('input')
        input.type = 'file'
        input.multiple = true
        input.setAttribute('webkitdirectory', '')
        input.setAttribute('directory', '')
        input.onchange = () => resolve(Array.from(input.files ?? []))
        input.addEventListener('cancel', () => resolve([]))
        const onFocus = () => setTimeout(() => !input.files?.length && resolve([]), 1500)
        window.addEventListener('focus', onFocus, {once: true})
        input.click()
      })
  )

/**
 * Normalize an imported WhatsApp/third-party sticker while preserving transparency,
 * animation, and exact silhouettes (never adds an unwanted border around WhatsApp stickers).
 */
export const normalizeImportedSticker = async (
  blob: Blob,
  bytes: Uint8Array
): Promise<{blob: Blob; mime: string; animated: boolean}> => {
  if (isWebpMagic(bytes) && bytes.byteLength <= 1_500_000) {
    return {
      blob: new Blob([bytes as BlobPart], {type: 'image/webp'}),
      mime: 'image/webp',
      animated: isAnimatedWebp(bytes)
    }
  }
  if (isGifMagic(bytes) && bytes.byteLength <= 2_000_000) {
    return {
      blob: new Blob([bytes as BlobPart], {type: 'image/gif'}),
      mime: 'image/gif',
      animated: true
    }
  }
  const bmp = await createImageBitmap(blob)
  const size = 512
  const scale = Math.min(size / bmp.width, size / bmp.height, 1)
  const w = Math.max(1, Math.round(bmp.width * scale))
  const h = Math.max(1, Math.round(bmp.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h)
  bmp.close()
  const out = await encodeCanvas(canvas, 0.88)
  return {blob: out, mime: out.type || 'image/webp', animated: false}
}

const pickFilesRaw = (accept: string, multiple: boolean, capture?: 'user' | 'environment') =>
  new Promise<File[]>(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.multiple = multiple
    if (capture) input.setAttribute('capture', capture)
    input.onchange = () => resolve(Array.from(input.files ?? []))
    input.addEventListener('cancel', () => resolve([]))
    // Fallback for WebViews that don't fire "cancel": resolve empty when focus returns without a selection.
    const onFocus = () => setTimeout(() => !input.files?.length && resolve([]), 1500)
    window.addEventListener('focus', onFocus, {once: true})
    input.click()
  })

const EXT_TO_MIME: Record<string, string> = {
  webp: 'image/webp',
  gif: 'image/gif',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  mp4: 'video/mp4',
  webm: 'video/webm',
  ogg: 'audio/ogg',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  pdf: 'application/pdf',
  zip: 'application/zip',
  txt: 'text/plain',
  json: 'application/json'
}

const MIME_TO_EXT: Record<string, string> = {
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/webm': 'webm',
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'text/plain': 'txt',
  'application/json': 'json'
}

export const inferMimeFromName = (name: string): string => {
  const m = name.toLowerCase().match(/\.([a-z0-9]+)$/)
  return (m && EXT_TO_MIME[m[1]]) || 'application/octet-stream'
}

export const ensureFileExtension = (name: string, mime: string): string => {
  const clean = (name || 'onepair-file').trim() || 'onepair-file'
  if (/\.[a-z0-9]{1,8}$/i.test(clean)) return clean
  const baseMime = mime.split(';')[0].trim().toLowerCase()
  const ext = MIME_TO_EXT[baseMime]
  return ext ? `${clean}.${ext}` : clean
}

const blobToB64 = (blob: Blob) =>
  new Promise<string>((res, rej) => {
    const r = new FileReader()
    r.onload = () => res((r.result as string).slice((r.result as string).indexOf(',') + 1))
    r.onerror = () => rej(r.error)
    r.readAsDataURL(blob)
  })

const SAVE_CHUNK_BYTES = 512 * 1024

/** Save a file to the device. On Android, streams 512 KB chunks through SAF so large files never hit WebView/bridge limits. */
export const saveBlob = (blob: Blob, name: string): Promise<boolean> =>
  withSystemUi(async () => {
    const mime = blob.type || inferMimeFromName(name) || 'application/octet-stream'
    const safeName = ensureFileExtension(name, mime)
    if (nativeBridge) {
      const {saved, id} = await nativeBridge.startSaveFile({name: safeName, mime})
      if (!saved || !id) return false
      try {
        if (blob.size === 0) {
          await nativeBridge.writeSaveChunk({id, data: '', done: true})
        } else {
          let offset = 0
          while (offset < blob.size) {
            const next = Math.min(blob.size, offset + SAVE_CHUNK_BYTES)
            const data = await blobToB64(blob.slice(offset, next))
            await nativeBridge.writeSaveChunk({id, data, done: next >= blob.size})
            offset = next
          }
        }
        return true
      } catch (e) {
        await nativeBridge.writeSaveChunk({id, abort: true}).catch(() => {})
        throw e
      }
    }
    const typed = blob.type ? blob : new Blob([blob], {type: mime})
    const a = document.createElement('a')
    a.href = URL.createObjectURL(typed)
    a.download = safeName
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
    return true
  })

export class VoiceRecorder {
  private rec: MediaRecorder | null = null
  private chunks: Blob[] = []
  private stream: MediaStream | null = null
  startedAt = 0

  async start() {
    this.stream = await withSystemUi(() => navigator.mediaDevices.getUserMedia({audio: {echoCancellation: true, noiseSuppression: true}}))
    const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find(m => MediaRecorder.isTypeSupported(m)) ?? ''
    this.rec = new MediaRecorder(this.stream, mime ? {mimeType: mime, audioBitsPerSecond: 32000} : undefined)
    this.chunks = []
    this.rec.ondataavailable = e => e.data.size && this.chunks.push(e.data)
    this.rec.start(250)
    this.startedAt = Date.now()
  }

  stop(): Promise<{blob: Blob; dur: number} | null> {
    return new Promise(resolve => {
      if (!this.rec) return resolve(null)
      const dur = (Date.now() - this.startedAt) / 1000
      this.rec.onstop = () => {
        this.stream?.getTracks().forEach(t => t.stop())
        resolve(dur < 0.6 ? null : {blob: new Blob(this.chunks, {type: this.rec!.mimeType}), dur})
      }
      this.rec.stop()
    })
  }

  cancel() {
    this.rec?.stop()
    this.stream?.getTracks().forEach(t => t.stop())
    this.rec = null
  }
}
