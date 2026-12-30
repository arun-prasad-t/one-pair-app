import {useMemo, useState} from 'react'
import {Camera, Image as ImageIcon, Lock} from 'lucide-react'
import {MediaImg, TopBar, Viewer} from '../components/ui'
import {compressImage, pickFiles} from '../lib/media'
import {useActiveSpace, useSpaceVersion} from '../lib/spaces'
import {parseDateKey, todayKey} from '../lib/util'

/** Locket/BeReal-inspired: one unfiltered photo each per day, building a shared visual diary. */
export default function PhotoOfDay() {
  const space = useActiveSpace()
  const v = useSpaceVersion(space)
  const [view, setView] = useState<string | null>(null)
  const [caption, setCaption] = useState('')

  const data = useMemo(() => {
    if (!space) return null
    const byDay = new Map<string, Record<string, string>>()
    for (const [k, p] of space.photos.entries()) {
      const [day, dev] = k.split('|')
      byDay.set(day, {...(byDay.get(day) ?? {}), [dev]: p.mediaId})
    }
    return [...byDay.entries()].sort((a, b) => b[0].localeCompare(a[0]))
  }, [space, v])

  if (!space || !data) return null
  const today = todayKey()
  const mine = space.photos.get(`${today}|${space.me}`)
  const theirs = space.photos.get(`${today}|${space.peer}`)
  const peer = space.peerProfile()

  const share = async (capture: boolean) => {
    const [f] = await pickFiles('image/*', false, capture ? 'environment' : undefined)
    if (!f) return
    const {blob} = await compressImage(f, 1440)
    const mediaId = await space.addMedia(blob)
    space.photos.set(`${today}|${space.me}`, {mediaId, ts: Date.now(), caption: caption.trim() || undefined, from: space.me})
    setCaption('')
  }

  return (
    <main className="screen full">
      <TopBar title="Photo of the day" sub="One moment each, every day" />
      <div className="grid2">
        <div className="card tight col" style={{gap: 8}}>
          <span className="card-eyebrow">You</span>
          {mine ? (
            <div className="photo-frame">
              <MediaImg id={mine.mediaId} style={{width: '100%', height: '100%', objectFit: 'cover'}} onClick={() => setView(mine.mediaId)} />
            </div>
          ) : (
            <div className="photo-frame col" style={{justifyContent: 'center', gap: 8, padding: 10}}>
              <input className="input" style={{minHeight: 40, padding: '8px 10px', fontSize: 13}} placeholder="Caption" value={caption} onChange={e => setCaption(e.target.value)} maxLength={60} />
              <button type="button" className="btn sm block" onClick={() => share(true)}>
                <Camera size={15} aria-hidden="true" /> Snap
              </button>
              <button type="button" className="btn sm ghost block" onClick={() => share(false)}>
                <ImageIcon size={15} aria-hidden="true" /> Pick
              </button>
            </div>
          )}
          {mine?.caption && <div className="tiny">{mine.caption}</div>}
        </div>

        <div className="card tight col" style={{gap: 8}}>
          <span className="card-eyebrow ellipsis">{peer.name}</span>
          <div className="photo-frame">
            {theirs ? (
              <>
                <MediaImg
                  id={theirs.mediaId}
                  style={{width: '100%', height: '100%', objectFit: 'cover', filter: mine ? undefined : 'blur(18px)'}}
                  onClick={() => mine && setView(theirs.mediaId)}
                />
                {!mine && (
                  <div className="photo-overlay">
                    <Lock size={20} aria-hidden="true" />
                    <span>Share yours to unblur</span>
                  </div>
                )}
              </>
            ) : (
              <div className="muted small center" style={{height: '100%', display: 'grid', placeItems: 'center', padding: 12}}>
                Not yet today
              </div>
            )}
          </div>
          {theirs?.caption && mine && <div className="tiny">{theirs.caption}</div>}
        </div>
      </div>

      {data.filter(([d]) => d !== today).length > 0 && (
        <section className="section">
          <div className="section-title">
            <h3>Your diary</h3>
          </div>
          {data
            .filter(([d]) => d !== today)
            .map(([day, devs]) => (
              <div key={day} style={{marginBottom: 14}}>
                <div className="tiny muted" style={{margin: '0 4px 6px'}}>
                  {parseDateKey(day).toLocaleDateString([], {weekday: 'short', month: 'short', day: 'numeric', year: 'numeric'})}
                </div>
                <div className="grid2">
                  {[space.me, space.peer].map(d =>
                    devs[d] ? (
                      <MediaImg key={d} id={devs[d]} style={{aspectRatio: '1', objectFit: 'cover', borderRadius: 14, width: '100%', border: '1px solid var(--border)'}} onClick={() => setView(devs[d])} />
                    ) : (
                      <div key={d} style={{aspectRatio: '1', borderRadius: 14, background: 'var(--surface-2)', border: '1px solid var(--border)'}} />
                    )
                  )}
                </div>
              </div>
            ))}
        </section>
      )}
      {view && <Viewer id={view} onClose={() => setView(null)} />}
    </main>
  )
}
