// What the song games have learned about each player's music, kept on the phone by player name:
// the artist they named the first time, and in Şarkıyı Bil which bands they knew and which they did
// not. The smart mix ("Bizi tanıyan karışım") plays Deezer radios around the artists a player knows,
// so every game brings new songs from familiar ground, and the more you play, the better it fits.
import { load, save } from './storage.js';
import { normKey, playerKey } from './songs.js';
import { artistRadio, artistIdOf } from './deezer.js';

const KEY = (name) => `song-taste:${playerKey(name)}`;
const OLD_KEY = (name) => `song-taste:${normKey(name)}`; // before v141: English lower case only
const PLAYED_KEY = 'song-played';
const MAX_ARTISTS = 300;

export function loadTaste(name) {
  const t = load(KEY(name), null) ?? load(OLD_KEY(name), null);
  return t && typeof t === 'object' && t.artists && typeof t.artists === 'object'
    ? { artists: t.artists, learned: Array.isArray(t.learned) ? t.learned : [], ...(t.skipped ? { skipped: t.skipped } : {}) }
    : { artists: {}, learned: [] };
}
const saveTaste = (name, t) => save(KEY(name), t);

/** Has the game met this player (learned something, or been told to go on without asking)? */
export function hasTaste(name) {
  const t = loadTaste(name);
  return Object.keys(t.artists).length > 0 || !!t.skipped;
}

/** The player went on without naming an artist: the game does not ask again, it learns as they play. */
export function skipTaste(name, now = Date.now()) {
  const t = loadTaste(name);
  t.skipped = now;
  saveTaste(name, t);
}

/** How well a player knows an artist, 0–1 (never asked: 0.5). */
export const affinity = (e) => (e ? (Number(e.knew) + 0.5) / (Number(e.seen) + 1) : 0.5);

function keep(t) { // the most recent artists stay
  const list = Object.entries(t.artists);
  if (list.length <= MAX_ARTISTS) return;
  list.sort((x, y) => (y[1].at || 0) - (x[1].at || 0));
  t.artists = Object.fromEntries(list.slice(0, MAX_ARTISTS));
}

/** An artist the player likes: named the first time, or picked in the artist list (counts as known twice). */
export function addSeed(name, artist, now = Date.now()) {
  const t = loadTaste(name);
  const k = normKey(artist.name);
  if (!k) return;
  const e = t.artists[k] || { name: artist.name, seen: 0, knew: 0 };
  if (Number.isInteger(artist.id)) e.id = artist.id;
  if (!e.seed) { e.seen += 2; e.knew += 2; e.seed = true; }
  e.at = now;
  t.artists[k] = e;
  keep(t);
  saveTaste(name, t);
}

/**
 * One answered song: did the player know the band (and the title)? `key` makes a song count once
 * (a screen drawn again, a game resumed).
 */
export function learn(name, song, { artistOk, songOk }, key, now = Date.now()) {
  const t = loadTaste(name);
  if (key) {
    if (t.learned.includes(key)) return false;
    t.learned = [...t.learned, key].slice(-400);
  }
  const k = normKey(song.a);
  const e = t.artists[k] || { name: song.a, seen: 0, knew: 0 };
  if (Number.isInteger(song.ai) && !e.id) e.id = song.ai;
  e.seen += 1;
  e.knew += (artistOk ? 0.7 : 0) + (songOk ? 0.3 : 0);
  e.at = now;
  t.artists[k] = e;
  keep(t);
  saveTaste(name, t);
  return true;
}

/** The artists a player knows best, best first: [{ key, name, id, aff, seen }]. */
export function knownArtists(name, n = 8) {
  const list = Object.entries(loadTaste(name).artists).map(([key, e]) => ({ key, name: e.name, id: e.id, seen: e.seen, aff: affinity(e) }));
  return list.filter((e) => e.aff >= 0.55)
    .sort((x, y) => y.aff * Math.log2(y.seen + 2) - x.aff * Math.log2(x.seen + 2))
    .slice(0, n);
}

/** Forget what the game learned about a player. */
export const forgetTaste = (name) => save(KEY(name), { artists: {}, learned: [] });

/** Songs played on this phone lately: they do not come back for a while. */
export const playedRecently = () => new Set((load(PLAYED_KEY, []) || []).filter((x) => typeof x === 'string'));
export function markPlayed(songs) {
  const list = (load(PLAYED_KEY, []) || []).filter((x) => typeof x === 'string');
  const add = (songs || []).map((s) => `${normKey(s.a)}|${normKey(s.t)}`);
  save(PLAYED_KEY, [...list.filter((x) => !add.includes(x)), ...add].slice(-600));
}

/**
 * Pick the radio anchors: the best-known artists, plus one more from the rest of the known ones now
 * and then (so the mix does not always circle the same three). `rnd` is 0–1.
 */
export function anchorsOf(name, rnd = Math.random) {
  const known = knownArtists(name, 30);
  const top = known.slice(0, 4);
  const rest = known.slice(4);
  if (rest.length) top.push(rest[Math.floor(rnd() * rest.length)]);
  return top;
}

/**
 * Weigh radio songs for a player: the anchor's affinity, and an artist the player is known not to
 * know comes up rarely. Songs played lately and repeats are left out. Returns [{ a, ai, t, s, dz, k }]
 * with k 1–9.
 */
export function weighMix(name, radios, played = new Set(), max = 80) {
  const t = loadTaste(name);
  const seen = new Set();
  const out = [];
  for (const { anchor, tracks } of radios) {
    for (const x of tracks || []) {
      const key = `${normKey(x.a)}|${normKey(x.t)}`;
      if (seen.has(key) || played.has(key)) continue;
      seen.add(key);
      const e = t.artists[normKey(x.a)];
      let w = anchor.aff;
      if (e && e.seen >= 2) w = (w + affinity(e)) / 2; // what this player showed about that artist
      if (e && e.seen >= 2 && affinity(e) < 0.35) w *= 0.3; // asked and did not know: rarely
      out.push({ a: x.a, ai: x.ai, t: x.t, s: x.s, dz: x.dz, k: Math.max(1, Math.min(9, Math.round(w * 9))) });
    }
  }
  return out.slice(0, max);
}

/**
 * This player's songs for a game: Deezer radios around the artists they know (a new mix every
 * time). Artists without a Deezer id are looked up by name. An empty list when nothing is known or
 * Deezer cannot be reached (the game then plays well-known songs from its own lists).
 */
export async function buildMix(name, { max = 80 } = {}) {
  const anchors = anchorsOf(name);
  if (!anchors.length) return [];
  await Promise.all(anchors.map(async (a) => {
    if (!Number.isInteger(a.id)) { try { a.id = await artistIdOf(a.name); } catch { a.id = null; } }
  }));
  const usable = anchors.filter((a) => Number.isInteger(a.id));
  const got = await Promise.allSettled(usable.map((a) => artistRadio(a.id)));
  const radios = usable.map((anchor, i) => ({ anchor, tracks: got[i].status === 'fulfilled' ? got[i].value : [] }));
  // the radios take turns, so one big radio does not crowd out the others
  const turns = [];
  const longest = Math.max(0, ...radios.map((r) => r.tracks.length));
  for (let i = 0; i < longest; i++) for (const r of radios) if (r.tracks[i]) turns.push({ anchor: r.anchor, tracks: [r.tracks[i]] });
  return weighMix(name, turns, playedRecently(), max);
}
