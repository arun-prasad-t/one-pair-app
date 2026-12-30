import {useMemo, useRef, useState} from 'react'
import {ChevronDown, Lock, MessageSquareQuote} from 'lucide-react'
import {burst} from '../components/Fx'
import {Avatar, flashEl, TopBar, useFocusTarget} from '../components/ui'
import {dailyQuestions} from '../lib/content'
import type {Mode} from '../lib/identity'
import {useActiveSpace, useSpaceVersion} from '../lib/spaces'
import {parseDateKey, pickForDay, todayKey} from '../lib/util'

/** Paired-style daily question: your partner's answer stays hidden until you answer too. */
export default function Daily() {
  const space = useActiveSpace()
  const v = useSpaceVersion(space)
  const [text, setText] = useState('')
  const answerRef = useRef<HTMLTextAreaElement>(null)

  const data = useMemo(() => {
    if (!space) return null
    const mode = (space.meta.get('mode') as Mode) ?? 'friends'
    const today = todayKey()
    const entry = space.daily.get(today)
    const history = [...space.daily.entries()].filter(([k]) => k !== today).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 30)
    return {q: entry?.q ?? pickForDay(dailyQuestions(mode), space.pair.id), entry, history}
  }, [space, v])

  useFocusTarget(f => {
    if (f !== 'answer') return false
    answerRef.current?.focus()
    flashEl(answerRef.current?.closest('.card') ?? null)
    return true
  })

  if (!space || !data) return null
  const mine = data.entry?.answers[space.me]
  const theirs = data.entry?.answers[space.peer]
  const peer = space.peerProfile()
  const dateLabel = new Date().toLocaleDateString([], {weekday: 'long', month: 'long', day: 'numeric'})

  return (
    <main className="screen full">
      <TopBar title="Daily question" sub={dateLabel} />

      <div className="card daily-feature">
        <span className="card-eyebrow">
          <MessageSquareQuote size={14} className="accent-text" aria-hidden="true" />
          {dateLabel}
        </span>
        <h1 className="question-prompt">{data.q}</h1>
      </div>

      {!mine && (
        <div className="card col" style={{marginTop: 14}}>
          <label className="label" htmlFor="daily-answer">Your answer</label>
          <textarea
            id="daily-answer"
            ref={answerRef}
            className="textarea"
            placeholder="Write something honest, funny, or brief…"
            value={text}
            onChange={e => setText(e.target.value)}
            maxLength={600}
            autoFocus
          />
          <button
            type="button"
            className="btn block"
            disabled={!text.trim()}
            onClick={() => {
              space.answerDaily(data.q, text.trim())
              if (theirs) burst('💭', 8)
            }}
          >
            {theirs ? `Answer & reveal ${peer.name}'s` : 'Save my answer'}
          </button>
        </div>
      )}

      <div className="col" style={{marginTop: 14, gap: 12}}>
        {mine && (
          <div className="card">
            <div className="row" style={{marginBottom: 10}}>
              <Avatar p={space.myProfile()} size={32} />
              <h3>You</h3>
            </div>
            <div style={{whiteSpace: 'pre-wrap', lineHeight: 1.55}}>{mine.text}</div>
          </div>
        )}
        <div className="card">
          <div className="row" style={{marginBottom: 10}}>
            <Avatar p={peer} size={32} />
            <h3>{peer.name}</h3>
          </div>
          {!theirs ? (
            <div className="muted small">Hasn't answered today's question yet.</div>
          ) : mine ? (
            <div style={{whiteSpace: 'pre-wrap', lineHeight: 1.55}}>{theirs.text}</div>
          ) : (
            <div className="row muted small" style={{gap: 8}}>
              <Lock size={15} className="accent-text" aria-hidden="true" />
              <span>Answered — submit yours to reveal it.</span>
            </div>
          )}
        </div>
      </div>

      {data.history.length > 0 && (
        <section className="section">
          <div className="section-title">
            <h3>Past questions</h3>
          </div>
          {data.history.map(([k, e]) => (
            <details key={k} className="card" style={{marginBottom: 10}}>
              <summary className="row between" style={{cursor: 'pointer', listStyle: 'none'}}>
                <div className="grow">
                  <div className="tiny muted">{parseDateKey(k).toLocaleDateString([], {dateStyle: 'medium'})}</div>
                  <div style={{fontFamily: 'var(--font-display)', fontWeight: 560, fontSize: 16, marginTop: 2}}>{e.q}</div>
                </div>
                <ChevronDown size={17} className="muted" aria-hidden="true" />
              </summary>
              <div className="col" style={{marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border)'}}>
                <div className="small">
                  <b>You:</b> {e.answers[space.me]?.text ?? '—'}
                </div>
                <div className="small row" style={{gap: 6}}>
                  <b>{peer.name}:</b>
                  {e.answers[space.me] ? (
                    <span>{e.answers[space.peer]?.text ?? '—'}</span>
                  ) : (
                    <span className="muted row" style={{gap: 4}}>
                      <Lock size={12} aria-hidden="true" /> Sealed
                    </span>
                  )}
                </div>
              </div>
            </details>
          ))}
        </section>
      )}
    </main>
  )
}
