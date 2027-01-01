import {burst} from './components/Fx'
import {adjustCaffeineAllSpaces, buildWidgetSnapshot} from './lib/caffeine'
import {TOUCHES} from './lib/content'
import {identity} from './lib/identity'
import {back, nav, openRoute, type Route} from './lib/nav'
import {planNotifications} from './lib/nudges'
import {nativeBridge} from './lib/native'
import {initChannels, legacyTopicFor, notifyNow, ntfyTopicFor, pingKeyFor, pingPartner, toast} from './lib/notify'
import {hapticPattern, isAppHidden, isNative, onAppVisibility} from './lib/platform'
import {initAutoLock, lockState} from './lib/security'
import {settings} from './lib/settings'
import {allSpaces, checkAllSpacesHealth, onSpaceCreated, syncSpaces} from './lib/spaces'
import {playHeart, playPop} from './lib/sound'
import {relayPool, type Space} from './lib/space'
import type {CaffeineEntry, DailyEntry, DailyPhoto, Loc, Mood, Msg, Note, SpecialDay} from './lib/types'
import {shortHash, toB64, todayKey} from './lib/util'

const NOTIFIED_IDS_KEY = 'onepair.notifiedIdsV1'
const MAX_NOTIFIED_IDS = 200

const loadNotifiedIds = (): Record<string, string[]> => {
  try {
    return JSON.parse(localStorage.getItem(NOTIFIED_IDS_KEY) ?? '{}') as Record<string, string[]>
  } catch {
    return {}
  }
}

const saveNotifiedIds = (map: Record<string, string[]>) => {
  try {
    localStorage.setItem(NOTIFIED_IDS_KEY, JSON.stringify(map))
  } catch {
    /* quota */
  }
}

const describe = (m: Msg) => {
  switch (m.kind) {
    case 'text':
      return m.text ?? ''
    case 'image':
      return m.mime === 'image/gif' ? '🎞️ GIF' : '📷 Photo'
    case 'video':
      return '🎬 Video'
    case 'audio':
      return '🎤 Voice message'
    case 'file':
      return `📎 ${m.name ?? 'File'}`
    case 'location':
      return '📍 Location'
    case 'sticker':
      if (m.mediaId) return m.name ? `✨ Sticker: ${m.name}` : '✨ Sticker'
      if (m.text?.startsWith('pack:')) return `✨ ${m.name || 'Sticker'}`
      return m.text ?? '✨ Sticker'
    case 'touch':
      return `${TOUCHES[m.text ?? '']?.emoji ?? '💫'} ${TOUCHES[m.text ?? '']?.label ?? ''}`
    case 'call':
      return m.call?.missed ? '📞 Missed call' : '📞 Call'
    default:
      return m.text ?? ''
  }
}

const isAppLocked = () => lockState.get().locked && settings.get().lockMode !== 'off'

const viewingChat = (pairId: string) =>
  !isAppHidden() && !isAppLocked() && nav.get().tab === 'chat' && !nav.get().stack.length && settings.get().activePairId === pairId

const viewingRoute = (r: Route) => {
  if (isAppHidden() || isAppLocked()) return false
  const cur = nav.get()
  const topSub = cur.stack[cur.stack.length - 1]
  return cur.tab === r.tab && topSub === r.sub && (!r.pairId || settings.get().activePairId === r.pairId)
}

export const bootstrap = () => {
  initAutoLock()
  initChannels()

  const notifiedStore = loadNotifiedIds()

  const syncAllWidgets = () => {
    if (!nativeBridge) return
    const list = allSpaces()
    if (!list.length) return
    const cfg = settings.get()
    const target = list.find(s => s.pair.id === cfg.activePairId) ?? list[0]
    const snap = buildWidgetSnapshot(target, cfg.caffeineGoal, cfg.caffeineMgPerCup)
    nativeBridge.syncCaffeineWidgets({snapshot: JSON.stringify(snap)}).catch(() => {})
  }

  let drainingCaffeine = false
  const drainNativeCaffeine = async () => {
    if (!nativeBridge || drainingCaffeine) return
    const list = allSpaces()
    if (!list.length) return
    drainingCaffeine = true
    try {
      const {deltas} = await nativeBridge.drainCaffeineDeltas()
      if (deltas?.length) {
        const mg = settings.get().caffeineMgPerCup
        for (const item of deltas) {
          if (item?.day && item.delta) adjustCaffeineAllSpaces(list, item.day, item.delta, mg)
        }
        syncAllWidgets()
      }
    } catch {
      /* ignore */
    } finally {
      drainingCaffeine = false
    }
  }

  const emitAlert = (space: Space, dedupeKey: string, alertedKeys: Set<string>, title: string, body: string, route: Route, emoji?: string) => {
    if (!settings.get().activityAlerts) return
    if (alertedKeys.has(dedupeKey)) return
    alertedKeys.add(dedupeKey)
    if (isAppHidden() || isAppLocked()) {
      notifyNow(title, body, route, {pairId: space.pair.id, kind: 'event', tag: dedupeKey})
    } else if (!viewingRoute(route)) {
      toast({title, body, icon: emoji, action: () => openRoute(route)})
      playPop()
    }
  }

  onSpaceCreated(space => {
    let armed = false
    const seenIds = new Set<string>(notifiedStore[space.pair.id] ?? [])
    const alertedKeys = new Set<string>()
    const alertActivity = (s: Space, dedupeKey: string, title: string, body: string, route: Route, emoji?: string) =>
      emitAlert(s, dedupeKey, alertedKeys, title, body, route, emoji)
    const lastDailyAns = new Map<string, number>()
    const lastPhotoTs = new Map<string, number>()
    let lastMoodTs = 0
    const lastReaction = new Map<string, string>()
    let lastLocSharing = false
    let lastListAlertAt = 0
    const lastGameSig = new Map<string, string>()
    const lastCoffeeCount = new Map<string, number>()
    let coffeeTimer: ReturnType<typeof setTimeout> | undefined

    const myName = () => identity.get().profile.name || 'Your pair'
    /** Tell an unreachable partner about something I did. Same key as their in-app alert, so it shows only once. */
    const pingLocal = (key: string, title: string, body: string, route: Omit<Route, 'pairId'>) => {
      if (armed && space.isPeerStale()) pingPartner(space, {key, title, body, route: {...route, pairId: space.pair.id}, kind: 'event', ts: Date.now()})
    }

    const persistSeen = () => {
      notifiedStore[space.pair.id] = [...seenIds].slice(-MAX_NOTIFIED_IDS)
      saveNotifiedIds(notifiedStore)
    }

    const rememberId = (id: string) => {
      seenIds.add(id)
      if (seenIds.size > MAX_NOTIFIED_IDS * 2) {
        const tail = [...seenIds].slice(-MAX_NOTIFIED_IDS)
        seenIds.clear()
        tail.forEach(x => seenIds.add(x))
      }
    }

    space.ready.then(() => {
      // Snapshot initial local state so loading IndexedDB never fires duplicate notifications.
      for (let i = 0; i < space.messages.length; i++) seenIds.add(space.messages.get(i).id)
      space.daily.forEach((entry, dayKey) => {
        const ts = entry?.answers?.[space.peer]?.ts
        if (ts) lastDailyAns.set(dayKey, ts)
      })
      space.photos.forEach((photo, key) => {
        if (key.endsWith(`|${space.peer}`) && photo?.ts) lastPhotoTs.set(key, photo.ts)
      })
      lastMoodTs = space.moods.get(space.peer)?.ts ?? 0
      space.reactions.forEach((rec, msgId) => {
        if (rec?.[space.peer]) lastReaction.set(msgId, rec[space.peer])
      })
      lastLocSharing = !!space.locations.get(space.peer)?.sharing
      space.games.forEach((val, key) => {
        try {
          lastGameSig.set(key, JSON.stringify(val))
        } catch {
          /* ignore */
        }
      })
      space.caffeine.forEach((entry, key) => {
        lastCoffeeCount.set(key, entry?.count ?? 0)
      })
      persistSeen()
      armed = true
      drainNativeCaffeine().then(syncAllWidgets)
    })

    // Incoming messages: persisted dedupe + batch coalescing (no 60s cutoff dropping delayed messages).
    space.messages.observe(ev => {
      if (!armed) return
      if (ev.transaction.local) {
        if (!space.isPeerStale()) return
        ev.changes.added.forEach(item =>
          item.content.getContent().forEach(raw => {
            const m = raw as Msg
            if (m.kind === 'system' || m.kind === 'call') return
            pingPartner(space, {
              key: m.id,
              title: myName(),
              body: describe(m),
              route: {pairId: space.pair.id, tab: 'chat', focus: m.id},
              kind: 'message',
              ts: m.ts
            })
          })
        )
        return
      }
      if (ev.transaction.origin !== 'remote') return

      const readTs = space.reads.get(space.me) ?? 0
      const batch: Msg[] = []
      ev.changes.added.forEach(item => {
        item.content.getContent().forEach(raw => {
          const m = raw as Msg
          if (!m || !m.id || m.from === space.me || m.kind === 'system') return
          if (seenIds.has(m.id)) return
          rememberId(m.id)
          // Only drop already-read messages when they are older than 5 min (tolerates clock skew).
          if (m.ts <= readTs && Date.now() - m.ts >= 300_000) return
          batch.push(m)
        })
      })
      if (!batch.length) return
      persistSeen()

      const name = space.peerProfile().name || 'Your pair'
      const last = batch[batch.length - 1]
      const recentTouch = batch.find(m => m.kind === 'touch' && Date.now() - m.ts < 120_000)
      if (recentTouch && !isAppHidden() && !isAppLocked()) {
        const t = TOUCHES[recentTouch.text ?? '']
        if (t) {
          burst(t.emoji)
          playHeart()
          hapticPattern(t.vib)
        }
      }

      if (viewingChat(space.pair.id)) {
        if (batch.some(m => m.kind !== 'touch')) playPop()
        return
      }

      if (isAppHidden() || isAppLocked()) {
        if (batch.length <= 3) {
          for (const m of batch) {
            const route: Route = {pairId: space.pair.id, tab: 'chat', focus: m.id}
            notifyNow(name, describe(m), route, {pairId: space.pair.id, sender: name, kind: 'message', ts: m.ts, tag: m.id})
          }
        } else {
          const route: Route = {pairId: space.pair.id, tab: 'chat', focus: last.id}
          notifyNow(name, `${batch.length} new messages — ${describe(last)}`, route, {
            pairId: space.pair.id,
            sender: name,
            kind: 'message',
            ts: last.ts,
            tag: last.id
          })
        }
      } else if (batch.some(m => m.kind !== 'touch')) {
        const route: Route = {pairId: space.pair.id, tab: 'chat', focus: last.id}
        toast({
          title: name,
          body: batch.length > 1 ? `${batch.length} new messages — ${describe(last)}` : describe(last),
          icon: space.peerProfile().emoji,
          action: () => openRoute(route)
        })
        playPop()
      }
    })

    // ---- Non-chat partner activity alerts + local ntfy wake-up pings ----


    // Daily questions
    space.daily.observe(ev => {
      if (!armed) return
      if (ev.transaction.local && ev.changes.keys.size) {
        ev.changes.keys.forEach((_c, day) => {
          const ts = space.daily.get(day)?.answers?.[space.me]?.ts
          if (ts && Date.now() - ts < 60_000) pingLocal(`daily:${day}:${ts}`, `${myName()} answered today's question`, 'Tap to answer and reveal theirs.', {tab: 'home', sub: 'daily', focus: 'answer'})
        })
        return
      }
      if (ev.transaction.origin !== 'remote') return
      const name = space.peerProfile().name || 'Your pair'
      ev.changes.keys.forEach((change, dayKey) => {
        if (change.action === 'delete') return
        const entry = space.daily.get(dayKey) as DailyEntry | undefined
        const ans = entry?.answers?.[space.peer]
        if (!ans?.ts || lastDailyAns.get(dayKey) === ans.ts) return
        lastDailyAns.set(dayKey, ans.ts)
        alertActivity(
          space,
          `daily:${dayKey}:${ans.ts}`,
          `${name} answered today's question`,
          'Tap to answer and reveal theirs.',
          {pairId: space.pair.id, tab: 'home', sub: 'daily', focus: 'answer'},
          '💭'
        )
      })
    })

    // Photo of the Day
    space.photos.observe(ev => {
      if (!armed) return
      if (ev.transaction.local && ev.changes.keys.size) {
        ev.changes.keys.forEach((_c, key) => {
          const ph = space.photos.get(key)
          if (ph && key.endsWith(`|${space.me}`)) pingLocal(`photo:${key}:${ph.ts}`, `${myName()} shared Photo of the Day`, ph.caption || 'Tap to view & share yours.', {tab: 'home', sub: 'photo'})
        })
        return
      }
      if (ev.transaction.origin !== 'remote') return
      const name = space.peerProfile().name || 'Your pair'
      ev.changes.keys.forEach((change, key) => {
        if (change.action === 'delete' || !key.endsWith(`|${space.peer}`)) return
        const photo = space.photos.get(key) as DailyPhoto | undefined
        if (!photo?.ts || lastPhotoTs.get(key) === photo.ts) return
        lastPhotoTs.set(key, photo.ts)
        alertActivity(
          space,
          `photo:${key}:${photo.ts}`,
          `${name} shared Photo of the Day`,
          photo.caption || 'Tap to view & share yours.',
          {pairId: space.pair.id, tab: 'home', sub: 'photo'},
          '📸'
        )
      })
    })

    // Letters / Love jar / Time capsules
    space.notes.observe(ev => {
      if (!armed) return
      if (ev.transaction.local && ev.changes.keys.size) {
        ev.changes.keys.forEach((c, id) => {
          const note = space.notes.get(id)
          if (c.action === 'add' && note) pingLocal(`note:${id}`, `New letter from ${myName()}`, note.title || (note.kind === 'capsule' ? 'Sealed time capsule' : 'Open your love jar'), {tab: 'more', sub: 'notes', focus: `note-${id}`})
        })
        return
      }
      if (ev.transaction.origin !== 'remote') return
      const name = space.peerProfile().name || 'Your pair'
      ev.changes.keys.forEach((change, id) => {
        if (change.action !== 'add') return
        const note = space.notes.get(id) as Note | undefined
        if (!note || note.from === space.me) return
        const body = note.title || (note.kind === 'capsule' ? 'Sealed time capsule' : 'Open your love jar')
        alertActivity(space, `note:${id}`, `New letter from ${name}`, body, {pairId: space.pair.id, tab: 'more', sub: 'notes', focus: `note-${id}`}, '💌')
      })
    })

    // Memories / Special days
    space.days.observe(ev => {
      if (!armed) return
      if (ev.transaction.local && ev.changes.keys.size) {
        ev.changes.keys.forEach((c, id) => {
          const day = space.days.get(id)
          if (c.action === 'add' && day) pingLocal(`day:${id}`, `${myName()} added a memory`, `${day.emoji || '✨'} ${day.title}`, {tab: 'moments', focus: `day-${id}`})
        })
        return
      }
      if (ev.transaction.origin !== 'remote') return
      const name = space.peerProfile().name || 'Your pair'
      ev.changes.keys.forEach((change, id) => {
        if (change.action !== 'add') return
        const day = space.days.get(id) as SpecialDay | undefined
        if (!day || day.by === space.me) return
        alertActivity(
          space,
          `day:${id}`,
          `${name} added a memory`,
          `${day.emoji || '✨'} ${day.title}`,
          {pairId: space.pair.id, tab: 'moments', focus: `day-${id}`},
          day.emoji || '✨'
        )
      })
    })

    // Mood updates
    space.moods.observe(ev => {
      if (!armed) return
      if (ev.transaction.local && ev.changes.keys.size) {
        const mood = space.moods.get(space.me)
        if (mood) pingLocal(`mood:${mood.ts}`, `${myName()} is feeling ${mood.label.toLowerCase()}`, mood.note || `${mood.emoji} Tap to send care`, {tab: 'home', focus: 'touch'})
        return
      }
      if (ev.transaction.origin !== 'remote') return
      if (!ev.changes.keys.has(space.peer)) return
      const mood = space.moods.get(space.peer) as Mood | undefined
      if (!mood?.ts || mood.ts === lastMoodTs) return
      lastMoodTs = mood.ts
      const name = space.peerProfile().name || 'Your pair'
      alertActivity(
        space,
        `mood:${mood.ts}`,
        `${name} is feeling ${mood.label.toLowerCase()}`,
        mood.note || `${mood.emoji} Tap to send care`,
        {pairId: space.pair.id, tab: 'home', focus: 'touch'},
        mood.emoji
      )
    })

    // Message reactions
    space.reactions.observe(ev => {
      if (!armed || ev.transaction.origin !== 'remote') return
      const name = space.peerProfile().name || 'Your pair'
      ev.changes.keys.forEach((change, msgId) => {
        if (change.action === 'delete') return
        const rec = space.reactions.get(msgId)
        const emoji = rec?.[space.peer]
        if (!emoji || lastReaction.get(msgId) === emoji) {
          if (!emoji) lastReaction.delete(msgId)
          return
        }
        lastReaction.set(msgId, emoji)
        if (viewingChat(space.pair.id)) return
        const orig = space.messages.toArray().find(m => m.id === msgId)
        const snippet = orig ? describe(orig).slice(0, 60) : 'your message'
        alertActivity(
          space,
          `react:${msgId}:${emoji}`,
          `${name} reacted ${emoji}`,
          snippet,
          {pairId: space.pair.id, tab: 'chat', focus: msgId},
          emoji
        )
      })
    })

    // Shared lists (debounced 10s so adding multiple groceries doesn't spam)
    space.lists.observe(ev => {
      if (!armed || ev.transaction.origin !== 'remote') return
      const name = space.peerProfile().name || 'Your pair'
      ev.changes.keys.forEach((change, id) => {
        if (change.action !== 'add') return
        const item = space.lists.get(id)
        if (!item || item.by === space.me) return
        if (Date.now() - lastListAlertAt < 10_000) return
        lastListAlertAt = Date.now()
        alertActivity(space, `list:${id}`, `${name} added to lists`, item.text, {pairId: space.pair.id, tab: 'more', sub: 'lists'}, '📝')
      })
    })

    // Games
    space.games.observe(ev => {
      if (!armed) return
      if (ev.transaction.local && ev.changes.keys.size) {
        const ttt = space.games.get('ttt') as {turn?: string; winner?: string} | undefined
        if (ev.changes.keys.has('ttt') && ttt?.turn === space.peer && !ttt.winner)
          pingLocal(`ttt:${shortHash(JSON.stringify(ttt))}`, 'Your turn in Tic-Tac-Toe', `${myName()} made a move.`, {tab: 'play', sub: 'game-ttt'})
        return
      }
      if (ev.transaction.origin !== 'remote') return
      const name = space.peerProfile().name || 'Your pair'
      ev.changes.keys.forEach((change, key) => {
        if (change.action === 'delete') return
        const val = space.games.get(key) as Record<string, unknown> | undefined
        if (!val) return
        let sig = ''
        try {
          sig = JSON.stringify(val)
        } catch {
          return
        }
        if (lastGameSig.get(key) === sig) return
        const prevRaw = lastGameSig.get(key)
        lastGameSig.set(key, sig)
        if (key === 'ttt') {
          if (val.turn === space.me && !val.winner) {
            alertActivity(space, `ttt:${shortHash(sig)}`, 'Your turn in Tic-Tac-Toe', `${name} made a move.`, {pairId: space.pair.id, tab: 'play', sub: 'game-ttt'}, '🎮')
          }
        } else if (key === 'wyr' || key === 'tot') {
          const picks = (val.picks as Record<string, unknown> | undefined) ?? {}
          let prevPicks: Record<string, unknown> = {}
          try {
            prevPicks = prevRaw ? (JSON.parse(prevRaw)?.picks ?? {}) : {}
          } catch {
            /* ignore */
          }
          if (picks[space.peer] !== undefined && picks[space.peer] !== prevPicks[space.peer]) {
            const label = key === 'wyr' ? 'Would You Rather' : 'This or That'
            alertActivity(space, `${key}:${shortHash(sig)}`, `${name} picked in ${label}`, 'Tap to see both picks.', {pairId: space.pair.id, tab: 'play', sub: `game-${key}`}, '🎲')
          }
        } else if (key === 'tod') {
          if (val.for === space.me && typeof val.text === 'string') {
            alertActivity(space, `tod:${shortHash(sig)}`, `${name} spun Truth or Dare`, val.text, {pairId: space.pair.id, tab: 'play', sub: 'game-tod'}, '🔥')
          }
        }
      })
    })

    // Live location sharing
    space.locations.observe(ev => {
      if (!armed || ev.transaction.origin !== 'remote') return
      if (!ev.changes.keys.has(space.peer)) return
      const loc = space.locations.get(space.peer) as Loc | undefined
      const nowSharing = !!loc?.sharing
      const wasSharing = lastLocSharing
      lastLocSharing = nowSharing
      if (nowSharing && !wasSharing) {
        const name = space.peerProfile().name || 'Your pair'
        alertActivity(space, `loc:${loc?.ts ?? Date.now()}`, `${name} shared live location`, 'Tap to open the map.', {pairId: space.pair.id, tab: 'more', sub: 'map'}, '📍')
      }
    })

    // Caffeine tracker: keep home-screen widgets synced & notify partner on new coffee logs
    space.caffeine.observe(ev => {
      if (!armed) return
      if (ev.transaction.local) {
        syncAllWidgets()
        ev.changes.keys.forEach((change, key) => {
          if (change.action === 'delete' || !key.endsWith(`|${space.me}`)) return
          const entry = space.caffeine.get(key) as CaffeineEntry | undefined
          if (!entry) return
          const count = entry.count
          queueMicrotask(() => lastCoffeeCount.set(key, count))
          if (entry.count > 0) {
            const day = key.split('|')[0]
            if (day === todayKey() && entry.count > (lastCoffeeCount.get(key) ?? 0))
              pingLocal(`coffee:${day}:${entry.count}`, `${myName()} logged a coffee`, `${entry.count} ${entry.count === 1 ? 'cup' : 'cups'} today`, {tab: 'more', sub: 'caffeine'})
          }
        })
        return
      }
      if (ev.transaction.origin !== 'remote') return
      syncAllWidgets()
      const name = space.peerProfile().name || 'Your pair'
      ev.changes.keys.forEach((change, key) => {
        if (change.action === 'delete' || !key.endsWith(`|${space.peer}`)) return
        const entry = space.caffeine.get(key) as CaffeineEntry | undefined
        const nextCount = entry?.count ?? 0
        const prevCount = lastCoffeeCount.get(key) ?? 0
        lastCoffeeCount.set(key, nextCount)
        if (nextCount > prevCount && nextCount > 0) {
          const dayKey = key.split('|')[0]
          if (dayKey === todayKey()) {
            // Wait for the last tap of a few quick ones, then say it once.
            clearTimeout(coffeeTimer)
            coffeeTimer = setTimeout(() => {
              alertActivity(
                space,
                `coffee:${dayKey}:${nextCount}`,
                `${name} logged a coffee`,
                `${nextCount} ${nextCount === 1 ? 'cup' : 'cups'} today`,
                {pairId: space.pair.id, tab: 'more', sub: 'caffeine'},
                '☕'
              )
            }, 2000)
          }
        }
      })
    })
  })

  syncSpaces()

  // Presence: battery + visibility, shared live with the partner.
  const sharePresence = async () => {
    const p: {visible: boolean; tz: string; battery?: number; charging?: boolean} = {
      visible: !isAppHidden() && !isAppLocked(),
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone
    }
    try {
      const b = await (navigator as Navigator & {getBattery?: () => Promise<{level: number; charging: boolean}>}).getBattery?.()
      if (b) {
        p.battery = Math.round(b.level * 100)
        p.charging = b.charging
      }
    } catch {
      /* unsupported */
    }
    allSpaces().forEach(s => {
      s.setPresence(p)
      if (isAppHidden()) s.lastSeen.set(s.me, Date.now())
    })
  }
  onAppVisibility(h => {
    sharePresence()
    if (h) planNotifications(allSpaces())
    else checkAllSpacesHealth('resume')
  })
  setInterval(sharePresence, 120_000)
  setTimeout(sharePresence, 3000)

  window.addEventListener('online', () => checkAllSpacesHealth('network'))

  // A tapped web notification (see public/notify-sw.js) asks the open page to go to the right screen.
  navigator.serviceWorker?.addEventListener('message', e => {
    const route = (e.data as {openRoute?: string} | null)?.openRoute
    if (!route) return
    try {
      openRoute(JSON.parse(route))
    } catch {
      /* malformed */
    }
  })

  if (nativeBridge) {
    const bridge = nativeBridge
    let lastKeepAliveWant: boolean | null = null
    let lastBgConfigKey = ''
    let lastStatusKey = ''

    const syncKeepAliveStatus = () => {
      const list = allSpaces()
      if (!list.length) return
      const onlineCount = list.filter(s => s.online).length
      const relay = settings.get().mailbox && relayPool.connected > 0
      const activeName = list.find(s => s.online)?.peerProfile().name ?? list[0].peerProfile().name
      const title = onlineCount > 0 ? `Connected to ${activeName}` : relay ? `Ready for ${activeName}` : `Listening for ${activeName}…`
      const text = onlineCount > 0 ? 'Ready for instant messages and calls' : relay ? 'New messages and moments will arrive here' : 'Reconnecting in background automatically'
      const key = `${title}|${text}`
      if (key === lastStatusKey) return
      lastStatusKey = key
      bridge.updateKeepAliveStatus({title, text}).catch(() => {})
    }

    const syncBgConfig = async () => {
      const s = settings.get()
      const list = allSpaces()
      const ntfyTopics: string[] = []
      const ntfyKeys: Record<string, string> = {}
      if (s.ntfyEnabled) {
        for (const sp of list) {
          const topic = await ntfyTopicFor(sp, sp.me)
          ntfyKeys[topic] = toB64(await pingKeyFor(sp)) // opens pings only; the pair secret stays in the web layer
          ntfyTopics.push(topic, await legacyTopicFor(sp, sp.me))
        }
      }
      const key = JSON.stringify({k: s.keepAlive, n: s.ntfyEnabled, srv: s.ntfyServer, t: ntfyTopics, a: s.activityAlerts})
      if (key === lastBgConfigKey) return
      lastBgConfigKey = key
      bridge.configureBackground({keepAlive: s.keepAlive, ntfyEnabled: s.ntfyEnabled, ntfyServer: s.ntfyServer, ntfyTopics, ntfyKeys, activityAlerts: s.activityAlerts}).catch(() => {})
    }

    // Stay reachable in the background (foreground service) whenever there's at least one pair.
    const syncKeepAlive = () => {
      const want = settings.get().keepAlive && identity.get().pairs.length > 0
      const inCall = allSpaces().some(s => s.call.state.phase === 'active')
      if (!inCall && want !== lastKeepAliveWant) {
        lastKeepAliveWant = want
        ;(want ? bridge.startKeepAlive() : bridge.stopKeepAlive()).catch(() => {})
      }
      syncBgConfig()
      syncKeepAliveStatus()
    }

    onSpaceCreated(space => {
      space.subscribe(syncKeepAliveStatus)
    })

    syncKeepAlive()
    settings.subscribe(() => {
      syncKeepAlive()
      syncAllWidgets()
    })
    identity.subscribe(syncKeepAlive)
    onAppVisibility(h => {
      if (!h) {
        lastKeepAliveWant = null
        syncKeepAlive()
        drainNativeCaffeine().then(syncAllWidgets)
      }
    })

    // Native KeepAliveService wakes WebView JS loop every 25s, on network changes, screen-on, and ntfy pings.
    bridge.addListener('keepAliveTick', ({reason}) => {
      const r = reason === 'network' || reason === 'ntfy' || reason === 'screen' ? reason : 'tick'
      checkAllSpacesHealth(r)
      sharePresence()
      syncKeepAliveStatus()
    })

    // Home-screen widget + / - tap: drain the authoritative pending queue so taps are never double-counted.
    bridge.addListener('caffeineDelta', () => {
      drainNativeCaffeine()
    })

    // Tapped message/missed-call notifications open the relevant screen.
    bridge.addListener('openRoute', ({route}) => {
      try {
        openRoute(JSON.parse(route))
      } catch {
        /* malformed */
      }
    })

    // Answer / Decline buttons on the incoming-call notification.
    bridge.addListener('callAction', ({action}) => {
      const ringing = allSpaces().find(s => s.call.state.phase === 'incoming')
      if (!ringing) return
      settings.set({activePairId: ringing.pair.id})
      if (action === 'answer') ringing.call.accept()
      else if (action === 'decline') ringing.call.decline()
    })
  }

  if (isNative) {
    import('@capacitor/app').then(({App}) => {
      App.addListener('backButton', () => {
        if (!back()) App.minimizeApp()
      })
    })
    import('@capacitor/local-notifications').then(({LocalNotifications}) =>
      LocalNotifications.addListener('localNotificationActionPerformed', ({notification}) => {
        const route = (notification.extra as {route?: string} | undefined)?.route
        if (route) openRoute(JSON.parse(route))
      })
    )
  }
}
