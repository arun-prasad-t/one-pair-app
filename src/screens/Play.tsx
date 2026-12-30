import {useState} from 'react'
import {
  Camera,
  ChevronRight,
  Flame,
  Grid3x3,
  Lightbulb,
  MessageSquareQuote,
  Palette,
  Scale,
  Shuffle,
  Zap
} from 'lucide-react'
import {Sheet} from '../components/ui'
import {dailyQuestions, DATE_IDEAS} from '../lib/content'
import type {Mode} from '../lib/identity'
import {push, type Sub} from '../lib/nav'
import {toast} from '../lib/notify'
import {useActiveSpace, useSpaceVersion} from '../lib/spaces'
import {pickForDay, todayKey, uid} from '../lib/util'

const TILES: {sub: Sub; icon: typeof Camera; title: string; body: string}[] = [
  {sub: 'photo', icon: Camera, title: 'Photo of the day', body: 'One snap each, every day'},
  {sub: 'game-ttt', icon: Grid3x3, title: 'Tic-tac-toe', body: 'Turn-based, synced live'},
  {sub: 'game-wyr', icon: Scale, title: 'Would you rather', body: 'See if you match'},
  {sub: 'game-tot', icon: Zap, title: 'This or that', body: 'Quick-fire picks'},
  {sub: 'game-tod', icon: Flame, title: 'Truth or dare', body: 'Take turns, answer in chat'},
  {sub: 'doodle', icon: Palette, title: 'Doodle together', body: 'A shared canvas'}
]

export default function Play() {
  const space = useActiveSpace()
  useSpaceVersion(space)
  const [idea, setIdea] = useState<string | null>(null)
  if (!space) return null
  const mode = (space.meta.get('mode') as Mode) ?? 'friends'
  const ttt = space.games.get('ttt') as {turn?: string; winner?: string} | undefined
  const today = todayKey()
  const entry = space.daily.get(today)
  const question = entry?.q ?? pickForDay(dailyQuestions(mode), space.pair.id)
  const iAnswered = !!entry?.answers[space.me]
  const theyAnswered = !!entry?.answers[space.peer]
  const peer = space.peerProfile()

  return (
    <main className="screen">
      <header className="topbar">
        <h1>Play</h1>
      </header>

      {/* Featured Daily Question */}
      <button type="button" className="card tap play-hero" onClick={() => push('daily')}>
        <span className="hero-ico" aria-hidden="true">
          <MessageSquareQuote size={22} />
        </span>
        <div className="grow" style={{minWidth: 0}}>
          <div className="tiny" style={{letterSpacing: '0.08em', textTransform: 'uppercase', opacity: 0.86, fontWeight: 600}}>
            Daily question · {iAnswered && theyAnswered ? 'Revealed' : theyAnswered ? `${peer.name} answered` : iAnswered ? 'Waiting for reply' : 'Answer to reveal'}
          </div>
          <div style={{fontFamily: 'var(--font-display)', fontSize: 17, fontWeight: 560, marginTop: 3, lineHeight: 1.25}}>
            {question}
          </div>
        </div>
        <ChevronRight size={19} style={{opacity: 0.8, flexShrink: 0}} aria-hidden="true" />
      </button>

      <div className="section">
        <div className="section-title">
          <h3>Games & rituals</h3>
        </div>
        <div className="grid2">
          {TILES.map(t => {
            const Icon = t.icon
            const myTurn = t.sub === 'game-ttt' && ttt?.turn === space.me && !ttt.winner
            return (
              <button key={t.sub} type="button" className="card tap game-tile" onClick={() => push(t.sub)}>
                <span className="tile-ico" aria-hidden="true">
                  <Icon size={20} />
                </span>
                <div>
                  <h3 style={{fontFamily: 'var(--font-display)', fontSize: 16}}>{t.title}</h3>
                  <div className="tiny muted" style={{marginTop: 2, color: myTurn ? 'var(--accent-fg)' : undefined, fontWeight: myTurn ? 600 : undefined}}>
                    {myTurn ? 'Your move' : t.body}
                  </div>
                </div>
              </button>
            )
          })}
          <button
            type="button"
            className="card tap game-tile"
            style={{gridColumn: '1 / -1', minHeight: 86, flexDirection: 'row', alignItems: 'center'}}
            onClick={() => setIdea(DATE_IDEAS[Math.floor(Math.random() * DATE_IDEAS.length)])}
          >
            <div className="row" style={{gap: 14}}>
              <span className="tile-ico" aria-hidden="true">
                <Lightbulb size={20} />
              </span>
              <div>
                <h3 style={{fontFamily: 'var(--font-display)', fontSize: 16}}>
                  {mode === 'couple' ? 'Date idea generator' : 'Hangout idea generator'}
                </h3>
                <div className="tiny muted" style={{marginTop: 2}}>Can't decide what to do next? Spin a suggestion</div>
              </div>
            </div>
            <ChevronRight size={18} className="muted" aria-hidden="true" />
          </button>
        </div>
      </div>

      <Sheet open={!!idea} onClose={() => setIdea(null)} title={mode === 'couple' ? 'Date idea' : 'Hangout idea'}>
        <h2 style={{fontSize: 23, margin: '6px 0 22px', fontWeight: 560, lineHeight: 1.3}}>{idea}</h2>
        <div className="row">
          <button type="button" className="btn ghost grow" onClick={() => setIdea(DATE_IDEAS[Math.floor(Math.random() * DATE_IDEAS.length)])}>
            <Shuffle size={17} aria-hidden="true" /> Another
          </button>
          <button
            type="button"
            className="btn grow"
            onClick={() => {
              const id = uid()
              space.lists.set(id, {id, list: 'ideas', text: idea!, done: false, by: space.me, ts: Date.now()})
              toast({title: 'Saved to Ideas list'})
              setIdea(null)
            }}
          >
            Save it
          </button>
        </div>
      </Sheet>
    </main>
  )
}
