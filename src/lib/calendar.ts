import type {Space} from './space'
import {dayMediaIds} from './days'
import type {DailyEntry, DailyPhoto, ListItem, Mood, Msg, Note, SpecialDay} from './types'
import {daysBetween, parseDateKey, todayKey} from './util'

export type DayMessages = {
  count: number
  firstId: string
  lastId: string
  preview?: string
  media: Msg[]
  calls: Msg[]
  touches: Msg[]
  voiceCount: number
  stickerCount: number
}

export type DaySummary = {
  key: string
  days: SpecialDay[]
  photos: {mine?: DailyPhoto; theirs?: DailyPhoto}
  daily?: DailyEntry
  moods: (Mood & {by: string})[]
  messages?: DayMessages
  notes: Note[]
  listsDone: ListItem[]
  listsAdded: ListItem[]
  caffeine?: {mine: number; theirs: number; myLogs?: number[]; theirLogs?: number[]}
}

export type MonthEvent = {
  id: string
  title: string
  emoji: string
  kind: 'anniversary' | 'birthday' | 'milestone' | 'since' | 'yearly'
  years?: number
  day?: SpecialDay
}

export type MonthCell = {
  key: string
  day: number
  inMonth: boolean
}

const MILESTONES = [50, 100, 200, 300, 365, 500, 700, 777, 1000, 1500, 2000, 2500, 3000]

const getOrCreate = (map: Map<string, DaySummary>, key: string): DaySummary => {
  let s = map.get(key)
  if (!s) {
    s = {key, days: [], photos: {}, moods: [], notes: [], listsDone: [], listsAdded: []}
    map.set(key, s)
  }
  return s
}

/** Single-pass index of everything recorded in a space grouped by local YYYY-MM-DD key. */
export const indexCalendar = (space: Space): Map<string, DaySummary> => {
  const map = new Map<string, DaySummary>()

  // Special days & memories (exact date)
  for (const d of space.days.values()) {
    if (!d.date) continue
    getOrCreate(map, d.date).days.push(d)
  }

  // Photo of the day
  for (const [k, p] of space.photos.entries()) {
    const [day, dev] = k.split('|')
    if (!day) continue
    const s = getOrCreate(map, day)
    if (dev === space.me) s.photos.mine = p
    else s.photos.theirs = p
  }

  // Daily questions
  for (const [day, entry] of space.daily.entries()) {
    if (!day) continue
    getOrCreate(map, day).daily = entry
  }

  // Mood log
  for (const m of space.moodLog.toArray()) {
    const day = todayKey(new Date(m.ts))
    getOrCreate(map, day).moods.push(m)
  }

  // Messages (ignore deleted & system)
  for (const m of space.messages.toArray()) {
    if (m.kind === 'system' || space.deleted.get(m.id)) continue
    const day = todayKey(new Date(m.ts))
    const s = getOrCreate(map, day)
    if (!s.messages) {
      s.messages = {
        count: 0,
        firstId: m.id,
        lastId: m.id,
        media: [],
        calls: [],
        touches: [],
        voiceCount: 0,
        stickerCount: 0
      }
    }
    const dm = s.messages
    dm.lastId = m.id
    if (m.kind === 'call') {
      dm.calls.push(m)
    } else if (m.kind === 'touch') {
      dm.touches.push(m)
    } else {
      dm.count++
      if (!dm.preview && m.kind === 'text' && m.text) dm.preview = m.text
      if (m.kind === 'image' || m.kind === 'video') dm.media.push(m)
      if (m.kind === 'audio') dm.voiceCount++
      if (m.kind === 'sticker') dm.stickerCount++
    }
  }

  // Notes, open-when letters, and time capsules (creation day + capsule reveal day)
  for (const n of space.notes.values()) {
    const createdDay = todayKey(new Date(n.ts))
    getOrCreate(map, createdDay).notes.push(n)
    if (n.kind === 'capsule' && n.revealAt) {
      const revealDay = todayKey(new Date(n.revealAt))
      if (revealDay !== createdDay) getOrCreate(map, revealDay).notes.push(n)
    }
  }

  // Shared list items (completed + added)
  for (const item of space.lists.values()) {
    if (item.done && item.doneTs) {
      getOrCreate(map, todayKey(new Date(item.doneTs))).listsDone.push(item)
    }
    getOrCreate(map, todayKey(new Date(item.ts))).listsAdded.push(item)
  }

  // Daily caffeine tracker logs
  for (const [k, entry] of space.caffeine.entries()) {
    const [day, dev] = k.split('|')
    if (!day || !entry || (entry.count ?? 0) <= 0) continue
    const s = getOrCreate(map, day)
    if (!s.caffeine) s.caffeine = {mine: 0, theirs: 0}
    if (dev === space.me) {
      s.caffeine.mine = entry.count
      s.caffeine.myLogs = entry.logs
    } else {
      s.caffeine.theirs = entry.count
      s.caffeine.theirLogs = entry.logs
    }
  }

  // Sort memories nicely inside each day
  for (const s of map.values()) {
    if (s.days.length > 1) s.days.sort((a, b) => a.ts - b.ts)
    if (s.moods.length > 1) s.moods.sort((a, b) => a.ts - b.ts)
  }

  return map
}

/** Auto milestones, anniversaries, and recurring yearly special days for a given month (0-indexed month). */
export const specialEventsForMonth = (space: Space, year: number, month: number): Map<string, MonthEvent[]> => {
  const out = new Map<string, MonthEvent[]>()
  const push = (key: string, ev: MonthEvent) => {
    const arr = out.get(key) ?? []
    arr.push(ev)
    out.set(key, arr)
  }

  const mm = String(month + 1).padStart(2, '0')
  const daysInMonth = new Date(year, month + 1, 0).getDate()

  // Recurring yearly days (birthdays, anniversaries, yearly countdowns)
  for (const d of space.days.values()) {
    if (!d.yearly || !d.date) continue
    const base = parseDateKey(d.date)
    if (base.getMonth() !== month || year < base.getFullYear()) continue
    const key = `${year}-${mm}-${String(Math.min(base.getDate(), daysInMonth)).padStart(2, '0')}`
    if (key === d.date) continue // already shown as exact day entry
    const years = year - base.getFullYear()
    push(key, {
      id: `yr-${d.id}-${year}`,
      title: d.title,
      emoji: d.emoji,
      kind: d.kind === 'birthday' ? 'birthday' : d.kind === 'anniversary' ? 'anniversary' : 'yearly',
      years,
      day: d
    })
  }

  const since = space.meta.get('since') as string | undefined
  if (since) {
    const mode = space.meta.get('mode')
    const start = parseDateKey(since)
    if (start.getFullYear() === year && start.getMonth() === month) {
      push(since, {
        id: 'since-start',
        title: mode === 'couple' ? 'Day 1 together' : 'Day 1 of friendship',
        emoji: mode === 'couple' ? '💜' : '🤝',
        kind: 'since'
      })
    } else if (year > start.getFullYear() && start.getMonth() === month) {
      const years = year - start.getFullYear()
      const key = `${year}-${mm}-${String(Math.min(start.getDate(), daysInMonth)).padStart(2, '0')}`
      push(key, {
        id: `anniv-${year}`,
        title: mode === 'couple' ? 'Our anniversary' : 'Friendiversary',
        emoji: mode === 'couple' ? '💞' : '🎊',
        kind: 'anniversary',
        years
      })
    }

    for (const m of MILESTONES) {
      const dt = new Date(start.getTime())
      dt.setDate(dt.getDate() + m - 1)
      if (dt.getFullYear() === year && dt.getMonth() === month) {
        push(todayKey(dt), {
          id: `mile-${m}`,
          title: `${m} days ${mode === 'couple' ? 'together' : 'of friendship'}`,
          emoji: '✨',
          kind: 'milestone'
        })
      }
    }
  }

  return out
}

/** Calendar grid cells starting on Sunday using local YYYY-MM-DD keys (zero UTC drift). */
export const monthGrid = (year: number, month: number): MonthCell[] => {
  const first = new Date(year, month, 1)
  const startDow = first.getDay() // 0 = Sun
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const totalCells = Math.ceil((startDow + daysInMonth) / 7) * 7
  const cells: MonthCell[] = []
  for (let i = 0; i < totalCells; i++) {
    const dt = new Date(year, month, 1 - startDow + i)
    cells.push({
      key: todayKey(dt),
      day: dt.getDate(),
      inMonth: dt.getMonth() === month && dt.getFullYear() === year
    })
  }
  return cells
}

/** Whether a day has any meaningful logged activity. */
export const hasActivity = (s?: DaySummary): boolean => {
  if (!s) return false
  return !!(
    s.days.length ||
    s.photos.mine ||
    s.photos.theirs ||
    s.daily ||
    s.moods.length ||
    (s.messages && (s.messages.count || s.messages.calls.length || s.messages.touches.length)) ||
    s.notes.length ||
    s.listsDone.length ||
    (s.caffeine && (s.caffeine.mine > 0 || s.caffeine.theirs > 0))
  )
}

export const monthStats = (index: Map<string, DaySummary>, year: number, month: number) => {
  const prefix = `${year}-${String(month + 1).padStart(2, '0')}-`
  let activeDays = 0
  let memories = 0
  let photos = 0
  let questions = 0
  let messages = 0
  let coffees = 0
  for (const [k, s] of index.entries()) {
    if (!k.startsWith(prefix)) continue
    if (hasActivity(s)) activeDays++
    memories += s.days.filter(d => d.kind === 'memory').length
    photos +=
      (s.photos.mine ? 1 : 0) +
      (s.photos.theirs ? 1 : 0) +
      (s.messages?.media.length ?? 0) +
      s.days.reduce((sum, d) => sum + dayMediaIds(d).length, 0)
    if (s.daily) questions++
    messages += s.messages?.count ?? 0
    coffees += (s.caffeine?.mine ?? 0) + (s.caffeine?.theirs ?? 0)
  }
  return {activeDays, memories, photos, questions, messages, coffees}
}

export const dayNumberTogether = (since: string | undefined, dayKey: string): number | null => {
  if (!since || dayKey < since) return null
  return daysBetween(parseDateKey(since), parseDateKey(dayKey)) + 1
}

export const latestActiveDay = (index: Map<string, DaySummary>): string | null => {
  let latest: string | null = null
  for (const [k, s] of index.entries()) {
    if (!hasActivity(s)) continue
    if (!latest || k > latest) latest = k
  }
  return latest
}
