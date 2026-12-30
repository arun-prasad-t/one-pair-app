import {useEffect, useId, useMemo, useRef, useState} from 'react'
import {Camera, Clock, FolderDown, FolderOpen, Heart, Image as ImageIcon, Pencil, Plus, RefreshCw, Smile, Sparkles, Star, Trash2, X} from 'lucide-react'
import {MediaImg, Seg, Sheet} from './ui'
import {STICKERS} from '../lib/content'
import {compressSticker, isAnimatedMediaBlob, pickFiles, pickFolderFiles, renderTextSticker, type StickerPalette, type StickerShape} from '../lib/media'
import {nativeBridge, type NativeStickerFolder} from '../lib/native'
import {toast} from '../lib/notify'
import type {Space} from '../lib/space'
import {
  getImportedSticker,
  importFromNativeFolder,
  importStickerFiles,
  removeImportedPack,
  removeImportedSticker,
  useStickerLibrary,
  type ImportedSticker,
  type ImportProgress
} from '../lib/stickerLibrary'
import type {CustomSticker} from '../lib/types'
import {cx} from '../lib/util'

export type PackStickerDef = {
  id: string
  label: string
  emoji: string
  bg1: string
  bg2: string
  ink: string
  shape: 'pill' | 'heart' | 'cloud' | 'burst' | 'ticket'
}

export const LOVE_PACK: PackStickerDef[] = [
  {id: 'miss-you', label: 'Miss you', emoji: '🥺', bg1: '#6b3fa0', bg2: '#9a66da', ink: '#fdfbff', shape: 'cloud'},
  {id: 'big-hug', label: 'Big hug', emoji: '🫂', bg1: '#b8427c', bg2: '#e274a8', ink: '#fdfbff', shape: 'pill'},
  {id: 'love-u', label: 'Love you', emoji: '💜', bg1: '#592e91', bg2: '#8a52cf', ink: '#fdfbff', shape: 'heart'},
  {id: 'muah', label: 'Muah!', emoji: '😘', bg1: '#c64675', bg2: '#ed84a9', ink: '#fdfbff', shape: 'burst'},
  {id: 'good-morning', label: 'Morning!', emoji: '☀️', bg1: '#f9e3ad', bg2: '#f3c364', ink: '#3b2404', shape: 'cloud'},
  {id: 'good-night', label: 'Goodnight', emoji: '🌙', bg1: '#23163b', bg2: '#4e2f80', ink: '#f4effa', shape: 'pill'},
  {id: 'so-proud', label: 'So proud', emoji: '🥹', bg1: '#ede3fa', bg2: '#d2bcf3', ink: '#2c1747', shape: 'ticket'},
  {id: 'thinking-of-u', label: 'Thinking of u', emoji: '💭', bg1: '#4d3b9e', bg2: '#7a64d1', ink: '#fdfbff', shape: 'cloud'},
  {id: 'cuddle', label: 'Cuddle time', emoji: '🧸', bg1: '#f0d8c8', bg2: '#e1b598', ink: '#361f12', shape: 'pill'},
  {id: 'thank-you', label: 'Thank you', emoji: '🙏', bg1: '#e8dcf9', bg2: '#c9b0f0', ink: '#2a1545', shape: 'ticket'},
  {id: 'all-mine', label: 'My person', emoji: '🫶', bg1: '#7d348c', bg2: '#b856b3', ink: '#fdfbff', shape: 'heart'},
  {id: 'forever', label: 'Always', emoji: '✨', bg1: '#351b5e', bg2: '#6b3fa0', ink: '#fdfbff', shape: 'burst'}
]

export const VIBES_PACK: PackStickerDef[] = [
  {id: 'omw', label: 'On my way!', emoji: '🏃', bg1: '#4f46a8', bg2: '#7970d9', ink: '#fdfbff', shape: 'ticket'},
  {id: 'call-me', label: 'Call me?', emoji: '📞', bg1: '#6b3fa0', bg2: '#a470e0', ink: '#fdfbff', shape: 'pill'},
  {id: 'hungry', label: 'Feed me', emoji: '🍕', bg1: '#d9693b', bg2: '#f2995f', ink: '#fffaf5', shape: 'burst'},
  {id: 'coffee', label: 'Coffee?', emoji: '☕', bg1: '#e8d9cb', bg2: '#ceb096', ink: '#301e12', shape: 'cloud'},
  {id: 'lmao', label: 'Dead lol', emoji: '😂', bg1: '#f9e596', bg2: '#f2c74b', ink: '#362602', shape: 'burst'},
  {id: 'oops', label: 'Oopsie', emoji: '🤭', bg1: '#e9d6f2', bg2: '#d0abdf', ink: '#2f143e', shape: 'cloud'},
  {id: 'tired', label: 'So sleepy', emoji: '😴', bg1: '#282047', bg2: '#504282', ink: '#f2ecfa', shape: 'cloud'},
  {id: 'slay', label: 'Obsessed', emoji: '🔥', bg1: '#a63363', bg2: '#db5c74', ink: '#fdfbff', shape: 'burst'},
  {id: 'date-night', label: 'Date night?', emoji: '🍷', bg1: '#5e235c', bg2: '#9a3b82', ink: '#fdfbff', shape: 'ticket'},
  {id: 'drama', label: 'Spill tea', emoji: '👀', bg1: '#f1e4fc', bg2: '#d7bff2', ink: '#2b1544', shape: 'pill'},
  {id: 'brb', label: 'BRB soon', emoji: '⏳', bg1: '#3d3363', bg2: '#6a58a3', ink: '#f4effa', shape: 'ticket'},
  {id: 'yay', label: 'Let’s go!', emoji: '🎉', bg1: '#7038a8', bg2: '#c95e9d', ink: '#fdfbff', shape: 'burst'}
]

export const PACK_STICKERS: Record<string, PackStickerDef> = Object.fromEntries([...LOVE_PACK, ...VIBES_PACK].map(s => [s.id, s]))

const RECENT_KEY = 'onepair.recentStickers'

export const getRecentStickers = (): string[] => {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]')
    return Array.isArray(raw) ? raw.filter(x => typeof x === 'string').slice(0, 18) : []
  } catch {
    return []
  }
}

export const recordRecentSticker = (token: string) => {
  const next = [token, ...getRecentStickers().filter(t => t !== token)].slice(0, 18)
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {
    /* quota */
  }
}

/** Crisp offline vinyl-style SVG sticker card used in both the tray and chat bubbles. */
export const PackSticker = ({id, size = 132}: {id: string; size?: number}) => {
  const def = PACK_STICKERS[id]
  const uid = useId().replace(/:/g, '')
  if (!def) return <span style={{fontSize: 42}}>✨</span>
  const gid = `stk-${uid}`
  const isCompact = size <= 44

  let outerPath = 'M 18 32 Q 18 14 36 14 L 124 14 Q 142 14 142 32 L 142 110 Q 142 128 124 128 L 36 128 Q 18 128 18 110 Z'
  let transform = 'rotate(-2.5 80 71)'
  if (def.shape === 'heart') {
    outerPath = 'M 80 132 C 26 98 14 68 18 44 C 22 22 44 12 62 20 C 70 24 76 31 80 39 C 84 31 90 24 98 20 C 116 12 138 22 142 44 C 146 68 134 98 80 132 Z'
    transform = 'rotate(-1.5 80 72)'
  } else if (def.shape === 'cloud') {
    outerPath = 'M 38 120 Q 14 120 14 92 Q 14 70 30 62 Q 26 32 54 22 Q 72 14 88 26 Q 112 16 128 36 Q 146 46 144 74 Q 150 112 118 120 Z'
    transform = 'rotate(1.8 80 71)'
  } else if (def.shape === 'burst') {
    outerPath = 'M 80 10 L 96 28 L 120 20 L 122 44 L 146 52 L 136 74 L 148 96 L 124 106 L 120 130 L 96 124 L 80 140 L 64 124 L 40 130 L 36 106 L 12 96 L 24 74 L 14 52 L 38 44 L 40 20 L 64 28 Z'
    transform = ''
  } else if (def.shape === 'ticket') {
    outerPath = 'M 18 24 L 142 24 Q 148 24 148 30 L 148 56 Q 134 62 134 72 Q 134 82 148 88 L 148 114 Q 148 120 142 120 L 18 120 Q 12 120 12 114 L 12 88 Q 26 82 26 72 Q 26 62 12 56 L 12 30 Q 12 24 18 24 Z'
    transform = 'rotate(-2 80 72)'
  }

  return (
    <svg
      width={size}
      height={Math.round(size * 0.92)}
      viewBox="0 0 160 148"
      className="pack-sticker-svg"
      role="img"
      aria-label={def.label}
    >
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={def.bg1} />
          <stop offset="100%" stopColor={def.bg2} />
        </linearGradient>
      </defs>
      <g transform={transform}>
        <path d={outerPath} fill="#fdfbff" stroke="#fdfbff" strokeWidth="10" strokeLinejoin="round" />
        <path d={outerPath} fill={`url(#${gid})`} />
        <text
          x="80"
          y={isCompact ? '76' : def.shape === 'heart' ? '68' : '64'}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={isCompact ? '64' : '50'}
        >
          {def.emoji}
        </text>
        {!isCompact && (
          <text
            x="80"
            y={def.shape === 'heart' ? '95' : '103'}
            textAnchor="middle"
            dominantBaseline="central"
            fill={def.ink}
            fontFamily="var(--font)"
            fontWeight="800"
            fontSize={def.shape === 'heart' ? (def.label.length > 8 ? '12.5' : '14') : def.label.length > 10 ? '12.5' : '16'}
            letterSpacing="-0.02em"
          >
            {def.label}
          </text>
        )}
      </g>
    </svg>
  )
}

const MAKER_EMOJIS = ['💜', '🥰', '😂', '🥺', '🔥', '✨', '🎉', '😘', '👀', '🍕', '☕', '🌙', '🫂', '😭', '🤭', '🫶']
const BADGE_PALETTES: {id: StickerPalette; label: string; bg: string}[] = [
  {id: 'plum', label: 'Plum', bg: 'linear-gradient(135deg,#6b3fa0,#965fd4)'},
  {id: 'lilac', label: 'Lilac', bg: 'linear-gradient(135deg,#efe7fa,#d8c5f4)'},
  {id: 'rose', label: 'Rose', bg: 'linear-gradient(135deg,#b8427c,#e06ea1)'},
  {id: 'midnight', label: 'Midnight', bg: 'linear-gradient(135deg,#211538,#48297a)'},
  {id: 'gold', label: 'Gold', bg: 'linear-gradient(135deg,#f7e3b2,#e9be63)'}
]

export const StickerMakerSheet = ({
  open,
  onClose,
  space,
  onCreated,
  onOpenImport,
  initialFile,
  initialMode
}: {
  open: boolean
  onClose: () => void
  space: Space
  onCreated?: (item: CustomSticker, sendNow: boolean) => void
  onOpenImport?: () => void
  initialFile?: File | null
  initialMode?: 'photo' | 'badge'
}) => {
  const [mode, setMode] = useState<'photo' | 'badge'>(initialMode ?? 'badge')
  const [file, setFile] = useState<Blob | null>(initialFile ?? null)
  const [isAnimated, setIsAnimated] = useState(false)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [shape, setShape] = useState<StickerShape>('rounded')
  const [caption, setCaption] = useState('')
  const [emoji, setEmoji] = useState('💜')
  const [palette, setPalette] = useState<StickerPalette>('plum')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    if (initialFile) {
      setFile(initialFile)
      setMode('photo')
    } else if (initialMode) {
      setMode(initialMode)
    }
  }, [open, initialFile, initialMode])

  useEffect(() => {
    if (!file) {
      setIsAnimated(false)
      return
    }
    let live = true
    isAnimatedMediaBlob(file)
      .then(res => live && setIsAnimated(res.animated))
      .catch(() => live && setIsAnimated(false))
    return () => {
      live = false
    }
  }, [file])

  useEffect(() => {
    if (!open) return
    let live = true
    let url: string | null = null
    if (mode === 'photo' && file) {
      if (isAnimated) {
        url = URL.createObjectURL(file)
        setPreviewUrl(url)
      } else {
        compressSticker(file, {shape, caption})
          .then(({blob}) => {
            if (!live) return
            url = URL.createObjectURL(blob)
            setPreviewUrl(url)
          })
          .catch(() => {})
      }
    } else if (mode === 'badge') {
      renderTextSticker({emoji, text: caption, palette})
        .then(({blob}) => {
          if (!live) return
          url = URL.createObjectURL(blob)
          setPreviewUrl(url)
        })
        .catch(() => {})
    } else {
      setPreviewUrl(null)
    }
    return () => {
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [open, mode, file, isAnimated, shape, caption, emoji, palette])

  const pick = async (camera: boolean) => {
    const [f] = await pickFiles(camera ? 'image/*' : 'image/*,.gif,.webp', false, camera ? 'environment' : undefined)
    if (f) {
      setFile(f)
      setMode('photo')
    }
  }

  const save = async (sendNow: boolean) => {
    if (mode === 'photo' && !file) return
    if (mode === 'badge' && !caption.trim() && !emoji) return
    setBusy(true)
    try {
      const out =
        mode === 'photo'
          ? await compressSticker(file!, {shape, caption: isAnimated ? undefined : caption})
          : {...(await renderTextSticker({emoji, text: caption, palette})), animated: false, mime: 'image/webp'}
      const mediaId = await space.addMedia(out.blob, caption.trim() || (out.animated ? 'sticker.gif' : 'sticker.webp'))
      const item = space.addSticker(mediaId, out.mime || out.blob.type || 'image/webp', caption.trim() || undefined, out.animated ? shape : undefined)
      toast({title: sendNow ? 'Sticker saved & sent' : 'Added to your stickers'})
      setCaption('')
      setFile(null)
      onCreated?.(item, sendNow)
      onClose()
    } catch (e) {
      toast({title: 'Could not create sticker', body: (e as Error)?.message})
    } finally {
      setBusy(false)
    }
  }

  const canSave = !busy && (mode === 'photo' ? !!file : !!(caption.trim() || emoji))

  return (
    <Sheet open={open} onClose={onClose} title="Create sticker">
      <div className="col" style={{gap: 12}}>
        <Seg
          value={mode}
          onChange={setMode}
          options={[
            ['badge', <><Sparkles size={14} aria-hidden="true" /> Text badge</>],
            ['photo', <><ImageIcon size={14} aria-hidden="true" /> Photo / GIF</>]
          ]}
        />

        <div className="sticker-maker-preview" style={{position: 'relative'}}>
          {mode === 'photo' && isAnimated && previewUrl && (
            <span className="gif-badge preview">Animated GIF</span>
          )}
          {previewUrl ? (
            <img
              src={previewUrl}
              alt="Sticker preview"
              className={mode === 'photo' && isAnimated ? cx(`stk-shape-${shape}`) : undefined}
            />
          ) : (
            <div className="col center" style={{gap: 8, alignItems: 'center'}}>
              <ImageIcon size={28} className="muted" aria-hidden="true" />
              <div className="small muted">Pick a photo or GIF to turn into a sticker</div>
            </div>
          )}
        </div>

        {mode === 'photo' ? (
          <>
            <div className="row">
              <button type="button" className="btn sm ghost grow" onClick={() => pick(false)}>
                <ImageIcon size={15} aria-hidden="true" /> Gallery / GIF
              </button>
              <button type="button" className="btn sm ghost grow" onClick={() => pick(true)}>
                <Camera size={15} aria-hidden="true" /> Camera
              </button>
            </div>
            <div className="chips">
              {([
                ['rounded', 'Rounded'],
                ['circle', 'Circle'],
                ['square', isAnimated ? 'Original' : 'Square']
              ] as [StickerShape, string][]).map(([sh, label]) => (
                <button key={sh} type="button" className={cx('chip', shape === sh && 'on')} aria-pressed={shape === sh} onClick={() => setShape(sh)}>
                  {label}
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            <div className="emoji-picker">
              {MAKER_EMOJIS.map(e => (
                <button key={e} type="button" className={cx(emoji === e && 'on')} aria-pressed={emoji === e} onClick={() => setEmoji(e)}>
                  {e}
                </button>
              ))}
            </div>
            <div className="row" style={{justifyContent: 'center', gap: 10}}>
              {BADGE_PALETTES.map(p => (
                <button
                  key={p.id}
                  type="button"
                  className={cx('accent-dot', palette === p.id && 'on')}
                  style={{background: p.bg, width: 32, height: 32}}
                  aria-label={`${p.label} palette`}
                  aria-pressed={palette === p.id}
                  onClick={() => setPalette(p.id)}
                />
              ))}
            </div>
          </>
        )}

        <input
          className="input"
          placeholder={mode === 'badge' ? 'Sticker text (e.g. On my way!)' : isAnimated ? 'Label (optional)' : 'Caption (optional)'}
          value={caption}
          maxLength={28}
          onChange={e => setCaption(e.target.value)}
        />

        <div className="row">
          <button type="button" className="btn ghost grow" disabled={!canSave} onClick={() => save(false)}>
            Save only
          </button>
          <button type="button" className="btn grow" disabled={!canSave} onClick={() => save(true)}>
            {busy ? 'Creating…' : 'Save & send'}
          </button>
        </div>
        {onOpenImport && (
          <button type="button" className="btn sm outline block" onClick={() => (onClose(), onOpenImport())}>
            <FolderDown size={15} aria-hidden="true" /> Import from WhatsApp
          </button>
        )}
        <div className="tiny muted center">Custom stickers sync privately between your two devices.</div>
      </div>
    </Sheet>
  )
}

export const WhatsAppImportSheet = ({open, onClose, onDone}: {open: boolean; onClose: () => void; onDone?: (added: number) => void}) => {
  const library = useStickerLibrary()
  const [folders, setFolders] = useState<NativeStickerFolder[]>([])
  const [progress, setProgress] = useState<ImportProgress | null>(null)
  const [busy, setBusy] = useState(false)
  const [statusNote, setStatusNote] = useState('')
  const abortRef = useRef<AbortController | null>(null)

  const loadFolders = () => {
    if (!nativeBridge) return
    nativeBridge
      .getStickerFolders()
      .then(r => setFolders(r.folders))
      .catch(() => {})
  }

  useEffect(() => {
    if (open) {
      loadFolders()
      setStatusNote('')
    } else {
      abortRef.current?.abort()
    }
  }, [open])

  const packs = useMemo(() => {
    const counts = new Map<string, number>()
    for (const s of library) counts.set(s.pack, (counts.get(s.pack) ?? 0) + 1)
    return [...counts.entries()].sort((a, b) => b[1] - a[1])
  }, [library])

  const runJob = async (fn: (signal: AbortSignal) => Promise<ImportProgress>) => {
    const ac = new AbortController()
    abortRef.current = ac
    setBusy(true)
    setStatusNote('')
    setProgress({done: 0, total: 0, added: 0, skipped: 0})
    try {
      const res = await fn(ac.signal)
      const msg =
        res.total === 0
          ? 'No stickers found in that selection.'
          : res.added > 0
            ? `Imported ${res.added} new sticker${res.added === 1 ? '' : 's'}${res.skipped ? ` (${res.skipped} already saved or skipped)` : ''}.`
            : `All ${res.skipped} sticker${res.skipped === 1 ? '' : 's'} already in your library.`
      setStatusNote(msg)
      toast({title: res.added > 0 ? `Imported ${res.added} stickers` : 'Up to date', body: res.skipped ? `${res.skipped} skipped / duplicate` : undefined})
      if (res.added > 0) onDone?.(res.added)
    } catch (e) {
      const err = (e as Error)?.message || 'Could not import stickers'
      setStatusNote(err)
      toast({title: 'Import failed', body: err})
    } finally {
      abortRef.current = null
      setBusy(false)
      loadFolders()
    }
  }

  const pickNative = async (source: 'whatsapp' | 'whatsapp_business' | 'custom') => {
    if (!nativeBridge) return
    try {
      const picked = await nativeBridge.pickStickerFolder({source})
      if (!picked.granted || !picked.treeUri) return
      await runJob(sig => importFromNativeFolder(picked.treeUri!, picked.label || 'WhatsApp Stickers', p => setProgress({...p}), sig))
    } catch (e) {
      toast({title: 'Folder access failed', body: (e as Error)?.message})
    }
  }

  const syncSavedFolder = (f: NativeStickerFolder) =>
    runJob(sig => importFromNativeFolder(f.treeUri, f.label || 'WhatsApp Stickers', p => setProgress({...p}), sig))

  const pickWebFolder = async () => {
    const files = await pickFolderFiles()
    if (!files.length) return
    await runJob(sig => importStickerFiles(files, 'WhatsApp Stickers', p => setProgress({...p}), sig))
  }

  const pickMultiFiles = async () => {
    const files = await pickFiles('image/webp,image/png,image/gif,application/zip,.webp,.wastickers,.zip', true)
    if (!files.length) return
    await runJob(sig => importStickerFiles(files, 'WhatsApp Stickers', p => setProgress({...p}), sig))
  }

  const pct = progress && progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0

  return (
    <Sheet open={open} onClose={onClose} title="Import WhatsApp stickers">
      <div className="col" style={{gap: 12}}>
        {busy && progress && (
          <div className="card tight flat" style={{background: 'var(--accent-soft)', borderColor: 'var(--accent-border)'}}>
            <div className="row between" style={{marginBottom: 6}}>
              <span className="small" style={{fontWeight: 650}}>
                {progress.total > 0 ? `Importing ${progress.done} / ${progress.total}…` : 'Scanning sticker folder…'}
              </span>
              <button type="button" className="tiny" style={{color: 'var(--bad)', fontWeight: 700}} onClick={() => abortRef.current?.abort()}>
                Stop
              </button>
            </div>
            <div className="wa-progress-bar">
              <i style={{width: `${pct}%`}} />
            </div>
            <div className="tiny muted tabular" style={{marginTop: 5}}>
              {progress.added} added · {progress.skipped} duplicates/skipped
            </div>
          </div>
        )}

        {!busy && statusNote && (
          <div className="card tight flat small" style={{background: 'var(--surface-2)'}}>
            {statusNote}
          </div>
        )}

        {nativeBridge ? (
          <>
            {folders.length > 0 && (
              <div className="col" style={{gap: 8}}>
                <span className="card-eyebrow">Connected folders</span>
                {folders.map(f => (
                  <div key={f.treeUri} className="wa-pack-row">
                    <FolderOpen size={17} className="accent-text" aria-hidden="true" />
                    <div className="grow" style={{minWidth: 0}}>
                      <div className="small ellipsis" style={{fontWeight: 600}}>{f.label}</div>
                      <div className="tiny muted">{f.source === 'whatsapp_business' ? 'WhatsApp Business' : f.source === 'whatsapp' ? 'WhatsApp' : 'Custom folder'}</div>
                    </div>
                    <button type="button" className="btn sm outline" disabled={busy} onClick={() => syncSavedFolder(f)}>
                      <RefreshCw size={13} aria-hidden="true" /> Sync new
                    </button>
                  </div>
                ))}
              </div>
            )}

            <button type="button" className="btn block" disabled={busy} onClick={() => pickNative('whatsapp')}>
              <FolderDown size={17} aria-hidden="true" /> Import WhatsApp folder
            </button>
            <div className="row" style={{gap: 8}}>
              <button type="button" className="btn sm ghost grow" disabled={busy} onClick={() => pickNative('whatsapp_business')}>
                WA Business
              </button>
              <button type="button" className="btn sm ghost grow" disabled={busy} onClick={() => pickNative('custom')}>
                Other folder
              </button>
            </div>
            <div className="wa-path-box">
              <div className="tiny" style={{fontWeight: 650, marginBottom: 2}}>Where Android keeps your WhatsApp stickers:</div>
              <div className="tiny muted mono">Android › media › com.whatsapp › WhatsApp › Media › WhatsApp Stickers</div>
              <div className="tiny muted" style={{marginTop: 4}}>
                Tap <b>Use this folder</b> once to import every static & animated sticker — new stickers sync in 1 tap later.
              </div>
            </div>
          </>
        ) : (
          <button type="button" className="btn block" disabled={busy} onClick={pickWebFolder}>
            <FolderDown size={17} aria-hidden="true" /> Choose sticker folder
          </button>
        )}

        <button type="button" className="btn ghost block" disabled={busy} onClick={pickMultiFiles}>
          <ImageIcon size={16} aria-hidden="true" /> Pick files or .wastickers pack
        </button>

        {packs.length > 0 && (
          <div className="col" style={{gap: 6, marginTop: 4}}>
            <span className="card-eyebrow">Your imported library ({library.length})</span>
            {packs.map(([packName, count]) => (
              <div key={packName} className="wa-pack-row">
                <div className="grow" style={{minWidth: 0}}>
                  <div className="small ellipsis" style={{fontWeight: 600}}>{packName}</div>
                  <div className="tiny muted tabular">{count} {count === 1 ? 'sticker' : 'stickers'}</div>
                </div>
                <button
                  type="button"
                  className="icon-btn plain"
                  style={{width: 34, height: 34, color: 'var(--bad)'}}
                  disabled={busy}
                  aria-label={`Remove pack ${packName}`}
                  onClick={() => {
                    if (confirm(`Remove "${packName}" (${count} stickers) from your tray? Sent chat stickers stay safe.`)) {
                      removeImportedPack(packName)
                    }
                  }}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="tiny muted center">
          Stickers stay local in your library (zero bloat). Each sticker transfers to your pair automatically when you send it.
        </div>
      </div>
    </Sheet>
  )
}

type TrayTab = 'recent' | 'wa' | 'custom' | 'love' | 'vibes' | 'emoji'

const WA_PAGE = 40

export const StickerTray = ({
  space,
  version,
  onSendEmoji,
  onSendPack,
  onSendCustom,
  onSendImported,
  onOpenMaker,
  onOpenImport
}: {
  space: Space
  version: number
  onSendEmoji: (emoji: string) => void
  onSendPack: (def: PackStickerDef) => void
  onSendCustom: (item: CustomSticker) => void
  onSendImported: (item: ImportedSticker) => void
  onOpenMaker: () => void
  onOpenImport: () => void
}) => {
  const customList = useMemo(() => [...space.stickers.values()].sort((a, b) => b.ts - a.ts), [space, version])
  const imported = useStickerLibrary()
  const recents = useMemo(() => getRecentStickers(), [version])
  const [tab, setTab] = useState<TrayTab>(() => (recents.length > 0 ? 'recent' : imported.length > 0 ? 'wa' : customList.length > 0 ? 'custom' : 'love'))
  const [managing, setManaging] = useState(false)
  const [waFilter, setWaFilter] = useState<string>('all')
  const [waShown, setWaShown] = useState(WA_PAGE)

  useEffect(() => {
    setWaShown(WA_PAGE)
  }, [waFilter, tab])

  const waPacks = useMemo(() => {
    const names = new Set<string>()
    for (const s of imported) names.add(s.pack)
    return [...names]
  }, [imported])

  const hasAnimated = useMemo(() => imported.some(s => s.animated), [imported])

  const waFiltered = useMemo(() => {
    if (waFilter === 'all') return imported
    if (waFilter === 'anim') return imported.filter(s => s.animated)
    return imported.filter(s => s.pack === waFilter)
  }, [imported, waFilter])

  const tabs: {id: TrayTab; label: string; icon: typeof Heart}[] = [
    {id: 'recent', label: 'Recent', icon: Clock},
    {id: 'wa', label: 'WA', icon: FolderDown},
    {id: 'custom', label: 'Yours', icon: Star},
    {id: 'love', label: 'Love', icon: Heart},
    {id: 'vibes', label: 'Vibes', icon: Sparkles},
    {id: 'emoji', label: 'Emoji', icon: Smile}
  ]

  const renderRecentItem = (tok: string) => {
    if (tok.startsWith('pack:')) {
      const id = tok.slice(5)
      const def = PACK_STICKERS[id]
      if (!def) return null
      return (
        <button key={tok} type="button" className="sticker-cell" onClick={() => onSendPack(def)} aria-label={def.label}>
          <PackSticker id={def.id} size={74} />
        </button>
      )
    }
    if (tok.startsWith('custom:')) {
      const item = space.stickers.get(tok.slice(7))
      if (!item) return null
      return (
        <button key={tok} type="button" className="sticker-cell" onClick={() => onSendCustom(item)} aria-label={item.label || 'Custom sticker'}>
          <span className="custom-stk-wrap">
            <MediaImg id={item.mediaId} className={cx('custom-stk-thumb', item.shape && `stk-shape-${item.shape}`)} />
            {item.mime === 'image/gif' && <span className="stk-gif-tag">GIF</span>}
          </span>
        </button>
      )
    }
    if (tok.startsWith('imp:')) {
      const item = getImportedSticker(tok.slice(4))
      if (!item) return null
      return (
        <button key={tok} type="button" className="sticker-cell" onClick={() => onSendImported(item)} aria-label={item.label || item.pack}>
          <MediaImg id={item.mediaId} className="wa-stk-thumb" />
        </button>
      )
    }
    return (
      <button key={tok} type="button" className="sticker-cell emoji" onClick={() => onSendEmoji(tok)}>
        {tok}
      </button>
    )
  }

  const onTrayScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (tab !== 'wa' || waShown >= waFiltered.length) return
    const el = e.currentTarget
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 180) {
      setWaShown(n => n + WA_PAGE)
    }
  }

  return (
    <div className="sticker-tray" role="region" aria-label="Stickers and emoji">
      <div className="sticker-tabs">
        <div className="sticker-tab-list">
          {tabs.map(t => {
            const Icon = t.icon
            const iconOnly = t.id === 'recent' || t.id === 'emoji'
            return (
              <button
                key={t.id}
                type="button"
                className={cx('sticker-tab', tab === t.id && 'on', iconOnly && 'icon-only')}
                aria-label={t.label}
                aria-pressed={tab === t.id}
                onClick={() => (setTab(t.id), setManaging(false))}
              >
                <Icon size={15} aria-hidden="true" />
                {!iconOnly && <span>{t.label}</span>}
              </button>
            )
          })}
        </div>
        <button type="button" className="sticker-add-btn" onClick={onOpenMaker} aria-label="Add or import sticker">
          <Plus size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="sticker-scroll" onScroll={onTrayScroll}>
        {tab === 'recent' && (
          recents.length === 0 ? (
            <div className="tiny muted center" style={{padding: '28px 16px'}}>
              Stickers and emojis you send appear here for quick access.
            </div>
          ) : (
            <div className="sticker-grid pack">{recents.map(renderRecentItem)}</div>
          )
        )}

        {tab === 'wa' && (
          imported.length === 0 ? (
            <div className="wa-empty">
              <div className="empty-ico" aria-hidden="true">
                <FolderDown size={22} />
              </div>
              <div className="small" style={{fontWeight: 650}}>Your WhatsApp stickers</div>
              <div className="tiny muted" style={{maxWidth: 260}}>
                Import your entire WhatsApp sticker collection (static & animated WebP) or .wastickers packs.
              </div>
              <button type="button" className="btn sm" onClick={onOpenImport}>
                <FolderDown size={15} aria-hidden="true" /> Import from WhatsApp
              </button>
            </div>
          ) : (
            <>
              <div className="wa-filter-bar">
                <button type="button" className={cx('chip wa-chip', waFilter === 'all' && 'on')} onClick={() => setWaFilter('all')}>
                  All ({imported.length})
                </button>
                {hasAnimated && (
                  <button type="button" className={cx('chip wa-chip', waFilter === 'anim' && 'on')} onClick={() => setWaFilter('anim')}>
                    Animated
                  </button>
                )}
                {waPacks.length > 1 &&
                  waPacks.map(p => (
                    <button key={p} type="button" className={cx('chip wa-chip', waFilter === p && 'on')} onClick={() => setWaFilter(p)}>
                      {p}
                    </button>
                  ))}
                <button type="button" className="chip wa-chip on" onClick={onOpenImport}>
                  <Plus size={12} aria-hidden="true" /> Import
                </button>
                <button type="button" className="tiny accent-text" style={{fontWeight: 600, flexShrink: 0, paddingInline: 6}} onClick={() => setManaging(m => !m)}>
                  {managing ? 'Done' : 'Edit'}
                </button>
              </div>
              <div className="sticker-grid pack">
                {waFiltered.slice(0, waShown).map(item => (
                  <div key={item.id} className="sticker-cell-wrap">
                    <button
                      type="button"
                      className="sticker-cell"
                      onClick={() => !managing && onSendImported(item)}
                      aria-label={item.label || `${item.pack} sticker`}
                    >
                      <MediaImg id={item.mediaId} className="wa-stk-thumb" />
                    </button>
                    {managing && (
                      <button
                        type="button"
                        className="sticker-del"
                        aria-label="Remove sticker"
                        onClick={() => removeImportedSticker(item.id)}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {waShown < waFiltered.length && (
                <div className="tiny muted center" style={{paddingBlock: 10}}>
                  Showing {waShown} of {waFiltered.length} — scroll for more
                </div>
              )}
            </>
          )
        )}

        {tab === 'custom' && (
          <>
            {customList.length > 0 && (
              <div className="row between" style={{padding: '0 4px 6px'}}>
                <span className="tiny muted">{customList.length} custom {customList.length === 1 ? 'sticker' : 'stickers'}</span>
                <button type="button" className="tiny accent-text" style={{fontWeight: 600}} onClick={() => setManaging(m => !m)}>
                  {managing ? 'Done' : <span className="row" style={{gap: 3}}><Pencil size={11} aria-hidden="true" /> Edit</span>}
                </button>
              </div>
            )}
            <div className="sticker-grid pack">
              <button type="button" className="sticker-cell create" onClick={onOpenMaker} aria-label="Create custom sticker">
                <Plus size={22} aria-hidden="true" />
                <span>Create</span>
              </button>
              {customList.map(item => (
                <div key={item.id} className="sticker-cell-wrap">
                  <button type="button" className="sticker-cell" onClick={() => !managing && onSendCustom(item)} aria-label={item.label || 'Custom sticker'}>
                    <span className="custom-stk-wrap">
                      <MediaImg id={item.mediaId} className={cx('custom-stk-thumb', item.shape && `stk-shape-${item.shape}`)} />
                      {item.mime === 'image/gif' && <span className="stk-gif-tag">GIF</span>}
                    </span>
                  </button>
                  {managing && (
                    <button
                      type="button"
                      className="sticker-del"
                      aria-label={`Remove ${item.label || 'sticker'}`}
                      onClick={() => space.removeSticker(item.id)}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </>
        )}

        {tab === 'love' && (
          <div className="sticker-grid pack">
            {LOVE_PACK.map(def => (
              <button key={def.id} type="button" className="sticker-cell" onClick={() => onSendPack(def)} aria-label={def.label}>
                <PackSticker id={def.id} size={76} />
              </button>
            ))}
          </div>
        )}

        {tab === 'vibes' && (
          <div className="sticker-grid pack">
            {VIBES_PACK.map(def => (
              <button key={def.id} type="button" className="sticker-cell" onClick={() => onSendPack(def)} aria-label={def.label}>
                <PackSticker id={def.id} size={76} />
              </button>
            ))}
          </div>
        )}

        {tab === 'emoji' && (
          <div className="sticker-grid emoji">
            {STICKERS.map(e => (
              <button key={e} type="button" className="sticker-cell emoji" onClick={() => onSendEmoji(e)}>
                {e}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
