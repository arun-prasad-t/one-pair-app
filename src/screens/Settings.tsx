import {useEffect, useState} from 'react'
import {Bell, Camera, Download, Fingerprint, Lock as LockIcon, Plus, RefreshCw, Trash2, Upload, Wifi} from 'lucide-react'
import {Avatar, BrandMark, EmojiPicker, Seg, Sheet, StartPagePicker, Switch, TopBar} from '../components/ui'
import {dailyImageUrl, GRADIENTS} from '../lib/content'
import {exportBackup, importBackup} from '../lib/backup'
import {identity, removePair, type Mode} from '../lib/identity'
import {avatarFromFile, compressImage, pickFiles} from '../lib/media'
import {goTab, type Sub} from '../lib/nav'
import {canPublishPings, ensureNotifyPermission, sendTestAlert, toast} from '../lib/notify'
import {isNative, onAppVisibility} from '../lib/platform'
import {nativeBridge, type NativeNotificationStatus} from '../lib/native'
import {biometryAvailable, enrollWebBiometric, lockNow, setPin} from '../lib/security'
import {ACCENTS, iceServers, settings, type IceServer, type LockMode, type ThemeName} from '../lib/settings'
import {getSpace, reconnectAll, useActiveSpace, useSpaceIds, useSpaceVersion} from '../lib/spaces'
import {relayPool} from '../lib/space'
import {MAILBOX_RELAYS} from '../lib/relayPool'
import {cx, todayKey} from '../lib/util'
import {putMedia} from '../lib/idb'

declare const __APP_VERSION__: string

const Row = ({title, sub, children}: {title: string; sub?: string; children: React.ReactNode}) => (
  <div className="list-row">
    <div className="grow">
      <div style={{fontWeight: 600}}>{title}</div>
      {sub && <div className="tiny muted">{sub}</div>}
    </div>
    {children}
  </div>
)

// ---------------- Profile ----------------

const Profile = () => {
  const {profile, code} = identity.use()
  const set = (p: Partial<typeof profile>) => identity.set({profile: {...profile, ...p}})
  return (
    <>
      <TopBar title="Profile" />
      <div className="card col" style={{alignItems: 'center', gap: 12}}>
        <button
          type="button"
          style={{position: 'relative'}}
          aria-label="Change profile photo"
          onClick={async () => {
            const [f] = await pickFiles('image/*')
            if (f) set({avatar: await avatarFromFile(f)})
          }}
        >
          <Avatar p={profile} size={96} />
          <span className="icon-btn accent" style={{position: 'absolute', right: -4, bottom: -4, width: 34, height: 34}}>
            <Camera size={15} aria-hidden="true" />
          </span>
        </button>
        {profile.avatar && (
          <button type="button" className="small muted" onClick={() => set({avatar: undefined})}>
            Remove photo
          </button>
        )}
        <input className="input" value={profile.name} maxLength={32} onChange={e => set({name: e.target.value})} placeholder="Name" />
      </div>
      <div className="card tight" style={{marginTop: 14}}>
        <span className="label" style={{marginBottom: 8}}>Avatar emoji</span>
        <EmojiPicker value={profile.emoji} onChange={emoji => set({emoji, avatar: undefined})} />
      </div>
      <div className="card" style={{marginTop: 14}}>
        <span className="card-eyebrow">Your pairing code</span>
        <div className="code" style={{marginTop: 10, fontSize: 21}}>{code}</div>
      </div>
    </>
  )
}

// ---------------- Appearance ----------------

const THEMES: [ThemeName, string, string, string][] = [
  ['material', 'Editorial', '#f6f2fa', '#fdfbff'],
  ['glass', 'Frosted', 'linear-gradient(135deg,#6b3fa0,#c87da8)', 'rgba(253,251,255,.74)'],
  ['neumorph', 'Tactile', '#ebe6f2', '#ebe6f2'],
  ['amoled', 'Obsidian', '#000000', '#181322'],
  ['paper', 'Journal', '#f3edf6', '#faf7fc'],
  ['aurora', 'Atmosphere', 'linear-gradient(135deg,#0e091a,#5b2f9e,#8a47b5)', 'rgba(242,236,250,.2)']
]

const Appearance = () => {
  const s = settings.use()
  const space = useActiveSpace()
  useSpaceVersion(space)
  const shared = space?.meta.get('wallpaper') as string | undefined
  const transparent = s.theme === 'glass' || s.theme === 'aurora'

  const pickCustom = async (forBoth: boolean) => {
    const [f] = await pickFiles('image/*')
    if (!f) return
    const {blob} = await compressImage(f, 1920, 0.85)
    if (forBoth && space) {
      const id = await space.addMedia(blob)
      space.meta.set('wallpaper', id)
      settings.set({wallpaper: 'shared'})
    } else {
      const id = `wp-${Date.now()}`
      await putMedia(id, blob)
      settings.set({wallpaper: 'custom', wallpaperValue: id})
    }
  }

  return (
    <>
      <TopBar title="Appearance" />
      <div className="card">
        <span className="card-eyebrow" style={{marginBottom: 12}}>Theme</span>
        <div className="theme-swatches">
          {THEMES.map(([id, label, bg, card]) => (
            <button
              key={id}
              type="button"
              className={cx('theme-swatch', s.theme === id && 'on')}
              aria-pressed={s.theme === id}
              onClick={() =>
                settings.set({
                  theme: id,
                  ...(id === 'aurora' && s.wallpaper === 'none' ? {wallpaper: 'gradient', wallpaperValue: 'aurora'} : {}),
                  ...(id === 'glass' && s.wallpaper === 'none' ? {wallpaper: 'gradient', wallpaperValue: 'dusk'} : {})
                })
              }
            >
              <div className="pv" style={{background: bg, boxShadow: id === 'neumorph' ? 'inset 3px 3px 6px #cbc3d8, inset -3px -3px 6px #fcfafe' : undefined}}>
                <i style={{top: 10, background: card, boxShadow: id === 'neumorph' ? '3px 3px 6px #cbc3d8,-3px -3px 6px #fcfafe' : undefined, border: id === 'material' || id === 'paper' ? '1px solid #d9cfe6' : id === 'glass' || id === 'aurora' ? '1px solid rgba(255,255,255,.45)' : undefined}} />
                <i style={{top: 30, right: 26, background: id === 'material' ? 'var(--accent)' : card, boxShadow: id === 'neumorph' ? '3px 3px 6px #cbc3d8,-3px -3px 6px #fcfafe' : undefined}} />
              </div>
              {label}
            </button>
          ))}
        </div>
        {s.theme !== 'amoled' && s.theme !== 'aurora' && (
          <div style={{marginTop: 14}}>
            <Seg value={s.scheme} onChange={scheme => settings.set({scheme})} options={[['system', 'Auto'], ['light', 'Light'], ['dark', 'Dark']]} />
          </div>
        )}
      </div>

      <div className="card" style={{marginTop: 14}}>
        <span className="card-eyebrow" style={{marginBottom: 12}}>Accent</span>
        <div className="accent-row">
          {ACCENTS.map(a => (
            <button key={a} type="button" className={cx('accent-dot', s.accent === a && 'on')} style={{background: a}} onClick={() => settings.set({accent: a})} aria-label={`Accent ${a}`} aria-pressed={s.accent === a} />
          ))}
          <label className="accent-dot" style={{background: 'conic-gradient(red,yellow,lime,cyan,blue,magenta,red)', position: 'relative', overflow: 'hidden'}} aria-label="Custom accent color">
            <input type="color" value={s.accent} onChange={e => settings.set({accent: e.target.value})} style={{opacity: 0, position: 'absolute', inset: 0}} />
          </label>
        </div>
      </div>

      <div className="card" style={{marginTop: 14}}>
        <h3>Wallpaper</h3>
        <div className="tiny muted" style={{marginBottom: 12}}>
          {transparent ? 'Shows behind the whole app.' : 'Shows behind your chat. Pick Frosted or Atmosphere to see it everywhere.'}
        </div>
        <div className="wp-grid">
          <button className={cx(s.wallpaper === 'none' && 'on')} style={{background: 'var(--surface-2)', color: 'var(--text)', textShadow: 'none'}} onClick={() => settings.set({wallpaper: 'none'})}>
            None
          </button>
          <button className={cx(s.wallpaper === 'daily' && 'on')} style={{backgroundImage: `url(${dailyImageUrl(todayKey(), 200, 356)})`}} onClick={() => settings.set({wallpaper: 'daily'})}>
            Daily ✨
          </button>
          {Object.entries(GRADIENTS).map(([id, css]) => (
            <button key={id} className={cx(s.wallpaper === 'gradient' && s.wallpaperValue === id && 'on')} style={{background: css}} onClick={() => settings.set({wallpaper: 'gradient', wallpaperValue: id})} aria-label={id} />
          ))}
        </div>
        <div className="row" style={{marginTop: 12}}>
          <button className={cx('btn sm grow', s.wallpaper !== 'custom' && 'ghost')} onClick={() => pickCustom(false)}>
            My photo
          </button>
          <button className={cx('btn sm grow', s.wallpaper !== 'shared' && 'ghost')} onClick={() => (shared && s.wallpaper !== 'shared' ? settings.set({wallpaper: 'shared'}) : pickCustom(true))}>
            {shared ? 'Our shared one' : 'Set for both of us'}
          </button>
        </div>
        <label className="label" style={{marginTop: 14}}>Dim</label>
        <input className="range" type="range" min={0} max={0.8} step={0.05} value={s.wallpaperDim} onChange={e => settings.set({wallpaperDim: +e.target.value})} />
        <label className="label">Blur</label>
        <input className="range" type="range" min={0} max={24} step={1} value={s.wallpaperBlur} onChange={e => settings.set({wallpaperBlur: +e.target.value})} />
      </div>

      <div className="card" style={{marginTop: 14, paddingTop: 4, paddingBottom: 4}}>
        <Row title="Reduce motion" sub="Disable animations for speed and comfort">
          <Switch checked={s.reduceMotion} onChange={reduceMotion => settings.set({reduceMotion})} />
        </Row>
        <Row title="Haptics">
          <Switch checked={s.haptics} onChange={haptics => settings.set({haptics})} />
        </Row>
        <Row title="Sounds">
          <Switch checked={s.sounds} onChange={sounds => settings.set({sounds})} />
        </Row>
      </div>
    </>
  )
}

// ---------------- Security ----------------

const PinSetup = ({onDone, onClose}: {onDone: () => void; onClose: () => void}) => {
  const [a, setA] = useState('')
  const [b, setB] = useState('')
  const valid = /^\d{4,6}$/.test(a) && a === b
  return (
    <Sheet open onClose={onClose} title="Set a PIN">
      <div className="col" style={{gap: 12}}>
        <input className="input code-input" type="password" inputMode="numeric" maxLength={6} placeholder="4–6 digits" value={a} onChange={e => setA(e.target.value.replace(/\D/g, ''))} autoFocus />
        <input className="input code-input" type="password" inputMode="numeric" maxLength={6} placeholder="Repeat" value={b} onChange={e => setB(e.target.value.replace(/\D/g, ''))} />
        {b.length >= a.length && a && a !== b && <div className="small" style={{color: 'var(--bad)'}}>PINs don't match</div>}
        <button className="btn block" disabled={!valid} onClick={async () => (await setPin(a), onDone())}>
          Save PIN
        </button>
      </div>
    </Sheet>
  )
}

const Security = () => {
  const s = settings.use()
  const [pinFor, setPinFor] = useState<LockMode | null>(null)
  const [bio, setBio] = useState<{ok: boolean; label: string} | null>(null)
  useEffect(() => {
    biometryAvailable().then(setBio)
  }, [])

  const choose = async (mode: LockMode) => {
    if (mode === 'off') return settings.set({lockMode: 'off'})
    if (mode === 'bio' && !bio?.ok) return toast({title: 'Biometrics unavailable', body: bio?.label})
    if (mode === 'bio' && !isNative && !s.bioCredentialId) {
      try {
        await enrollWebBiometric()
      } catch (e) {
        return toast({title: 'Could not enroll', body: (e as Error).message})
      }
    }
    if (!s.pinHash) return setPinFor(mode) // biometric mode always has the PIN as fallback
    settings.set({lockMode: mode})
  }

  const MODES: [LockMode, string, string][] = [
    ['off', 'Off', 'No lock'],
    ['pin', 'PIN', 'Unlock with your PIN'],
    ['bio', 'Biometric', 'Fingerprint or face unlock, with your PIN as fallback']
  ]

  return (
    <>
      <TopBar title="Privacy & lock" />
      <div className="card" style={{paddingTop: 4, paddingBottom: 4}}>
        {MODES.map(([m, title, sub]) => (
          <button key={m} className="list-row" onClick={() => choose(m)}>
            <span className="ico">{m === 'off' ? <LockIcon size={18} opacity={0.4} /> : m === 'pin' ? <LockIcon size={18} /> : <Fingerprint size={18} />}</span>
            <div className="grow">
              <div style={{fontWeight: 600}}>{title}</div>
              <div className="tiny muted">{sub}</div>
            </div>
            <span className={cx('check', s.lockMode === m && 'on')} style={{borderRadius: '50%'}} />
          </button>
        ))}
      </div>
      {bio && <p className="tiny muted" style={{margin: '8px 6px'}}>Biometrics: {bio.label}</p>}

      {s.lockMode !== 'off' && (
        <div className="card" style={{marginTop: 14, paddingTop: 4, paddingBottom: 4}}>
          <div className="list-row" style={{display: 'block'}}>
            <div style={{fontWeight: 600, marginBottom: 8}}>Auto-lock after</div>
            <Seg value={String(s.autoLockSec)} onChange={v => settings.set({autoLockSec: +v})} options={[['0', 'Instantly'], ['30', '30 s'], ['60', '1 min'], ['300', '5 min']]} />
          </div>
          <Row title="Hide content in app switcher" sub="Blurs the screen when you leave the app">
            <Switch checked={s.privacyBlur} onChange={privacyBlur => settings.set({privacyBlur})} />
          </Row>
          <button className="list-row" onClick={() => setPinFor(s.lockMode)}>
            <div className="grow" style={{fontWeight: 600}}>Change PIN</div>
          </button>
          <button className="list-row" onClick={lockNow}>
            <div className="grow" style={{fontWeight: 600}}>Lock now</div>
          </button>
        </div>
      )}

      <div className="card" style={{marginTop: 14}}>
        <h3>How your data is protected</h3>
        <ul className="small muted" style={{paddingLeft: 18, marginBottom: 0}}>
          <li>Everything lives only on your two devices – there is no server or cloud copy.</li>
          <li>Connections are WebRTC (DTLS-SRTP) encrypted end-to-end; signaling is AES-GCM encrypted with a key derived from your pair secret.</li>
          <li>Only a device holding the pair secret can join your private room (HMAC challenge–response).</li>
          <li>Your PIN is stored as a salted PBKDF2 hash with exponential back-off on wrong attempts.</li>
        </ul>
      </div>
      {pinFor && (
        <PinSetup
          onClose={() => setPinFor(null)}
          onDone={() => {
            settings.set({lockMode: pinFor === 'off' ? 'pin' : pinFor})
            setPinFor(null)
            toast({title: 'Lock enabled', icon: '🔒'})
          }}
        />
      )}
    </>
  )
}

// ---------------- Connection ----------------

const testIce = async (servers: IceServer[]) => {
  const pc = new RTCPeerConnection({iceServers: servers})
  pc.createDataChannel('t')
  const types = new Set<string>()
  pc.onicecandidate = e => e.candidate && types.add(e.candidate.type ?? '')
  await pc.setLocalDescription(await pc.createOffer())
  await new Promise(r => {
    const t = setTimeout(r, 6000)
    pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && (clearTimeout(t), r(null))
  })
  pc.close()
  return types
}

const Connection = () => {
  const s = settings.use()
  const ids = useSpaceIds()
  const space = useActiveSpace()
  useSpaceVersion(space)
  const [test, setTest] = useState<string>('')
  const [turn, setTurn] = useState<IceServer>({urls: 'turn:', username: '', credential: ''})

  const [status, setStatus] = useState<NativeNotificationStatus | null>(null)
  const checkStatus = () => {
    if (!nativeBridge) return
    nativeBridge
      .notificationStatus()
      .then(setStatus)
      .catch(() => {
        nativeBridge!
          .batteryStatus()
          .then(b =>
            setStatus({
              permissionGranted: true,
              notificationsEnabled: true,
              messagesEnabled: true,
              messagesImportance: 4,
              callsEnabled: true,
              serviceRunning: b.serviceRunning,
              unrestrictedBattery: b.unrestricted,
              hidden: false
            })
          )
          .catch(() => {})
      })
  }
  useEffect(() => {
    if (!nativeBridge) return
    checkStatus()
    return onAppVisibility(h => !h && checkStatus())
  }, [s.keepAlive])

  const run = async () => {
    setTest('Testing…')
    try {
      const t = await testIce(iceServers())
      setTest(
        `${t.has('srflx') ? '✅ STUN reachable (direct P2P likely works)' : '⚠️ No STUN response'}\n${t.has('relay') ? '✅ TURN relay available (works behind strict NATs)' : '⚠️ No TURN server – calls may fail on mobile data (messages still sync)'}`
      )
    } catch (e) {
      setTest(`Error: ${(e as Error).message}`)
    }
  }

  const notifyOk = !status || (status.permissionGranted && status.notificationsEnabled && status.messagesEnabled)

  return (
    <>
      <TopBar title="Connection" sub="Serverless peer-to-peer" />
      <div className="card" style={{paddingTop: 4, paddingBottom: 4}}>
        {ids.map(id => {
          const sp = getSpace(id)
          if (!sp) return null
          return (
            <div key={id} className="list-row">
              <Avatar p={sp.peerProfile()} size={36} conn={sp.conn} />
              <div className="grow">
                <div style={{fontWeight: 600}}>{sp.peerProfile().name}</div>
                <div className="tiny muted">{sp.online ? 'Connected directly' : sp.reachable ? 'Connected through the encrypted relay' : 'Not online right now'}
                  {' · '}
                  {{synced: 'everything delivered', sent: 'waiting for them to open OnePair', pending: 'sending…'}[sp.syncStatus()]}</div>
              </div>
            </div>
          )
        })}
        <button className="list-row" onClick={reconnectAll}>
          <span className="ico">
            <RefreshCw size={18} />
          </span>
          <div className="grow" style={{fontWeight: 600}}>Reconnect now</div>
        </button>
      </div>

      <div className="card" style={{marginTop: 14}}>
        <Row
          title="Deliver while apart"
          sub={
            s.mailbox
              ? `Edits and photos wait, encrypted, on public relays until your pair's phone collects them. ${relayPool.connected} of ${MAILBOX_RELAYS.length} relays connected.`
              : 'Off: things only sync while both phones are open and directly connected.'
          }
        >
          <Switch checked={s.mailbox} onChange={mailbox => settings.set({mailbox})} label="Deliver while apart" />
        </Row>
        <div className="tiny muted">Relays see random ids, sizes and timing, never names or content. Large videos and files wait for a direct connection.</div>
      </div>

      {nativeBridge && (
        <div className="card" style={{marginTop: 14}}>
          <h3>Reachability</h3>
          <p className="tiny muted">
            OnePair stays reachable in the background using a silent notification. If you swipe it away, wake-up pings still notify you, and everything syncs when you open it again. Calls need the app running.
          </p>
          <Row title="Stay reachable in background" sub={status?.serviceRunning ? 'Running ✓' : 'Off'}>
            <Switch checked={s.keepAlive} onChange={keepAlive => settings.set({keepAlive})} />
          </Row>
          <Row title="Unrestricted battery" sub={status?.unrestrictedBattery ? 'Allowed ✓' : 'Recommended so alerts & calls arrive when screen is off'}>
            {!status?.unrestrictedBattery && (
              <button className="btn sm" onClick={() => nativeBridge!.requestBatteryExemption()}>
                Allow
              </button>
            )}
          </Row>
          <Row title="System notifications" sub={notifyOk ? 'Allowed ✓' : status?.messagesEnabled === false ? 'Messages channel muted' : 'Blocked in Android settings'}>
            {!notifyOk && (
              <button className="btn sm" onClick={() => ensureNotifyPermission(true).then(checkStatus)}>
                Fix
              </button>
            )}
          </Row>
          <button className="btn ghost sm block" style={{marginTop: 8}} onClick={sendTestAlert}>
            <Bell size={16} /> Send test notification
          </button>
        </div>
      )}

      <div className="card" style={{marginTop: 14}}>
        <h3>STUN / TURN servers</h3>
        <p className="tiny muted">
          Messages and moments don't need this. Calls and full-size videos do need a direct path, which many mobile carriers block. Adding your own TURN server makes them work there too, still end-to-end encrypted.
        </p>
        {s.customIce.map((srv, i) => (
          <div key={i} className="list-row">
            <div className="grow small ellipsis">{srv.urls}</div>
            <button className="icon-btn plain" onClick={() => settings.set({customIce: s.customIce.filter((_, j) => j !== i)})} aria-label="Remove">
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        <div className="col" style={{marginTop: 10}}>
          <input className="input" placeholder="turn:your.server:3478" value={turn.urls} onChange={e => setTurn({...turn, urls: e.target.value})} />
          <div className="row">
            <input className="input" placeholder="Username" value={turn.username} onChange={e => setTurn({...turn, username: e.target.value})} />
            <input className="input" placeholder="Credential" type="password" value={turn.credential} onChange={e => setTurn({...turn, credential: e.target.value})} />
          </div>
          <button
            className="btn ghost sm"
            disabled={!/^(turns?|stun):.+/.test(turn.urls)}
            onClick={() => {
              settings.set({customIce: [...s.customIce, {urls: turn.urls.trim(), username: turn.username || undefined, credential: turn.credential || undefined}]})
              setTurn({urls: 'turn:', username: '', credential: ''})
              toast({title: 'Server added – reconnecting'})
              reconnectAll()
            }}
          >
            <Plus size={16} /> Add server
          </button>
        </div>
        <button className="btn block" style={{marginTop: 14}} onClick={run}>
          <Wifi size={18} /> Test connectivity
        </button>
        {test && <pre className="small" style={{whiteSpace: 'pre-wrap', marginBottom: 0}}>{test}</pre>}
      </div>

      <div className="card" style={{marginTop: 14}}>
        <Row title="Wake-up pings (ntfy)" sub="Notifies you even when Android has closed OnePair. Text is encrypted for your phones only.">
          <Switch checked={s.ntfyEnabled} onChange={ntfyEnabled => settings.set({ntfyEnabled})} />
        </Row>
        {s.ntfyEnabled && (
          <div className="col" style={{marginTop: 8}}>
            <input className="input" value={s.ntfyServer} onChange={e => settings.set({ntfyServer: e.target.value})} />
            <div className="tiny muted">No extra app needed. Keep this on for both of you, with the same server.</div>
            {!canPublishPings() && (
              <div className="tiny muted">ntfy.sh doesn't accept pings sent from a web browser. Use the Android app to send them, or enter your own ntfy server.</div>
            )}
          </div>
        )}
      </div>
    </>
  )
}

// ---------------- General ----------------

const General = () => {
  const s = settings.use()
  const space = useActiveSpace()
  useSpaceVersion(space)
  const [pass, setPass] = useState('')
  const [backupOpen, setBackupOpen] = useState<'export' | 'import' | null>(null)
  const [nStatus, setNStatus] = useState<NativeNotificationStatus | null>(null)
  const hours = Array.from({length: 24}, (_, i) => i)

  const checkNotify = () => {
    if (!nativeBridge) return
    nativeBridge.notificationStatus().then(setNStatus).catch(() => {})
  }
  useEffect(() => {
    if (!nativeBridge) return
    checkNotify()
    return onAppVisibility(h => !h && checkNotify())
  }, [])

  const mode = (space?.meta.get('mode') as Mode) ?? 'friends'
  const since = (space?.meta.get('since') as string) ?? ''
  const sysOk = !nStatus || (nStatus.permissionGranted && nStatus.notificationsEnabled)
  const chHigh = !nStatus || (nStatus.messagesEnabled && nStatus.messagesImportance >= 4)

  return (
    <>
      <TopBar title="Settings" />
      {space && (
        <div className="card" style={{marginBottom: 14}}>
          <h3>Your space with {space.peerProfile().name}</h3>
          <p className="tiny muted">Changes sync to both of you instantly.</p>
          <Seg
            value={mode}
            onChange={m => {
              space.meta.set('mode', m)
              toast({title: m === 'couple' ? 'Switched to Couple mode 💞' : 'Switched to Friends mode 🤝'})
            }}
            options={[['friends', '🤝 Best friends'], ['couple', '💞 Couple']]}
          />
          <label className="label" style={{marginTop: 12}}>{mode === 'couple' ? 'Together since' : 'Friends since'}</label>
          <input className="input" type="date" max={todayKey()} value={since} onChange={e => e.target.value && space.meta.set('since', e.target.value)} />
        </div>
      )}
      <div className="card" style={{marginBottom: 14}}>
        <h3>Open OnePair on</h3>
        <p className="tiny muted">The page you land on when opening the app. Back from any other page returns here.</p>
        <StartPagePicker />
      </div>
      <div className="card">
        <h3>Notifications & nudges</h3>
        <p className="tiny muted">
          Instant alerts for messages, touches, and shared activity, plus gentle rhythm-aware reminders.
        </p>
        {nativeBridge && (
          <div style={{marginTop: 6, marginBottom: 8}}>
            <Row title="System notifications" sub={sysOk ? 'Allowed ✓' : 'Blocked — tap to enable'}>
              {!sysOk && (
                <button className="btn sm" onClick={() => ensureNotifyPermission(true).then(checkNotify)}>
                  Allow
                </button>
              )}
            </Row>
            <Row title="Message alerts channel" sub={chHigh ? 'High priority ✓' : nStatus?.messagesEnabled === false ? 'Muted in settings' : 'Low priority (no pop-up)'}>
              {!chHigh && (
                <button className="btn sm ghost" onClick={() => nativeBridge!.openNotificationSettings()}>
                  Fix
                </button>
              )}
            </Row>
          </div>
        )}
        <Row title="Activity alerts" sub="Daily questions, Photo of the Day, memories, letters, moods, reactions & games">
          <Switch checked={s.activityAlerts} onChange={activityAlerts => settings.set({activityAlerts})} />
        </Row>
        <div className="tiny muted" style={{marginTop: 10, marginBottom: 6, fontWeight: 600}}>Nudge level</div>
        <Seg value={s.nudgeLevel} onChange={nudgeLevel => (settings.set({nudgeLevel}), nudgeLevel !== 'off' && ensureNotifyPermission().then(checkNotify))} options={[['off', 'Off'], ['gentle', 'Gentle'], ['balanced', 'Balanced']]} />
        <div className="row" style={{marginTop: 12}}>
          <span className="small grow">Quiet hours</span>
          <select className="select" style={{width: 'auto'}} value={s.quietStart} onChange={e => settings.set({quietStart: +e.target.value})}>
            {hours.map(h => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
          </select>
          <span className="small">to</span>
          <select className="select" style={{width: 'auto'}} value={s.quietEnd} onChange={e => settings.set({quietEnd: +e.target.value})}>
            {hours.map(h => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
          </select>
        </div>
        <div className="row wrap" style={{marginTop: 12, gap: 8}}>
          <button className="btn ghost sm" onClick={sendTestAlert}>
            <Bell size={15} /> Send test notification
          </button>
          {nativeBridge ? (
            <button className="btn ghost sm" onClick={() => nativeBridge!.openNotificationSettings()}>
              Open notification settings
            </button>
          ) : (
            <button className="btn ghost sm" onClick={() => ensureNotifyPermission(false)}>
              Allow notifications
            </button>
          )}
        </div>
      </div>

      <div className="card" style={{marginTop: 14, paddingTop: 4, paddingBottom: 4}}>
        <Row title="Enter to send" sub="On mobile keyboards">
          <Switch checked={s.enterToSend} onChange={enterToSend => settings.set({enterToSend})} />
        </Row>
      </div>

      <div className="card" style={{marginTop: 14}}>
        <h3>Backup</h3>
        <p className="tiny muted">
          Your partner's device is a live backup – if you reinstall, re-pair and choose "Restore". You can also export an encrypted file (messages & data; media re-syncs from your partner).
        </p>
        <div className="row">
          <button className="btn ghost sm grow" onClick={() => setBackupOpen('export')}>
            <Download size={16} /> Export
          </button>
          <button className="btn ghost sm grow" onClick={() => setBackupOpen('import')}>
            <Upload size={16} /> Import
          </button>
        </div>
      </div>

      {space && (
        <div className="card" style={{marginTop: 14}}>
          <h3 style={{color: 'var(--bad)'}}>Danger zone</h3>
          <button
            className="btn danger block"
            style={{marginTop: 10}}
            onClick={() => {
              if (!confirm(`Unpair from ${space.peerProfile().name}? All shared data will be deleted from this device.`)) return
              removePair(space.pair.id)
              goTab('home')
            }}
          >
            <Trash2 size={18} /> Unpair & delete data
          </button>
        </div>
      )}

      <Sheet open={!!backupOpen} onClose={() => setBackupOpen(null)} title={backupOpen === 'export' ? 'Export backup' : 'Import backup'}>
        <div className="col" style={{gap: 12}}>
          <input className="input" type="password" placeholder="Backup password" value={pass} onChange={e => setPass(e.target.value)} />
          <button
            className="btn block"
            disabled={pass.length < 6}
            onClick={async () => {
              try {
                if (backupOpen === 'export') {
                  if (!space || !(await exportBackup(space, pass))) return
                  toast({title: 'Backup saved', icon: '✅'})
                } else {
                  const [f] = await pickFiles('application/json,.json')
                  if (!f) return
                  await importBackup(f, pass)
                  toast({title: 'Backup restored', icon: '✅'})
                }
                setBackupOpen(null)
                setPass('')
              } catch {
                toast({title: 'Wrong password or invalid file'})
              }
            }}
          >
            {backupOpen === 'export' ? 'Export' : 'Choose file'}
          </button>
          <div className="tiny muted">At least 6 characters. Without the password the backup cannot be opened.</div>
        </div>
      </Sheet>
    </>
  )
}

const About = () => (
  <>
    <TopBar title="About" />
    <div className="card center col" style={{alignItems: 'center', gap: 10, paddingBlock: 24}}>
      <BrandMark size={64} />
      <h2>OnePair</h2>
      <div className="muted small mono">Version {__APP_VERSION__}</div>
    </div>
    <div className="card col" style={{marginTop: 14, gap: 10}}>
      <h3>How it works</h3>
      <p className="small muted">
        OnePair has no backend. Your phones discover each other through public Nostr relays (only encrypted connection offers pass through them), then talk directly over WebRTC. All shared data is a CRDT document stored on both devices and merged automatically, so you can use the app offline and everything syncs when you both are online.
      </p>
      <h3>Open source & design</h3>
      <p className="small muted">
        Built with React, Yjs, Trystero, Capacitor, Leaflet and OpenStreetMap. Redesigned with OneSet MCP tokens (Fraunces, Geist, IBM Plex Mono, and Lucide icons). Daily images from Lorem Picsum.
      </p>
    </div>
  </>
)

export default function Settings({page}: {page: Sub}) {
  return (
    <main className="screen full">
      {page === 'profile' ? <Profile /> : page === 'appearance' ? <Appearance /> : page === 'security' ? <Security /> : page === 'connection' ? <Connection /> : page === 'about' ? <About /> : <General />}
    </main>
  )
}
