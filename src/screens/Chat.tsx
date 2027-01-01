import {memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {
  BookmarkPlus,
  Camera,
  Check,
  CheckCheck,
  Clock3,
  CloudOff,
  ChevronDown,
  Copy,
  CornerUpLeft,
  Download,
  File as FileIcon,
  Image as ImageIcon,
  ImagePlay,
  Keyboard,
  MapPin,
  MessageCircleHeart,
  Mic,
  MoreHorizontal,
  Paperclip,
  Pause,
  Phone,
  Play,
  RefreshCw,
  Send,
  Smile,
  Sparkles,
  Sticker,
  Trash2,
  Video,
  X
} from 'lucide-react'
import {useWallpaperCss} from '../App'
import {PackSticker, recordRecentSticker, StickerMakerSheet, StickerTray, WhatsAppImportSheet, type PackStickerDef} from '../components/Stickers'
import {Avatar, Empty, flashEl, MediaImg, Sheet, useFocusTarget, useMediaUrl, Viewer} from '../components/ui'
import {TOUCHES} from '../lib/content'
import {getMedia} from '../lib/idb'
import {getPosition} from '../lib/location'
import {compressImage, compressSticker, isGifBlob, pickFiles, saveBlob, VoiceRecorder} from '../lib/media'
import {toast} from '../lib/notify'
import {haptic, isAppHidden, onAppVisibility} from '../lib/platform'
import {nativeBridge} from '../lib/native'
import {lockState} from '../lib/security'
import {settings} from '../lib/settings'
import {relayPool, type Delivery, type Space} from '../lib/space'
import {useActiveSpace, useSpaceVersion} from '../lib/spaces'
import type {ImportedSticker} from '../lib/stickerLibrary'
import type {CustomSticker, Msg} from '../lib/types'
import {cx, fmtAgo, fmtBytes, fmtDay, fmtDuration, fmtTime, URL_RE} from '../lib/util'

const PAGE = 60
const REACTIONS = ['❤️', '😂', '😮', '😢', '👍', '🔥', '🥰', '🙏']
const EMOJI_ONLY = /^(\p{Extended_Pictographic}|\p{Emoji_Component}|\s){1,8}$/u

const summarizeMsg = (m: Msg, deleted: boolean): string => {
  if (deleted) return 'Deleted message'
  switch (m.kind) {
    case 'text':
      return m.text ?? ''
    case 'image':
      return m.mime === 'image/gif' ? '🎞️ GIF' : '📷 Photo'
    case 'video':
      return '🎬 Video'
    case 'audio':
      return `🎤 Voice message (${fmtDuration(m.dur ?? 0)})`
    case 'file':
      return `📎 ${m.name ?? 'File'}`
    case 'location':
      return `📍 ${m.text || 'Shared location'}`
    case 'sticker':
      if (m.mediaId) return m.name ? `✨ ${m.name}` : '✨ Sticker'
      if (m.text?.startsWith('pack:')) return `✨ ${m.name || 'Sticker'}`
      return `${m.text ?? '✨'} Sticker`
    case 'touch':
      return `${TOUCHES[m.text ?? '']?.emoji ?? '💫'} ${TOUCHES[m.text ?? '']?.label ?? 'Tap'}`
    case 'call':
      return m.call?.missed ? '📞 Missed call' : `📞 ${m.call?.video ? 'Video' : 'Voice'} call`
    default:
      return m.text ?? ''
  }
}

const ReplyThumb = ({m, deleted}: {m: Msg; deleted: boolean}) => {
  if (deleted) return null
  if ((m.kind === 'image' || m.kind === 'sticker') && m.mediaId) {
    return <MediaImg id={m.mediaId} className="reply-thumb" />
  }
  if (m.kind === 'sticker' && m.text?.startsWith('pack:')) {
    return (
      <span className="reply-thumb pack">
        <PackSticker id={m.text.slice(5)} size={32} />
      </span>
    )
  }
  return null
}

const Linkified = ({text}: {text: string}) => {
  const parts: React.ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(URL_RE)) {
    parts.push(text.slice(last, m.index))
    parts.push(
      <a key={m.index} href={m[0]} target="_blank" rel="noopener noreferrer">
        {m[0]}
      </a>
    )
    last = m.index! + m[0].length
  }
  parts.push(text.slice(last))
  return <>{parts}</>
}

const LinkCard = ({url}: {url: string}) => {
  let host = url
  try {
    host = new URL(url).hostname.replace(/^www\./, '')
  } catch {
    /* keep raw */
  }
  return (
    <a className="link-card" href={url} target="_blank" rel="noopener noreferrer">
      <span className="fav">{host[0]?.toUpperCase()}</span>
      <span className="grow" style={{minWidth: 0}}>
        <div className="small ellipsis" style={{fontWeight: 650}}>{host}</div>
        <div className="tiny ellipsis" style={{opacity: 0.75}}>{url}</div>
      </span>
    </a>
  )
}

const AudioMsg = ({id, dur}: {id: string; dur?: number}) => {
  const url = useMediaUrl(id)
  const ref = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [t, setT] = useState(0)
  return (
    <div className="audio-msg">
      <button
        type="button"
        className="icon-btn"
        style={{width: 36, height: 36, background: 'rgba(127,127,127,.2)', color: 'inherit'}}
        disabled={!url}
        onClick={() => (playing ? ref.current?.pause() : ref.current?.play())}
        aria-label={playing ? 'Pause' : 'Play'}
      >
        {url ? playing ? <Pause size={16} /> : <Play size={16} /> : <span className="spinner" style={{width: 14, height: 14}} />}
      </button>
      <div className="bar">
        <i style={{width: `${dur ? Math.min(100, (t / dur) * 100) : 0}%`}} />
      </div>
      <span className="tiny tabular">{fmtDuration(playing ? t : dur ?? 0)}</span>
      {url && (
        <audio
          ref={ref}
          src={url}
          preload="metadata"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => (setPlaying(false), setT(0))}
          onTimeUpdate={e => setT(e.currentTarget.currentTime)}
        />
      )}
    </div>
  )
}

const FileMsg = ({
  m,
  online,
  progress,
  peerName,
  onRetry,
  canAct
}: {
  m: Msg
  online: boolean
  progress?: number
  peerName: string
  onRetry: (id: string) => void
  canAct: () => boolean
}) => {
  const url = useMediaUrl(m.mediaId)
  const [saving, setSaving] = useState(false)
  const sub = !url
    ? progress !== undefined
      ? `Downloading ${Math.round(progress * 100)}%…`
      : online
        ? 'Tap to download'
        : `Waiting for ${peerName}…`
    : saving
      ? 'Saving…'
      : fmtBytes(m.size ?? 0)

  return (
    <button
      type="button"
      className="link-card"
      style={{marginTop: 0, minWidth: 210, width: '100%', textAlign: 'left', color: 'inherit'}}
      onClick={async e => {
        e.stopPropagation()
        if (!canAct() || !m.mediaId) return
        if (!url) {
          onRetry(m.mediaId)
          return
        }
        if (saving) return
        setSaving(true)
        try {
          const rec = await getMedia(m.mediaId)
          if (!rec) {
            onRetry(m.mediaId)
            return
          }
          const typed = new Blob([rec.blob], {type: m.mime || rec.mime || rec.blob.type || 'application/octet-stream'})
          if (await saveBlob(typed, m.name ?? rec.name ?? `onepair-${m.id}`)) toast({title: 'Saved'})
        } catch (err) {
          toast({title: 'Could not save file', body: (err as Error)?.message})
        } finally {
          setSaving(false)
        }
      }}
    >
      <span className="fav">
        {!url ? (
          progress !== undefined ? (
            <span className="spinner" style={{width: 15, height: 15}} />
          ) : online ? (
            <RefreshCw size={15} aria-hidden="true" />
          ) : (
            <FileIcon size={16} aria-hidden="true" />
          )
        ) : (
          <FileIcon size={16} aria-hidden="true" />
        )}
      </span>
      <span className="grow" style={{minWidth: 0}}>
        <div className="small ellipsis" style={{fontWeight: 650}}>{m.name || 'File'}</div>
        <div className="tiny" style={{opacity: 0.85}}>{sub}</div>
      </span>
      {url && <Download size={16} style={{opacity: 0.78, flexShrink: 0}} aria-hidden="true" />}
    </button>
  )
}

const MediaRetryBox = ({
  id,
  online,
  progress,
  onRetry,
  sticker
}: {
  id: string
  online: boolean
  progress?: number
  onRetry: (id: string) => void
  sticker?: boolean
}) => (
  <button
    type="button"
    className="file-retry-pill"
    style={{width: sticker ? 124 : 210, height: sticker ? 124 : 140}}
    onClick={e => {
      e.stopPropagation()
      onRetry(id)
    }}
    aria-label={progress !== undefined ? `Downloading ${Math.round(progress * 100)}%` : online ? 'Tap to retry download' : 'Waiting for connection'}
  >
    {progress !== undefined ? (
      <>
        <span className="spinner" />
        <span className="tiny tabular">{Math.round(progress * 100)}%</span>
      </>
    ) : online ? (
      <>
        <RefreshCw size={20} aria-hidden="true" />
        <span className="tiny">Tap to retry</span>
      </>
    ) : (
      <>
        <span className="spinner" />
        <span className="tiny">Waiting…</span>
      </>
    )}
  </button>
)

const VideoMsg = ({id, online, progress, onRetry}: {id: string; online: boolean; progress?: number; onRetry: (id: string) => void}) => {
  const url = useMediaUrl(id)
  if (!url) return <MediaRetryBox id={id} online={online} progress={progress} onRetry={onRetry} />
  return <video src={url} controls playsInline preload="metadata" />
}

const ChatMediaImg = ({
  id,
  className,
  style,
  online,
  progress,
  sticker,
  onRetry,
  onClick
}: {
  id: string
  className?: string
  style?: React.CSSProperties
  online: boolean
  progress?: number
  sticker?: boolean
  onRetry: (id: string) => void
  onClick?: () => void
}) => {
  const url = useMediaUrl(id)
  if (!url) return <MediaRetryBox id={id} online={online} progress={progress} onRetry={onRetry} sticker={sticker} />
  return <img src={url} className={className} style={style} onClick={onClick} alt="" loading="lazy" decoding="async" />
}

const DeliveryTick = ({status, peerName}: {status: Delivery; peerName: string}) => {
  const [Icon, label] = {
    pending: [Clock3, 'Waiting to send'],
    sent: [Check, `Sent, waiting for ${peerName}'s phone`],
    delivered: [CheckCheck, 'Delivered'],
    seen: [CheckCheck, 'Seen']
  }[status] as [typeof Check, string]
  return (
    <span key={status} className={cx('tick', status)} role="img" aria-label={label} title={label}>
      <Icon size={status === 'pending' ? 12 : 14} aria-hidden="true" />
    </span>
  )
}

type BubbleProps = {
  m: Msg
  mine: boolean
  myId: string
  gap: boolean
  grouped: boolean
  showMeta: boolean
  reacts?: Record<string, string>
  deleted: boolean
  reply?: Msg
  replyDeleted: boolean
  progress?: number
  status?: Delivery
  fresh: boolean
  online: boolean
  peerName: string
  onLong: (m: Msg) => void
  onReply: (m: Msg) => void
  onJump: (id: string) => void
  onView: (m: Msg) => void
  onStickerView: (m: Msg) => void
  onRetry: (id: string) => void
  onReact: (m: Msg) => void
}

const Bubble = memo(function Bubble({
  m,
  mine,
  myId,
  gap,
  grouped,
  showMeta,
  reacts,
  deleted,
  reply,
  replyDeleted,
  progress,
  status,
  fresh,
  online,
  peerName,
  onLong,
  onReply,
  onJump,
  onView,
  onStickerView,
  onRetry,
  onReact
}: BubbleProps) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const lastTap = useRef(0)
  const justSwipedRef = useRef(0)
  const rowRef = useRef<HTMLDivElement>(null)
  const slideRef = useRef<HTMLDivElement>(null)
  const leftIcoRef = useRef<HTMLSpanElement>(null)
  const rightIcoRef = useRef<HTMLSpanElement>(null)
  const cbRef = useRef({onLong, onReply, deleted, m})
  cbRef.current = {onLong, onReply, deleted, m}

  const clearLong = () => clearTimeout(timer.current)

  // Imperative full-row bidirectional swipe-to-reply (right = WhatsApp, left = Telegram).
  useEffect(() => {
    const row = rowRef.current
    const slide = slideRef.current
    const leftIco = leftIcoRef.current
    const rightIco = rightIcoRef.current
    if (!row || !slide) return

    let active = false
    let locked = false
    let armed = false
    let startX = 0
    let startY = 0
    let pointerMode: 'none' | 'touch' | 'mouse' = 'none'

    const resetVisual = (animate: boolean) => {
      row.classList.remove('swiping')
      slide.style.transition = animate ? 'transform 0.22s cubic-bezier(.22,.85,.28,1)' : 'none'
      slide.style.transform = 'translate3d(0px, 0px, 0px)'
      if (leftIco) {
        leftIco.style.opacity = '0'
        leftIco.style.transform = 'translateY(-50%) scale(0.6)'
        leftIco.classList.remove('armed')
      }
      if (rightIco) {
        rightIco.style.opacity = '0'
        rightIco.style.transform = 'translateY(-50%) scale(0.6)'
        rightIco.classList.remove('armed')
      }
    }

    const applyDrag = (dx: number) => {
      const sign = dx < 0 ? -1 : 1
      const offset = sign * Math.min(68, Math.pow(Math.abs(dx), 0.88) * 1.32)
      const pct = Math.min(1, Math.abs(offset) / 42)
      const isArmed = Math.abs(offset) >= 42
      if (isArmed && !armed) {
        armed = true
        haptic('light')
      } else if (!isArmed && armed) {
        armed = false
      }
      slide.style.transition = 'none'
      slide.style.transform = `translate3d(${offset}px, 0px, 0px)`
      const activeIco = offset > 0 ? leftIco : rightIco
      const otherIco = offset > 0 ? rightIco : leftIco
      if (activeIco) {
        activeIco.style.opacity = String(pct)
        activeIco.style.transform = `translateY(-50%) scale(${0.65 + pct * 0.35})`
        activeIco.classList.toggle('armed', isArmed)
      }
      if (otherIco) {
        otherIco.style.opacity = '0'
        otherIco.classList.remove('armed')
      }
    }

    const begin = (x: number, y: number, mode: 'touch' | 'mouse', target: EventTarget | null) => {
      if (target instanceof HTMLElement && target.closest('.msg-act-btn, .reacts, video, audio')) return false
      active = true
      locked = false
      armed = false
      startX = x
      startY = y
      pointerMode = mode
      if (mode === 'touch') {
        clearLong()
        timer.current = setTimeout(() => {
          if (active && !locked) cbRef.current.onLong(cbRef.current.m)
        }, 420)
      }
      return true
    }

    const move = (x: number, y: number, ev?: Event) => {
      if (!active) return
      const dx = x - startX
      const dy = y - startY
      if (!locked) {
        if (Math.abs(dy) > 9 && Math.abs(dy) > Math.abs(dx)) {
          active = false
          clearLong()
          return
        }
        if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.15) {
          if (cbRef.current.deleted) {
            active = false
            clearLong()
            return
          }
          locked = true
          clearLong()
          row.classList.add('swiping')
          ev?.preventDefault()
        } else {
          if (Math.abs(dx) > 7) clearLong()
          return
        }
      }
      if (locked) {
        ev?.preventDefault()
        applyDrag(dx)
      }
    }

    const finish = (cancelled: boolean) => {
      clearLong()
      const shouldReply = !cancelled && locked && armed && !cbRef.current.deleted
      const wasLocked = locked
      active = false
      locked = false
      armed = false
      pointerMode = 'none'
      if (wasLocked) {
        justSwipedRef.current = Date.now()
        resetVisual(true)
      }
      if (shouldReply) cbRef.current.onReply(cbRef.current.m)
    }

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      begin(e.touches[0].clientX, e.touches[0].clientY, 'touch', e.target)
    }
    const onTouchMove = (e: TouchEvent) => {
      if (pointerMode !== 'touch' || e.touches.length !== 1) return
      move(e.touches[0].clientX, e.touches[0].clientY, e)
    }
    const onTouchEnd = () => {
      if (pointerMode !== 'touch') return
      finish(false)
    }
    const onTouchCancel = () => {
      if (pointerMode !== 'touch') return
      finish(true)
    }

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return
      if (!begin(e.clientX, e.clientY, 'mouse', e.target)) return
      const onWinMove = (ev: MouseEvent) => move(ev.clientX, ev.clientY, ev)
      const onWinUp = () => {
        window.removeEventListener('mousemove', onWinMove)
        window.removeEventListener('mouseup', onWinUp)
        finish(false)
      }
      window.addEventListener('mousemove', onWinMove)
      window.addEventListener('mouseup', onWinUp)
    }

    row.addEventListener('touchstart', onTouchStart, {passive: true})
    row.addEventListener('touchmove', onTouchMove, {passive: false})
    row.addEventListener('touchend', onTouchEnd, {passive: true})
    row.addEventListener('touchcancel', onTouchCancel, {passive: true})
    row.addEventListener('mousedown', onMouseDown)
    return () => {
      clearLong()
      row.removeEventListener('touchstart', onTouchStart)
      row.removeEventListener('touchmove', onTouchMove)
      row.removeEventListener('touchend', onTouchEnd)
      row.removeEventListener('touchcancel', onTouchCancel)
      row.removeEventListener('mousedown', onMouseDown)
    }
  }, [])

  const safeView = (msg: Msg) => {
    if (Date.now() - justSwipedRef.current < 280) return
    onView(msg)
  }

  const press = {
    onContextMenu: (e: React.MouseEvent) => (e.preventDefault(), onLong(m)),
    onClick: (e: React.MouseEvent) => {
      if (Date.now() - justSwipedRef.current < 280) return
      if ((e.target as HTMLElement).closest('button, a')) return
      if (Date.now() - lastTap.current < 280) onReact(m)
      lastTap.current = Date.now()
    }
  }

  if (m.kind === 'touch') {
    const t = TOUCHES[m.text ?? '']
    return (
      <div className="system-msg" data-mid={m.id}>
        <div style={{fontSize: 36}}>{t?.emoji ?? '💫'}</div>
        {mine ? `You: ${t?.label.toLowerCase() ?? ''}` : `${peerName}: ${t?.label.toLowerCase() ?? ''}`} · {fmtTime(m.ts)}
      </div>
    )
  }
  if (m.kind === 'call')
    return (
      <div className="system-msg" data-mid={m.id}>
        {m.call?.video ? '🎥' : '📞'} {m.call?.missed ? (mine ? 'No answer' : 'Missed call') : `${m.call?.video ? 'Video' : 'Voice'} call · ${fmtDuration(m.call?.dur ?? 0)}`} · {fmtTime(m.ts)}
      </div>
    )
  if (m.kind === 'system') return <div className="system-msg" data-mid={m.id}>{m.text}</div>

  const isCustomSticker = m.kind === 'sticker' && !!m.mediaId && !deleted
  const isPackSticker = m.kind === 'sticker' && !m.mediaId && !!m.text?.startsWith('pack:') && !deleted
  const emojiOnly = ((m.kind === 'text' && m.text && EMOJI_ONLY.test(m.text)) || (m.kind === 'sticker' && !isCustomSticker && !isPackSticker)) && !deleted
  const firstUrl = m.kind === 'text' ? m.text?.match(URL_RE)?.[0] : undefined
  const isMedia = m.kind === 'image' || m.kind === 'video'
  const isSticker = isCustomSticker || isPackSticker || (m.kind === 'sticker' && !deleted)

  let body: React.ReactNode
  if (deleted) body = <i style={{opacity: 0.65}}>Message deleted</i>
  else if (isCustomSticker) {
    body = (
      <ChatMediaImg
        id={m.mediaId!}
        className={cx('sticker-img', m.stickerShape && `stk-shape-${m.stickerShape}`)}
        online={online}
        progress={progress}
        sticker
        onRetry={onRetry}
        onClick={() => {
          if (Date.now() - justSwipedRef.current < 280) return
          onStickerView(m)
        }}
      />
    )
  } else if (isPackSticker) {
    body = <PackSticker id={m.text!.slice(5)} size={136} />
  } else
    switch (m.kind) {
      case 'image':
        body = (
          <span className="gif-wrap">
            {m.mime === 'image/gif' && <span className="gif-badge">GIF</span>}
            <ChatMediaImg
              id={m.mediaId!}
              style={m.w && m.h ? {aspectRatio: `${m.w}/${m.h}`, maxWidth: 260} : {maxWidth: 260}}
              online={online}
              progress={progress}
              onRetry={onRetry}
              onClick={() => safeView(m)}
            />
          </span>
        )
        break
      case 'video':
        body = <VideoMsg id={m.mediaId!} online={online} progress={progress} onRetry={onRetry} />
        break
      case 'audio':
        body = <AudioMsg id={m.mediaId!} dur={m.dur} />
        break
      case 'file':
        body = (
          <FileMsg
            m={m}
            online={online}
            progress={progress}
            peerName={peerName}
            onRetry={onRetry}
            canAct={() => Date.now() - justSwipedRef.current >= 280}
          />
        )
        break
      case 'location':
        body = (
          <a className="link-card" style={{marginTop: 0}} href={`https://www.openstreetmap.org/?mlat=${m.lat}&mlon=${m.lng}#map=16/${m.lat}/${m.lng}`} target="_blank" rel="noopener noreferrer">
            <span className="fav">
              <MapPin size={16} />
            </span>
            <span>
              <div className="small" style={{fontWeight: 650}}>{m.text || 'Shared location'}</div>
              <div className="tiny">{m.lat?.toFixed(4)}, {m.lng?.toFixed(4)}</div>
            </span>
          </a>
        )
        break
      default:
        body = (
          <>
            <Linkified text={m.text ?? ''} />
            {firstUrl && <LinkCard url={firstUrl} />}
          </>
        )
    }

  const replyBlock = reply && !deleted && (
    <button
      type="button"
      className={cx('reply-quote', isSticker && 'on-sticker')}
      onClick={e => {
        e.stopPropagation()
        if (Date.now() - justSwipedRef.current < 280) return
        onJump(reply.id)
      }}
      aria-label={`Jump to replied message from ${reply.from === myId ? 'You' : peerName}`}
    >
      <div className="reply-quote-copy">
        <span className="reply-quote-sender">{reply.from === myId ? 'You' : peerName}</span>
        <span className="reply-quote-text ellipsis">{summarizeMsg(reply, replyDeleted)}</span>
      </div>
      <ReplyThumb m={reply} deleted={replyDeleted} />
    </button>
  )

  return (
    <div className={cx('msg', mine ? 'me' : 'them', gap && 'gap', grouped && 'grouped', fresh && 'fresh')} data-mid={m.id}>
      <div className="msg-row-wrap" ref={rowRef}>
        <span className="swipe-reply-ico left" ref={leftIcoRef} aria-hidden="true">
          <CornerUpLeft size={16} />
        </span>
        <span className="swipe-reply-ico right" ref={rightIcoRef} aria-hidden="true">
          <CornerUpLeft size={16} />
        </span>
        <div className="msg-slide" ref={slideRef} {...press}>
          <div className={cx('msg-actions', mine ? 'left' : 'right')}>
            {!deleted && (
              <button type="button" className="msg-act-btn" onClick={() => onReply(m)} aria-label="Reply to message">
                <CornerUpLeft size={15} aria-hidden="true" />
              </button>
            )}
            <button type="button" className="msg-act-btn" onClick={() => onLong(m)} aria-label="Message actions">
              <MoreHorizontal size={15} aria-hidden="true" />
            </button>
          </div>

          <div className="msg-stack">
            {isSticker && replyBlock}
            <div className={cx('bubble', isMedia && !deleted && 'media', (isCustomSticker || isPackSticker) && 'sticker-bubble', emojiOnly && 'emoji')}>
              {!isSticker && replyBlock}
              {body}
              {progress !== undefined && progress < 1 && <div className="progress-ring">{Math.round(progress * 100)}%</div>}
            </div>
          </div>
        </div>
      </div>

      {reacts && Object.keys(reacts).length > 0 && (
        <button type="button" className="reacts" onClick={() => onLong(m)} aria-label="Change reaction">
          <span key={Object.values(reacts).join('')} className="react-pop">{Object.values(reacts).join('')}</span>
        </button>
      )}
      {showMeta && (
        <div className="meta">
          <span>{fmtTime(m.ts)}</span>
          {status && <DeliveryTick status={status} peerName={peerName} />}
        </div>
      )}
    </div>
  )
})

const Composer = ({
  space,
  version,
  peerName,
  reply,
  replyDeleted,
  clearReply,
  onOpenMaker,
  onOpenImport,
  taRef
}: {
  space: Space
  version: number
  peerName: string
  reply: Msg | null
  replyDeleted: boolean
  clearReply: () => void
  onOpenMaker: () => void
  onOpenImport: () => void
  taRef: React.RefObject<HTMLTextAreaElement | null>
}) => {
  const [text, setText] = useState('')
  const [extra, setExtra] = useState(false)
  const [stickers, setStickers] = useState(false)
  const [rec, setRec] = useState<VoiceRecorder | null>(null)
  const [recT, setRecT] = useState(0)
  const enterToSend = settings.use(s => s.enterToSend)
  const typingRef = useRef(0)

  useEffect(() => {
    if (!rec) return
    const t = setInterval(() => setRecT((Date.now() - rec.startedAt) / 1000), 200)
    return () => clearInterval(t)
  }, [rec])

  const send = () => {
    const t = text.trim()
    if (!t) return
    space.addMessage({kind: 'text', text: t, replyTo: reply?.id})
    setText('')
    clearReply()
    space.setTyping(false)
    typingRef.current = 0
    haptic('light')
    taRef.current?.focus()
  }

  const onType = (v: string) => {
    setText(v)
    const now = Date.now()
    if (v && now - typingRef.current > 3000) {
      typingRef.current = now
      space.setTyping(true)
    }
    if (!v) space.setTyping(false)
  }

  const sendImages = async (files: File[]) => {
    setExtra(false)
    for (const f of files) {
      if (f.type.startsWith('video')) {
        if (f.size > 200 * 1024 * 1024) {
          toast({title: 'Video too large', body: 'Max 200 MB'})
          continue
        }
        const id = await space.addMedia(f, f.name)
        space.addMessage({kind: 'video', mediaId: id, mime: f.type, size: f.size, replyTo: reply?.id})
      } else {
        const gif = await isGifBlob(f)
        if (gif && f.size > 25 * 1024 * 1024) {
          toast({title: 'GIF too large', body: 'Max 25 MB'})
          continue
        }
        const {blob, w, h} = await compressImage(f)
        const mime = blob.type || (gif ? 'image/gif' : 'image/webp')
        const id = await space.addMedia(blob, f.name || (gif ? 'animation.gif' : 'photo.webp'))
        space.addMessage({kind: 'image', mediaId: id, mime, name: f.name || (gif ? 'animation.gif' : undefined), size: blob.size, w, h, replyTo: reply?.id})
      }
    }
    clearReply()
  }

  const sendFile = async () => {
    setExtra(false)
    const [f] = await pickFiles('*/*')
    if (!f) return
    if (f.size > 200 * 1024 * 1024) return toast({title: 'File too large', body: 'Max 200 MB'})
    const id = await space.addMedia(f, f.name)
    space.addMessage({kind: 'file', mediaId: id, mime: f.type, name: f.name, size: f.size, replyTo: reply?.id})
    clearReply()
  }

  const sendLocation = async () => {
    setExtra(false)
    try {
      const p = await getPosition()
      space.addMessage({kind: 'location', lat: p.lat, lng: p.lng, text: 'My location', replyTo: reply?.id})
      clearReply()
    } catch (e) {
      toast({title: 'Location unavailable', body: (e as Error).message})
    }
  }

  const sendEmojiSticker = (emoji: string) => {
    space.addMessage({kind: 'sticker', text: emoji, replyTo: reply?.id})
    recordRecentSticker(emoji)
    clearReply()
    haptic('light')
  }

  const sendPackSticker = (def: PackStickerDef) => {
    space.addMessage({kind: 'sticker', text: `pack:${def.id}`, name: def.label, replyTo: reply?.id})
    recordRecentSticker(`pack:${def.id}`)
    clearReply()
    haptic('light')
  }

  const sendCustomSticker = (item: CustomSticker) => {
    space.addMessage({kind: 'sticker', mediaId: item.mediaId, mime: item.mime, name: item.label, stickerShape: item.shape, replyTo: reply?.id})
    recordRecentSticker(`custom:${item.id}`)
    clearReply()
    haptic('light')
  }

  const sendImportedSticker = (item: ImportedSticker) => {
    space.shareMedia(item.mediaId)
    space.addMessage({kind: 'sticker', mediaId: item.mediaId, mime: item.mime, name: item.label || item.pack, replyTo: reply?.id})
    recordRecentSticker(`imp:${item.id}`)
    clearReply()
    haptic('light')
  }

  const startRec = async () => {
    try {
      const r = new VoiceRecorder()
      await r.start()
      setRec(r)
      haptic('medium')
    } catch {
      toast({title: 'Microphone permission needed'})
    }
  }

  const stopRec = async (sendIt: boolean) => {
    const r = rec
    setRec(null)
    setRecT(0)
    if (!r) return
    if (!sendIt) return r.cancel()
    const out = await r.stop()
    if (!out) return
    const id = await space.addMedia(out.blob)
    space.addMessage({kind: 'audio', mediaId: id, mime: out.blob.type, dur: out.dur, replyTo: reply?.id})
    clearReply()
  }

  return (
    <div className="composer-wrap">
      {reply && (
        <div className="reply-bar">
          <div className="reply-bar-stripe" aria-hidden="true" />
          <div className="grow" style={{minWidth: 0}}>
            <div className="reply-bar-sender">{reply.from === space.me ? 'Replying to yourself' : `Replying to ${peerName}`}</div>
            <div className="small muted ellipsis">{summarizeMsg(reply, replyDeleted)}</div>
          </div>
          <ReplyThumb m={reply} deleted={replyDeleted} />
          <button type="button" className="icon-btn plain" style={{width: 34, height: 34}} onClick={clearReply} aria-label="Cancel reply">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}

      {extra && (
        <div className="composer-extra">
          <button type="button" onClick={async () => sendImages(await pickFiles('image/*,video/*', true))}>
            <span className="ico"><ImageIcon size={21} /></span>Gallery
          </button>
          <button type="button" onClick={async () => sendImages(await pickFiles('image/gif,.gif', true))}>
            <span className="ico"><ImagePlay size={21} /></span>GIF
          </button>
          <button type="button" onClick={async () => sendImages(await pickFiles('image/*', false, 'environment'))}>
            <span className="ico"><Camera size={21} /></span>Camera
          </button>
          <button type="button" onClick={() => (setExtra(false), onOpenMaker())}>
            <span className="ico"><Sticker size={21} /></span>Sticker
          </button>
          <button type="button" onClick={sendFile}>
            <span className="ico"><FileIcon size={21} /></span>File
          </button>
          <button type="button" onClick={sendLocation}>
            <span className="ico"><MapPin size={21} /></span>Location
          </button>
        </div>
      )}

      {stickers && (
        <StickerTray
          space={space}
          version={version}
          onSendEmoji={sendEmojiSticker}
          onSendPack={sendPackSticker}
          onSendCustom={sendCustomSticker}
          onSendImported={sendImportedSticker}
          onOpenMaker={onOpenMaker}
          onOpenImport={onOpenImport}
        />
      )}

      <div className="composer" onPointerDown={e => (e.target as HTMLElement).closest('button') && e.preventDefault()}>
        {rec ? (
          <>
            <button type="button" className="icon-btn" onClick={() => stopRec(false)} aria-label="Cancel recording">
              <Trash2 size={18} />
            </button>
            <div className="rec-bar">
              <span className="rec-dot" /> Recording {fmtDuration(recT)}
            </div>
            <button type="button" className="icon-btn accent" onClick={() => stopRec(true)} aria-label="Send voice message">
              <Send size={18} />
            </button>
          </>
        ) : (
          <>
            <div className="composer-pill">
              <button
                type="button"
                className={cx('pill-ico-btn', stickers && 'on')}
                onClick={() => (setStickers(s => !s), setExtra(false))}
                aria-label={stickers ? 'Close stickers' : 'Open stickers and emoji'}
              >
                {stickers ? <Keyboard size={21} aria-hidden="true" /> : <Smile size={21} aria-hidden="true" />}
              </button>
              <textarea
                ref={taRef}
                rows={1}
                placeholder="Message"
                value={text}
                onFocus={() => setStickers(false)}
                onChange={e => onType(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey && (enterToSend || !('ontouchstart' in window))) {
                    e.preventDefault()
                    send()
                  }
                }}
                onPaste={e => {
                  const picked: File[] = Array.from(e.clipboardData.files).filter(f => f.type.startsWith('image'))
                  if (!picked.length && e.clipboardData.items) {
                    for (const it of Array.from(e.clipboardData.items)) {
                      if (it.kind === 'file' && it.type.startsWith('image')) {
                        const f = it.getAsFile()
                        if (f) picked.push(f)
                      }
                    }
                  }
                  if (picked.length) {
                    e.preventDefault()
                    sendImages(picked)
                  }
                }}
                style={{height: Math.min(132, 42 + Math.max(0, text.split('\n').length - 1) * 20)}}
              />
              <button
                type="button"
                className={cx('pill-ico-btn', extra && 'on')}
                onClick={() => (setExtra(e => !e), setStickers(false))}
                aria-label="Attach"
              >
                {extra ? <X size={20} aria-hidden="true" /> : <Paperclip size={19} aria-hidden="true" />}
              </button>
              {!text && (
                <button
                  type="button"
                  className="pill-ico-btn"
                  onClick={async () => sendImages(await pickFiles('image/*', false, 'environment'))}
                  aria-label="Quick camera"
                >
                  <Camera size={20} aria-hidden="true" />
                </button>
              )}
            </div>
            {text.trim() ? (
              <button type="button" className="icon-btn accent" onClick={send} aria-label="Send">
                <Send size={18} />
              </button>
            ) : (
              <button type="button" className="icon-btn accent" onClick={startRec} aria-label="Record voice message">
                <Mic size={18} />
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export default function Chat() {
  const space = useActiveSpace()
  const v = useSpaceVersion(space)
  const [limit, setLimit] = useState(PAGE)
  const [action, setAction] = useState<Msg | null>(null)
  const [reply, setReply] = useState<Msg | null>(null)
  const [view, setView] = useState<Msg | null>(null)
  const [stickerView, setStickerView] = useState<Msg | null>(null)
  const [makerOpen, setMakerOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [showJumpBottom, setShowJumpBottom] = useState(false)
  const pendingJumpRef = useRef<string | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const stick = useRef(true)
  const openedAt = useRef(Date.now())
  const wallpaper = useWallpaperCss()
  const theme = settings.use(s => s.theme)

  const all = useMemo(() => {
    if (!space) return []
    const arr = space.messages.toArray()
    for (let i = 1; i < arr.length; i++)
      if (arr[i].ts < arr[i - 1].ts) {
        arr.sort((a, b) => a.ts - b.ts)
        break
      }
    return arr
  }, [space, v])

  const visible = all.slice(-limit)
  const byId = useMemo(() => new Map(all.map(m => [m.id, m])), [all])

  const startReply = useCallback((m: Msg) => {
    setReply(m)
    requestAnimationFrame(() => taRef.current?.focus())
  }, [])

  const jumpTo = useCallback(
    (id: string) => {
      const idx = all.findIndex(m => m.id === id)
      if (idx < 0) return toast({title: 'Original message not found'})
      stick.current = false
      const needed = all.length - idx + 8
      if (needed > limit) {
        pendingJumpRef.current = id
        setLimit(needed)
        return
      }
      flashEl(bodyRef.current?.querySelector(`[data-mid="${CSS.escape(id)}"]`) ?? null)
    },
    [all, limit]
  )

  useEffect(() => {
    if (!pendingJumpRef.current) return
    const id = pendingJumpRef.current
    const el = bodyRef.current?.querySelector(`[data-mid="${CSS.escape(id)}"]`)
    if (el) {
      pendingJumpRef.current = null
      flashEl(el)
    }
  }, [limit, visible.length])

  useEffect(() => {
    if (!space) return
    const seen = () => {
      if (isAppHidden() || (lockState.get().locked && settings.get().lockMode !== 'off')) return
      space.markRead()
      nativeBridge?.clearMessages({pairId: space.pair.id}).catch(() => {})
    }
    seen()
    const offVis = onAppVisibility(h => !h && seen())
    const offLock = lockState.subscribe(seen)
    return () => {
      offVis()
      offLock()
    }
  }, [space, v])

  // Deep link from a notification/toast or Memory Calendar: load enough history, scroll to the message and highlight it.
  useFocusTarget(
    focus => {
      const idx = all.findIndex(m => m.id === focus)
      if (idx < 0) return false
      stick.current = false
      const needed = all.length - idx + 8
      if (needed > limit) {
        setLimit(needed)
        return false
      }
      return flashEl(bodyRef.current?.querySelector(`[data-mid="${CSS.escape(focus)}"]`) ?? null)
    },
    [all.length, limit]
  )

  useLayoutEffect(() => {
    const el = bodyRef.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [visible.length, space?.peerTyping])

  if (!space) return null
  const peer = space.peerProfile()
  const lastMine = [...visible].reverse().find(m => m.from === space.me && m.kind !== 'touch' && m.kind !== 'call')
  const lastSeen = space.lastSeen.get(space.peer)
  const opaqueTheme = theme !== 'glass' && theme !== 'aurora'

  const retryMedia = (id: string) => {
    if (space.requestMedia(id)) toast({title: 'Requesting file…'})
    else toast({title: `${peer.name} is offline`, body: 'Will download automatically once connected'})
  }

  const onScroll = () => {
    const el = bodyRef.current!
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight
    stick.current = dist < 80
    setShowJumpBottom(dist > 240)
    if (el.scrollTop < 60 && limit < all.length) {
      const h = el.scrollHeight
      setLimit(l => l + PAGE)
      requestAnimationFrame(() => (el.scrollTop = el.scrollHeight - h + el.scrollTop))
    }
  }

  const rows: React.ReactNode[] = []
  let prev: Msg | undefined
  for (let i = 0; i < visible.length; i++) {
    const m = visible[i]
    const next = visible[i + 1]
    if (!prev || fmtDay(prev.ts) !== fmtDay(m.ts)) rows.push(<div key={`d${m.ts}`} className="day-sep">{fmtDay(m.ts)}</div>)
    const isMetaRow = (x?: Msg) => x && (x.kind === 'touch' || x.kind === 'call' || x.kind === 'system')
    const grouped = !!prev && !isMetaRow(prev) && !isMetaRow(m) && prev.from === m.from && fmtDay(prev.ts) === fmtDay(m.ts) && m.ts - prev.ts <= 5 * 60_000
    const nextSame = !!next && !isMetaRow(next) && next.from === m.from && fmtDay(next.ts) === fmtDay(m.ts) && next.ts - m.ts <= 5 * 60_000
    const gap = !grouped
    const showMeta = !nextSame || m === lastMine || !!(space.reactions.get(m.id) && Object.keys(space.reactions.get(m.id)!).length)
    const replyMsg = m.replyTo ? byId.get(m.replyTo) : undefined
    rows.push(
      <Bubble
        key={m.id}
        m={m}
        mine={m.from === space.me}
        myId={space.me}
        gap={gap}
        grouped={grouped}
        showMeta={showMeta}
        reacts={space.reactions.get(m.id)}
        deleted={!!space.deleted.get(m.id)}
        reply={replyMsg}
        replyDeleted={!!(replyMsg && space.deleted.get(replyMsg.id))}
        progress={m.mediaId ? space.transfers.get(m.mediaId) : undefined}
        status={m.from === space.me ? space.delivery(m) : undefined}
        fresh={m.ts >= openedAt.current}
        online={space.online}
        peerName={peer.name}
        onLong={setAction}
        onReply={startReply}
        onJump={jumpTo}
        onView={setView}
        onStickerView={setStickerView}
        onRetry={retryMedia}
        onReact={mm => (haptic('light'), space.react(mm.id, '❤️'))}
      />
    )
    prev = m
  }

  const waiting = space.syncStatus() === 'pending' && !space.online && (!navigator.onLine || (settings.get().mailbox && relayPool.connected === 0))
  const status = space.peerTyping ? 'typing…' : space.reachable ? (space.peerPresence.visible === false ? 'away' : 'online') : lastSeen ? `last seen ${fmtAgo(lastSeen)}` : space.conn === 'searching' ? 'connecting…' : 'offline'
  const myActReact = action ? space.reactions.get(action.id)?.[space.me] : undefined
  const alreadySavedSticker = !!(action?.mediaId && [...space.stickers.values()].some(s => s.mediaId === action.mediaId))
  const savedStickerEntry = stickerView?.mediaId ? [...space.stickers.values()].find(s => s.mediaId === stickerView.mediaId) : undefined

  const saveBlobFromMsg = async (msg: Msg) => {
    if (!msg.mediaId) return
    const rec = await getMedia(msg.mediaId)
    if (!rec) return toast({title: 'Media not downloaded yet'})
    try {
      const typed = new Blob([rec.blob], {type: msg.mime || rec.mime || rec.blob.type || 'application/octet-stream'})
      if (await saveBlob(typed, msg.name ?? rec.name ?? `onepair-${msg.id}`)) toast({title: 'Saved'})
    } catch (err) {
      toast({title: 'Could not save file', body: (err as Error)?.message})
    }
  }

  const saveMsgToStickers = async (msg: Msg, sendNow = false) => {
    if (!msg.mediaId) return
    const rec = await getMedia(msg.mediaId)
    if (!rec) return toast({title: 'Media not downloaded yet'})
    try {
      if (msg.kind === 'sticker') {
        const existing = [...space.stickers.values()].find(s => s.mediaId === msg.mediaId)
        const item = existing ?? space.addSticker(msg.mediaId, msg.mime || rec.mime || 'image/webp', msg.name, msg.stickerShape)
        if (!existing) toast({title: 'Saved to your stickers', body: 'Find it in Smile → Yours'})
        if (sendNow) {
          space.shareMedia(item.mediaId)
          space.addMessage({kind: 'sticker', mediaId: item.mediaId, mime: item.mime, name: item.label, stickerShape: item.shape, replyTo: reply?.id})
          recordRecentSticker(`custom:${item.id}`)
          setReply(null)
          haptic('light')
        }
      } else {
        const gif = (msg.mime || rec.mime || '').includes('gif') || (await isGifBlob(rec.blob))
        const out = await compressSticker(rec.blob, {shape: 'rounded'})
        const mime = out.animated ? out.mime : out.blob.type || 'image/webp'
        const id = await space.addMedia(out.blob, msg.name || (gif ? 'sticker.gif' : 'sticker.webp'))
        const item = space.addSticker(id, mime, msg.name, out.animated ? 'rounded' : undefined)
        toast({title: out.animated ? 'GIF saved as animated sticker' : 'Saved as a sticker', body: 'Find it in Smile → Yours'})
        if (sendNow) {
          space.addMessage({kind: 'sticker', mediaId: item.mediaId, mime: item.mime, name: item.label, stickerShape: item.shape, replyTo: reply?.id})
          recordRecentSticker(`custom:${item.id}`)
          setReply(null)
          haptic('light')
        }
      }
    } catch (err) {
      toast({title: 'Could not save sticker', body: (err as Error)?.message})
    }
  }

  return (
    <div className="chat" style={opaqueTheme && wallpaper ? {background: wallpaper} : undefined}>
      <div className="chat-head">
        <Avatar p={peer} size={40} conn={space.reachable ? 'online' : space.conn} />
        <div className="grow">
          <h3 className="ellipsis" style={{fontFamily: 'var(--font-display)', fontSize: 17}}>{peer.name}</h3>
          <div className="tiny" style={{color: space.peerTyping || space.reachable ? 'var(--accent-fg)' : 'var(--text-2)', fontWeight: space.peerTyping || space.reachable ? 600 : undefined}}>
            <span key={status} className="status-swap">{status}</span>
          </div>
        </div>
        <button type="button" className="icon-btn plain" onClick={() => space.call.start(false)} aria-label="Voice call">
          <Phone size={19} aria-hidden="true" />
        </button>
        <button type="button" className="icon-btn plain" onClick={() => space.call.start(true)} aria-label="Video call">
          <Video size={21} aria-hidden="true" />
        </button>
      </div>

      {waiting && (
        <div className="sync-strip" role="status">
          <CloudOff size={14} aria-hidden="true" /> No connection. Messages send by themselves when you're back online.
        </div>
      )}

      <div className="chat-body-wrap">
        <div className="chat-body" ref={bodyRef} onScroll={onScroll}>
          {all.length === 0 && (
            <div style={{margin: 'auto', paddingInline: 12}}>
              <Empty icon={<MessageCircleHeart size={24} />} title={`Say hi to ${peer.name}`}>
                Messages are end-to-end encrypted and arrive even if one of you is offline. Swipe any message to reply, or import your WhatsApp stickers from the smile tray.
              </Empty>
            </div>
          )}
          {rows}
          {space.peerTyping && (
            <div className="msg them gap fresh" role="status" aria-label={`${peer.name} is typing`}>
              <div className="bubble typing">
                <i />
                <i />
                <i />
              </div>
            </div>
          )}
        </div>

        {showJumpBottom && (
          <button
            type="button"
            className="chat-jump-btn"
            aria-label="Jump to latest messages"
            onClick={() => {
              stick.current = true
              if (bodyRef.current) bodyRef.current.scrollTo({top: bodyRef.current.scrollHeight, behavior: 'smooth'})
            }}
          >
            <ChevronDown size={20} aria-hidden="true" />
          </button>
        )}
      </div>

      {space.call.state.error && (
        <div className="reply-bar" onClick={() => space.call.clearError()}>
          <span className="grow small">{space.call.state.error}</span>
          <X size={16} />
        </div>
      )}

      <Composer
        space={space}
        version={v}
        peerName={peer.name}
        reply={reply}
        replyDeleted={!!(reply && space.deleted.get(reply.id))}
        clearReply={() => setReply(null)}
        onOpenMaker={() => setMakerOpen(true)}
        onOpenImport={() => setImportOpen(true)}
        taRef={taRef}
      />

      <Sheet open={!!action} onClose={() => setAction(null)}>
        {action && (
          <>
            <div className="tiny muted ellipsis" style={{marginBottom: 10, paddingInline: 4}}>
              {action.from === space.me ? 'You' : peer.name}: {summarizeMsg(action, !!space.deleted.get(action.id))}
            </div>
            <div className="react-bar">
              {REACTIONS.map(r => (
                <button
                  key={r}
                  type="button"
                  className={cx('react-pick', myActReact === r && 'on')}
                  aria-pressed={myActReact === r}
                  onClick={() => (space.react(action.id, r), setAction(null))}
                >
                  {r}
                </button>
              ))}
            </div>
            {!space.deleted.get(action.id) && (
              <button type="button" className="list-row" onClick={() => (startReply(action), setAction(null))}>
                <span className="ico"><CornerUpLeft size={18} /></span>Reply
              </button>
            )}
            {action.kind === 'text' && action.text && !space.deleted.get(action.id) && (
              <button type="button" className="list-row" onClick={() => (navigator.clipboard.writeText(action.text!), setAction(null), toast({title: 'Copied'}))}>
                <span className="ico"><Copy size={18} /></span>Copy text
              </button>
            )}
            {(action.kind === 'image' || action.kind === 'sticker') && action.mediaId && !space.deleted.get(action.id) && !alreadySavedSticker && (
              <button type="button" className="list-row" onClick={() => (saveMsgToStickers(action), setAction(null))}>
                <span className="ico"><Sparkles size={18} /></span>
                {action.kind === 'image' && action.mime === 'image/gif'
                  ? 'Convert GIF to sticker'
                  : action.kind === 'sticker'
                    ? 'Save to stickers'
                    : 'Save as sticker'}
              </button>
            )}
            {action.mediaId && (
              <button
                type="button"
                className="list-row"
                onClick={async () => {
                  const target = action
                  setAction(null)
                  await saveBlobFromMsg(target)
                }}
              >
                <span className="ico"><Download size={18} /></span>Save to device
              </button>
            )}
            {action.from === space.me && !space.deleted.get(action.id) && (
              <button type="button" className="list-row" style={{color: 'var(--bad)'}} onClick={() => (space.deleted.set(action.id, true), setAction(null))}>
                <span className="ico danger">
                  <Trash2 size={18} />
                </span>
                Delete for both
              </button>
            )}
          </>
        )}
      </Sheet>

      <Sheet open={!!stickerView} onClose={() => setStickerView(null)} title="Sticker">
        {stickerView?.mediaId && (
          <div className="col" style={{gap: 14}}>
            <div className="sticker-preview-stage">
              {stickerView.mime === 'image/gif' && <span className="gif-badge preview">Animated GIF</span>}
              <MediaImg
                id={stickerView.mediaId}
                className={cx(stickerView.stickerShape && `stk-shape-${stickerView.stickerShape}`)}
              />
            </div>
            <div className="center">
              <div className="small" style={{fontWeight: 650}}>
                {stickerView.name || 'Shared sticker'}
              </div>
              <div className="tiny muted">
                {stickerView.from === space.me ? 'Sent by you' : `From ${peer.name}`}
              </div>
            </div>

            {savedStickerEntry ? (
              <div className="col" style={{gap: 8}}>
                <div className="card tight flat center small row" style={{justifyContent: 'center', gap: 6, background: 'var(--accent-soft)', color: 'var(--accent-fg)', borderColor: 'var(--accent-border)'}}>
                  <Check size={16} aria-hidden="true" /> Saved in Yours
                </div>
                <button
                  type="button"
                  className="btn sm ghost block"
                  style={{color: 'var(--bad)'}}
                  onClick={() => (space.removeSticker(savedStickerEntry.id), toast({title: 'Removed from Yours'}))}
                >
                  <Trash2 size={15} aria-hidden="true" /> Remove from Yours
                </button>
              </div>
            ) : (
              <button type="button" className="btn block" onClick={() => saveMsgToStickers(stickerView)}>
                <BookmarkPlus size={17} aria-hidden="true" /> Save to my stickers
              </button>
            )}

            <div className="row" style={{gap: 8}}>
              <button
                type="button"
                className="btn sm ghost grow"
                onClick={() => {
                  const sv = stickerView
                  setStickerView(null)
                  if (!sv.mediaId) return
                  space.shareMedia(sv.mediaId)
                  space.addMessage({kind: 'sticker', mediaId: sv.mediaId, mime: sv.mime, name: sv.name, stickerShape: sv.stickerShape, replyTo: reply?.id})
                  if (savedStickerEntry) recordRecentSticker(`custom:${savedStickerEntry.id}`)
                  setReply(null)
                  haptic('light')
                }}
              >
                <Send size={14} aria-hidden="true" /> Send again
              </button>
              <button
                type="button"
                className="btn sm ghost grow"
                onClick={() => {
                  const sv = stickerView
                  setStickerView(null)
                  startReply(sv)
                }}
              >
                <CornerUpLeft size={14} aria-hidden="true" /> Reply
              </button>
              <button
                type="button"
                className="btn sm ghost grow"
                onClick={async () => {
                  const sv = stickerView
                  setStickerView(null)
                  await saveBlobFromMsg(sv)
                }}
              >
                <Download size={14} aria-hidden="true" /> Save file
              </button>
            </div>
          </div>
        )}
      </Sheet>

      <StickerMakerSheet
        open={makerOpen}
        onClose={() => setMakerOpen(false)}
        onOpenImport={() => (setMakerOpen(false), setImportOpen(true))}
        space={space}
        onCreated={(item, sendNow) => {
          if (sendNow) {
            space.addMessage({kind: 'sticker', mediaId: item.mediaId, mime: item.mime, name: item.label, stickerShape: item.shape, replyTo: reply?.id})
            recordRecentSticker(`custom:${item.id}`)
            setReply(null)
            haptic('light')
          }
        }}
      />

      <WhatsAppImportSheet open={importOpen} onClose={() => setImportOpen(false)} />

      {view?.mediaId && (
        <Viewer
          id={view.mediaId}
          mime={view.mime}
          onClose={() => setView(null)}
          actions={
            <>
              {view.kind === 'image' && (
                <button
                  type="button"
                  className="btn sm primary"
                  onClick={async () => {
                    const target = view
                    setView(null)
                    await saveMsgToStickers(target)
                  }}
                >
                  <Sparkles size={15} aria-hidden="true" />
                  {view.mime === 'image/gif' ? 'Convert GIF to sticker' : 'Save as sticker'}
                </button>
              )}
              <button
                type="button"
                className="btn sm"
                onClick={async () => {
                  const target = view
                  await saveBlobFromMsg(target)
                }}
              >
                <Download size={15} aria-hidden="true" /> Save
              </button>
            </>
          }
        />
      )}
    </div>
  )
}
