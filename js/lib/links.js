// The words of Kelimeden Kelimeye and which of them are close enough to step between
// (data/kelime-baglari.bin, made by tools/build-links.py; the format is described there).
import { normalizeWord } from './tr.js';

const LINKS_URL = new URL('../../data/kelime-baglari.bin', import.meta.url);
let linksPromise = null;

/** @param {ArrayBuffer} buffer */
export function decodeLinks(buffer) {
  const bytes = new Uint8Array(buffer);
  const textLen = new DataView(buffer).getUint32(0, true);
  const words = new TextDecoder().decode(bytes.subarray(4, 4 + textLen)).split('\n');
  const n = words.length;
  // each pair is stored once, from its earlier word; both directions are laid out in one array
  const walk = (visit) => {
    let p = 4 + textLen;
    for (let a = 0; a < n; a++) {
      let b = a;
      for (;;) {
        let d = 0; let shift = 0; let x;
        do { x = bytes[p++]; d |= (x & 127) << shift; shift += 7; } while (x & 128);
        if (!d) break;
        b += d;
        visit(a, b);
      }
    }
  };
  const start = new Uint32Array(n + 1);
  walk((a, b) => { start[a + 1]++; start[b + 1]++; });
  for (let i = 0; i < n; i++) start[i + 1] += start[i];
  const fill = start.slice();
  const list = new Uint16Array(start[n]);
  // ascending for every word: its earlier neighbours come while those are walked, the later ones after
  walk((a, b) => { list[fill[a]++] = b; list[fill[b]++] = a; });
  const near = Array.from({ length: n }, (_, i) => list.subarray(start[i], start[i + 1]).sort());
  return makeLinks(words, near);
}

/** From words and their neighbour lists (indexes, ascending). Tests build small ones with linksFrom. */
function makeLinks(words, near) {
  const index = new Map(words.map((w, i) => [w, i]));
  const at = (w) => index.get(normalizeWord(w));
  const linkedAt = (a, b) => {
    const l = near[a]; let lo = 0; let hi = l.length - 1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (l[m] === b) return true; if (l[m] < b) lo = m + 1; else hi = m - 1; }
    return false;
  };
  const commonAt = (a, b) => {
    const x = near[a]; const y = near[b]; let i = 0; let j = 0; let c = 0;
    while (i < x.length && j < y.length) { if (x[i] === y[j]) { c++; i++; j++; } else if (x[i] < y[j]) i++; else j++; }
    return c;
  };
  return {
    size: words.length,
    has: (w) => at(w) !== undefined,
    /** May one step go between these two words? */
    linked: (a, b) => { const x = at(a); const y = at(b); return x !== undefined && y !== undefined && x !== y && linkedAt(x, y); },
    /** How many words are one step from both. */
    common: (a, b) => { const x = at(a); const y = at(b); return x === undefined || y === undefined ? 0 : commonAt(x, y); },
    /** A shortest way from a to b (both included; the most used words first), or null. */
    path(a, b) {
      const from = at(a); const to = at(b);
      if (from === undefined || to === undefined) return null;
      const prev = new Int32Array(words.length).fill(-1);
      prev[from] = from;
      let ring = [from];
      while (ring.length && prev[to] < 0) {
        const next = [];
        for (const x of ring) for (const y of near[x]) if (prev[y] < 0) { prev[y] = x; next.push(y); }
        ring = next;
      }
      if (prev[to] < 0) return null;
      const out = [to];
      while (out[0] !== from) out.unshift(prev[out[0]]);
      return out.map((i) => words[i]);
    },
    /** A word to step to from `cur` on the way to `target`, not one of `visited`; null when there is none. */
    hint(cur, target, visited = []) {
      const c = at(cur); const t = at(target);
      if (c === undefined || t === undefined) return null;
      if (linkedAt(c, t)) return words[t];
      const skip = new Set(visited.map(at));
      let best = -1; let bestScore = -1;
      for (const x of near[c]) {
        if (skip.has(x)) continue;
        const score = linkedAt(x, t) ? 1e6 - x : commonAt(x, t); // straight to the target: the commonest such word
        if (score > bestScore) { bestScore = score; best = x; }
      }
      return best < 0 ? null : words[best];
    },
  };
}

/** A small set of links for tests: linksFrom([['elma', 'dal'], …]). */
export function linksFrom(pairs) {
  const words = [...new Set(pairs.flat())];
  const near = words.map((w) => Uint16Array.from([...new Set(pairs.filter((p) => p.includes(w)).map((p) => words.indexOf(p[0] === w ? p[1] : p[0])))]).sort());
  return makeLinks(words, near);
}

export function loadLinks() {
  if (!linksPromise) {
    linksPromise = fetch(LINKS_URL)
      .then((r) => { if (!r.ok) throw new Error(`Kelime bağları yüklenemedi (${r.status})`); return r.arrayBuffer(); })
      .then(decodeLinks)
      .catch((err) => { linksPromise = null; throw err; });
  }
  return linksPromise;
}
