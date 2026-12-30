import {useEffect, useId, useRef, useState, type ReactNode} from 'react'
import {ChevronLeft, Gamepad2, Heart, House, MessageCircle, X} from 'lucide-react'
import {back, nav, START_TABS, takeFocus} from '../lib/nav'
import {settings} from '../lib/settings'
import {getMediaUrl, onMediaStored} from '../lib/idb'
import {dismissToast, toasts} from '../lib/notify'
import type {Profile} from '../lib/identity'
import type {ConnState} from '../lib/space'
import {cx} from '../lib/util'

/** OnePair interlocking twin-rings mark rendered cleanly in brand tokens. */
export const BrandMark = ({size = 56}: {size?: number}) => (
  <span className="brand-mark" style={{width: size, height: size}} aria-hidden="true">
    <svg width={Math.round(size * 0.64)} height={Math.round(size * 0.64)} viewBox="0 0 64 64" fill="none">
      <circle cx="25" cy="30" r="14" stroke="#fdfbf7" strokeWidth="5.2" />
      <circle cx="39" cy="34" r="14" stroke="#fdfbf7" strokeOpacity="0.82" strokeWidth="5.2" />
    </svg>
  </span>
)

export const Avatar = ({p, size = 40, conn}: {p: Profile; size?: number; conn?: ConnState}) => (
  <div className="avatar" style={{width: size, height: size, fontSize: size * 0.5}}>
    {p.avatar ? <img src={p.avatar} alt={p.name || 'Avatar'} /> : <span aria-hidden="true">{p.emoji}</span>}
    {conn && <i className={cx('dot', conn === 'online' && 'on', conn === 'searching' && 'searching')} aria-hidden="true" />}
  </div>
)

export const TopBar = ({title, sub, right, noBack}: {title: ReactNode; sub?: ReactNode; right?: ReactNode; noBack?: boolean}) => (
  <header className="topbar">
    {!noBack && (
      <button type="button" className="icon-btn" onClick={back} aria-label="Back">
        <ChevronLeft size={21} aria-hidden="true" />
      </button>
    )}
    <div className="title">
      <h2 className="ellipsis">{title}</h2>
      {sub && <div className="muted small ellipsis">{sub}</div>}
    </div>
    {right}
  </header>
)

/**
 * Bottom sheet built on native <dialog> (Modern Web Guidance):
 * provides top-layer rendering, inert background, focus return, Esc/back dismiss,
 * plus pointer-outside light-dismiss fallback for WebViews without `closedby`.
 */
export const Sheet = ({open, onClose, children, title}: {open: boolean; onClose: () => void; children: ReactNode; title?: ReactNode}) => {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (open && !el.open) el.showModal()
    else if (!open && el.open) el.close()
  }, [open])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const handleClose = () => {
      el.returnValue = ''
      onCloseRef.current()
    }
    el.addEventListener('close', handleClose)

    let pressedOutside = false
    const outside = (e: PointerEvent) => {
      const r = el.getBoundingClientRect()
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
    }
    const onDown = (e: PointerEvent) => {
      if ('closedBy' in HTMLDialogElement.prototype) return
      pressedOutside = outside(e)
    }
    const onUp = (e: PointerEvent) => {
      if ('closedBy' in HTMLDialogElement.prototype) return
      if (pressedOutside && outside(e) && el.open) el.close()
      pressedOutside = false
    }
    el.addEventListener('pointerdown', onDown)
    el.addEventListener('pointerup', onUp)
    return () => {
      el.removeEventListener('close', handleClose)
      el.removeEventListener('pointerdown', onDown)
      el.removeEventListener('pointerup', onUp)
    }
  }, [])

  return (
    <dialog
      ref={ref}
      className="sheet-dialog"
      {...({closedby: 'any'} as Record<string, string>)}
      aria-labelledby={title ? titleId : undefined}
      aria-label={title ? undefined : 'Sheet'}
    >
      {open && (
        <div className="sheet">
          <div className="grab" aria-hidden="true" />
          {title && (
            <div className="row between" style={{marginBottom: 14}}>
              <h2 id={titleId}>{title}</h2>
              <button type="button" className="icon-btn" onClick={() => ref.current?.close()} aria-label="Close">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          )}
          {children}
        </div>
      )}
    </dialog>
  )
}

export const Switch = ({checked, onChange, label}: {checked: boolean; onChange: (v: boolean) => void; label?: string}) => (
  <label className="switch">
    <input type="checkbox" checked={checked} aria-label={label} onChange={e => onChange(e.target.checked)} />
    <span />
  </label>
)

export const Seg = <T extends string>({value, options, onChange}: {value: T; options: [T, ReactNode][]; onChange: (v: T) => void}) => (
  <div className="seg" role="group">
    {options.map(([v, label]) => (
      <button key={v} type="button" className={cx(v === value && 'on')} aria-pressed={v === value} onClick={() => onChange(v)}>
        {label}
      </button>
    ))}
  </div>
)

export const useMediaUrl = (id?: string) => {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    if (!id) return setUrl(null)
    const load = () => getMediaUrl(id).then(u => live && setUrl(u))
    load()
    const off = onMediaStored(sid => sid === id && load())
    return () => {
      live = false
      off()
    }
  }, [id])
  return url
}

export const MediaImg = ({id, className, style, onClick}: {id: string; className?: string; style?: React.CSSProperties; onClick?: () => void}) => {
  const url = useMediaUrl(id)
  if (!url) return <div className={className} style={{...style, minHeight: 120, display: 'grid', placeItems: 'center'}}><div className="spinner" /></div>
  return <img src={url} className={className} style={style} onClick={onClick} alt="" loading="lazy" decoding="async" />
}

export const Empty = ({emoji, icon, title, children}: {emoji?: string; icon?: ReactNode; title: string; children?: ReactNode}) => (
  <div className="empty">
    {icon ? <div className="empty-ico" aria-hidden="true">{icon}</div> : emoji && <div className="e" aria-hidden="true">{emoji}</div>}
    <h3>{title}</h3>
    {children && <div className="small" style={{maxWidth: 300}}>{children}</div>}
  </div>
)

const EMOJIS = ['🙂', '😎', '🦊', '🐼', '🐱', '🐶', '🐻', '🐰', '🦄', '🐸', '🐧', '🌸', '🌻', '🌙', '⭐', '🔥', '🍓', '🍑', '🍒', '🧁', '🎧', '🎮', '🏀', '🎸', '💜', '💙', '💚', '🧡', '👑', '🦋', '🐢', '👻']

export const EmojiPicker = ({value, onChange, list = EMOJIS}: {value: string; onChange: (e: string) => void; list?: string[]}) => (
  <div className="emoji-picker">
    {list.map(e => (
      <button key={e} type="button" className={cx(e === value && 'on')} aria-pressed={e === value} onClick={() => onChange(e)}>
        {e}
      </button>
    ))}
  </div>
)

export const Toasts = () => {
  const list = toasts.use(s => s.list)
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map(t => (
        <div
          key={t.id}
          className="toast"
          onClick={() => {
            t.action?.()
            dismissToast(t.id)
          }}
        >
          {t.icon && <span style={{fontSize: 22}} aria-hidden="true">{t.icon}</span>}
          <div className="grow">
            <div style={{fontWeight: 600}}>{t.title}</div>
            {t.body && <div className="small muted ellipsis">{t.body}</div>}
          </div>
        </div>
      ))}
    </div>
  )
}

export type ViewerItem = {id: string; mime?: string}

export const Viewer = ({
  id,
  mime,
  items,
  initialIndex = 0,
  actions,
  onClose
}: {
  id?: string
  mime?: string
  items?: ViewerItem[]
  initialIndex?: number
  actions?: ReactNode | ((item: ViewerItem, index: number) => ReactNode)
  onClose: () => void
}) => {
  const list = items?.length ? items : id ? [{id, mime}] : []
  const [idx, setIdx] = useState(() => Math.max(0, Math.min(initialIndex, Math.max(0, list.length - 1))))
  const touchStartX = useRef<number | null>(null)
  const current = list[idx] ?? list[0]
  const url = useMediaUrl(current?.id)

  useEffect(() => {
    setIdx(Math.max(0, Math.min(initialIndex, Math.max(0, list.length - 1))))
  }, [initialIndex, list.length])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowLeft' && list.length > 1) setIdx(i => (i > 0 ? i - 1 : i))
      if (e.key === 'ArrowRight' && list.length > 1) setIdx(i => (i < list.length - 1 ? i + 1 : i))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, list.length])

  if (!current) return null
  const renderedActions = typeof actions === 'function' ? actions(current, idx) : actions

  return (
    <div
      className="viewer"
      onClick={onClose}
      onTouchStart={e => {
        if (e.touches.length === 1) touchStartX.current = e.touches[0].clientX
      }}
      onTouchEnd={e => {
        if (touchStartX.current === null || list.length <= 1 || e.changedTouches.length !== 1) return
        const dx = e.changedTouches[0].clientX - touchStartX.current
        touchStartX.current = null
        if (dx > 50) setIdx(i => (i > 0 ? i - 1 : i))
        else if (dx < -50) setIdx(i => (i < list.length - 1 ? i + 1 : i))
      }}
      role="dialog"
      aria-label="Media preview"
    >
      {list.length > 1 && (
        <div className="viewer-counter tabular" aria-live="polite">
          {idx + 1} / {list.length}
        </div>
      )}
      {url &&
        (current.mime?.startsWith('video') ? (
          <video src={url} controls autoPlay playsInline onClick={e => e.stopPropagation()} />
        ) : (
          <img src={url} alt="" onClick={e => e.stopPropagation()} />
        ))}
      {list.length > 1 && (
        <>
          <button
            type="button"
            className="icon-btn viewer-nav prev"
            disabled={idx === 0}
            onClick={e => (e.stopPropagation(), setIdx(i => Math.max(0, i - 1)))}
            aria-label="Previous photo"
          >
            <ChevronLeft size={22} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn viewer-nav next"
            disabled={idx === list.length - 1}
            onClick={e => (e.stopPropagation(), setIdx(i => Math.min(list.length - 1, i + 1)))}
            aria-label="Next photo"
          >
            <ChevronLeft size={22} style={{transform: 'rotate(180deg)'}} aria-hidden="true" />
          </button>
        </>
      )}
      {renderedActions && (
        <div className="viewer-actions" onClick={e => e.stopPropagation()}>
          {renderedActions}
        </div>
      )}
      <button type="button" className="icon-btn x" onClick={onClose} aria-label="Close">
        <X aria-hidden="true" />
      </button>
    </div>
  )
}

/** Scroll an element into view and pulse it so the user sees what a notification pointed at. */
export const flashEl = (el: Element | null) => {
  if (!el) return false
  el.scrollIntoView({block: 'center', behavior: 'smooth'})
  el.classList.remove('flash')
  void (el as HTMLElement).offsetWidth // restart the animation
  el.classList.add('flash')
  ;(el as HTMLElement).dataset.flashed = String(Date.now()) // lets tests verify the highlight after it fades
  setTimeout(() => el.classList.remove('flash'), 2400)
  return true
}

/**
 * Run `handle` for the pending deep-link focus (from a notification or nudge). Return true when handled –
 * the focus is then cleared; return false to leave it for the screen it belongs to.
 */
export const useFocusTarget = (handle: (focus: string) => boolean, deps: unknown[] = []) => {
  const focus = nav.use(s => s.focus)
  const ref = useRef(handle)
  ref.current = handle
  useEffect(() => {
    if (!focus) return
    const t = setTimeout(() => ref.current(focus) && takeFocus(), 180)
    return () => clearTimeout(t)
    // `deps` lets a screen retry once its data (e.g. older messages) has rendered.
  }, [focus, ...deps])
}

const START_META: Record<string, {icon: typeof House; label: string}> = {
  home: {icon: House, label: 'Home'},
  chat: {icon: MessageCircle, label: 'Chat'},
  moments: {icon: Heart, label: 'Moments'},
  play: {icon: Gamepad2, label: 'Play'}
}

/** Choose which page OnePair opens on (applies from the next launch; also used as the Back-button home). */
export const StartPagePicker = () => {
  const start = settings.use(s => s.startTab)
  return (
    <div className="start-picker">
      {START_TABS.map(t => {
        const Meta = START_META[t]
        const Icon = Meta.icon
        return (
          <button
            key={t}
            type="button"
            className={cx(start === t && 'on')}
            aria-pressed={start === t}
            onClick={() => settings.set({startTab: t as typeof start})}
          >
            <Icon size={20} strokeWidth={start === t ? 2.2 : 1.85} aria-hidden="true" />
            {Meta.label}
          </button>
        )
      })}
    </div>
  )
}
