import { test, assert } from './runner.js';
import game, { PAIRS, points, clueError, giverOf, total } from '../games/ibre.js';

test('ibre: uçlar farklı, puan uzaklığa göre', () => {
  assert.equal(new Set(PAIRS.map((p) => p.join('|'))).size, PAIRS.length);
  for (const p of PAIRS) assert.ok(p.length === 2 && p[0] && p[1] && p[0] !== p[1]);
  assert.deepEqual([0, 4, 4.5, 10, 10.5, 17, 17.5, 80].map((d) => points(10, 10 + d)), [4, 4, 3, 3, 2, 2, 0, 0]);
});

test('ibre: ipucunda sayı ve uçlardaki kelimeler yasak', () => {
  const pair = ['Kötü kokar', 'Güzel kokar'];
  assert.equal(clueError(pair, 'vanilya'), '');
  assert.ok(clueError(pair, '  ').includes('yaz'));
  assert.ok(clueError(pair, 'yüzde 40').includes('Sayı'));
  assert.ok(clueError(pair, 'ÇOK GÜZEL bir çiçek').includes('güzel'));
  assert.ok(clueError(pair, 'x'.repeat(41)).includes('uzun'));
});

test('ibre: akış — roller değişir, puan ortak, sonuçta kazanan yok', () => {
  let s = game.setup({ rounds: 4, seed: 6 });
  assert.equal(giverOf(s), 0);
  assert.deepEqual(game.getTurn(s), { player: 0, private: true });
  assert.throws(() => game.applyMove(s, 1, { type: 'clue', text: 'kum' }), 'sende değil');
  assert.throws(() => game.applyMove(s, 1, { type: 'swap' }), 'yalnız');
  const before = s.card;
  s = game.applyMove(s, 0, { type: 'swap' });
  assert.equal(s.card, before + 1);
  const used = new Set();
  for (let r = 0; r < 4; r++) {
    const g = giverOf(s);
    assert.equal(g, r % 2);
    assert.ok(!used.has(s.card)); used.add(s.card);
    s = game.applyMove(s, g, { type: 'clue', text: ' kum ' });
    assert.equal(s.clue, 'kum');
    assert.equal(game.getTurn(s).player, 1 - g);
    assert.throws(() => game.applyMove(s, g, { type: 'guess', value: 50 }), 'öbür');
    assert.throws(() => game.applyMove(s, 1 - g, { type: 'guess', value: 101 }), 'Geçersiz');
    s = game.applyMove(s, 1 - g, { type: 'guess', value: s.deck[s.card].target });
    assert.equal(s.phase, 'compare');
    assert.equal(game.getTurn(s), null);
    assert.equal(game.getResult(s), null);
    s = game.applyMove(s, 0, { type: 'next' });
  }
  assert.equal(total(s), 16);
  assert.deepEqual(game.getResult(s), { draw: true, together: '16 / 16 puan' });
  assert.throws(() => game.applyMove(s, 0, { type: 'next' }), 'bitti');
});

test('ibre: hedefler çubuğun içinde, görülen uçlar sona kalır, ilk ipucu tohuma göre değişir', () => {
  for (let seed = 1; seed < 60; seed++) {
    const s = game.setup({ seed });
    assert.equal(s.deck.length, PAIRS.length);
    assert.ok(s.deck.every((c) => c.target >= 4 && c.target <= 96));
    assert.equal(giverOf(s), seed % 2);
  }
  const seen = PAIRS.slice(0, 20).map((p) => p.join('|'));
  const s = game.setup({ seed: 3 }, { ibreHistory: { get: () => seen, add() {} } });
  assert.ok(s.deck.slice(0, PAIRS.length - 20).every((c) => !seen.includes(c.pair.join('|'))));
});
