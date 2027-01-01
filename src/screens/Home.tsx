import {useEffect, useMemo, useState} from 'react'
import {
  BatteryCharging,
  BatteryMedium,
  Bell,
  CalendarDays,
  Camera,
  Check,
  ChevronRight,
  Circle,
  Clock,
  Heart,
  Lock,
  MapPin,
  MessageSquareQuote,
  Minus,
  Phone,
  Plus,
  Settings2,
  Sparkles,
  Video,
  X
} from 'lucide-react'
import {CoffeeCupSvg} from '../components/CoffeeSvg'
import {burst} from '../components/Fx'
import {Avatar, flashEl, MediaImg, Sheet, useFocusTarget} from '../components/ui'
import {adjustCaffeineAllSpaces, caffeineStats} from '../lib/caffeine'
import {dailyImageUrl, dailyQuestions, MOODS, STATUSES, TOUCHES, touchesFor} from '../lib/content'
import {daysTogether, inDaysLabel, upcoming} from '../lib/days'
import {identity, type Mode} from '../lib/identity'
import {fmtDistance} from '../lib/location'
import {goTab, openRoute, push} from '../lib/nav'
import {ensureNotifyPermission} from '../lib/notify'
import {computeNudges, nudgeRoute, snoozeNudge, type Nudge} from '../lib/nudges'
import {haptic, onAppVisibility} from '../lib/platform'
import {nativeBridge} from '../lib/native'
import {settings} from '../lib/settings'
import type {Space} from '../lib/space'
import {allSpaces, getSpace, useActiveSpace, useSpaceIds, useSpaceVersion} from '../lib/spaces'
import {cx, fmtAgo, haversineKm, pickForDay, todayKey} from '../lib/util'

const TOUCH_SHORT: Record<string, string> = {
  heart: 'Heart',
  hug: 'Hug',
  kiss: 'Kiss',
  poke: 'Poke',
  highfive: 'High 5',
  miss: 'Miss',
  hi: 'Hi'
}

const greeting = () => {
  const h = new Date().getHours()
  return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : h < 22 ? 'Good evening' : 'Good night'
}

const peerLocalTime = (tz?: string) => {
  if (!tz || tz === Intl.DateTimeFormat().resolvedOptions().timeZone) return null
  try {
    return new Date().toLocaleTimeString([], {hour: 'numeric', minute: '2-digit', timeZone: tz})
  } catch {
    return null
  }
}

const Switcher = ({space}: {space: Space}) => {
  const ids = useSpaceIds()
  const [open, setOpen] = useState(false)
  if (ids.length < 2) return null
  return (
    <>
      <button type="button" className="chip" onClick={() => setOpen(true)}>
        <span>{space.peerProfile().emoji}</span>
        <span className="ellipsis" style={{maxWidth: 96}}>{space.peerProfile().name}</span>
        <ChevronRight size={14} aria-hidden="true" />
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Your pairs">
        {ids.map(id => {
          const s = getSpace(id)
          if (!s) return null
          return (
            <button key={id} type="button" className="list-row" onClick={() => (settings.set({activePairId: id}), setOpen(false))}>
              <Avatar p={s.peerProfile()} size={40} conn={s.conn} />
              <div className="grow">
                <h3>{s.peerProfile().name}</h3>
                <div className="small muted">{s.meta.get('mode') === 'couple' ? 'Couple' : 'Best friends'}</div>
              </div>
              {s.unreadCount() > 0 && <span className="chip on">{s.unreadCount()}</span>}
            </button>
          )
        })}
        <button type="button" className="btn ghost block" style={{marginTop: 12}} onClick={() => (setOpen(false), push('pair'))}>
          <Plus size={17} aria-hidden="true" /> Add another pair
        </button>
      </Sheet>
    </>
  )
}

const MoodSheet = ({space, open, onClose}: {space: Space; open: boolean; onClose: () => void}) => {
  const cur = space.moods.get(space.me)
  const [pick, setPick] = useState(cur?.label ?? '')
  const [note, setNote] = useState('')
  const status = space.meta.get(`status:${space.me}`) as string | undefined
  return (
    <Sheet open={open} onClose={onClose} title="How are you feeling?">
      <div className="mood-grid">
        {MOODS.map(m => (
          <button key={m.label} type="button" className={cx(pick === m.label && 'on')} aria-pressed={pick === m.label} onClick={() => setPick(m.label)}>
            <span aria-hidden="true">{m.emoji}</span>
            <span>{m.label}</span>
          </button>
        ))}
      </div>
      <input className="input" style={{marginTop: 12}} placeholder="Add a note (optional)" value={note} maxLength={120} onChange={e => setNote(e.target.value)} />
      <div className="section-title" style={{marginTop: 18}}>
        <h3>Status</h3>
      </div>
      <div className="chips wrap" style={{flexWrap: 'wrap'}}>
        {STATUSES.map(s => (
          <button key={s} type="button" className={cx('chip', status === s && 'on')} aria-pressed={status === s} onClick={() => space.meta.set(`status:${space.me}`, status === s ? '' : s)}>
            {s}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="btn block"
        style={{marginTop: 18}}
        disabled={!pick}
        onClick={() => {
          const m = MOODS.find(x => x.label === pick)!
          space.setMood({...m, note: note.trim() || undefined, ts: Date.now()})
          onClose()
        }}
      >
        Share mood
      </button>
    </Sheet>
  )
}

/** Android: prompts to re-enable blocked notifications or exempt OnePair from battery optimisation so alerts & calls arrive reliably. */
const ReachabilityCard = () => {
  const [issue, setIssue] = useState<'none' | 'notify' | 'channel' | 'battery'>('none')
  const check = () => {
    if (!nativeBridge) return
    nativeBridge
      .notificationStatus()
      .then(st => {
        if (!st.permissionGranted || !st.notificationsEnabled) setIssue('notify')
        else if (!st.messagesEnabled) setIssue('channel')
        else if (!st.unrestrictedBattery && !localStorage.getItem('onepair.reachDismissed')) setIssue('battery')
        else setIssue('none')
      })
      .catch(() => {
        if (localStorage.getItem('onepair.reachDismissed')) return setIssue('none')
        nativeBridge!.batteryStatus().then(b => setIssue(b.unrestricted ? 'none' : 'battery')).catch(() => {})
      })
  }
  useEffect(() => {
    if (!nativeBridge) return
    check()
    return onAppVisibility(h => !h && check())
  }, [])
  if (issue === 'none') return null
  const isNotify = issue === 'notify' || issue === 'channel'
  return (
    <div className="card nudge" style={{marginTop: 14}}>
      <div className="em" aria-hidden="true">
        {isNotify ? <Bell size={18} className="accent-text" /> : <Phone size={18} className="accent-text" />}
      </div>
      <div className="grow">
        <h3>{isNotify ? 'Turn on notifications' : "Don't miss messages & calls"}</h3>
        <div className="small muted">
          {issue === 'channel'
            ? 'Message alerts are muted in Android settings — turn them back on to hear new messages.'
            : isNotify
              ? 'Allow OnePair notifications so messages, memories, and calls appear right away.'
              : 'Let OnePair run unrestricted so messages and calls arrive even when your screen is off.'}
        </div>
      </div>
      <div className="col" style={{gap: 4, alignItems: 'flex-end'}}>
        <button
          type="button"
          className="btn sm"
          onClick={() => (isNotify ? ensureNotifyPermission(true).then(check) : nativeBridge!.requestBatteryExemption())}
        >
          {issue === 'channel' ? 'Fix' : 'Allow'}
        </button>
        {!isNotify && (
          <button type="button" className="tiny muted" onClick={() => (localStorage.setItem('onepair.reachDismissed', '1'), setIssue('none'))}>
            Not now
          </button>
        )}
      </div>
    </div>
  )
}

const NudgeCard = ({n, onAction}: {n: Nudge; onAction: (n: Nudge) => void}) => (
  <div className="card nudge">
    <div className="em" aria-hidden="true">{n.emoji}</div>
    <div className="grow">
      <h3>{n.title}</h3>
      <div className="small muted">{n.body}</div>
    </div>
    <div className="col" style={{gap: 4, alignItems: 'flex-end'}}>
      <button type="button" className="btn sm" onClick={() => onAction(n)}>
        {n.cta}
      </button>
      <button type="button" className="tiny muted" onClick={() => snoozeNudge(n.id)}>
        Not now
      </button>
    </div>
  </div>
)

export default function Home() {
  const space = useActiveSpace()
  const v = useSpaceVersion(space)
  const me = identity.use(i => i.profile)
  const [moodOpen, setMoodOpen] = useState(false)
  settings.use(s => s.nudgeLevel)
  const cafGoal = settings.use(s => s.caffeineGoal)
  const cafMgPerCup = settings.use(s => s.caffeineMgPerCup)

  const data = useMemo(() => {
    if (!space) return null
    const mode = (space.meta.get('mode') as Mode) ?? 'friends'
    const since = space.meta.get('since') as string | undefined
    const myLoc = space.locations.get(space.me)
    const peerLoc = space.locations.get(space.peer)
    const distance = myLoc?.sharing && peerLoc?.sharing ? haversineKm(myLoc, peerLoc) : null
    const today = todayKey()
    const caf = caffeineStats(space, space.me, cafMgPerCup)
    const peerCoffeeToday = space.getCaffeine(today, space.peer)?.count ?? 0
    return {
      mode,
      since,
      days: daysTogether(since),
      peer: space.peerProfile(),
      nudges: computeNudges(space).slice(0, 3),
      next: upcoming(space, 120).slice(0, 3),
      myMood: space.moods.get(space.me),
      peerMood: space.moods.get(space.peer),
      peerStatus: space.meta.get(`status:${space.peer}`) as string | undefined,
      caf,
      peerCoffeeToday,
      lastSeen: space.lastSeen.get(space.peer),
      distance,
      daily: space.daily.get(today),
      question: pickForDay(dailyQuestions(mode), space.pair.id),
      myPhoto: space.photos.get(`${today}|${space.me}`),
      peerPhoto: space.photos.get(`${today}|${space.peer}`)
    }
  }, [space, v, cafMgPerCup])

  useFocusTarget(f => (f === 'touch' || f === 'mood') && flashEl(document.querySelector(`[data-focus="${f}"]`)))

  if (!space || !data) return null
  const {mode, peer} = data
  const pp = space.peerPresence
  const peerTime = peerLocalTime(pp.tz)
  const iAnswered = !!data.daily?.answers[space.me]
  const theyAnswered = !!data.daily?.answers[space.peer]

  const sendTouch = (kind: string) => {
    haptic('medium')
    space.sendTouch(kind)
    burst(TOUCHES[kind].emoji, 6)
  }

  const onNudge = (n: Nudge) => {
    if (n.action === 'touch') return sendTouch(mode === 'couple' ? 'hug' : 'hi')
    if (n.action === 'mood') return setMoodOpen(true)
    openRoute(nudgeRoute(n, space.pair.id))
  }

  return (
    <main className="screen">
      <header className="topbar">
        <div className="title">
          <div className="topbar-eyebrow">{greeting()},</div>
          <h1 className="ellipsis">{me.name || 'Friend'}</h1>
        </div>
        <Switcher space={space} />
        <button type="button" className="icon-btn" onClick={() => openRoute({tab: 'moments', focus: 'calendar'})} aria-label="Memory calendar">
          <CalendarDays size={19} aria-hidden="true" />
        </button>
        <button type="button" className="icon-btn" onClick={() => push('settings')} aria-label="Settings">
          <Settings2 size={19} aria-hidden="true" />
        </button>
      </header>

      {/* Editorial hero cover: twin avatars, day count, live telemetry */}
      <section className="hero" aria-label="Relationship summary">
        <div className="bgimg" style={{backgroundImage: `url(${dailyImageUrl(todayKey() + space.pair.id.slice(0, 4), 900, 600)})`}} />
        <div className="shade" />
        <div className="content col" style={{gap: 14}}>
          <div className="pair">
            <Avatar p={me} size={56} />
            <span className="heartline" aria-hidden="true">
              {mode === 'couple' ? <Heart size={16} fill="currentColor" /> : <Sparkles size={16} />}
            </span>
            <Avatar p={peer} size={56} conn={space.conn} />
          </div>
          <div className="center">
            {data.since ? (
              <>
                <div className="count">{data.days.toLocaleString()}</div>
                <div className="count-sub">
                  days {mode === 'couple' ? 'together' : 'of friendship'}
                </div>
              </>
            ) : (
              <button
                type="button"
                className="btn sm"
                style={{background: 'rgba(253, 251, 247, 0.2)', border: '1px solid rgba(253, 251, 247, 0.38)', color: '#fdfbf7'}}
                onClick={() => goTab('moments')}
              >
                Set your {mode === 'couple' ? 'anniversary' : 'friendiversary'}
              </button>
            )}
          </div>
          <div className="row wrap" style={{justifyContent: 'center', gap: 7}}>
            <span className="hero-pill">
              <i className={cx('status-dot', space.reachable && 'on', space.conn === 'searching' && 'searching')} aria-hidden="true" />
              {space.reachable ? (pp.visible === false ? 'Online · away' : 'Online') : data.lastSeen ? `Seen ${fmtAgo(data.lastSeen)}` : space.conn === 'searching' ? 'Connecting…' : 'Offline'}
            </span>
            {data.peerStatus && <span className="hero-pill">{data.peerStatus}</span>}
            {space.reachable && pp.battery !== undefined && (
              <span className="hero-pill tabular">
                {pp.charging ? <BatteryCharging size={13} aria-hidden="true" /> : <BatteryMedium size={13} aria-hidden="true" />}
                {pp.battery}%
              </span>
            )}
            {peerTime && (
              <span className="hero-pill tabular">
                <Clock size={12} aria-hidden="true" />
                {peerTime}
              </span>
            )}
            {data.distance !== null && (
              <button type="button" className="hero-pill tabular" onClick={() => push('map')}>
                <MapPin size={12} aria-hidden="true" />
                {fmtDistance(data.distance)}
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Thinking-of-you haptic touches */}
      <section className="card" style={{marginTop: 14}} data-focus="touch">
        <div className="row between" style={{marginBottom: 10}}>
          <span className="card-eyebrow">Send {peer.name} a tap</span>
        </div>
        <div className="touch-bar">
          {touchesFor(mode).map(k => (
            <button key={k} type="button" className="touch-btn" onClick={() => sendTouch(k)} aria-label={TOUCHES[k].label}>
              <span className="em" aria-hidden="true">{TOUCHES[k].emoji}</span>
              <span className="tl">{TOUCH_SHORT[k] ?? k}</span>
            </button>
          ))}
        </div>
      </section>

      <ReachabilityCard />

      {/* Gentle SDT Nudges */}
      {data.nudges.length > 0 && (
        <section className="section">
          <div className="section-title">
            <h3>For you two</h3>
          </div>
          {data.nudges.map(n => (
            <NudgeCard key={n.id} n={n} onAction={onNudge} />
          ))}
        </section>
      )}

      {/* Daily question editorial feature card */}
      <section className="section">
        <button type="button" className="card tap daily-feature" onClick={() => push('daily')}>
          <div className="row between" style={{width: '100%'}}>
            <span className="card-eyebrow">
              <MessageSquareQuote size={14} className="accent-text" aria-hidden="true" />
              Today's question
            </span>
            <span className="daily-status">
              <span className={cx(iAnswered && 'done')}>
                {iAnswered ? <Check size={12} aria-hidden="true" /> : <Circle size={10} aria-hidden="true" />} You
              </span>
              <span className={cx(theyAnswered && 'done')}>
                {theyAnswered ? <Check size={12} aria-hidden="true" /> : <Circle size={10} aria-hidden="true" />} {peer.name}
              </span>
            </span>
          </div>
          <div className="row between" style={{width: '100%', alignItems: 'flex-end'}}>
            <h2 style={{fontSize: 19, fontWeight: 560, lineHeight: 1.3}} className="grow">{data.question}</h2>
            <ChevronRight size={18} className="muted" style={{flexShrink: 0, marginBottom: 2}} aria-hidden="true" />
          </div>
        </button>
      </section>

      {/* Moods */}
      <section className="section" data-focus="mood">
        <div className="section-title">
          <h3>Moods</h3>
        </div>
        <div className="grid2">
          <button type="button" className="card tap mood-card" onClick={() => setMoodOpen(true)}>
            <span className="card-eyebrow">You</span>
            <div style={{fontSize: 30, lineHeight: 1.1}} aria-hidden="true">{data.myMood?.emoji ?? '+'}</div>
            <div style={{fontWeight: 600, fontFamily: 'var(--font-display)', fontSize: 16}}>
              {data.myMood ? data.myMood.label : 'Share mood'}
            </div>
            <div className="tiny muted">{data.myMood ? fmtAgo(data.myMood.ts) : 'Tap to update'}</div>
          </button>
          <div className="card mood-card">
            <span className="card-eyebrow">{peer.name}</span>
            <div style={{fontSize: 30, lineHeight: 1.1}} aria-hidden="true">{data.peerMood?.emoji ?? '·'}</div>
            <div style={{fontWeight: 600, fontFamily: 'var(--font-display)', fontSize: 16}}>
              {data.peerMood?.label ?? 'No mood yet'}
            </div>
            {data.peerMood?.note && <div className="tiny muted ellipsis" style={{fontStyle: 'italic'}}>“{data.peerMood.note}”</div>}
            {data.peerMood && <div className="tiny muted">{fmtAgo(data.peerMood.ts)}</div>}
          </div>
        </div>
      </section>

      {/* Caffeine quick tracker */}
      <section className="section">
        <div className="section-title">
          <h3>Caffeine</h3>
          <button type="button" className="small accent-text" style={{fontWeight: 600}} onClick={() => push('caffeine')}>
            Stats &amp; widgets
          </button>
        </div>
        <div className="card caf-home-card">
          <button type="button" className="caf-home-main" onClick={() => push('caffeine')}>
            <CoffeeCupSvg
              size={36}
              fillRatio={Math.min(1, data.caf.todayCount / Math.max(1, cafGoal))}
              steaming={data.caf.todayCount > 0}
            />
            <div className="grow" style={{minWidth: 0}}>
              <div className="row" style={{alignItems: 'baseline', gap: 6}}>
                <strong className="tabular" style={{fontFamily: 'var(--font-display)', fontSize: 19}}>
                  {data.caf.todayCount}
                </strong>
                <span className="small muted">
                  / {cafGoal} {cafGoal === 1 ? 'cup' : 'cups'} today
                </span>
              </div>
              <div className="tiny muted ellipsis tabular">
                ~{data.caf.todayMg} mg · {data.caf.weekTotal} wk
                {data.peerCoffeeToday > 0 ? ` · ${peer.name}: ${data.peerCoffeeToday}` : ''}
              </div>
            </div>
          </button>
          <div className="caf-stepper" role="group" aria-label="Adjust today's coffee count">
            <button
              type="button"
              className="caf-step-btn"
              aria-label="Remove coffee"
              disabled={data.caf.todayCount <= 0}
              onClick={() => {
                haptic()
                adjustCaffeineAllSpaces(allSpaces(), data.caf.todayKey, -1, cafMgPerCup)
              }}
            >
              <Minus size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="caf-step-btn plus"
              aria-label="Add coffee"
              onClick={() => {
                haptic()
                adjustCaffeineAllSpaces(allSpaces(), data.caf.todayKey, 1, cafMgPerCup)
              }}
            >
              <Plus size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>

      {/* Photo of the day */}
      <section className="section">
        <button type="button" className="card tap" style={{width: '100%', textAlign: 'left'}} onClick={() => push('photo')}>
          <div className="row between" style={{marginBottom: 10}}>
            <span className="card-eyebrow">
              <Camera size={14} className="accent-text" aria-hidden="true" />
              Today's moments
            </span>
            <ChevronRight size={16} className="muted" aria-hidden="true" />
          </div>
          <div className="grid2">
            {[data.myPhoto, data.peerPhoto].map((p, i) => {
              const locked = i === 1 && !!p && !data.myPhoto
              return (
                <div key={i} style={{position: 'relative', aspectRatio: '1', borderRadius: 14, overflow: 'hidden', background: 'var(--surface-2)', border: '1px solid var(--border)', display: 'grid', placeItems: 'center'}}>
                  {p ? (
                    <>
                      <MediaImg id={p.mediaId} style={{width: '100%', height: '100%', objectFit: 'cover', filter: locked ? 'blur(14px)' : undefined}} />
                      {locked && (
                        <div className="photo-overlay">
                          <Lock size={18} aria-hidden="true" />
                          <span>Share to unblur</span>
                        </div>
                      )}
                    </>
                  ) : (
                    <span className="small muted center" style={{padding: 8}}>
                      {i === 0 ? 'Tap to share yours' : `Waiting for ${peer.name}`}
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        </button>
      </section>

      {/* Upcoming */}
      {data.next.length > 0 && (
        <section className="section">
          <div className="section-title">
            <h3>Coming up</h3>
            <button type="button" className="small accent-text" style={{fontWeight: 600}} onClick={() => goTab('moments')}>
              See all
            </button>
          </div>
          <div className="card flush">
            {data.next.map(u => (
              <div key={u.key} className="list-row day-card">
                <div className="em" style={{width: 40, height: 40, fontSize: 19}} aria-hidden="true">
                  {u.emoji}
                </div>
                <div className="grow">
                  <h3 className="ellipsis" style={{fontFamily: 'var(--font)', fontWeight: 600, fontSize: 14.5}}>{u.title}</h3>
                  <div className="tiny muted">
                    {u.date.toLocaleDateString([], {weekday: 'short', month: 'short', day: 'numeric'})}
                    {u.years ? ` · ${u.years} yr` : ''}
                  </div>
                </div>
                <div className="small accent-text tabular" style={{fontWeight: 650}}>
                  {inDaysLabel(u.inDays)}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Quick actions */}
      <section className="section grid3" aria-label="Quick actions">
        <button type="button" className="card tap col" style={{alignItems: 'center', gap: 6, padding: 14}} onClick={() => space.call.start(false)}>
          <Phone size={20} className="accent-text" aria-hidden="true" />
          <span className="small" style={{fontWeight: 550}}>Call</span>
        </button>
        <button type="button" className="card tap col" style={{alignItems: 'center', gap: 6, padding: 14}} onClick={() => space.call.start(true)}>
          <Video size={20} className="accent-text" aria-hidden="true" />
          <span className="small" style={{fontWeight: 550}}>Video</span>
        </button>
        <button type="button" className="card tap col" style={{alignItems: 'center', gap: 6, padding: 14}} onClick={() => push('map')}>
          <MapPin size={20} className="accent-text" aria-hidden="true" />
          <span className="small" style={{fontWeight: 550}}>Location</span>
        </button>
      </section>

      {space.call.state.error && (
        <div className="card row" style={{marginTop: 14}}>
          <span className="grow small">{space.call.state.error}</span>
          <button type="button" className="icon-btn plain" onClick={() => space.call.clearError()} aria-label="Dismiss">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}

      <MoodSheet space={space} open={moodOpen} onClose={() => setMoodOpen(false)} />
    </main>
  )
}
