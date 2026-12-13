import { test, assert } from './runner.js';
import { loadTaste, hasTaste, addSeed, learn, affinity, knownArtists, weighMix, anchorsOf, markPlayed, playedRecently, forgetTaste, skipTaste } from '../js/lib/taste.js';
import { mixPool, sourcesFrom, packOwn, unpackOwn, normKey, playerKey } from '../js/lib/songs.js';

// a phone's storage for the test (the browser has its own)
function withStorage(fn) {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const m = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) } });
  try { return fn(); } finally { if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete globalThis.localStorage; }
}

test('öğrenen karışım: ilk sanatçı, bilinen ve bilinmeyen gruplar, her şarkı bir kez sayılır', () => withStorage(() => {
  assert.equal(hasTaste('Ali'), false);
  addSeed('Ali', { name: 'Duman', id: 14826 }, 1);
  assert.equal(hasTaste('Ali'), true);
  assert.equal(hasTaste('ali '), true, 'the same player whatever the case and spaces');
  assert.equal(hasTaste('Ayşe'), false, 'each player has their own');
  addSeed('Ali', { name: 'Duman', id: 14826 }, 2);
  assert.equal(loadTaste('Ali').artists.duman.seen, 2, 'naming the same artist again does not count twice');
  // Şarkıyı Bil: Ali knows Teoman (band and title), does not know Opeth twice
  assert.equal(learn('Ali', { a: 'Teoman', t: 'İstanbul\'da Sonbahar', ai: 1307 }, { artistOk: true, songOk: true }, 'g1:0', 3), true);
  assert.equal(learn('Ali', { a: 'Teoman', t: 'İstanbul\'da Sonbahar', ai: 1307 }, { artistOk: true, songOk: true }, 'g1:0', 4), false, 'a song counts once');
  learn('Ali', { a: 'Opeth', t: 'Ghost of Perdition' }, { artistOk: false, songOk: false }, 'g1:1', 5);
  learn('Ali', { a: 'Opeth', t: 'Harvest' }, { artistOk: false, songOk: false }, 'g1:2', 6);
  const t = loadTaste('Ali').artists;
  assert.equal(t.teoman.id, 1307, 'the Deezer artist id is kept for the radio');
  assert.ok(affinity(t.duman) > 0.8 && affinity(t.teoman) > 0.7 && affinity(t.opeth) < 0.2);
  assert.equal(affinity(undefined), 0.5);
  assert.deepEqual(knownArtists('Ali').map((a) => a.name), ['Duman', 'Teoman'], 'only artists the player knows, best first');
  const anchors = anchorsOf('Ali', () => 0);
  assert.deepEqual(anchors.map((a) => a.name), ['Duman', 'Teoman']);
  forgetTaste('Ali');
  assert.equal(hasTaste('Ali'), false);
}));

test('öğrenen karışım: radyo şarkıları tartılır, bilinmeyen sanatçı seyrek, son çalınanlar ve tekrarlar dışarıda', () => withStorage(() => {
  addSeed('Ali', { name: 'Duman', id: 14826 });
  learn('Ali', { a: 'Athena', t: 'X' }, { artistOk: false }, 'k1');
  learn('Ali', { a: 'Athena', t: 'Y' }, { artistOk: false }, 'k2');
  markPlayed([{ a: 'Duman', t: 'Ah' }]);
  assert.ok(playedRecently().has('duman|ah'));
  const anchor = { name: 'Duman', aff: affinity(loadTaste('Ali').artists.duman) };
  const mix = weighMix('Ali', [{ anchor, tracks: [
    { a: 'Duman', ai: 14826, t: 'Ah', s: 200, dz: 1 },
    { a: 'Duman', ai: 14826, t: 'Yürek', s: 240, dz: 2 },
    { a: 'Duman', ai: 14826, t: 'Yürek', s: 241, dz: 3 },
    { a: 'Athena', ai: 9, t: 'Holigan', s: 180, dz: 4 },
    { a: 'Pinhani', ai: 8, t: 'Dünyadan Uzak', s: 230, dz: 5 },
  ] }], playedRecently());
  assert.deepEqual(mix.map((x) => x.t), ['Yürek', 'Holigan', 'Dünyadan Uzak'], 'the song played lately and the repeat are out');
  const k = Object.fromEntries(mix.map((x) => [x.a, x.k]));
  assert.ok(k.Athena < 3 && k.Pinhani >= 6 && k.Duman >= 7, `weights ${JSON.stringify(k)}`);
}));

test('öğrenen karışım: iki oyuncunun karışımı havuzun yarısını alır, ortak şarkı toplanır; hiç yoksa bilinen Türkçeler', () => {
  const data = { people: ['Mustafa'], weights: {}, catalog: [], catalogTR: ['Tarkan'], tracks: [
    ...Array.from({ length: 6 }, (_, i) => ({ a: 'Tarkan', t: `T${i}`, s: 200, dz: 900 + i, g: 'tr' })),
    { a: 'Opeth', t: 'O', s: 600, dz: 950, g: 'sp', w: 1 },
  ] };
  const mine = unpackOwn(packOwn([{ a: 'Duman', ai: 14826, t: 'Yürek', s: 240, dz: 2, k: 9 }, { a: 'Duman', ai: 14826, t: 'Ah', s: 200, dz: 1, k: 3 }]));
  assert.deepEqual(mine[0], { a: 'Duman', t: 'Yürek', s: 240, dz: 2, g: 'dz', w: 0, ai: 14826, k: 9 }, 'weight and artist id travel with the move');
  const theirs = unpackOwn(packOwn([{ a: 'Sezen Aksu', ai: 5, t: 'Gülümse', s: 250, dz: 7, k: 9 }, { a: 'Duman', ai: 14826, t: 'Yürek', s: 240, dz: 2, k: 9 }]));
  const pool = mixPool({ ...data, tracks: data.tracks.concat(mine, theirs) }, { sources: sourcesFrom({ srcAkilli: true }), mix: [mine, theirs] });
  const w = (t) => pool.weights[`Duman|${t}`];
  assert.deepEqual(pool.tracks.map((t) => t.t).sort(), ['Ah', 'Gülümse', 'Yürek']);
  assert.ok(w('Yürek') > w('Ah') * 3, 'a song both mixes have, and well known, comes up most');
  assert.ok(Math.abs(pool.tracks.reduce((s, t) => s + pool.weights[`${t.a}|${t.t}`], 0) - 1000) < 1e-6);
  const none = mixPool(data, { sources: sourcesFrom({ srcAkilli: true }), mix: [[], null] });
  assert.ok(none.tracks.length === 6 && none.tracks.every((t) => t.a === 'Tarkan'), 'no mix came: the well-known Turkish songs');
});

test('öğrenen karışım: soruyu geçen oyuncuya bir daha sorulmaz', () => withStorage(() => {
  assert.equal(hasTaste('Can'), false);
  skipTaste('Can');
  assert.equal(hasTaste('Can'), true);
  assert.deepEqual(knownArtists('Can'), [], 'nothing known yet: the mix falls back to well-known songs');
}));

test('öğrenen karışım: ad büyük harfle ya da İ/I farkıyla yazılsa da aynı oyuncu, eski kayıt okunur', () => withStorage(() => {
  assert.equal(playerKey('ALİ'), 'ali');
  assert.equal(playerKey('ALI'), 'ali');
  assert.equal(playerKey('  Ali  '), 'ali');
  assert.equal(playerKey('IŞIK'), playerKey('Işık'));
  assert.equal(playerKey('İlayda'), playerKey('ILAYDA'));
  assert.equal(playerKey('I\u0307layda'), 'ilayda', 'a decomposed İ too');
  for (const n of ['Mustafa', 'Ayşe', 'Gül', 'Ömer', 'Ali Can']) assert.equal(playerKey(n), normKey(n), `${n} keeps the key it had`);
  addSeed('Ali', { name: 'Duman', id: 14826 }, 1);
  assert.equal(hasTaste('ALİ'), true);
  assert.equal(hasTaste('ALI'), true);
  // a profile saved before v141 under the old key (English lower case: 'i̇layda') is still found, and kept
  localStorage.setItem(`oyun-gecesi:song-taste:${normKey('İlayda')}`, JSON.stringify({ artists: { teoman: { name: 'Teoman', seen: 2, knew: 2, at: 1 } }, learned: [] }));
  assert.equal(hasTaste('İlayda'), true);
  learn('İlayda', { a: 'Duman', t: 'Bu Akşam' }, { artistOk: true, songOk: true }, 'x1', 2);
  assert.deepEqual(Object.keys(loadTaste('ILAYDA').artists).sort(), ['duman', 'teoman'], 'saved under the new key with the old data');
  forgetTaste('ılayda');
  assert.equal(hasTaste('İlayda'), false, 'forgetting under the new key hides the old record');
}));
