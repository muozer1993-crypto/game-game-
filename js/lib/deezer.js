// Deezer's public API for the song games: find any artist by name, and an artist's best-known songs.
// It needs no account and no key, and answers JSONP (a script tag), so a static page can use it.
// The players' own artists are looked up here when they pick them; the songs then travel with the
// pick move, so both phones play from the same list.
import { load, save } from './storage.js';
import { normalizeAnswer, normKey } from './songs.js';

const API = 'https://api.deezer.com';
const TOP_TTL_MS = 7 * 24 * 3600 * 1000; // an artist's top songs are kept on the phone for a week

export function jsonp(url, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    if (typeof document === 'undefined') { reject(new Error('Deezer burada kullanılamıyor')); return; }
    const cb = `__dz${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
    const script = document.createElement('script');
    let timer = null;
    const cleanup = () => { delete window[cb]; script.remove(); clearTimeout(timer); };
    window[cb] = (data) => { cleanup(); resolve(data); };
    script.onerror = () => { cleanup(); reject(new Error("Deezer'a ulaşılamadı")); };
    timer = setTimeout(() => { cleanup(); reject(new Error('Deezer yanıt vermedi')); }, timeoutMs);
    script.src = `${url}${url.includes('?') ? '&' : '?'}output=jsonp&callback=${cb}`;
    document.head.append(script);
  });
}

/** Artists whose name matches, most followed first: [{ id, name, fans }]. */
export async function searchArtists(query, limit = 8) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  const res = await jsonp(`${API}/search/artist?q=${encodeURIComponent(q)}&limit=${limit}`);
  if (res && res.error) throw new Error('Deezer araması olmadı');
  return ((res && res.data) || [])
    .filter((a) => a && Number.isInteger(a.id) && typeof a.name === 'string')
    .map((a) => ({ id: a.id, name: a.name.trim().slice(0, 80), fans: Number(a.nb_fan) || 0 }));
}

/**
 * Songs out of Deezer's answer: playable, 30 s to 30 min long, one per title (a live or remastered
 * copy of a song already in is left out), in Deezer's order (most played first).
 */
export function cleanTop(list, name, limit) {
  const out = [];
  const seen = new Set();
  for (const t of list || []) {
    if (!t || t.readable === false || !Number.isInteger(t.id)) continue;
    const title = String(t.title_short || t.title || '').trim().slice(0, 120);
    const s = Math.round(Number(t.duration));
    if (!title || !(s >= 30 && s <= 1800)) continue;
    const key = normalizeAnswer(title);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ a: name, t: title, s, dz: t.id, ...(Number.isInteger(t.artist && t.artist.id) ? { ai: t.artist.id } : {}) });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * An artist's best-known songs (Deezer's top list, most played first): [{ a, t, s, dz }]. Kept on the
 * phone for a week, so the next game starts at once and works with a weak connection.
 */
export async function topTracks(artist, limit = 10) {
  const key = `dz-top:${artist.id}`;
  const kept = load(key, null);
  const fresh = kept && Array.isArray(kept.tracks) && Date.now() - Number(kept.at) < TOP_TTL_MS;
  // enough kept: as many as asked for, or all the artist has (fewer came than were asked for)
  if (fresh && (Number(kept.of) >= limit || kept.tracks.length < Number(kept.of))) return kept.tracks.slice(0, limit).map((t) => ({ ...t, a: artist.name }));
  // ask for more than needed: duplicates and very short tracks are dropped
  const res = await jsonp(`${API}/artist/${encodeURIComponent(artist.id)}/top?limit=${Math.min(100, limit * 2)}`);
  if (res && res.error) throw new Error('Deezer şarkı listesi gelmedi');
  const tracks = cleanTop(res && res.data, artist.name, limit);
  save(key, { at: Date.now(), of: limit, tracks });
  return tracks;
}

/**
 * A mix around an artist: Deezer's artist radio (its songs and similar artists' well-known ones, a
 * new mix on every call): [{ a, ai, t, s, dz, rank }].
 */
export async function artistRadio(artistId) {
  const res = await jsonp(`${API}/artist/${encodeURIComponent(artistId)}/radio`);
  if (res && res.error) throw new Error('Deezer radyosu gelmedi');
  const out = [];
  for (const t of (res && res.data) || []) {
    if (!t || t.readable === false || !Number.isInteger(t.id) || !t.artist || !Number.isInteger(t.artist.id)) continue;
    const title = String(t.title_short || t.title || '').trim().slice(0, 120);
    const s = Math.round(Number(t.duration));
    const a = String(t.artist.name || '').trim().slice(0, 80);
    if (!title || !a || !(s >= 30 && s <= 1800)) continue;
    out.push({ a, ai: t.artist.id, t: title, s, dz: t.id, rank: Number(t.rank) || 0 });
  }
  return out;
}

/** The Deezer id of the artist with this name (the best-followed match), or null. Kept on the phone. */
export async function artistIdOf(name) {
  const key = `dz-aid:${normKey(name)}`;
  const kept = load(key, undefined);
  if (kept !== undefined) return kept;
  const found = await searchArtists(name, 5);
  const want = normalizeAnswer(name);
  const hit = found.find((a) => normalizeAnswer(a.name) === want) || null;
  save(key, hit ? hit.id : null);
  return hit ? hit.id : null;
}
