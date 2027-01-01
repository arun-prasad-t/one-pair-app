import {type CSSProperties, useMemo, useState} from 'react'
import {CalendarDays, Coffee, Flame, Minus, Plus, Smartphone, Sparkles} from 'lucide-react'
import {CoffeeCupSvg} from '../components/CoffeeSvg'
import {Empty, Seg, TopBar} from '../components/ui'
import {adjustCaffeineAllSpaces, CAFFEINE_PRESETS, caffeineStats} from '../lib/caffeine'
import {nativeBridge} from '../lib/native'
import {openRoute} from '../lib/nav'
import {toast} from '../lib/notify'
import {haptic} from '../lib/platform'
import {settings} from '../lib/settings'
import {allSpaces, useActiveSpace, useSpaceVersion} from '../lib/spaces'
import {cx, fmtTime, parseDateKey} from '../lib/util'

type RangeTab = 'week' | 'month' | 'year'
const GOAL_OPTIONS = [2, 3, 4, 5, 6, 7, 8]

export default function Caffeine() {
  const space = useActiveSpace()
  const v = useSpaceVersion(space)
  const goal = settings.use(s => s.caffeineGoal)
  const mgPerCup = settings.use(s => s.caffeineMgPerCup)
  const [range, setRange] = useState<RangeTab>('week')
  const [pinning, setPinning] = useState<'1x1' | '2x2' | '4x4' | null>(null)

  const stats = useMemo(
    () => (space ? caffeineStats(space, space.me, mgPerCup) : null),
    [space, v, mgPerCup]
  )

  if (!space || !stats) return null
  const peer = space.peerProfile()
  const peerEntry = space.getCaffeine(stats.todayKey, space.peer)
  const peerToday = peerEntry?.count ?? 0
  const peerLast = peerToday > 0 ? peerEntry?.logs?.at(-1) : undefined
  const maxGoal = Math.max(1, goal)
  const ringVal = Math.min(stats.todayCount, maxGoal)
  const fillRatio = Math.min(1, stats.todayCount / maxGoal)
  const pct = Math.min(100, Math.round((stats.todayCount / maxGoal) * 100))

  const adjustDay = (dayKey: string, delta: number) => {
    haptic()
    adjustCaffeineAllSpaces(allSpaces(), dayKey, delta, mgPerCup)
  }

  const jumpCalendar = (dayKey: string) => {
    openRoute({tab: 'moments', focus: `cal-${dayKey}`})
  }

  const pinWidget = async (size: '1x1' | '2x2' | '4x4') => {
    if (!nativeBridge) {
      toast({title: 'Android widget', body: 'Open the Android APK to pin this widget to your home screen.'})
      return
    }
    setPinning(size)
    try {
      const res = await nativeBridge.pinCaffeineWidget({size})
      if (res.requested) {
        toast({title: `Added ${size} widget prompt`, body: 'Confirm on your Android launcher to place it.'})
      } else if (!res.supported) {
        toast({title: 'Manual widget add', body: 'Long-press your home screen → Widgets → OnePair.'})
      } else {
        toast({title: 'Widget pin unavailable', body: 'Long-press your home screen → Widgets → OnePair.'})
      }
    } catch {
      toast({title: 'Could not pin widget', body: 'Long-press your home screen → Widgets → OnePair.'})
    } finally {
      setPinning(null)
    }
  }

  const weekMax = Math.max(maxGoal, ...stats.weekDays.map(d => d.count), ...stats.peerWeek)
  const yearMax = Math.max(1, ...stats.yearMonths.map(m => m.count))
  const statusText =
    stats.todayCount === 0
      ? `0 of ${maxGoal} cups today`
      : stats.todayCount >= maxGoal
        ? `${stats.todayCount} of ${maxGoal} cups today (${stats.todayMg} mg) — daily limit reached`
        : `${stats.todayCount} of ${maxGoal} cups today (${stats.todayMg} mg)`

  return (
    <main className="screen full">
      <TopBar title="Caffeine tracker" sub={`Shared with ${peer.name}`} />

      {/* Today Hero Card */}
      <section className="card caf-hero" aria-label="Today's caffeine">
        <div
          className="progress-ring-wrapper caf-ring"
          style={{'--value': ringVal, '--max': maxGoal} as CSSProperties}
        >
          <progress
            className="progress-ring"
            value={ringVal}
            max={maxGoal}
            aria-label="Daily caffeine goal"
            aria-valuetext={`${stats.todayCount} of ${maxGoal} cups (${pct}%)`}
          />
          <div className="progress-ring-content" aria-hidden="true">
            <CoffeeCupSvg size={54} fillRatio={fillRatio} steaming={stats.todayCount > 0} />
            <strong className="caf-hero-count tabular">{stats.todayCount}</strong>
            <span className="tiny muted tabular">of {maxGoal} {maxGoal === 1 ? 'cup' : 'cups'}</span>
          </div>
        </div>

        <div className="caf-hero-controls">
          <button
            type="button"
            className="caf-big-btn"
            aria-label="Remove coffee cup"
            disabled={stats.todayCount <= 0}
            onClick={() => adjustDay(stats.todayKey, -1)}
          >
            <Minus size={22} aria-hidden="true" />
          </button>
          <div className="caf-hero-meta" role="status" aria-live="polite">
            <div className="caf-mg tabular">~{stats.todayMg} mg</div>
            <div className="tiny muted">
              {statusText.includes('reached') ? 'Daily goal reached' : `${Math.max(0, maxGoal - stats.todayCount)} left today`}
            </div>
          </div>
          <button
            type="button"
            className="caf-big-btn plus"
            aria-label="Add coffee cup"
            onClick={() => adjustDay(stats.todayKey, 1)}
          >
            <Plus size={22} aria-hidden="true" />
          </button>
        </div>

        <div className="caf-hero-foot">
          {peerToday > 0 ? (
            <span className="chip on" style={{minHeight: 28, fontSize: 12}}>
              <Coffee size={13} aria-hidden="true" />
              {peer.name}: {peerToday} {peerToday === 1 ? 'cup' : 'cups'} today
              {peerLast ? `, last at ${fmtTime(peerLast)}` : ''}
            </span>
          ) : (
            <span className="tiny muted">{peer.name} hasn't logged a coffee today</span>
          )}
          {stats.todayLogs.length > 0 && (
            <div className="caf-log-chips" aria-label="Today's coffee times">
              {stats.todayLogs.slice(-8).map((ts, idx) => (
                <span key={`${ts}-${idx}`} className="caf-log-chip tabular">
                  {fmtTime(ts)}
                </span>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 4-tile overview strip */}
      <section className="caf-kpis" aria-label="Caffeine summary">
        <div className="card caf-kpi">
          <span className="caf-kpi-val tabular">{stats.weekTotal}</span>
          <span className="tiny muted">This week</span>
        </div>
        <div className="card caf-kpi">
          <span className="caf-kpi-val tabular">{stats.monthTotal}</span>
          <span className="tiny muted">This month</span>
        </div>
        <div className="card caf-kpi">
          <span className="caf-kpi-val tabular caf-amber">{stats.yearTotal}</span>
          <span className="tiny muted">{stats.year}</span>
        </div>
        <div className="card caf-kpi">
          <span className="caf-kpi-val tabular row" style={{justifyContent: 'center', gap: 3}}>
            <Flame size={15} className="caf-amber" aria-hidden="true" />
            {stats.streak}
          </span>
          <span className="tiny muted">Day streak</span>
        </div>
      </section>

      {/* Week / Month / Year Charts */}
      <section className="section">
        <div className="section-title">
          <h3>Breakdown</h3>
          <span className="tiny muted tabular">Avg {stats.weekAvg}/day</span>
        </div>
        <div className="card">
          <div style={{marginBottom: 14}}>
            <Seg
              value={range}
              onChange={setRange}
              options={[
                ['week', 'Week'],
                ['month', 'Month'],
                ['year', `${stats.year}`]
              ]}
            />
          </div>

          {range === 'week' && (
            <>
            <div className="caf-bars" role="list" aria-label="Last 7 days caffeine">
              {stats.weekDays.map((d, i) => {
                const theirs = stats.peerWeek[i]
                const isToday = d.key === stats.todayKey
                const h = d.count > 0 ? Math.max(14, Math.round((d.count / weekMax) * 100)) : 4
                return (
                  <button
                    key={d.key}
                    type="button"
                    role="listitem"
                    className={cx('caf-bar-col', isToday && 'today')}
                    aria-label={`${parseDateKey(d.key).toLocaleDateString([], {weekday: 'short', month: 'short', day: 'numeric'})}: ${d.count} ${d.count === 1 ? 'cup' : 'cups'}, ${peer.name} ${theirs}. Open in Memory Calendar`}
                    onClick={() => jumpCalendar(d.key)}
                  >
                    <span className="caf-bar-num tabular">{d.count}</span>
                    <span className="caf-bar-track">
                      <span className={cx('caf-bar-fill', d.count > 0 && 'filled', isToday && 'today')} style={{height: `${h}%`}} />
                      <span className={cx('caf-bar-fill', theirs > 0 && 'peer')} style={{height: `${theirs > 0 ? Math.max(14, Math.round((theirs / weekMax) * 100)) : 4}%`}} />
                    </span>
                    <span className="caf-bar-lbl">{d.short}</span>
                  </button>
                )
              })}
            </div>
            <div className="caf-legend tiny muted" aria-hidden="true">
              <span><i /> You</span>
              <span><i className="peer" /> {peer.name}</span>
            </div>
            </>
          )}

          {range === 'month' && (
            <div>
              <div className="cal-weekdays" aria-hidden="true">
                {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(w => (
                  <span key={w}>{w}</span>
                ))}
              </div>
              <div className="caf-heatmap" role="grid" aria-label="This month caffeine heatmap">
                {stats.monthGridCounts.map(c => {
                  const lvl = c.count === 0 ? 0 : c.count === 1 ? 1 : c.count === 2 ? 2 : c.count <= 3 ? 3 : 4
                  return (
                    <button
                      key={c.key}
                      type="button"
                      className={cx('caf-heat-cell', `lvl-${lvl}`, !c.inMonth && 'out', c.key === stats.todayKey && 'today')}
                      aria-label={`${parseDateKey(c.key).toLocaleDateString([], {month: 'short', day: 'numeric'})}: ${c.count} ${c.count === 1 ? 'cup' : 'cups'}`}
                      onClick={() => jumpCalendar(c.key)}
                    >
                      <span className="tabular">{c.day}</span>
                      {c.count > 0 && <i className="caf-heat-cnt tabular">{c.count}</i>}
                    </button>
                  )
                })}
              </div>
              <div className="row between tiny muted" style={{marginTop: 10}}>
                <span>{stats.monthActiveDays} active {stats.monthActiveDays === 1 ? 'day' : 'days'}</span>
                <span>Tap any day to open Memories</span>
              </div>
            </div>
          )}

          {range === 'year' && (
            <div>
              <div className="caf-year-bars" role="list" aria-label={`Monthly caffeine totals for ${stats.year}`}>
                {stats.yearMonths.map(m => {
                  const h = m.count > 0 ? Math.max(12, Math.round((m.count / yearMax) * 100)) : 4
                  const monthKey = `${stats.year}-${String(m.monthIdx + 1).padStart(2, '0')}-01`
                  return (
                    <button
                      key={m.monthIdx}
                      type="button"
                      role="listitem"
                      className="caf-bar-col compact"
                      aria-label={`${m.label} ${stats.year}: ${m.count} ${m.count === 1 ? 'cup' : 'cups'}`}
                      onClick={() => jumpCalendar(monthKey)}
                    >
                      <span className="caf-bar-num tabular">{m.count > 0 ? m.count : ''}</span>
                      <span className="caf-bar-track">
                        <span className={cx('caf-bar-fill', m.count > 0 && 'filled')} style={{height: `${h}%`}} />
                      </span>
                      <span className="caf-bar-lbl">{m.label.slice(0, 1)}</span>
                    </button>
                  )
                })}
              </div>
              <div className="row between tiny muted" style={{marginTop: 10}}>
                <span className="tabular">{stats.yearTotal} cups in {stats.year}</span>
                {stats.peakDay && (
                  <span className="tabular">
                    Peak: {stats.peakDay.count} ({parseDateKey(stats.peakDay.key).toLocaleDateString([], {month: 'short', day: 'numeric'})})
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Daily History */}
      <section className="section">
        <div className="section-title">
          <h3>History</h3>
          <span className="tiny muted tabular">{stats.allTimeTotal} all-time cups</span>
        </div>
        {stats.history.length === 0 ? (
          <div className="card">
            <Empty icon={<Coffee size={22} />} title="No coffees logged yet">
              Tap + above or use any Android home-screen widget to start tracking your daily caffeine.
            </Empty>
          </div>
        ) : (
          <div className="card flush">
            {stats.history.slice(0, 30).map(item => {
              const dt = parseDateKey(item.key)
              const label =
                item.key === stats.todayKey
                  ? 'Today'
                  : dt.toLocaleDateString([], {weekday: 'short', month: 'short', day: 'numeric', year: 'numeric'})
              return (
                <div key={item.key} className="caf-hist-row">
                  <div className="grow" style={{minWidth: 0}}>
                    <div className="row" style={{gap: 6}}>
                      <strong style={{fontSize: 14.5}}>{label}</strong>
                      <span className="tiny muted tabular">~{item.mine * mgPerCup} mg</span>
                    </div>
                    <div className="row wrap" style={{gap: 6, marginTop: 3}}>
                      {item.theirs > 0 && (
                        <span className="tiny muted">
                          {peer.name}: {item.theirs}
                          {item.theirLogs.length > 0 && ` (${item.theirLogs.slice(-3).map(fmtTime).join(' · ')})`}
                        </span>
                      )}
                      {item.myLogs.length > 0 && (
                        <span className="tiny muted tabular">
                          {item.myLogs.slice(-3).map(t => fmtTime(t)).join(' · ')}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="caf-stepper" role="group" aria-label={`Adjust coffee count for ${label}`}>
                    <button
                      type="button"
                      className="caf-step-btn"
                      aria-label={`Remove coffee on ${label}`}
                      disabled={item.mine <= 0}
                      onClick={() => adjustDay(item.key, -1)}
                    >
                      <Minus size={14} aria-hidden="true" />
                    </button>
                    <span className="caf-step-val tabular">{item.mine}</span>
                    <button
                      type="button"
                      className="caf-step-btn plus"
                      aria-label={`Add coffee on ${label}`}
                      onClick={() => adjustDay(item.key, 1)}
                    >
                      <Plus size={14} aria-hidden="true" />
                    </button>
                  </div>
                  <button
                    type="button"
                    className="icon-btn plain"
                    style={{width: 34, height: 34, flexShrink: 0}}
                    aria-label={`Open ${label} in Memory Calendar`}
                    onClick={() => jumpCalendar(item.key)}
                  >
                    <CalendarDays size={16} aria-hidden="true" />
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* 3 Home Screen Widgets */}
      <section className="section">
        <div className="section-title">
          <h3 className="row" style={{gap: 5}}>
            <Smartphone size={14} aria-hidden="true" />
            Home screen widgets
          </h3>
          <span className="tiny muted">3 sizes</span>
        </div>
        <div className="caf-widget-grid">
          {/* 1x1 preview */}
          <div className="card caf-wcard">
            <div className="caf-wprev w1x1" aria-hidden="true">
              <CoffeeCupSvg size={28} fillRatio={fillRatio} steaming={false} />
              <strong className="tabular">{stats.todayCount}</strong>
              <div className="caf-wbtns">
                <span>−</span>
                <span className="plus">+</span>
              </div>
            </div>
            <div className="caf-wmeta">
              <strong>1×1 Compact</strong>
              <span className="tiny muted">Counter &amp; + / −</span>
            </div>
            <button
              type="button"
              className="btn sm outline block"
              disabled={pinning !== null}
              onClick={() => pinWidget('1x1')}
            >
              {pinning === '1x1' ? 'Adding…' : 'Add 1×1'}
            </button>
          </div>

          {/* 2x2 preview */}
          <div className="card caf-wcard">
            <div className="caf-wprev w2x2" aria-hidden="true">
              <div className="row between" style={{width: '100%', gap: 4}}>
                <CoffeeCupSvg size={20} fillRatio={fillRatio} steaming={false} />
                <span className="tabular" style={{fontSize: 10, color: '#b5a4cc'}}>/ {maxGoal}</span>
              </div>
              <div className="tabular" style={{fontSize: 20, fontWeight: 700, lineHeight: 1.05}}>{stats.todayCount}</div>
              <div className="caf-wbar"><i style={{width: `${pct}%`}} /></div>
              <div className="caf-wbtns">
                <span>−</span>
                <span className="plus">+</span>
              </div>
            </div>
            <div className="caf-wmeta">
              <strong>2×2 Daily</strong>
              <span className="tiny muted">Goal, mg &amp; week</span>
            </div>
            <button
              type="button"
              className="btn sm outline block"
              disabled={pinning !== null}
              onClick={() => pinWidget('2x2')}
            >
              {pinning === '2x2' ? 'Adding…' : 'Add 2×2'}
            </button>
          </div>

          {/* 4x4 preview */}
          <div className="card caf-wcard caf-wcard-wide">
            <div className="caf-wprev w4x4" aria-hidden="true">
              <div className="row between" style={{width: '100%'}}>
                <div className="row" style={{gap: 8}}>
                  <CoffeeCupSvg size={26} fillRatio={fillRatio} steaming={false} />
                  <div>
                    <div style={{fontSize: 12, fontWeight: 700}}>Caffeine Tracker</div>
                    <div className="tabular" style={{fontSize: 10, color: '#b5a4cc'}}>{stats.todayMg} mg · {stats.weekTotal} wk · {stats.monthTotal} mo · {stats.yearTotal} yr</div>
                  </div>
                </div>
                <strong className="tabular" style={{fontSize: 22}}>{stats.todayCount}</strong>
              </div>
              <div className="caf-wstrip">
                {stats.weekDays.map(d => (
                  <span key={d.key} className={cx(d.count > 0 && 'on', d.key === stats.todayKey && 'today')}>
                    {d.count}
                  </span>
                ))}
              </div>
              <div className="caf-wbtns wide">
                <span>− Remove</span>
                <span className="plus">+ Add cup</span>
              </div>
            </div>
            <div className="row between" style={{width: '100%', gap: 10}}>
              <div className="caf-wmeta" style={{textAlign: 'left'}}>
                <strong>4×4 Dashboard</strong>
                <span className="tiny muted">Week/Month/Year totals, 7-day strip &amp; live partner sync</span>
              </div>
              <button
                type="button"
                className="btn sm"
                disabled={pinning !== null}
                onClick={() => pinWidget('4x4')}
              >
                {pinning === '4x4' ? 'Adding…' : 'Add 4×4'}
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Cup strength & Daily goal */}
      <section className="section">
        <div className="section-title">
          <h3 className="row" style={{gap: 5}}>
            <Sparkles size={14} aria-hidden="true" />
            Preferences
          </h3>
        </div>
        <div className="card col" style={{gap: 14}}>
          <div>
            <div className="small" style={{fontWeight: 600, marginBottom: 8}}>Default cup strength</div>
            <div className="row wrap" style={{gap: 7}}>
              {CAFFEINE_PRESETS.map(p => (
                <button
                  key={p.label}
                  type="button"
                  className={cx('chip', mgPerCup === p.mg && 'on')}
                  aria-pressed={mgPerCup === p.mg}
                  onClick={() => settings.set({caffeineMgPerCup: p.mg})}
                >
                  {p.label} · {p.mg}mg
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="small" style={{fontWeight: 600, marginBottom: 8}}>Daily cup goal</div>
            <div className="row wrap" style={{gap: 7}}>
              {GOAL_OPTIONS.map(g => (
                <button
                  key={g}
                  type="button"
                  className={cx('chip tabular', goal === g && 'on')}
                  aria-pressed={goal === g}
                  onClick={() => settings.set({caffeineGoal: g})}
                >
                  {g}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
    </main>
  )
}
