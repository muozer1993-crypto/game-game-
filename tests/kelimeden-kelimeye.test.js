import { test, assert } from './runner.js';
import game, { POOL, LEVELS, makePuzzles, checkPath, roundPoints, cost, tryWord } from '../games/kelimeden-kelimeye.js';
import { decodeLinks, linksFrom } from '../js/lib/links.js';

const small = linksFrom([['elma', 'meyve'], ['meyve', 'ağaç'], ['ağaç', 'dal'], ['dal', 'kol'], ['kol', 'saat'], ['elma', 'ağaç'], ['kol', 'bilek'], ['bilek', 'saat']]);
const puzzle = { a: 'elma', b: 'saat', best: ['elma', 'ağaç', 'dal', 'kol', 'saat'] };
const base = (rounds = 1) => ({ id: 't', rounds, seconds: 0, puzzles: Array.from({ length: rounds }, () => puzzle), round: 0, phase: 'play', answers: Array.from({ length: rounds }, () => [null, null]), scores: [0, 0] });

test('kelimeden kelimeye: bağlar, ortak kelime, en kısa yol, ipucu', () => {
  assert.ok(small.linked('elma', 'meyve') && small.linked('meyve', 'elma'));
  assert.ok(!small.linked('elma', 'dal') && !small.linked('elma', 'elma') && !small.linked('elma', 'yok'));
  assert.ok(small.linked(' ELMA ', 'Meyve'), 'typed forms are normalized');
  assert.equal(small.common('elma', 'dal'), 1);
  assert.deepEqual(small.path('elma', 'saat'), puzzle.best);
  assert.equal(linksFrom([['a', 'b'], ['c', 'd']]).path('a', 'd'), null);
  assert.equal(small.hint('kol', 'saat'), 'saat');
  assert.equal(small.hint('ağaç', 'kol', ['elma', 'meyve', 'ağaç']), 'dal');
  assert.equal(small.hint('elma', 'saat', ['elma', 'meyve', 'ağaç']), null);
});

test('kelimeden kelimeye: yazılan kelime — kabul, ret, listede yok, tekrar', () => {
  assert.deepEqual(tryWord(small, ['elma'], ' Ağaç '), { word: 'ağaç' });
  assert.ok(tryWord(small, ['elma'], 'dal').reject, 'too far: counts as a refusal');
  for (const bad of ['', 'elma', 'zzz', 'iki kelime']) { const r = tryWord(small, ['elma'], bad); assert.ok(r.error && !r.reject, bad); }
  assert.ok(tryWord(small, ['elma', 'ağaç'], 'elma').error.includes('Geri al'));
});

test('kelimeden kelimeye: tur puanı — adım, ipucu, ret, varamayan', () => {
  const ans = (steps, hints = 0, rejects = 0, done = true) => ({ path: new Array(steps + 1).fill('x'), hints, rejects, done });
  assert.equal(cost(ans(3, 2)), 5);
  assert.deepEqual(roundPoints(ans(3), ans(4)), [1, 0]);
  assert.deepEqual(roundPoints(ans(3, 2), ans(4)), [0, 1]);
  assert.deepEqual(roundPoints(ans(3, 0, 2), ans(3, 0, 1)), [0, 1]);
  assert.deepEqual(roundPoints(ans(3), ans(3)), [1, 1]);
  assert.deepEqual(roundPoints(ans(1, 0, 0, false), ans(9)), [0, 1]);
  assert.deepEqual(roundPoints(ans(1, 0, 0, false), ans(0, 0, 0, false)), [0, 0]);
});

test('kelimeden kelimeye: akış, geçersiz adım yolu keser, bitiş', () => {
  const ctx = { links: small };
  let s = base(2);
  assert.deepEqual(game.getTurn(s), { player: 0, private: true, simultaneous: true });
  assert.throws(() => game.applyMove(s, 0, { type: 'next' }, ctx), 'henüz bitmedi');
  s = game.applyMove(s, 0, { type: 'submit', path: puzzle.best, hints: 0, rejects: 1 }, ctx);
  assert.ok(s.answers[0][0].done && s.phase === 'play');
  assert.equal(game.getTurn(s).player, 1);
  assert.throws(() => game.applyMove(s, 0, { type: 'submit', path: [] }, ctx), 'zaten');
  s = game.applyMove(s, 1, { type: 'submit', path: ['elma', 'saat'], hints: -3, rejects: 'x' }, ctx);
  assert.deepEqual(s.answers[0][1], { path: ['elma'], hints: 0, rejects: 0, done: false }, 'a jump does not count');
  assert.equal(s.phase, 'compare');
  assert.deepEqual(s.scores, [1, 0]);
  s = game.applyMove(s, 0, { type: 'next' }, ctx);
  s = game.applyMove(s, 1, { type: 'submit', path: puzzle.best }, ctx);
  s = game.applyMove(s, 0, { type: 'submit' }, ctx);
  s = game.applyMove(s, 0, { type: 'next' }, ctx);
  assert.equal(s.phase, 'over');
  assert.deepEqual(game.getResult(s), { draw: true });
  assert.deepEqual(checkPath(puzzle, ['elma', 'ağaç', 'dal', 'kol', 'saat', 'bilek'], small), puzzle.best, 'ends at the target');
});

test('kelimeden kelimeye: gerçek veri — kelimeler, zorluklar, bulmacalar çözülür', async () => {
  let buffer;
  if (typeof process !== 'undefined' && process.versions && process.versions.node) {
    const fs = await import('node:fs');
    const b = fs.readFileSync(new URL('../data/kelime-baglari.bin', import.meta.url));
    buffer = b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
  } else buffer = await (await fetch(new URL('../data/kelime-baglari.bin', import.meta.url))).arrayBuffer();
  const links = decodeLinks(buffer);
  assert.equal(links.size, 12000);
  assert.deepEqual(POOL.filter((w) => !links.has(w)), []);
  for (const [a, b] of [['kol', 'saat'], ['ağız', 'söz'], ['kahve', 'fincan'], ['baba', 'harçlık'], ['cam', 'bardak']]) assert.ok(links.linked(a, b) && links.linked(b, a), `${a}–${b}`);
  for (const level of Object.keys(LEVELS)) {
    for (let seed = 1; seed <= 20; seed++) {
      const list = makePuzzles(links, 5, level, seed);
      assert.equal(new Set(list.flatMap((p) => [p.a, p.b])).size, 10, 'no word twice');
      for (const p of list) {
        const c = links.common(p.a, p.b);
        assert.ok(!links.linked(p.a, p.b) && c >= LEVELS[level][0] && c <= LEVELS[level][1], `${level}: ${p.a}–${p.b} ${c}`);
        assert.deepEqual(checkPath(p, p.best, links), p.best);
        assert.equal(p.best[p.best.length - 1], p.b);
      }
    }
  }
  assert.deepEqual(makePuzzles(links, 3, 'orta', 7), makePuzzles(links, 3, 'orta', 7), 'deterministic');
  // following the hints always arrives
  for (const p of makePuzzles(links, 5, 'zor', 3)) {
    const path = [p.a];
    while (path[path.length - 1] !== p.b && path.length < 30) path.push(links.hint(path[path.length - 1], p.b, path));
    assert.equal(path[path.length - 1], p.b, `${p.a} → ${p.b}`);
  }
  const s = game.setup({ rounds: 5, level: 'kolay', seconds: 0, seed: 9 }, { links });
  assert.equal(s.puzzles.length, 5);
  assert.equal(s.seconds, 0);
  assert.throws(() => game.setup({ seed: 1 }, {}), 'yüklenemedi');
});
