import {ChevronRight, Coffee, Image, Info, Link2, ListChecks, Lock, Mail, MapPin, Palette, Plus, Radio, Settings2} from 'lucide-react'
import {Avatar} from '../components/ui'
import {identity} from '../lib/identity'
import {push, type Sub} from '../lib/nav'
import {useActiveSpace, useSpaceVersion} from '../lib/spaces'

const Row = ({icon: Icon, title, sub, to}: {icon: typeof Image; title: string; sub?: string; to: Sub}) => (
  <button type="button" className="list-row" onClick={() => push(to)}>
    <span className="ico" aria-hidden="true">
      <Icon size={18} />
    </span>
    <div className="grow">
      <div style={{fontWeight: 600}}>{title}</div>
      {sub && <div className="tiny muted">{sub}</div>}
    </div>
    <ChevronRight size={17} className="muted" aria-hidden="true" />
  </button>
)

export default function More() {
  const space = useActiveSpace()
  useSpaceVersion(space)
  const me = identity.use(i => i.profile)
  if (!space) return null
  return (
    <main className="screen">
      <header className="topbar">
        <h1>More</h1>
      </header>
      <button type="button" className="card tap row" style={{width: '100%', textAlign: 'left'}} onClick={() => push('profile')}>
        <Avatar p={me} size={52} />
        <div className="grow">
          <h3 style={{fontFamily: 'var(--font-display)', fontSize: 18}}>{me.name || 'Your profile'}</h3>
          <div className="small muted">Paired with {space.peerProfile().name}</div>
        </div>
        <ChevronRight size={18} className="muted" aria-hidden="true" />
      </button>

      <section className="section">
        <div className="section-title">
          <h3>Together</h3>
        </div>
        <div className="card flush">
          <Row icon={Coffee} title="Caffeine tracker" sub="Daily cups, week & year stats, home widgets" to="caffeine" />
          <Row icon={ListChecks} title="Shared lists" sub="Bucket list, watchlist, ideas, wishlist" to="lists" />
          <Row icon={Mail} title="Letters & love jar" sub="Open-when letters, time capsules" to="notes" />
          <Row icon={Image} title="Shared gallery" sub="Every photo and video you've sent" to="gallery" />
          <Row icon={Link2} title="Links" sub="Everything you've shared" to="links" />
          <Row icon={MapPin} title="Location" sub="Live location & distance" to="map" />
        </div>
      </section>

      <section className="section">
        <div className="section-title">
          <h3>App</h3>
        </div>
        <div className="card flush">
          <Row icon={Palette} title="Appearance" sub="Six themes, accent, wallpaper" to="appearance" />
          <Row icon={Lock} title="Privacy & lock" sub="PIN, biometrics, auto-lock" to="security" />
          <Row icon={Radio} title="Connection" sub="STUN/TURN, wake-up pings" to="connection" />
          <Row icon={Settings2} title="Settings" sub={`${space.meta.get('mode') === 'couple' ? 'Couple' : 'Friends'} mode, nudges, chat, backup`} to="settings" />
          <Row icon={Plus} title="Add another pair" to="pair" />
          <Row icon={Info} title="About" to="about" />
        </div>
      </section>
    </main>
  )
}
