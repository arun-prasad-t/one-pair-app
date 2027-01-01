import {useState} from 'react'
import {ArrowLeft, Camera, HeartHandshake, Lock, Radio, ShieldCheck, Sparkles, Users} from 'lucide-react'
import {Avatar, BrandMark, EmojiPicker, StartPagePicker} from '../components/ui'
import {identity, type Mode} from '../lib/identity'
import {avatarFromFile, pickFiles} from '../lib/media'
import {cx} from '../lib/util'

const FEATURES = [
  {icon: Radio, title: 'Peer-to-peer first', body: 'Messages, calls and photos travel straight between your two phones. When one of you is offline, a locked copy waits on public relays until they are back. No accounts.'},
  {icon: Lock, title: 'Private by design', body: 'End-to-end encrypted connections, PIN and biometric lock, and only your two devices hold the key.'},
  {icon: Sparkles, title: 'Made for two', body: 'Daily questions, memories, countdowns, games, a shared doodle canvas and gentle "thinking of you" taps.'}
]

export default function Onboarding() {
  const [step, setStep] = useState(0)
  const [name, setName] = useState(identity.get().profile.name)
  const [emoji, setEmoji] = useState(identity.get().profile.emoji)
  const [avatar, setAvatar] = useState<string | undefined>(identity.get().profile.avatar)
  const [mode, setMode] = useState<Mode>(identity.get().defaultMode)

  if (step === 0)
    return (
      <main className="onb">
        <span className="step-pill">Step 1 of 3</span>
        <div className="col center" style={{alignItems: 'center', gap: 12}}>
          <BrandMark size={68} />
          <h1>OnePair</h1>
          <p className="muted" style={{maxWidth: 300}}>A private little world for you and your person.</p>
        </div>
        <div className="card flush">
          {FEATURES.map(f => (
            <div key={f.title} className="list-row" style={{alignItems: 'flex-start'}}>
              <span className="ico" style={{marginTop: 2}}>
                <f.icon size={18} aria-hidden="true" />
              </span>
              <div className="grow">
                <h3>{f.title}</h3>
                <div className="small muted" style={{marginTop: 2}}>{f.body}</div>
              </div>
            </div>
          ))}
        </div>
        <button type="button" className="btn block" onClick={() => setStep(1)}>
          Get started
        </button>
      </main>
    )

  if (step === 1)
    return (
      <main className="onb">
        <div className="row between">
          <button type="button" className="icon-btn" onClick={() => setStep(0)} aria-label="Back">
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
          <span className="step-pill">Step 2 of 3</span>
          <span style={{width: 44}} aria-hidden="true" />
        </div>
        <div className="center col" style={{gap: 6}}>
          <h1>Who is OnePair for?</h1>
          <p className="muted small">This shapes questions, games and little touches. You can change it any time.</p>
        </div>
        <div className="mode-pick big">
          <button type="button" className={cx(mode === 'friends' && 'on')} aria-pressed={mode === 'friends'} onClick={() => setMode('friends')}>
            <span className="mode-ico" aria-hidden="true">
              <Users size={24} />
            </span>
            <span>Best friends</span>
            <span className="small">Inside jokes, hangouts, friendiversaries</span>
          </button>
          <button type="button" className={cx(mode === 'couple' && 'on')} aria-pressed={mode === 'couple'} onClick={() => setMode('couple')}>
            <span className="mode-ico" aria-hidden="true">
              <HeartHandshake size={24} />
            </span>
            <span>Couple</span>
            <span className="small">Anniversaries, love notes, date nights</span>
          </button>
        </div>
        <div className="card col" style={{gap: 10}}>
          <span className="card-eyebrow">Open the app on</span>
          <StartPagePicker />
          <span className="tiny muted">The bottom dock always takes you to the other spaces.</span>
        </div>
        <button type="button" className="btn block" onClick={() => (identity.set({defaultMode: mode}), setStep(2))}>
          Continue
        </button>
      </main>
    )

  return (
    <main className="onb">
      <div className="row between">
        <button type="button" className="icon-btn" onClick={() => setStep(1)} aria-label="Back">
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
        <span className="step-pill">Step 3 of 3</span>
        <span style={{width: 44}} aria-hidden="true" />
      </div>
      <div className="center col" style={{alignItems: 'center', gap: 14}}>
        <button
          type="button"
          onClick={async () => {
            const [f] = await pickFiles('image/*')
            if (f) setAvatar(await avatarFromFile(f))
          }}
          style={{position: 'relative'}}
          aria-label="Choose profile photo"
        >
          <Avatar p={{name, emoji, avatar}} size={96} />
          <span className="icon-btn accent" style={{position: 'absolute', right: -4, bottom: -4, width: 34, height: 34}}>
            <Camera size={15} aria-hidden="true" />
          </span>
        </button>
        <h1>What should your pair call you?</h1>
      </div>
      <input
        className="input"
        placeholder="Your name"
        value={name}
        maxLength={32}
        onChange={e => setName(e.target.value)}
        onKeyDown={e => e.key === 'Enter' && name.trim() && identity.set({profile: {name: name.trim(), emoji, avatar}, onboarded: true})}
        autoFocus
      />
      <div className="card tight">
        <span className="label" style={{marginBottom: 8}}>Or pick an avatar emoji</span>
        <EmojiPicker value={emoji} onChange={e => (setEmoji(e), setAvatar(undefined))} />
      </div>
      <button
        type="button"
        className="btn block"
        disabled={!name.trim()}
        onClick={() => identity.set({profile: {name: name.trim(), emoji, avatar}, onboarded: true})}
      >
        Continue
      </button>
      <p className="tiny muted center row" style={{justifyContent: 'center', gap: 6}}>
        <ShieldCheck size={14} aria-hidden="true" />
        No sign-up. No email. Your identity lives only on this device.
      </p>
    </main>
  )
}
