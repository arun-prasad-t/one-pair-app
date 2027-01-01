import {useEffect, useMemo, useRef, useState} from 'react'
import {
  Calendar,
  CalendarDays,
  CalendarHeart,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  HeartHandshake,
  History,
  ImagePlus,
  Lock,
  Mail,
  MessageCircle,
  MessageSquareQuote,
  Mic,
  Minus,
  Pencil,
  Phone,
  Plus,
  Smile,
  Sparkles,
  Trash2,
  Users,
  X
} from 'lucide-react'
import {CoffeeCupSvg} from '../components/CoffeeSvg'
import {EmojiPicker, Empty, flashEl, MediaImg, Seg, Sheet, Switch, useFocusTarget, Viewer, type ViewerItem} from '../components/ui'
import {adjustCaffeineAllSpaces, caffeineStats, coffeeMemories, type CoffeeMemory} from '../lib/caffeine'
import {
  dayNumberTogether,
  hasActivity,
  indexCalendar,
  latestActiveDay,
  monthGrid,
  monthStats,
  specialEventsForMonth
} from '../lib/calendar'
import {TOUCHES} from '../lib/content'
import {dayMediaIds, daysTogether, onThisDay, upcoming} from '../lib/days'
import type {Mode} from '../lib/identity'
import {compressImage, pickFiles} from '../lib/media'
import {openRoute} from '../lib/nav'
import {settings} from '../lib/settings'
import type {Space} from '../lib/space'
import {allSpaces, useActiveSpace, useSpaceVersion} from '../lib/spaces'
import type {DayKind, SpecialDay} from '../lib/types'
import {cx, fmtDuration, fmtTime, parseDateKey, todayKey, uid} from '../lib/util'

const KINDS: [DayKind, string, string][] = [
  ['countdown', 'Countdown', '⏳'],
  ['birthday', 'Birthday', '🎂'],
  ['anniversary', 'Anniversary', '💞'],
  ['memory', 'Memory', '📸'],
  ['custom', 'Other', '⭐']
]

const DAY_EMOJI = ['⏳', '🎂', '💞', '📸', '⭐', '✈️', '🎉', '🎄', '🏖️', '🎓', '💍', '🏠', '🎁', '🍰', '🎬', '🎵', '🌹', '🐾', '⚽', '🎮', '🍕', '☕', '🌙', '💜']
const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
const MAX_MEMORY_PHOTOS = 20
const COFFEE_PREVIEW = 5

/**
 * Accessible horizontal memory photo carousel (Modern Web Guidance):
 * CSS scroll-snap track, prev/next buttons before the track, focus redirect on disable,
 * rAF live dot updates, scrollend (with debounced fallback) polite status announcements.
 */
const MemoryPhotos = ({ids, title, onOpen}: {ids: string[]; title: string; onOpen: (index: number) => void}) => {
  const trackRef = useRef<HTMLDivElement>(null)
  const prevRef = useRef<HTMLButtonElement>(null)
  const nextRef = useRef<HTMLButtonElement>(null)
  const [activeIdx, setActiveIdx] = useState(0)
  const [status, setStatus] = useState('')
  const settledRef = useRef(0)
  const pendingRef = useRef<number | null>(null)
  const rafRef = useRef(0)
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined)

  const nearestIndex = () => {
    const el = trackRef.current
    if (!el || el.clientWidth === 0) return 0
    return Math.max(0, Math.min(ids.length - 1, Math.round(el.scrollLeft / el.clientWidth)))
  }

  const settle = () => {
    const next = nearestIndex()
    pendingRef.current = null
    setActiveIdx(next)
    if (next !== settledRef.current) {
      settledRef.current = next
      setStatus(`Photo ${next + 1} of ${ids.length}`)
    }
  }

  useEffect(() => {
    if (ids.length <= 1) return
    const el = trackRef.current
    if (!el) return
    const hasScrollEnd = 'onscrollend' in el
    const onScroll = () => {
      if (pendingRef.current === null) {
        if (!rafRef.current) {
          rafRef.current = requestAnimationFrame(() => {
            rafRef.current = 0
            setActiveIdx(nearestIndex())
          })
        }
      }
      if (!hasScrollEnd) {
        clearTimeout(debounceRef.current)
        debounceRef.current = setTimeout(settle, 140)
      }
    }
    const onScrollEnd = () => settle()
    el.addEventListener('scroll', onScroll, {passive: true})
    if (hasScrollEnd) el.addEventListener('scrollend', onScrollEnd)
    return () => {
      el.removeEventListener('scroll', onScroll)
      if (hasScrollEnd) el.removeEventListener('scrollend', onScrollEnd)
      cancelAnimationFrame(rafRef.current)
      clearTimeout(debounceRef.current)
    }
  }, [ids.length])

  const goTo = (target: number) => {
    const el = trackRef.current
    const clamped = Math.max(0, Math.min(ids.length - 1, target))
    if (!el) return
    pendingRef.current = clamped
    setActiveIdx(clamped)
    if (clamped === 0 && document.activeElement === prevRef.current) nextRef.current?.focus()
    if (clamped === ids.length - 1 && document.activeElement === nextRef.current) prevRef.current?.focus()
    el.scrollTo({left: clamped * el.clientWidth})
    if (!('onscrollend' in el)) {
      clearTimeout(debounceRef.current)
      debounceRef.current = setTimeout(settle, 300)
    }
  }

  if (ids.length === 0) return null
  if (ids.length === 1) {
    return (
      <button type="button" style={{display: 'block', width: '100%', marginTop: 10}} onClick={() => onOpen(0)} aria-label={`View ${title} photo`}>
        <MediaImg id={ids[0]} className="tl-photo" style={{marginTop: 0}} />
      </button>
    )
  }

  return (
    <section className="mem-carousel" aria-roledescription="carousel" aria-label={`${title} photos`}>
      <div className="mem-carousel-controls">
        <button
          ref={prevRef}
          type="button"
          disabled={activeIdx === 0}
          onClick={() => goTo((pendingRef.current ?? activeIdx) - 1)}
          aria-label="Previous photo"
        >
          <ChevronLeft size={18} aria-hidden="true" />
        </button>
        <button
          ref={nextRef}
          type="button"
          disabled={activeIdx === ids.length - 1}
          onClick={() => goTo((pendingRef.current ?? activeIdx) + 1)}
          aria-label="Next photo"
        >
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      </div>
      <div className="mem-carousel-count tabular" aria-hidden="true">
        {activeIdx + 1} / {ids.length}
      </div>
      <div className="mem-carousel-track" ref={trackRef} tabIndex={0} role="group" aria-label="Photos">
        {ids.map((id, i) => (
          <div key={id} className="mem-carousel-slide" role="group" aria-roledescription="slide" aria-label={`${i + 1} of ${ids.length}`}>
            <button type="button" onClick={() => onOpen(i)} aria-label={`Open photo ${i + 1} of ${ids.length}`}>
              <MediaImg id={id} />
            </button>
          </div>
        ))}
      </div>
      <p className="sr-only" role="status" aria-live="polite">{status}</p>
      <nav className="mem-carousel-dots" aria-label="Choose a photo">
        {ids.map((id, i) => (
          <button
            key={id}
            type="button"
            aria-current={activeIdx === i ? 'true' : undefined}
            aria-label={`Go to photo ${i + 1} of ${ids.length}`}
            onClick={() => goTo(i)}
          >
            <i aria-hidden="true" />
          </button>
        ))}
      </nav>
    </section>
  )
}

const cups = (n: number) => `${n} ${n === 1 ? 'cup' : 'cups'}`

/** Both people's cups and times for one day, side by side. */
const CoffeePair = ({
  myName,
  theirName,
  mine,
  theirs,
  myLogs = [],
  theirLogs = []
}: {
  myName: string
  theirName: string
  mine: number
  theirs: number
  myLogs?: number[]
  theirLogs?: number[]
}) => (
  <dl className="coffee-pair">
    {([[myName, mine, myLogs], [theirName, theirs, theirLogs]] as const).map(([name, n, logs], i) => (
      <div key={i}>
        <dt className="ellipsis">{name}</dt>
        <dd className="tabular">
          {cups(n)}
          {n > 0 && logs.length > 0 && <span className="muted"> · {logs.slice(-4).map(fmtTime).join(', ')}</span>}
        </dd>
      </div>
    ))}
  </dl>
)

const CoffeeMemoryCard = ({c, peerName, onOpen}: {c: CoffeeMemory; peerName: string; onOpen: () => void}) => (
  <button type="button" className="card tap tl-item tl-coffee" onClick={onOpen}>
    <span className="tiny muted">{parseDateKey(c.key).toLocaleDateString([], {dateStyle: 'medium'})}</span>
    <h3 style={{marginTop: 2}}>{c.together ? '☕ Coffee at the same time' : '☕ You both had coffee'}</h3>
    <CoffeePair myName="You" theirName={peerName} mine={c.mine} theirs={c.theirs} myLogs={c.myLogs} theirLogs={c.theirLogs} />
  </button>
)

type EditorState = {day: SpecialDay | null; initialDate?: string; initialKind?: DayKind} | null

const DayEditor = ({
  space,
  day,
  initialDate,
  initialKind,
  open,
  onClose
}: {
  space: Space
  day: SpecialDay | null
  initialDate?: string
  initialKind?: DayKind
  open: boolean
  onClose: () => void
}) => {
  const defaultKind = day?.kind ?? initialKind ?? 'countdown'
  const [kind, setKind] = useState<DayKind>(defaultKind)
  const [title, setTitle] = useState(day?.title ?? '')
  const [date, setDate] = useState(day?.date ?? initialDate ?? todayKey())
  const [yearly, setYearly] = useState(day?.yearly ?? false)
  const [emoji, setEmoji] = useState(day?.emoji ?? KINDS.find(k => k[0] === defaultKind)?.[2] ?? '⏳')
  const [note, setNote] = useState(day?.note ?? '')
  const [photos, setPhotos] = useState<string[]>(() => dayMediaIds(day))
  const [addingPhotos, setAddingPhotos] = useState(false)

  const addPhotos = async () => {
    const remaining = MAX_MEMORY_PHOTOS - photos.length
    if (remaining <= 0) return
    const files = await pickFiles('image/*', true)
    if (!files.length) return
    setAddingPhotos(true)
    try {
      const added: string[] = []
      for (const f of files.slice(0, remaining)) {
        const {blob} = await compressImage(f)
        added.push(await space.addMedia(blob, f.name))
      }
      if (added.length) setPhotos(prev => [...prev, ...added])
    } finally {
      setAddingPhotos(false)
    }
  }

  const save = () => {
    const d: SpecialDay = {
      id: day?.id ?? uid(),
      title: title.trim(),
      date,
      kind,
      yearly: kind === 'birthday' || kind === 'anniversary' ? true : yearly,
      emoji,
      note: note.trim() || undefined,
      mediaId: photos[0],
      mediaIds: photos.length ? photos : undefined,
      by: day?.by ?? space.me,
      ts: day?.ts ?? Date.now()
    }
    space.days.set(d.id, d)
    onClose()
  }

  return (
    <Sheet open={open} onClose={onClose} title={day ? 'Edit special day' : initialKind === 'memory' ? 'Add a memory' : 'Add a special day'}>
      <div className="col" style={{gap: 12}}>
        <div className="chips">
          {KINDS.map(([k, label, e]) => (
            <button key={k} type="button" className={cx('chip', kind === k && 'on')} onClick={() => (setKind(k), setEmoji(e))}>
              {e} {label}
            </button>
          ))}
        </div>
        <input className="input" placeholder={kind === 'memory' ? 'What happened?' : kind === 'birthday' ? "Whose birthday?" : 'Title'} value={title} onChange={e => setTitle(e.target.value)} maxLength={60} />
        <input className="input" type="date" value={date} onChange={e => setDate(e.target.value)} />
        {kind !== 'birthday' && kind !== 'anniversary' && kind !== 'memory' && (
          <div className="row between">
            <span>Repeats every year</span>
            <Switch checked={yearly} onChange={setYearly} label="Repeats every year" />
          </div>
        )}
        <textarea className="textarea" placeholder="A note (optional)" value={note} onChange={e => setNote(e.target.value)} maxLength={500} />

        {photos.length > 0 && (
          <div className="mem-edit-grid">
            {photos.map((pid, idx) => (
              <div key={pid} className="mem-edit-thumb">
                <MediaImg id={pid} />
                {idx === 0 && <span className="mem-cover-tag">Cover</span>}
                <button
                  type="button"
                  className="mem-edit-del"
                  onClick={() => setPhotos(prev => prev.filter(x => x !== pid))}
                  aria-label={`Remove photo ${idx + 1}`}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        )}

        {photos.length < MAX_MEMORY_PHOTOS && (
          <button type="button" className="btn ghost" disabled={addingPhotos} onClick={addPhotos}>
            <ImagePlus size={17} aria-hidden="true" />
            {addingPhotos
              ? 'Adding photos…'
              : photos.length > 0
                ? `Add more photos (${photos.length} / ${MAX_MEMORY_PHOTOS})`
                : 'Add photos'}
          </button>
        )}

        <div className="card tight flat" style={{background: 'var(--surface-2)'}}>
          <EmojiPicker value={emoji} onChange={setEmoji} list={DAY_EMOJI} />
        </div>
        <div className="row">
          {day && (
            <button type="button" className="btn danger" onClick={() => (space.days.delete(day.id), onClose())} aria-label="Delete">
              <Trash2 size={17} aria-hidden="true" />
            </button>
          )}
          <button type="button" className="btn grow" disabled={!title.trim() || !date || addingPhotos} onClick={save}>
            Save
          </button>
        </div>
      </div>
    </Sheet>
  )
}

const SinceEditor = ({space, open, onClose}: {space: Space; open: boolean; onClose: () => void}) => {
  const [since, setSince] = useState((space.meta.get('since') as string) ?? '')
  const [mode, setMode] = useState<Mode>((space.meta.get('mode') as Mode) ?? 'friends')
  return (
    <Sheet open={open} onClose={onClose} title="Your story">
      <div className="col" style={{gap: 12}}>
        <Seg
          value={mode}
          onChange={setMode}
          options={[
            ['friends', <><Users size={14} aria-hidden="true" /> Best friends</>],
            ['couple', <><HeartHandshake size={14} aria-hidden="true" /> Couple</>]
          ]}
        />
        <div>
          <label className="label">{mode === 'couple' ? 'Together since' : 'Friends since'}</label>
          <input className="input" type="date" max={todayKey()} value={since} onChange={e => setSince(e.target.value)} />
        </div>
        <button
          type="button"
          className="btn block"
          onClick={() => {
            space.doc.transact(() => {
              space.meta.set('mode', mode)
              if (since) space.meta.set('since', since)
            })
            onClose()
          }}
        >
          Save
        </button>
        <p className="tiny muted center">Changes sync to both of you.</p>
      </div>
    </Sheet>
  )
}

export default function Moments() {
  const space = useActiveSpace()
  const v = useSpaceVersion(space)
  const today = todayKey()
  const now = new Date()

  const [view, setView] = useState<'calendar' | 'timeline'>('calendar')
  const [calYear, setCalYear] = useState(now.getFullYear())
  const [calMonth, setCalMonth] = useState(now.getMonth())
  const [selectedDay, setSelectedDay] = useState(today)
  const [monthPickerOpen, setMonthPickerOpen] = useState(false)
  const [editing, setEditing] = useState<EditorState>(null)
  const [sinceOpen, setSinceOpen] = useState(false)
  const [allCoffees, setAllCoffees] = useState(false)
  const [preview, setPreview] = useState<{items: ViewerItem[]; index: number} | null>(null)

  const data = useMemo(() => {
    if (!space) return null
    const memories = [...space.days.values()].filter(d => d.kind === 'memory').sort((a, b) => b.date.localeCompare(a.date))
    const calIndex = indexCalendar(space)
    const monthEvents = specialEventsForMonth(space, calYear, calMonth)
    const grid = monthGrid(calYear, calMonth)
    const stats = monthStats(calIndex, calYear, calMonth)
    const latest = latestActiveDay(calIndex)
    const cafCfg = settings.get()
    const cafStats = caffeineStats(space, space.me, cafCfg.caffeineMgPerCup)
    return {
      since: space.meta.get('since') as string | undefined,
      mode: (space.meta.get('mode') as Mode) ?? 'friends',
      list: upcoming(space),
      memories,
      otd: onThisDay(space),
      calIndex,
      monthEvents,
      grid,
      stats,
      latest,
      cafStats,
      coffees: coffeeMemories(cafStats),
      cafGoal: cafCfg.caffeineGoal,
      cafMgPerCup: cafCfg.caffeineMgPerCup
    }
  }, [space, v, calYear, calMonth])

  useFocusTarget(
    f => {
      if (f === 'calendar') {
        setView('calendar')
        return true
      }
      if (f.startsWith('cal-')) {
        const key = f.slice(4)
        if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
          const dt = parseDateKey(key)
          setView('calendar')
          setCalYear(dt.getFullYear())
          setCalMonth(dt.getMonth())
          setSelectedDay(key)
          return true
        }
      }
      if (f.startsWith('day-')) {
        setView('timeline')
        return flashEl(document.querySelector(`[data-focus="${CSS.escape(f)}"]`))
      }
      return false
    },
    [v]
  )

  if (!space || !data) return null
  const peer = space.peerProfile()
  const me = space.myProfile()

  const stepMonth = (delta: number) => {
    const dt = new Date(calYear, calMonth + delta, 1)
    setCalYear(dt.getFullYear())
    setCalMonth(dt.getMonth())
  }

  const jumpToDate = (key: string) => {
    const dt = parseDateKey(key)
    setCalYear(dt.getFullYear())
    setCalMonth(dt.getMonth())
    setSelectedDay(key)
    setView('calendar')
  }

  const monthLabel = new Date(calYear, calMonth, 1).toLocaleDateString([], {month: 'long', year: 'numeric'})
  const isCurrentMonth = calYear === now.getFullYear() && calMonth === now.getMonth()
  const showTodayBtn = !isCurrentMonth || selectedDay !== today

  const selSummary = data.calIndex.get(selectedDay)
  const selEvents = data.monthEvents.get(selectedDay) ?? []
  const selHasAny = hasActivity(selSummary) || selEvents.length > 0
  const selDayNum = dayNumberTogether(data.since, selectedDay)
  const selDateLabel = parseDateKey(selectedDay).toLocaleDateString([], {weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'})
  const selMonthVal = `${calYear}-${String(calMonth + 1).padStart(2, '0')}`
  const selMinePhoto = selSummary?.photos.mine
  const selTheirPhoto = selSummary?.photos.theirs
  const theirPhotoLocked = selectedDay === today && !!selTheirPhoto && !selMinePhoto

  const describeDay = (key: string) => {
    const s = data.calIndex.get(key)
    const evs = data.monthEvents.get(key) ?? []
    const parts: string[] = []
    if (evs.length) parts.push(`${evs.length} event${evs.length > 1 ? 's' : ''}`)
    if (s?.days.length) parts.push(`${s.days.length} memor${s.days.length > 1 ? 'ies' : 'y'}`)
    if (s?.photos.mine || s?.photos.theirs) parts.push('photo')
    if (s?.daily) parts.push('question')
    if (s?.messages?.count) parts.push(`${s.messages.count} message${s.messages.count > 1 ? 's' : ''}`)
    if (s?.notes.length) parts.push(`${s.notes.length} letter${s.notes.length > 1 ? 's' : ''}`)
    const cups = (s?.caffeine?.mine ?? 0) + (s?.caffeine?.theirs ?? 0)
    if (cups) parts.push(`${cups} coffee${cups > 1 ? 's' : ''}`)
    const label = parseDateKey(key).toLocaleDateString([], {weekday: 'short', month: 'long', day: 'numeric', year: 'numeric'})
    return parts.length ? `${label} — ${parts.join(', ')}` : label
  }

  return (
    <main className="screen">
      <header className="topbar">
        <h1>Moments</h1>
        <button
          type="button"
          className="icon-btn accent"
          onClick={() => setEditing({day: null, initialDate: view === 'calendar' ? selectedDay : today, initialKind: view === 'calendar' ? 'memory' : 'countdown'})}
          aria-label="Add memory or special day"
        >
          <Plus size={21} aria-hidden="true" />
        </button>
      </header>

      <div style={{marginBottom: 14}}>
        <Seg
          value={view}
          onChange={setView}
          options={[
            ['calendar', <><CalendarDays size={15} aria-hidden="true" /> Calendar</>],
            ['timeline', <><History size={15} aria-hidden="true" /> Timeline</>]
          ]}
        />
      </div>

      {view === 'calendar' ? (
        <>
          <section className="card cal-card" aria-label="Memory calendar">
            <div className="cal-head">
              <button type="button" className="icon-btn plain" style={{width: 38, height: 38}} onClick={() => stepMonth(-1)} aria-label="Previous month">
                <ChevronLeft size={20} aria-hidden="true" />
              </button>
              <button type="button" className="cal-title-btn" onClick={() => setMonthPickerOpen(true)} aria-label={`Jump to month, currently ${monthLabel}`}>
                {monthLabel}
              </button>
              <button type="button" className="icon-btn plain" style={{width: 38, height: 38}} onClick={() => stepMonth(1)} aria-label="Next month">
                <ChevronRight size={20} aria-hidden="true" />
              </button>
            </div>

            {showTodayBtn && (
              <div className="row" style={{justifyContent: 'center', marginBottom: 8}}>
                <button type="button" className="chip on" style={{minHeight: 30, padding: '3px 12px', fontSize: 12}} onClick={() => jumpToDate(today)}>
                  Back to Today
                </button>
              </div>
            )}

            <div className="cal-weekdays" aria-hidden="true">
              {WEEKDAYS.map(w => (
                <span key={w}>{w}</span>
              ))}
            </div>

            <div className="cal-grid" role="grid" aria-label={monthLabel}>
              {data.grid.map(cell => {
                const s = data.calIndex.get(cell.key)
                const evs = data.monthEvents.get(cell.key) ?? []
                const isToday = cell.key === today
                const isSel = cell.key === selectedDay
                const hasMemOrPhoto = !!(s?.days.length || s?.photos.mine || s?.photos.theirs || s?.messages?.media.length)
                const hasPromptOrNote = !!(s?.daily || s?.notes.length)
                const hasTalkOrMood = !!((s?.messages && (s.messages.count || s.messages.calls.length || s.messages.touches.length)) || s?.moods.length || s?.listsDone.length)
                const hasCoffee = !!((s?.caffeine?.mine ?? 0) > 0 || (s?.caffeine?.theirs ?? 0) > 0)
                const hasSpecial = evs.length > 0 || !!s?.days.some(d => d.kind !== 'memory')

                return (
                  <button
                    key={cell.key}
                    type="button"
                    className={cx('cal-cell', !cell.inMonth && 'out', isToday && 'today', isSel && 'sel', hasSpecial && 'special')}
                    aria-label={describeDay(cell.key)}
                    aria-pressed={isSel}
                    onClick={() => {
                      setSelectedDay(cell.key)
                      if (!cell.inMonth) {
                        const dt = parseDateKey(cell.key)
                        setCalYear(dt.getFullYear())
                        setCalMonth(dt.getMonth())
                      }
                    }}
                  >
                    <span className="cal-num">{cell.day}</span>
                    {hasSpecial && <span className="cal-badge" aria-hidden="true" />}
                    <span className="cal-dots" aria-hidden="true">
                      {hasMemOrPhoto && <i className="dot-mem" />}
                      {hasPromptOrNote && <i className="dot-note" />}
                      {hasTalkOrMood && <i className="dot-chat" />}
                      {hasCoffee && <i className="dot-coffee" />}
                    </span>
                  </button>
                )
              })}
            </div>

            <div className="cal-stats">
              <div className="cal-legend" aria-hidden="true">
                <span><i className="dot-mem" /> Memory / photo</span>
                <span><i className="dot-note" /> Question / letter</span>
                <span><i className="dot-chat" /> Chat / mood</span>
                <span><i className="dot-coffee" /> Coffee</span>
              </div>
              <div className="tiny muted tabular" style={{marginTop: 6}}>
                {data.stats.activeDays} active {data.stats.activeDays === 1 ? 'day' : 'days'}
                {data.stats.photos > 0 ? ` · ${data.stats.photos} ${data.stats.photos === 1 ? 'photo' : 'photos'}` : ''}
                {data.stats.questions > 0 ? ` · ${data.stats.questions} ${data.stats.questions === 1 ? 'question' : 'questions'}` : ''}
                {data.stats.messages > 0 ? ` · ${data.stats.messages} msgs` : ''}
                {data.stats.coffees > 0 ? ` · ${data.stats.coffees} ${data.stats.coffees === 1 ? 'coffee' : 'coffees'}` : ''}
              </div>
            </div>
          </section>

          {/* Selected Day Breakdown */}
          <section className="section" aria-label={`Memories for ${selDateLabel}`}>
            <div className="cal-day-head">
              <div className="grow">
                <h2 style={{fontSize: 19}}>{selDateLabel}</h2>
                <div className="row wrap" style={{gap: 6, marginTop: 4}}>
                  {selectedDay === today && <span className="chip on" style={{minHeight: 24, padding: '2px 9px', fontSize: 11}}>Today</span>}
                  {selDayNum !== null && <span className="tiny muted tabular">Day {selDayNum.toLocaleString()} {data.mode === 'couple' ? 'together' : 'of friendship'}</span>}
                </div>
              </div>
              <button
                type="button"
                className="btn sm outline"
                onClick={() => setEditing({day: null, initialDate: selectedDay, initialKind: 'memory'})}
              >
                <Plus size={14} aria-hidden="true" /> Memory
              </button>
            </div>

            {!selHasAny ? (
              <div className="card">
                <Empty icon={<CalendarHeart size={22} />} title="A quiet day">
                  Nothing was logged on {parseDateKey(selectedDay).toLocaleDateString([], {month: 'short', day: 'numeric', year: 'numeric'})}.
                </Empty>
                <div className="row" style={{justifyContent: 'center', marginTop: 4, flexWrap: 'wrap', gap: 8}}>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => setEditing({day: null, initialDate: selectedDay, initialKind: 'memory'})}
                  >
                    Add a memory for this day
                  </button>
                  <button
                    type="button"
                    className="btn sm outline"
                    onClick={() => adjustCaffeineAllSpaces(allSpaces(), selectedDay, 1, data.cafMgPerCup)}
                  >
                    <Plus size={14} aria-hidden="true" /> Log coffee
                  </button>
                  {data.latest && data.latest !== selectedDay && (
                    <button type="button" className="btn sm ghost" onClick={() => jumpToDate(data.latest!)}>
                      Latest active day
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="col" style={{gap: 12}}>
                {/* Auto milestones / anniversaries & Special Days / Memories */}
                {(selEvents.length > 0 || (selSummary?.days.length ?? 0) > 0) && (
                  <div className="col" style={{gap: 10}}>
                    {selEvents.map(ev => (
                      <button
                        key={ev.id}
                        type="button"
                        className="card tap day-card"
                        style={{width: '100%', textAlign: 'left', borderLeft: '3px solid var(--accent-fg)'}}
                        onClick={() => (ev.day ? setEditing({day: ev.day}) : setSinceOpen(true))}
                      >
                        <div className="em" aria-hidden="true">{ev.emoji}</div>
                        <div className="grow">
                          <h3 style={{fontFamily: 'var(--font-display)', fontSize: 16}}>{ev.title}</h3>
                          <div className="tiny muted">
                            {ev.years ? `${ev.years} ${ev.kind === 'birthday' ? 'yrs' : ev.years === 1 ? 'year' : 'years'}` : ev.kind === 'milestone' ? 'Milestone' : 'Story start'}
                          </div>
                        </div>
                        <Sparkles size={16} className="accent-text" aria-hidden="true" />
                      </button>
                    ))}
                    {selSummary?.days.map(m => (
                      <div key={m.id} className="card">
                        <div className="row between" style={{alignItems: 'flex-start'}}>
                          <div className="row grow">
                            <span style={{fontSize: 22}} aria-hidden="true">{m.emoji}</span>
                            <div className="grow">
                              <h3 style={{fontSize: 16.5}}>{m.title}</h3>
                              <div className="tiny muted">{KINDS.find(k => k[0] === m.kind)?.[1] ?? 'Memory'}</div>
                            </div>
                          </div>
                          <button type="button" className="icon-btn plain" style={{width: 34, height: 34}} onClick={() => setEditing({day: m})} aria-label={`Edit ${m.title}`}>
                            <Pencil size={15} aria-hidden="true" />
                          </button>
                        </div>
                        {m.note && <p className="small muted" style={{marginTop: 8, whiteSpace: 'pre-wrap'}}>{m.note}</p>}
                        {(() => {
                          const ids = dayMediaIds(m)
                          return ids.length > 0 ? (
                            <MemoryPhotos ids={ids} title={m.title} onOpen={index => setPreview({items: ids.map(id => ({id})), index})} />
                          ) : null
                        })()}
                      </div>
                    ))}
                  </div>
                )}

                {/* Photo of the Day */}
                {(selMinePhoto || selTheirPhoto) && (
                  <div className="card">
                    <div className="row between" style={{marginBottom: 10}}>
                      <span className="card-eyebrow">
                        <Camera size={14} className="accent-text" aria-hidden="true" />
                        Photo of the day
                      </span>
                      {selectedDay === today && (
                        <button type="button" className="tiny accent-text" style={{fontWeight: 600}} onClick={() => openRoute({sub: 'photo'})}>
                          Open
                        </button>
                      )}
                    </div>
                    <div className="grid2">
                      {[
                        {label: 'You', p: selMinePhoto, locked: false},
                        {label: peer.name, p: selTheirPhoto, locked: theirPhotoLocked}
                      ].map(({label, p, locked}) => (
                        <div key={label} className="col" style={{gap: 5}}>
                          <div className="tiny muted ellipsis">{label}</div>
                          <div className="cal-potd-frame">
                            {p ? (
                              <>
                                <MediaImg
                                  id={p.mediaId}
                                  style={{width: '100%', height: '100%', objectFit: 'cover', filter: locked ? 'blur(16px)' : undefined}}
                                  onClick={() => (locked ? openRoute({sub: 'photo'}) : setPreview({items: [{id: p.mediaId}], index: 0}))}
                                />
                                {locked && (
                                  <div className="photo-overlay">
                                    <Lock size={16} aria-hidden="true" />
                                    <span>Share to unblur</span>
                                  </div>
                                )}
                              </>
                            ) : (
                              <span className="tiny muted center" style={{padding: 8}}>None</span>
                            )}
                          </div>
                          {p?.caption && !locked && <div className="tiny muted ellipsis">{p.caption}</div>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Daily Question */}
                {selSummary?.daily && (
                  <div className="card daily-feature">
                    <div className="row between">
                      <span className="card-eyebrow">
                        <MessageSquareQuote size={14} className="accent-text" aria-hidden="true" />
                        Daily question
                      </span>
                      {selectedDay === today && (
                        <button type="button" className="tiny accent-text" style={{fontWeight: 600}} onClick={() => openRoute({sub: 'daily'})}>
                          Open
                        </button>
                      )}
                    </div>
                    <h3 style={{fontSize: 17, fontWeight: 560, lineHeight: 1.35}}>{selSummary.daily.q}</h3>
                    <div className="col" style={{gap: 8, paddingTop: 6, borderTop: '1px solid var(--border)'}}>
                      <div className="small">
                        <b>You:</b>{' '}
                        {selSummary.daily.answers[space.me]?.text ?? <span className="muted">Not answered</span>}
                      </div>
                      <div className="small row" style={{gap: 6, alignItems: 'flex-start'}}>
                        <b>{peer.name}:</b>
                        {selSummary.daily.answers[space.me] ? (
                          <span>{selSummary.daily.answers[space.peer]?.text ?? <span className="muted">Not answered</span>}</span>
                        ) : selSummary.daily.answers[space.peer] ? (
                          <span className="muted row" style={{gap: 4}}>
                            <Lock size={12} aria-hidden="true" /> Sealed until you answer
                          </span>
                        ) : (
                          <span className="muted">Not answered</span>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Moods */}
                {selSummary && selSummary.moods.length > 0 && (
                  <div className="card">
                    <span className="card-eyebrow" style={{marginBottom: 10}}>
                      <Smile size={14} className="accent-text" aria-hidden="true" />
                      Moods
                    </span>
                    <div className="col" style={{gap: 8}}>
                      {selSummary.moods.map((m, idx) => (
                        <div key={`${m.ts}-${idx}`} className="row" style={{alignItems: 'flex-start'}}>
                          <span style={{fontSize: 22, lineHeight: 1.2}} aria-hidden="true">{m.emoji}</span>
                          <div className="grow">
                            <div className="small">
                              <b>{m.by === space.me ? me.name || 'You' : peer.name}</b> felt <b>{m.label.toLowerCase()}</b>
                            </div>
                            {m.note && <div className="tiny muted" style={{fontStyle: 'italic'}}>“{m.note}”</div>}
                          </div>
                          <span className="tiny muted tabular">{fmtTime(m.ts)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Chat, Calls, Touches & Shared Media */}
                {selSummary?.messages && (selSummary.messages.count > 0 || selSummary.messages.calls.length > 0 || selSummary.messages.touches.length > 0) && (
                  <div className="card">
                    <div className="row between" style={{marginBottom: 10}}>
                      <span className="card-eyebrow">
                        <MessageCircle size={14} className="accent-text" aria-hidden="true" />
                        Chat & moments
                      </span>
                      <span className="tiny muted tabular">
                        {selSummary.messages.count} {selSummary.messages.count === 1 ? 'message' : 'messages'}
                      </span>
                    </div>

                    <div className="row wrap" style={{gap: 6, marginBottom: selSummary.messages.preview || selSummary.messages.media.length ? 10 : 0}}>
                      {selSummary.messages.voiceCount > 0 && (
                        <span className="chip" style={{minHeight: 28, padding: '2px 10px', fontSize: 12}}>
                          <Mic size={12} aria-hidden="true" /> {selSummary.messages.voiceCount} voice
                        </span>
                      )}
                      {selSummary.messages.stickerCount > 0 && (
                        <span className="chip" style={{minHeight: 28, padding: '2px 10px', fontSize: 12}}>
                          <Sparkles size={12} aria-hidden="true" /> {selSummary.messages.stickerCount} sticker{selSummary.messages.stickerCount > 1 ? 's' : ''}
                        </span>
                      )}
                      {selSummary.messages.calls.map(c => (
                        <span key={c.id} className="chip" style={{minHeight: 28, padding: '2px 10px', fontSize: 12}}>
                          <Phone size={12} aria-hidden="true" />
                          {c.call?.missed ? 'Missed call' : `${c.call?.video ? 'Video' : 'Voice'} · ${fmtDuration(c.call?.dur ?? 0)}`}
                        </span>
                      ))}
                      {selSummary.messages.touches.length > 0 && (
                        <span className="chip" style={{minHeight: 28, padding: '2px 10px', fontSize: 12}}>
                          {selSummary.messages.touches.slice(0, 5).map(t => TOUCHES[t.text ?? '']?.emoji ?? '💫').join('')}
                          {selSummary.messages.touches.length > 1 ? ` ${selSummary.messages.touches.length} taps` : ''}
                        </span>
                      )}
                    </div>

                    {selSummary.messages.preview && (
                      <div className="small muted ellipsis" style={{marginBottom: 10, fontStyle: 'italic'}}>
                        “{selSummary.messages.preview}”
                      </div>
                    )}

                    {selSummary.messages.media.length > 0 && (() => {
                      const shown = selSummary.messages.media.slice(0, 8)
                      const items = shown.filter(x => x.mediaId).map(x => ({id: x.mediaId!, mime: x.mime}))
                      return (
                        <div className="cal-media-strip" style={{marginBottom: 10}}>
                          {shown.map((m, idx) => (
                            <button
                              key={m.id}
                              type="button"
                              className="cal-media-thumb"
                              onClick={() => m.mediaId && setPreview({items, index: Math.min(idx, items.length - 1)})}
                              aria-label="View shared media"
                            >
                              {m.mediaId && <MediaImg id={m.mediaId} style={{width: '100%', height: '100%', objectFit: 'cover'}} />}
                            </button>
                          ))}
                        </div>
                      )
                    })()}

                    <button
                      type="button"
                      className="btn ghost sm block"
                      onClick={() => openRoute({pairId: space.pair.id, tab: 'chat', focus: selSummary.messages!.firstId})}
                    >
                      <MessageCircle size={15} aria-hidden="true" /> Open chat from this day
                    </button>
                  </div>
                )}

                {/* Letters & Completed Lists */}
                {selSummary && (selSummary.notes.length > 0 || selSummary.listsDone.length > 0) && (
                  <div className="card">
                    <span className="card-eyebrow" style={{marginBottom: 10}}>
                      {selSummary.notes.length > 0 ? <Mail size={14} className="accent-text" aria-hidden="true" /> : <CheckCircle2 size={14} className="accent-text" aria-hidden="true" />}
                      Letters & checklists
                    </span>
                    <div className="col" style={{gap: 8}}>
                      {selSummary.notes.map(n => {
                        const isReveal = n.kind === 'capsule' && n.revealAt && todayKey(new Date(n.revealAt)) === selectedDay
                        return (
                          <button key={n.id} type="button" className="list-row" style={{padding: '8px 2px', minHeight: 42}} onClick={() => openRoute({sub: 'notes', focus: `note-${n.id}`})}>
                            <span className="ico" style={{width: 32, height: 32, borderRadius: 10}} aria-hidden="true">
                              {isReveal ? <Clock size={15} /> : <Mail size={15} />}
                            </span>
                            <div className="grow">
                              <div className="small ellipsis" style={{fontWeight: 600}}>{n.title ?? 'Love jar note'}</div>
                              <div className="tiny muted">
                                {isReveal ? 'Time capsule opens' : n.from === space.me ? 'Written by you' : `From ${peer.name}`}
                              </div>
                            </div>
                            <ChevronRight size={15} className="muted" aria-hidden="true" />
                          </button>
                        )
                      })}
                      {selSummary.listsDone.map(item => (
                        <div key={item.id} className="row" style={{padding: '4px 2px'}}>
                          <CheckCircle2 size={16} className="accent-text" aria-hidden="true" />
                          <span className="small grow">{item.text}</span>
                          <span className="tiny muted">Done</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Daily Caffeine Card */}
                {selSummary?.caffeine && (selSummary.caffeine.mine > 0 || selSummary.caffeine.theirs > 0) && (
                  <div className="card caf-cal-card">
                    <div className="row" style={{gap: 12}}>
                      <CoffeeCupSvg
                        size={42}
                        fillRatio={Math.min(1, selSummary.caffeine.mine / Math.max(1, data.cafGoal))}
                        steaming={selSummary.caffeine.mine > 0}
                      />
                      <div className="grow">
                        <div className="row between">
                          <span className="card-eyebrow">Caffeine</span>
                          <button
                            type="button"
                            className="tiny accent-text"
                            style={{fontWeight: 600}}
                            onClick={() => openRoute({tab: 'more', sub: 'caffeine'})}
                          >
                            Week &amp; Year stats
                          </button>
                        </div>
                        <div className="row" style={{alignItems: 'baseline', gap: 6, marginTop: 2}}>
                          <strong className="tabular" style={{fontFamily: 'var(--font-display)', fontSize: 22}}>
                            {selSummary.caffeine.mine}
                          </strong>
                          <span className="small muted">
                            {selSummary.caffeine.mine === 1 ? 'cup' : 'cups'} · ~{selSummary.caffeine.mine * data.cafMgPerCup} mg
                          </span>
                        </div>
                      </div>
                      <div className="caf-stepper" role="group" aria-label={`Adjust coffee count for ${selDateLabel}`}>
                        <button
                          type="button"
                          className="caf-step-btn"
                          aria-label="Remove coffee"
                          disabled={selSummary.caffeine.mine <= 0}
                          onClick={() => adjustCaffeineAllSpaces(allSpaces(), selectedDay, -1, data.cafMgPerCup)}
                        >
                          <Minus size={16} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="caf-step-btn plus"
                          aria-label="Add coffee"
                          onClick={() => adjustCaffeineAllSpaces(allSpaces(), selectedDay, 1, data.cafMgPerCup)}
                        >
                          <Plus size={16} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    <CoffeePair
                      myName="You"
                      theirName={peer.name}
                      mine={selSummary.caffeine.mine}
                      theirs={selSummary.caffeine.theirs}
                      myLogs={selSummary.caffeine.myLogs}
                      theirLogs={selSummary.caffeine.theirLogs}
                    />
                  </div>
                )}
              </div>
            )}
          </section>
        </>
      ) : (
        <>
          <button
            type="button"
            className="card tap caf-timeline-card"
            style={{width: '100%', textAlign: 'left', marginBottom: 12}}
            onClick={() => openRoute({tab: 'more', sub: 'caffeine'})}
          >
            <div className="row" style={{gap: 12}}>
              <CoffeeCupSvg
                size={40}
                fillRatio={Math.min(1, data.cafStats.todayCount / Math.max(1, data.cafGoal))}
                steaming={data.cafStats.todayCount > 0}
              />
              <div className="grow">
                <div className="card-eyebrow">Caffeine overview</div>
                <div className="small muted tabular" style={{marginTop: 2}}>
                  <b style={{color: 'var(--text)'}}>{data.cafStats.todayCount}</b> today ·{' '}
                  <b style={{color: 'var(--text)'}}>{data.cafStats.weekTotal}</b> week ·{' '}
                  <b style={{color: 'var(--text)'}}>{data.cafStats.yearTotal}</b> in {data.cafStats.year}
                </div>
              </div>
              <ChevronRight size={17} className="muted" aria-hidden="true" />
            </div>
          </button>

          <button type="button" className="card tap" style={{width: '100%', textAlign: 'left'}} onClick={() => setSinceOpen(true)}>
            <div className="row">
              <div className="day-card grow">
                <div className="em" style={{color: 'var(--accent-fg)'}} aria-hidden="true">
                  {data.mode === 'couple' ? <HeartHandshake size={20} /> : <Users size={20} />}
                </div>
                <div>
                  <h3>{data.since ? `Since ${parseDateKey(data.since).toLocaleDateString([], {dateStyle: 'long'})}` : 'When did your story start?'}</h3>
                  <div className="small muted tabular">
                    {data.since ? `Day ${daysTogether(data.since).toLocaleString()}` : 'Set it to unlock milestones and anniversaries'}
                  </div>
                </div>
              </div>
              <Pencil size={16} className="muted" aria-hidden="true" />
            </div>
          </button>

          {(data.otd.memories.length > 0 || data.otd.photos.length > 0) && (
            <section className="section">
              <div className="section-title">
                <h3 className="row" style={{gap: 5}}>
                  <History size={13} aria-hidden="true" /> On this day
                </h3>
              </div>
              <div className="card">
                {data.otd.memories.map(m => {
                  const ids = dayMediaIds(m)
                  return (
                    <div key={m.id}>
                      <h3>{m.emoji} {m.title}</h3>
                      <div className="small muted">{new Date().getFullYear() - parseDateKey(m.date).getFullYear()} year(s) ago</div>
                      {ids.length > 0 && <MemoryPhotos ids={ids} title={m.title} onOpen={index => setPreview({items: ids.map(id => ({id})), index})} />}
                    </div>
                  )
                })}
                {data.otd.photos.length > 0 && (
                  <div className="grid3" style={{marginTop: 10}}>
                    {data.otd.photos.slice(0, 6).map(([k, p], idx) => (
                      <MediaImg
                        key={k}
                        id={p.mediaId}
                        style={{aspectRatio: '1', objectFit: 'cover', borderRadius: 12, width: '100%'}}
                        onClick={() => setPreview({items: data.otd.photos.slice(0, 6).map(([, x]) => ({id: x.mediaId})), index: idx})}
                      />
                    ))}
                  </div>
                )}
              </div>
            </section>
          )}

          <section className="section">
            <div className="section-title">
              <h3>Upcoming</h3>
            </div>
            {data.list.length === 0 ? (
              <div className="card">
                <Empty icon={<Calendar size={22} />} title="Nothing planned yet">
                  Add birthdays, trips, or countdowns to the next time you see each other.
                </Empty>
              </div>
            ) : (
              <div className="card flush">
                {data.list.map(u => (
                  <button key={u.key} type="button" className="list-row day-card" data-focus={`day-${u.key}`} onClick={() => u.day && setEditing({day: u.day})} disabled={!u.day}>
                    <div className="em" aria-hidden="true">{u.emoji}</div>
                    <div className="grow">
                      <h3 className="ellipsis" style={{fontFamily: 'var(--font)', fontWeight: 600, fontSize: 15}}>{u.title}</h3>
                      <div className="tiny muted">
                        {u.date.toLocaleDateString([], {weekday: 'short', year: 'numeric', month: 'short', day: 'numeric'})}
                        {u.years ? ` · ${u.years}${u.day?.kind === 'birthday' ? ' yrs' : ' yr'}` : ''}
                      </div>
                    </div>
                    <div>
                      <div className="n">{u.inDays === 0 ? 'Now' : u.inDays}</div>
                      <div className="tiny muted" style={{textAlign: 'right'}}>{u.inDays === 0 ? 'Today' : u.inDays === 1 ? 'day' : 'days'}</div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="section">
            <div className="section-title">
              <h3>Memories</h3>
              <button type="button" className="small accent-text" style={{fontWeight: 600}} onClick={() => setEditing({day: null, initialDate: today, initialKind: 'memory'})}>
                + Add
              </button>
            </div>
            {data.memories.length === 0 && data.coffees.length === 0 ? (
              <div className="card">
                <Empty icon={<Camera size={22} />} title="Your timeline is empty">
                  Save first dates, trips, and inside jokes with photos. They resurface “on this day”. Days you both log a coffee appear here too.
                </Empty>
              </div>
            ) : (
              <div className="timeline">
                {[
                  ...data.memories.map(m => ({date: m.date, m, c: null})),
                  ...(allCoffees ? data.coffees : data.coffees.slice(0, COFFEE_PREVIEW)).map(c => ({date: c.key, m: null, c}))
                ]
                  .sort((a, b) => b.date.localeCompare(a.date))
                  .map(({m, c}) => c ? (
                  <CoffeeMemoryCard key={`coffee-${c.key}`} c={c} peerName={peer.name} onOpen={() => jumpToDate(c.key)} />
                ) : (
                  <div key={m.id} className="card tl-item">
                    <div className="row between" style={{marginBottom: 2}}>
                      <span className="tiny muted">{parseDateKey(m.date).toLocaleDateString([], {dateStyle: 'medium'})}</span>
                      <div className="row" style={{gap: 4}}>
                        <button type="button" className="icon-btn plain" style={{width: 30, height: 30}} onClick={() => jumpToDate(m.date)} aria-label="View on calendar">
                          <CalendarDays size={14} aria-hidden="true" />
                        </button>
                        <button type="button" className="icon-btn plain" style={{width: 30, height: 30}} onClick={() => setEditing({day: m})} aria-label="Edit memory">
                          <Pencil size={14} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    <h3 style={{marginTop: 2}}>
                      {m.emoji} {m.title}
                    </h3>
                    {m.note && <div className="small muted" style={{marginTop: 4}}>{m.note}</div>}
                    {(() => {
                      const ids = dayMediaIds(m)
                      return ids.length > 0 ? (
                        <MemoryPhotos ids={ids} title={m.title} onOpen={index => setPreview({items: ids.map(id => ({id})), index})} />
                      ) : null
                    })()}
                  </div>
                ))}
                {data.coffees.length > COFFEE_PREVIEW && (
                  <button type="button" className="btn ghost sm block" onClick={() => setAllCoffees(v => !v)}>
                    {allCoffees ? 'Show fewer coffee days' : `Show all ${data.coffees.length} coffee days`}
                  </button>
                )}
              </div>
            )}
          </section>
        </>
      )}

      <div className="center muted tiny row" style={{justifyContent: 'center', gap: 5, marginTop: 20}}>
        <CalendarHeart size={13} aria-hidden="true" /> Everything here syncs between your two devices.
      </div>

      {/* Month & Year quick picker */}
      <Sheet open={monthPickerOpen} onClose={() => setMonthPickerOpen(false)} title="Jump to month">
        <div className="col" style={{gap: 12}}>
          <label className="label" htmlFor="cal-month-jump">Pick any month and year</label>
          <input
            id="cal-month-jump"
            className="input"
            type="month"
            value={selMonthVal}
            onChange={e => {
              const [y, m] = e.target.value.split('-').map(Number)
              if (y && m) {
                setCalYear(y)
                setCalMonth(m - 1)
                setSelectedDay(`${y}-${String(m).padStart(2, '0')}-01`)
                setMonthPickerOpen(false)
              }
            }}
          />
          <div className="row wrap" style={{gap: 8}}>
            <button type="button" className="btn sm ghost" onClick={() => (jumpToDate(today), setMonthPickerOpen(false))}>
              Today
            </button>
            {data.since && (
              <button type="button" className="btn sm ghost" onClick={() => (jumpToDate(data.since!), setMonthPickerOpen(false))}>
                Day 1
              </button>
            )}
            {data.latest && (
              <button type="button" className="btn sm ghost" onClick={() => (jumpToDate(data.latest!), setMonthPickerOpen(false))}>
                Latest memory
              </button>
            )}
          </div>
        </div>
      </Sheet>

      {editing && (
        <DayEditor
          key={editing.day?.id ?? `new-${editing.initialDate ?? ''}-${editing.initialKind ?? ''}`}
          space={space}
          day={editing.day}
          initialDate={editing.initialDate}
          initialKind={editing.initialKind}
          open
          onClose={() => setEditing(null)}
        />
      )}
      {sinceOpen && <SinceEditor space={space} open onClose={() => setSinceOpen(false)} />}
      {preview && <Viewer items={preview.items} initialIndex={preview.index} onClose={() => setPreview(null)} />}
    </main>
  )
}
