import type {Space} from './space'
import type {CaffeineEntry} from './types'
import {todayKey} from './util'

export const CAFFEINE_PRESETS = [
  {label: 'Tea / Chai', mg: 50},
  {label: 'Espresso', mg: 65},
  {label: 'Coffee', mg: 95},
  {label: 'Cold Brew', mg: 150}
] as const

export const caffeineForDay = (
  space: Space,
  dayKey: string
): {mine: number; theirs: number; myEntry?: CaffeineEntry; peerEntry?: CaffeineEntry} => {
  const myEntry = space.getCaffeine(dayKey, space.me)
  const peerEntry = space.getCaffeine(dayKey, space.peer)
  return {
    mine: myEntry?.count ?? 0,
    theirs: peerEntry?.count ?? 0,
    myEntry,
    peerEntry
  }
}

export type CaffeineWeekDay = {
  key: string
  short: string
  dayNum: number
  count: number
}

export type CaffeineYearMonth = {
  monthIdx: number
  label: string
  count: number
}

export type CaffeineHistoryItem = {
  key: string
  mine: number
  theirs: number
  myLogs: number[]
  theirLogs: number[]
}

export type CoffeeMemory = CaffeineHistoryItem & {
  /** Cups you had within half an hour of each other. */
  together: boolean
}

export type CaffeineStats = {
  todayKey: string
  todayCount: number
  todayMg: number
  todayLogs: number[]
  weekDays: CaffeineWeekDay[]
  /** Partner's cups for the same seven days. */
  peerWeek: number[]
  weekTotal: number
  weekAvg: number
  monthTotal: number
  monthActiveDays: number
  monthGridCounts: {key: string; day: number; inMonth: boolean; count: number}[]
  year: number
  yearTotal: number
  yearMonths: CaffeineYearMonth[]
  allTimeTotal: number
  streak: number
  peakDay: {key: string; count: number} | null
  history: CaffeineHistoryItem[]
}

export const caffeineStats = (space: Space, deviceId: string, mgPerCup: number, now = new Date()): CaffeineStats => {
  const today = todayKey(now)
  const year = now.getFullYear()
  const month = now.getMonth()
  const monthPrefix = `${year}-${String(month + 1).padStart(2, '0')}-`
  const yearPrefix = `${year}-`

  const byDay = new Map<string, CaffeineEntry>()
  const peerByDay = new Map<string, CaffeineEntry>()
  for (const [k, entry] of space.caffeine.entries()) {
    const [day, dev] = k.split('|')
    if (!day || !entry) continue
    if (dev === deviceId) byDay.set(day, entry)
    else peerByDay.set(day, entry)
  }

  const todayEntry = byDay.get(today)
  const todayCount = todayEntry?.count ?? 0
  const todayMg = todayEntry?.mg ?? todayCount * mgPerCup
  const todayLogs = todayEntry?.logs ?? []

  // Last 7 days ending today
  const weekDays: CaffeineWeekDay[] = []
  let weekTotal = 0
  for (let i = 6; i >= 0; i--) {
    const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
    const key = todayKey(dt)
    const count = byDay.get(key)?.count ?? 0
    weekTotal += count
    weekDays.push({
      key,
      short: dt.toLocaleDateString([], {weekday: 'narrow'}),
      dayNum: dt.getDate(),
      count
    })
  }
  const peerWeek = weekDays.map(d => peerByDay.get(d.key)?.count ?? 0)
  const weekAvg = Math.round((weekTotal / 7) * 10) / 10

  // Month grid counts (Sunday-first local grid matching Moments calendar)
  const firstOfMonth = new Date(year, month, 1)
  const startDow = firstOfMonth.getDay()
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const totalCells = Math.ceil((startDow + daysInMonth) / 7) * 7
  const monthGridCounts: {key: string; day: number; inMonth: boolean; count: number}[] = []
  for (let i = 0; i < totalCells; i++) {
    const dt = new Date(year, month, 1 - startDow + i)
    const key = todayKey(dt)
    monthGridCounts.push({
      key,
      day: dt.getDate(),
      inMonth: dt.getMonth() === month && dt.getFullYear() === year,
      count: byDay.get(key)?.count ?? 0
    })
  }

  // Year months (0..11)
  const yearMonths: CaffeineYearMonth[] = Array.from({length: 12}, (_, m) => ({
    monthIdx: m,
    label: new Date(year, m, 1).toLocaleDateString([], {month: 'short'}).slice(0, 3),
    count: 0
  }))

  let monthTotal = 0
  let monthActiveDays = 0
  let yearTotal = 0
  let allTimeTotal = 0
  let peakDay: {key: string; count: number} | null = null

  for (const [day, entry] of byDay.entries()) {
    const c = entry.count ?? 0
    if (c <= 0) continue
    allTimeTotal += c
    if (day.startsWith(monthPrefix)) {
      monthTotal += c
      monthActiveDays++
    }
    if (day.startsWith(yearPrefix)) {
      yearTotal += c
      const mIdx = Number(day.slice(5, 7)) - 1
      if (mIdx >= 0 && mIdx < 12) yearMonths[mIdx].count += c
    }
    if (!peakDay || c > peakDay.count || (c === peakDay.count && day > peakDay.key)) {
      peakDay = {key: day, count: c}
    }
  }

  // Streak: consecutive days with count > 0 ending today (or yesterday if today is still 0)
  let streak = 0
  const startOffset = (byDay.get(today)?.count ?? 0) > 0 ? 0 : 1
  for (let i = startOffset; i < 366; i++) {
    const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)
    const c = byDay.get(todayKey(dt))?.count ?? 0
    if (c > 0) streak++
    else break
  }

  // History list (newest-first, days with mine > 0 or theirs > 0)
  const allDays = new Set<string>([...byDay.keys(), ...peerByDay.keys()])
  const history: CaffeineHistoryItem[] = []
  for (const key of allDays) {
    const mine = byDay.get(key)?.count ?? 0
    const theirs = peerByDay.get(key)?.count ?? 0
    if (mine <= 0 && theirs <= 0) continue
    history.push({key, mine, theirs, myLogs: byDay.get(key)?.logs ?? [], theirLogs: peerByDay.get(key)?.logs ?? []})
  }
  history.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0))

  return {
    todayKey: today,
    todayCount,
    todayMg,
    todayLogs,
    weekDays,
    peerWeek,
    weekTotal,
    weekAvg,
    monthTotal,
    monthActiveDays,
    monthGridCounts,
    year,
    yearTotal,
    yearMonths,
    allTimeTotal,
    streak,
    peakDay,
    history
  }
}

const HALF_HOUR = 30 * 60_000

/** Days you both had coffee, newest first. Built from the synced log, so both phones show the same memories. */
export const coffeeMemories = (stats: CaffeineStats): CoffeeMemory[] =>
  stats.history
    .filter(h => h.mine > 0 && h.theirs > 0)
    .map(h => ({...h, together: h.myLogs.some(a => h.theirLogs.some(b => Math.abs(a - b) <= HALF_HOUR))}))

export type WidgetSnapshot = {
  today: string
  counts: Record<string, number>
  peerToday: number
  peerName: string
  goal: number
  mgPerCup: number
  weekTotal: number
  monthTotal: number
  yearTotal: number
  weekDays: {label: string; count: number; isToday: boolean}[]
}

/** Builds a compact snapshot for Android home-screen widgets (current year's daily counts so offline taps stay exact). */
export const buildWidgetSnapshot = (space: Space, goal: number, mgPerCup: number, now = new Date()): WidgetSnapshot => {
  const st = caffeineStats(space, space.me, mgPerCup, now)
  const yearPrefix = `${now.getFullYear()}-`
  const counts: Record<string, number> = {}
  for (const [k, entry] of space.caffeine.entries()) {
    const [day, dev] = k.split('|')
    if (dev !== space.me || !day || !entry || entry.count <= 0) continue
    if (day.startsWith(yearPrefix) || st.weekDays.some(w => w.key === day)) {
      counts[day] = entry.count
    }
  }
  return {
    today: st.todayKey,
    counts,
    peerToday: space.getCaffeine(st.todayKey, space.peer)?.count ?? 0,
    peerName: space.peerProfile().name || 'Partner',
    goal,
    mgPerCup,
    weekTotal: st.weekTotal,
    monthTotal: st.monthTotal,
    yearTotal: st.yearTotal,
    weekDays: st.weekDays.map(d => ({
      label: d.short,
      count: d.count,
      isToday: d.key === st.todayKey
    }))
  }
}

/** Keeps personal caffeine count synced across every pair space on this device. */
export const adjustCaffeineAllSpaces = (spaces: Space[], dayKey: string, delta: number, mgPerCup?: number) => {
  if (!spaces.length || delta === 0) return
  const primary = spaces[0]
  const next = Math.max(0, Math.min(50, (primary.getCaffeine(dayKey, primary.me)?.count ?? 0) + delta))
  spaces.forEach(s => s.setCaffeine(dayKey, next, mgPerCup))
}
