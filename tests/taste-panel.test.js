import { test, assert } from './runner.js';
import { panelNames, tasteView, smartMixOn, PANEL_ARTISTS } from '../js/ui/taste-panel.js';
import { DEFAULT_PLAYERS } from '../js/lib/players.js';
import { addSeed, learn, skipTaste, forgetTaste, knownArtists, loadTaste, hasTaste } from '../js/lib/taste.js';

// a phone's storage for the test (the browser has its own)
function withStorage(fn) {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const m = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) } });
  try { return fn(); } finally { if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete globalThis.localStorage; }
}
const viewOf = (name) => tasteView(knownArtists(name, PANEL_ARTISTS), loadTaste(name));
const ASKS = /^Henüz tanımıyor: ilk oyunda sevdiğin bir sanatçıyı soracak$/;

test('tanıma paneli: alanlardaki adlar oyunun kullanacağı gibi, aynı oyuncu bir kez', () => {
  assert.deepEqual(panelNames(['Ali', 'Ayşe']), ['Ali', 'Ayşe']);
  assert.deepEqual(panelNames(['  Ali ', '']), ['Ali', 'Oyuncu 2'], 'trimmed; an empty field is the name the game gives');
  assert.deepEqual(panelNames(['', '   ']), ['Oyuncu 1', 'Oyuncu 2']);
  assert.deepEqual(panelNames(['Ali', 'ali ']), ['Ali'], 'one player (one taste) whatever the case and spaces');
  assert.deepEqual(panelNames(['', 'Oyuncu 1']), ['Oyuncu 1'], 'a typed default is the same player');
  assert.deepEqual(panelNames(['Ali', null], ['A', 'B']), ['Ali', 'B']);
  assert.deepEqual(panelNames([]), []);
  assert.deepEqual(panelNames(undefined), []);
});

test('tanıma paneli: boş alan oyunun verdiği adla; panel oyun akıllı karışımı çalacaksa görünür', () => {
  assert.deepEqual(panelNames(['', '']), DEFAULT_PLAYERS, 'the same default names as the app');
  assert.equal(smartMixOn({ srcAkilli: true }), true);
  assert.equal(smartMixOn({ srcAkilli: true, srcTurkce: true }), true);
  assert.equal(smartMixOn({ srcAkilli: false, srcMustafa: true }), false, 'another source only: no smart mix');
  assert.equal(smartMixOn({ srcAkilli: false, srcMustafa: false, srcTurkce: false, srcSecim: false }), true, 'nothing ticked: the game falls back to the smart mix');
  assert.equal(smartMixOn({}), true);
  assert.equal(smartMixOn(undefined), true);
});

test('tanıma paneli: bildiği sanatçılar, hiç tanımadığı oyuncu, sormadan geçilen oyuncu', () => {
  const none = tasteView([], { artists: {}, learned: [] });
  assert.deepEqual(none.artists, []);
  assert.ok(ASKS.test(none.note), 'a new player: the game will ask');
  assert.equal(none.canReset, false, 'nothing to forget');
  assert.equal(tasteView(undefined, undefined).canReset, false);

  const known = tasteView([{ name: 'Duman' }, { name: 'Teoman' }], { artists: { duman: { name: 'Duman', seen: 3, knew: 3 }, teoman: { name: 'Teoman', seen: 2, knew: 2 } }, learned: [] });
  assert.deepEqual(known.artists, ['Duman', 'Teoman']);
  assert.equal(known.note, null);
  assert.equal(known.canReset, true);

  const many = tasteView('abcdefghij'.split('').map((name) => ({ name })), { artists: { a: {} }, learned: [] });
  assert.equal(many.artists.length, PANEL_ARTISTS, 'at most six chips');
  assert.equal(PANEL_ARTISTS, 6);

  const skipped = tasteView([], { artists: {}, learned: [], skipped: 5 });
  assert.ok(!ASKS.test(skipped.note) && /oynadıkça öğrenir/.test(skipped.note), 'went on without an artist: not asked again');
  assert.equal(skipped.canReset, true);

  const onlyUnknown = tasteView([], { artists: { opeth: { name: 'Opeth', seen: 2, knew: 0 } }, learned: ['k'] });
  assert.ok(/oynadıkça öğrenir/.test(onlyUnknown.note), 'only artists the player did not know: no chips, but met');
  assert.equal(onlyUnknown.canReset, true);
  assert.equal(tasteView([], { artists: {}, learned: ['k'] }).canReset, true, 'counted songs are forgotten too');
});

test('tanıma paneli: öğrendiklerini gösterir, sıfırlayınca yeniden sorar (start-pick ile aynı karar)', () => withStorage(() => {
  assert.ok(ASKS.test(viewOf('Ali').note));
  addSeed('Ali', { name: 'Duman', id: 14826 }, 1);
  learn('Ali', { a: 'Teoman', t: 'Paramparça' }, { artistOk: true, songOk: true }, 'g:0', 2);
  learn('Ali', { a: 'Opeth', t: 'Harvest' }, { artistOk: false, songOk: false }, 'g:1', 3);
  assert.deepEqual(viewOf('Ali').artists, ['Duman', 'Teoman'], 'best first, an unknown artist is no chip');
  assert.deepEqual(viewOf('ali ').artists, ['Duman', 'Teoman'], 'the same player as the field shows it');
  assert.ok(ASKS.test(viewOf('Ayşe').note), 'each player has their own');
  skipTaste('Ayşe', 4);
  assert.ok(!ASKS.test(viewOf('Ayşe').note) && hasTaste('Ayşe'));
  for (const name of ['Ali', 'Ayşe']) {
    assert.equal(viewOf(name).canReset, true);
    forgetTaste(name);
    const v = viewOf(name);
    assert.deepEqual(v.artists, []);
    assert.ok(ASKS.test(v.note), `${name}: asked again after Sıfırla`);
    assert.equal(v.canReset, false);
    assert.equal(hasTaste(name), false, 'the start screen asks again too');
  }
}));
