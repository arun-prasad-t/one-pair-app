import * as Y from 'yjs'

/**
 * A compact fingerprint of a shared doc. Two docs with equal digests hold identical data.
 * The state vector tells us which edits each side has; `ds` covers pure deletions, which state vectors miss.
 */
export type Digest = {sv: Uint8Array; ds: string}

const deleteSetHash = (doc: Y.Doc): string => {
  const ds = Y.createDeleteSetFromStructStore(doc.store)
  let h1 = 2166136261
  let h2 = 5381
  const mix = (n: number) => {
    h1 = Math.imul(h1 ^ n, 16777619)
    h2 = (Math.imul(h2, 33) + n) | 0
  }
  for (const client of [...ds.clients.keys()].sort((a, b) => a - b)) {
    mix(client)
    for (const item of ds.clients.get(client)!) {
      mix(item.clock)
      mix(item.len)
    }
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36)
}

export const digestOf = (doc: Y.Doc): Digest => ({sv: Y.encodeStateVector(doc), ds: deleteSetHash(doc)})

/** True when `a` already contains every edit in `b`. */
export const svCovers = (a: Uint8Array, b: Uint8Array): boolean => {
  const have = Y.decodeStateVector(a)
  for (const [client, clock] of Y.decodeStateVector(b)) if ((have.get(client) ?? 0) < clock) return false
  return true
}

const sameSv = (a: Uint8Array, b: Uint8Array) => svCovers(a, b) && svCovers(b, a)

/** True when the partner verifiably holds everything we have, deletions included. */
export const peerHasAll = (peer: Digest | null, mine: Digest): boolean => {
  if (!peer || !svCovers(peer.sv, mine.sv)) return false
  // If the partner is ahead of us its delete set legitimately differs; once level, the two must match.
  return peer.ds === mine.ds || !sameSv(peer.sv, mine.sv)
}

/** An earlier edit went missing, so later ones from that device are parked and invisible until it arrives. */
export const isStalled = (doc: Y.Doc) => doc.store.pendingStructs !== null || doc.store.pendingDs !== null

export const digestKey = (d: Digest | null) => {
  if (!d) return '-'
  const parts = [...Y.decodeStateVector(d.sv)].sort((a, b) => a[0] - b[0]).map(([c, k]) => `${c}:${k}`)
  return `${parts.join(',')}|${d.ds}`
}
