import {useMemo, useState} from 'react'
import {Check, Compass, Film, Gift, Lightbulb, MapPin, Plus, Trash2} from 'lucide-react'
import {burst} from '../components/Fx'
import {Empty, TopBar} from '../components/ui'
import {haptic} from '../lib/platform'
import {useActiveSpace, useSpaceVersion} from '../lib/spaces'
import type {ListName} from '../lib/types'
import {cx, uid} from '../lib/util'

const LISTS: {id: ListName; icon: typeof Compass; label: string}[] = [
  {id: 'bucket', icon: Compass, label: 'Bucket list'},
  {id: 'watch', icon: Film, label: 'Watchlist'},
  {id: 'ideas', icon: Lightbulb, label: 'Ideas'},
  {id: 'places', icon: MapPin, label: 'Places'},
  {id: 'wish', icon: Gift, label: 'Wishlist'}
]

export default function Lists() {
  const space = useActiveSpace()
  const v = useSpaceVersion(space)
  const [list, setList] = useState<ListName>('bucket')
  const [text, setText] = useState('')

  const items = useMemo(
    () => (space ? [...space.lists.values()].filter(i => i.list === list).sort((a, b) => Number(a.done) - Number(b.done) || b.ts - a.ts) : []),
    [space, v, list]
  )
  if (!space) return null

  const add = () => {
    const t = text.trim()
    if (!t) return
    const id = uid()
    space.lists.set(id, {id, list, text: t, done: false, by: space.me, ts: Date.now()})
    setText('')
  }

  const done = items.filter(i => i.done).length
  const ActiveIcon = LISTS.find(l => l.id === list)!.icon

  return (
    <main className="screen full">
      <TopBar title="Shared lists" sub={items.length ? `${done} of ${items.length} done` : 'Plan things together'} />
      <div className="chips">
        {LISTS.map(l => {
          const Icon = l.icon
          return (
            <button key={l.id} type="button" className={cx('chip', list === l.id && 'on')} aria-pressed={list === l.id} onClick={() => setList(l.id)}>
              <Icon size={14} aria-hidden="true" />
              {l.label}
            </button>
          )
        })}
      </div>
      <div className="row" style={{marginTop: 14}}>
        <input className="input" placeholder="Add something…" value={text} onChange={e => setText(e.target.value)} onKeyDown={e => e.key === 'Enter' && add()} maxLength={140} />
        <button type="button" className="icon-btn accent" onClick={add} aria-label="Add item">
          <Plus size={20} aria-hidden="true" />
        </button>
      </div>
      <div className="card flush" style={{marginTop: 14}}>
        {items.length === 0 ? (
          <Empty icon={<ActiveIcon size={22} />} title="Nothing here yet">
            Add an item above and it syncs to both of you.
          </Empty>
        ) : (
          items.map(i => (
            <div key={i.id} className="list-row">
              <button
                type="button"
                className={cx('check', i.done && 'on')}
                aria-pressed={i.done}
                onClick={() => {
                  haptic('light')
                  space.lists.set(i.id, {...i, done: !i.done, doneTs: !i.done ? Date.now() : undefined})
                  if (!i.done && list === 'bucket') burst('🎉', 10)
                }}
                aria-label={i.done ? 'Mark undone' : 'Mark done'}
              >
                {i.done && <Check size={14} strokeWidth={2.8} aria-hidden="true" />}
              </button>
              <div className="grow">
                <div className={cx(i.done && 'done-text')}>{i.text}</div>
                <div className="tiny muted">added by {i.by === space.me ? 'you' : space.peerProfile().name}</div>
              </div>
              <button type="button" className="icon-btn plain" onClick={() => space.lists.delete(i.id)} aria-label="Delete item">
                <Trash2 size={16} aria-hidden="true" />
              </button>
            </div>
          ))
        )}
      </div>
    </main>
  )
}
