import {useMemo, useState} from 'react'
import {ExternalLink, Link2, Images, Play} from 'lucide-react'
import {Empty, MediaImg, TopBar, Viewer, type ViewerItem} from '../components/ui'
import {dayMediaIds} from '../lib/days'
import {useActiveSpace, useSpaceVersion} from '../lib/spaces'
import type {Msg} from '../lib/types'
import {fmtDay, URL_RE} from '../lib/util'

type GalleryEntry = {id: string; mediaId: string; kind: 'image' | 'video'; mime?: string; ts: number}

export default function Gallery({page}: {page: 'gallery' | 'links'}) {
  const space = useActiveSpace()
  const v = useSpaceVersion(space)
  const [viewIdx, setViewIdx] = useState<number | null>(null)
  const [q, setQ] = useState('')

  const {media, links} = useMemo(() => {
    if (!space) return {media: [] as GalleryEntry[], links: [] as {url: string; m: Msg}[]}
    const seen = new Set<string>()
    const media: GalleryEntry[] = []
    const links: {url: string; m: Msg}[] = []
    for (const m of space.messages) {
      if (space.deleted.get(m.id)) continue
      if ((m.kind === 'image' || m.kind === 'video') && m.mediaId && !seen.has(m.mediaId)) {
        seen.add(m.mediaId)
        media.push({id: m.id, mediaId: m.mediaId, kind: m.kind, mime: m.mime, ts: m.ts})
      }
      if (m.kind === 'text' && m.text) for (const u of m.text.matchAll(URL_RE)) links.push({url: u[0], m})
    }
    for (const d of space.days.values()) {
      for (const mid of dayMediaIds(d)) {
        if (!seen.has(mid)) {
          seen.add(mid)
          media.push({id: `day-${d.id}-${mid}`, mediaId: mid, kind: 'image', ts: d.ts})
        }
      }
    }
    media.sort((a, b) => b.ts - a.ts)
    return {media, links: links.reverse()}
  }, [space, v])

  if (!space) return null

  if (page === 'links') {
    const filtered = links.filter(l => !q || l.url.toLowerCase().includes(q.toLowerCase()) || l.m.text?.toLowerCase().includes(q.toLowerCase()))
    return (
      <main className="screen full">
        <TopBar title="Links" sub={`${links.length} shared`} />
        <input className="input" type="search" placeholder="Search links" value={q} onChange={e => setQ(e.target.value)} />
        <div className="card flush" style={{marginTop: 14}}>
          {filtered.length === 0 ? (
            <Empty icon={<Link2 size={22} />} title="No links yet">
              Links you send in chat are collected here automatically.
            </Empty>
          ) : (
            filtered.map(({url, m}, i) => {
              let host = url
              try {
                host = new URL(url).hostname.replace(/^www\./, '')
              } catch {
                /* raw */
              }
              return (
                <a key={i} className="list-row" href={url} target="_blank" rel="noopener noreferrer" style={{color: 'inherit', textDecoration: 'none'}}>
                  <span className="ico" style={{fontWeight: 700}} aria-hidden="true">{host[0]?.toUpperCase()}</span>
                  <div className="grow" style={{minWidth: 0}}>
                    <div className="ellipsis" style={{fontWeight: 600}}>{host}</div>
                    <div className="tiny muted ellipsis">
                      {m.from === space.me ? 'You' : space.peerProfile().name} · {fmtDay(m.ts)}
                    </div>
                  </div>
                  <ExternalLink size={16} className="muted" aria-hidden="true" />
                </a>
              )
            })
          )}
        </div>
      </main>
    )
  }

  const viewerItems: ViewerItem[] = media.map(m => ({id: m.mediaId, mime: m.mime}))

  return (
    <main className="screen full">
      <TopBar title="Shared gallery" sub={`${media.length} photos & videos`} />
      {media.length === 0 ? (
        <div className="card">
          <Empty icon={<Images size={22} />} title="No photos yet">
            Photos, GIFs, and videos you share in chat or memories appear here.
          </Empty>
        </div>
      ) : (
        <div className="gallery">
          {media.map((m, i) => (
            <button key={m.id} type="button" className="cell" onClick={() => setViewIdx(i)} aria-label={m.kind === 'video' ? 'Play video' : 'View photo'}>
              {m.kind === 'image' ? (
                <MediaImg id={m.mediaId} />
              ) : (
                <div style={{width: '100%', height: '100%', display: 'grid', placeItems: 'center', background: 'var(--surface-2)'}}>
                  <Play size={22} aria-hidden="true" />
                </div>
              )}
            </button>
          ))}
        </div>
      )}
      {viewIdx !== null && <Viewer items={viewerItems} initialIndex={viewIdx} onClose={() => setViewIdx(null)} />}
    </main>
  )
}
