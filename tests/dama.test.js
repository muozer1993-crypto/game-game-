import { test, assert } from './runner.js';
import game, { legalMoves, QUIET_DRAW } from '../games/dama.js';

const N = 8;
const empty = () => ({ ...game.setup({ seed: 0 }), cells: new Array(64).fill(null), turn: 0 });
const put = (s, r, c, p, k = false) => { s.cells[r * N + c] = { p, k }; return s; };

test('dama: başlangıç, ileri/yan hamle, geri yok', () => {
  const s = game.setup({ seed: 0 });
  assert.equal(s.cells.filter((c) => c && c.p === 0).length, 16);
  const moves = legalMoves(s);
  // player 0's front row is row 5: each piece can move up (row 4); sideways is blocked by neighbours except none at the edges? sideways squares occupied
  assert.ok(moves.every((m) => m.captured.length === 0));
  assert.ok(moves.some((m) => m.from === 5 * N + 3 && m.path[1] === 4 * N + 3), 'forward move exists');
  assert.ok(!moves.some((m) => m.from === 6 * N + 3), 'back row pieces blocked');
  let e = empty(); put(e, 4, 4, 0);
  const em = legalMoves(e).map((m) => m.path[1]).sort((a, b) => a - b);
  assert.deepEqual(em, [3 * N + 4, 4 * N + 3, 4 * N + 5], 'man moves forward or sideways only');
});

test('dama: alma zorunlu, en çok alan dizi, çoklu atlama', () => {
  let s = empty();
  put(s, 5, 2, 0); put(s, 4, 2, 1); put(s, 2, 2, 1); put(s, 5, 6, 0); put(s, 4, 6, 1);
  // from (5,2): jump (4,2) -> (3,2), then (2,2) -> (1,2): 2 captures. From (5,6): one capture. Max rule -> only the double.
  const moves = legalMoves(s);
  assert.equal(moves.length, 1);
  assert.deepEqual(moves[0].captured, [4 * N + 2, 2 * N + 2]);
  assert.deepEqual(moves[0].path, [5 * N + 2, 3 * N + 2, 1 * N + 2]);
  assert.throws(() => game.applyMove(s, 0, { type: 'move', from: 5 * N + 6, path: [3 * N + 6] }), 'kurallara uymuyor');
  s = game.applyMove(s, 0, { type: 'move', from: 5 * N + 2, path: [3 * N + 2, 1 * N + 2] });
  assert.equal(s.cells[4 * N + 2], null);
  assert.equal(s.cells[2 * N + 2], null);
  assert.ok(s.cells[1 * N + 2] && s.cells[1 * N + 2].p === 0);
  assert.equal(s.turn, 1);
});

test('dama: dama olma, dama uzaktan alır, tek taşa karşı dama kazanır', () => {
  let s = empty();
  put(s, 1, 0, 0); put(s, 5, 5, 1); put(s, 6, 6, 1);
  s = game.applyMove(s, 0, { type: 'move', from: 1 * N + 0, path: [0 * N + 0] });
  assert.equal(s.cells[0].k, true, 'promoted on the last row');
  // player 1 moves something harmless
  s = game.applyMove(s, 1, { type: 'move', from: 6 * N + 6, path: [7 * N + 6] });
  assert.equal(s.cells[7 * N + 6].k, true);
  // king at (0,0); enemy at (0,5): king captures from distance along the row, landing on (0,6) or (0,7)
  let k = empty(); put(k, 0, 0, 0, true); put(k, 0, 5, 1); put(k, 7, 7, 1);
  const km = legalMoves(k);
  assert.ok(km.every((m) => m.captured.length === 1), 'capture mandatory for the king');
  assert.deepEqual(km.map((m) => m.path[1]).sort((a, b) => a - b), [6, 7]);
  // lone man vs king -> game over for the man's side
  let l = empty(); put(l, 0, 0, 0, true); put(l, 7, 7, 1); l.turn = 0;
  l = game.applyMove(l, 0, { type: 'move', from: 0, path: [1] });
  assert.equal(l.over, true);
  assert.deepEqual(game.getResult(l), { winner: 0 });
});

test('dama: hamlesi olmayan kaybeder, taşı bitince kaybeder', () => {
  let s = empty();
  put(s, 4, 4, 0); put(s, 3, 4, 1); put(s, 0, 0, 0, true);
  // player 0 captures the only enemy piece -> wins
  const m = legalMoves(s).find((x) => x.captured.length);
  s = game.applyMove(s, 0, { type: 'move', from: m.from, path: m.path.slice(1) });
  assert.equal(s.over, true);
  assert.equal(s.winner, 0);
});

test('dama: dama kendi başlangıç karesinin ve alınan taşların üstünden kayabilir (en çok alma)', () => {
  // reviewer's board: P0 king at (4,4); P1 men at (4,2), (2,1), (1,3), (6,4); P0 blockers at (4,0), (0,1), (1,5)
  let s = empty();
  put(s, 4, 4, 0, true); put(s, 4, 2, 1); put(s, 2, 1, 1); put(s, 1, 3, 1); put(s, 6, 4, 1); put(s, 4, 0, 0); put(s, 0, 1, 0); put(s, 1, 5, 0);
  const moves = legalMoves(s);
  assert.ok(moves.length >= 1);
  assert.ok(moves.every((m) => m.captured.length === 4), 'the 4-capture is mandatory: ' + JSON.stringify(moves.map((m) => m.captured.length)));
  const four = moves.find((m) => m.path[m.path.length - 1] === 7 * N + 4);
  assert.ok(four, 'ending at (7,4) after sliding down over the vacated origin');
});

test('dama: tek taş kalan oyuncu damayı alabiliyorsa oyun bitmez; birer dama berabere', () => {
  // king at (2,4) slides to (4,4), next to a lone man at (4,3): the man can capture sideways to (4,5)
  let s = empty();
  put(s, 2, 4, 0, true); put(s, 4, 3, 1); put(s, 0, 7, 0);
  s = game.applyMove(s, 0, { type: 'move', from: 2 * N + 4, path: [4 * N + 4] });
  assert.equal(s.over, false, 'the lone man captures next, so no shortcut win');
  const cap = legalMoves(s, 1).find((m) => m.captured.length);
  assert.ok(cap);
  // one king each -> draw
  let d = empty();
  put(d, 0, 0, 0, true); put(d, 7, 7, 1, true);
  d = game.applyMove(d, 0, { type: 'move', from: 0, path: [1] });
  assert.equal(d.over, true);
  assert.deepEqual(game.getResult(d), { draw: true });
});

test('dama: çoklu almada dama geldiği yöne geri dönemez (90° dönebilir); yalnız damalarla uzun süre alma yoksa berabere', () => {
  // king at (3,3); white men at (3,5) and (3,1). Taking (3,5) lands at (3,6)/(3,7); going straight back to take (3,1) is a 180° turn
  let s = empty();
  put(s, 3, 3, 0, true); put(s, 3, 5, 1); put(s, 3, 1, 1); put(s, 7, 7, 1);
  let moves = legalMoves(s);
  assert.ok(moves.length > 0);
  assert.equal(Math.max(...moves.map((m) => m.captured.length)), 1, 'no 180° turn: one capture only');
  // a 90° turn is fine: after (3,5) -> (3,6), turn down to take (5,6)
  s = empty();
  put(s, 3, 3, 0, true); put(s, 3, 5, 1); put(s, 5, 6, 1); put(s, 0, 0, 1);
  moves = legalMoves(s);
  assert.equal(Math.max(...moves.map((m) => m.captured.length)), 2, '90° turn allowed');
  // quiet king moves: the 50th in a row without a capture or a man moving ends the game in a draw
  let q = empty();
  put(q, 0, 0, 0, true); put(q, 7, 7, 1, true); put(q, 7, 0, 1, true); put(q, 0, 7, 0, true);
  q = { ...q, quiet: QUIET_DRAW - 1 };
  const m = legalMoves(q).find((x) => !x.captured.length);
  q = game.applyMove(q, 0, { type: 'move', from: m.from, path: m.path.slice(1) });
  assert.equal(q.over, true);
  assert.deepEqual(game.getResult(q), { draw: true });
  assert.equal(q.drawReason, 'quiet');
  // a man moving resets the count
  let r = empty();
  put(r, 4, 4, 0); put(r, 0, 0, 1, true);
  r = game.applyMove({ ...r, quiet: 30 }, 0, { type: 'move', from: 4 * N + 4, path: [3 * N + 4] });
  assert.equal(r.quiet, 0);
});

test('dama: oyun bitince nedeni durumda (taşı kalmadı, hamlesi kalmadı, tek taşa karşı dama) ve durum satırında', () => {
  // lone man against a king
  let l = empty(); put(l, 0, 0, 0, true); put(l, 7, 7, 1); l.turn = 0;
  l = game.applyMove(l, 0, { type: 'move', from: 0, path: [1] });
  assert.equal(l.winReason, 'lone');
  // the last enemy piece captured
  let s = empty(); put(s, 4, 4, 0); put(s, 3, 4, 1); put(s, 0, 0, 0, true);
  const m = legalMoves(s).find((x) => x.captured.length);
  s = game.applyMove(s, 0, { type: 'move', from: m.from, path: m.path.slice(1) });
  assert.equal(s.winReason, 'pieces');
  // blocked: player 1's man at (5,0) is walled in (it moves down): (6,0) and (7,0), (5,1) and (5,2) are player 0's,
  // and none of player 0's pieces can take it; after player 0's quiet move player 1 has no move
  let b = empty(); put(b, 5, 0, 1); put(b, 6, 0, 0); put(b, 7, 0, 0); put(b, 5, 1, 0); put(b, 5, 2, 0); put(b, 4, 0, 0);
  b = game.applyMove(b, 0, { type: 'move', from: 4 * N + 0, path: [3 * N + 0] });
  assert.equal(b.over, true);
  assert.equal(b.winner, 0);
  assert.equal(b.winReason, 'blocked');
  if (typeof document !== 'undefined') {
    const box = document.createElement('div');
    game.render(l, 0, box, () => {}, { players: ['Ayşe', 'Mehmet'] });
    assert.ok(box.textContent.includes('Ayşe kazandı: tek taşa karşı dama.'), box.textContent);
  }
});
