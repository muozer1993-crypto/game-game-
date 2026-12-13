// Go — 9×9 (or 13×13) with area scoring. Captures, suicide forbidden, simple ko. Two passes
// open the counting phase: tap groups to mark them dead, both confirm, komi 6.5 to white.
import { el, svg, render as draw, armAfter, keysIntoView, pressKeys } from '../js/ui/dom.js';
import { nameSuffix } from '../js/lib/tr.js';
import { drawDisc } from '../js/ui/paint.js';

export const meta = {
  group: 'masa',
  name: 'Go',
  icon: '⚫',
  description: 'Taşlarınla alan çevir, nefessiz kalan taşları al; iki pas sonra sayım.',
  rules: [
    'Siyah başlar; siyahı kimin oynayacağı her turda rastgele belirlenir. Sırayla kesişimlere taş konur. Nefesi (bitişik boş noktası) kalmayan taş grubu alınır. Kendi grubunu nefessiz bırakan hamle yasaktır; ko: alınan tek taş hemen geri alınamaz.',
    'İkiniz de art arda pas geçince sayım başlar: ölü saydığınız gruplara dokunup işaretleyin, ikiniz de onaylayın. Alan sayımı: taşların + yalnızca kendi taşlarınla çevrili boş noktalar. Beyaz 6,5 komi alır.',
    'Sayımda anlaşamazsanız "Oyuna dön" ile devam edin. Puanı yüksek olan kazanır.',
  ].join('\n'),
  data: [],
  settings: [
    { key: 'size', label: 'Tahta', type: 'select', default: 9, options: [{ value: 9, label: '9×9' }, { value: 13, label: '13×13' }] },
  ],
};

export const KOMI = 6.5;

function fail(msg) {
  throw new Error(msg);
}

export function setup(options = {}) {
  const size = [9, 13].includes(Number(options.size)) ? Number(options.size) : 9;
  const black = (Number(options.seed) || 0) % 2; // the player who plays black and starts (from the seed: it changes from round to round)
  return {
    id: String(options.seed ?? ''),
    size,
    black,
    board: new Array(size * size).fill(null), // null or the player (0/1) whose stone it is
    turn: black,
    passes: 0,
    ko: null,            // point that may not be played this turn (simple ko)
    captures: [0, 0],    // stones captured by each player
    last: null,
    phase: 'play',       // play | count | over
    dead: [],            // indexes of stones marked dead during counting
    agree: [false, false],
    marks: 0,            // taps on groups in this count: an agreement is for the marking after that many
    result: null,
  };
}

export function neighbours(size, i) {
  const r = Math.floor(i / size);
  const c = i % size;
  const out = [];
  if (r > 0) out.push(i - size);
  if (r < size - 1) out.push(i + size);
  if (c > 0) out.push(i - 1);
  if (c < size - 1) out.push(i + 1);
  return out;
}

/** Connected group of `i` and the set of its liberties. */
export function group(board, size, i) {
  const colour = board[i];
  const stones = [i];
  const seen = new Set([i]);
  const liberties = new Set();
  for (let k = 0; k < stones.length; k++) {
    for (const n of neighbours(size, stones[k])) {
      if (board[n] === null) liberties.add(n);
      else if (board[n] === colour && !seen.has(n)) { seen.add(n); stones.push(n); }
    }
  }
  return { stones, liberties };
}

/** Try a move: returns { board, captured } or a string error. */
export function tryPlace(state, player, i) {
  const { size } = state;
  if (!Number.isInteger(i) || i < 0 || i >= size * size) return 'Geçersiz nokta';
  if (state.board[i] !== null) return 'Burası dolu';
  if (state.ko === i) return 'Ko: bu taş hemen geri alınamaz';
  const board = state.board.slice();
  board[i] = player;
  let captured = [];
  for (const n of neighbours(size, i)) {
    if (board[n] === 1 - player) {
      const g = group(board, size, n);
      if (!g.liberties.size) { captured = captured.concat(g.stones); g.stones.forEach((s) => { board[s] = null; }); }
    }
  }
  if (!group(board, size, i).liberties.size) return 'İntihar: grubun nefessiz kalır';
  return { board, captured };
}

export function applyMove(state, player, move) {
  if (!move || typeof move !== 'object') fail('Geçersiz hamle');
  if (player !== 0 && player !== 1) fail('Geçersiz oyuncu');
  if (state.phase === 'over') fail('Oyun bitti');
  const opp = 1 - player;
  if (state.phase === 'count') {
    switch (move.type) {
      case 'dead': {
        const i = Number(move.cell);
        if (state.board[i] == null) fail('Burada taş yok');
        const g = group(state.board, state.size, i).stones;
        const dead = new Set(state.dead);
        const marking = !dead.has(i);
        g.forEach((s) => { if (marking) dead.add(s); else dead.delete(s); });
        return { ...state, dead: [...dead].sort((a, b) => a - b), agree: [false, false], marks: (state.marks || 0) + 1 };
      }
      case 'agree': {
        // an agreement is for the marking its player saw: one that crossed a change of the dead
        // stones (even one undone again) counts for nothing (two phones: the mark reset both
        // agreements anyway)
        if (Number.isInteger(move.marks) && move.marks !== (state.marks || 0)) return state;
        if (Array.isArray(move.dead) && !sameCells(move.dead, state.dead)) return state;
        const agree = state.agree.slice();
        agree[player] = true;
        // both agree: the host's phone ends the count (autoMove 'finish'), so an agreement and an
        // "Oyuna dön" crossing on the wire cannot end the game on one phone only
        return { ...state, agree };
      }
      case 'finish': {
        if (player !== 0) fail('Sayımı odayı kuran bitirir');
        const dead = Array.isArray(move.dead) ? move.dead.map(Number) : state.dead;
        const settled = { ...state, dead };
        return { ...settled, phase: 'over', result: move.result && typeof move.result === 'object' ? move.result : score(settled) };
      }
      case 'resume':
        // back to play with the player whose turn it was after the passes (not whoever asked to resume)
        // the counter starts again with every count: a mark that crossed "Oyuna dön" is refused on the
        // phone that went back to play, so a running count would differ between the phones for good
        return { ...state, phase: 'play', passes: 0, dead: [], agree: [false, false], marks: 0 };
      default:
        fail('Sayım sırasında taş konmaz');
    }
  }
  // the host ended the count while this phone had gone back to play ("Oyuna dön" crossed it): the
  // host's end stands, with the board, marking and result it settled on (stones played here after
  // "Oyuna dön" never reached the host's game)
  if (move.type === 'finish') {
    if (player !== 0) fail('Sayımı odayı kuran bitirir');
    const dead = Array.isArray(move.dead) ? move.dead.map(Number) : [];
    const board = Array.isArray(move.board) && move.board.length === state.size * state.size ? move.board.map((v) => (v === 0 || v === 1 ? v : null)) : state.board;
    const captures = Array.isArray(move.captures) && move.captures.length === 2 ? move.captures.map(Number) : state.captures;
    const settled = { ...state, board, captures, dead, ko: null };
    return { ...settled, phase: 'over', result: move.result && typeof move.result === 'object' ? move.result : score(settled) };
  }
  if (player !== state.turn) fail('Sıra sende değil');
  switch (move.type) {
    case 'place': {
      const i = Number(move.cell);
      const r = tryPlace(state, player, i);
      if (typeof r === 'string') fail(r);
      const captures = state.captures.slice();
      captures[player] += r.captured.length;
      // simple ko: a single stone captured by a single stone may not be retaken at once
      const ko = r.captured.length === 1 && group(r.board, state.size, i).stones.length === 1 && group(r.board, state.size, i).liberties.size === 1 ? r.captured[0] : null;
      return { ...state, board: r.board, captures, ko, passes: 0, last: i, turn: opp };
    }
    case 'pass': {
      const passes = state.passes + 1;
      if (passes >= 2) return { ...state, passes, ko: null, last: null, turn: opp, phase: 'count', dead: [], agree: [false, false], marks: 0 };
      return { ...state, passes, ko: null, last: null, turn: opp };
    }
    default:
      fail(`Bilinmeyen hamle: ${move.type}`);
  }
  return state;
}

/** Area score with the dead stones removed, by player: { area, total (komi to the player who is not black), winner } */
export function score(state) {
  const { size } = state;
  const dead = new Set(state.dead);
  const board = state.board.map((v, i) => (dead.has(i) ? null : v));
  const area = [0, 0];
  board.forEach((v) => { if (v !== null) area[v] += 1; });
  const seen = new Set();
  for (let i = 0; i < board.length; i++) {
    if (board[i] !== null || seen.has(i)) continue;
    const region = [i];
    seen.add(i);
    const borders = new Set();
    for (let k = 0; k < region.length; k++) {
      for (const n of neighbours(size, region[k])) {
        if (board[n] === null) { if (!seen.has(n)) { seen.add(n); region.push(n); } } else borders.add(board[n]);
      }
    }
    if (borders.size === 1) area[[...borders][0]] += region.length;
  }
  const black = state.black === 1 ? 1 : 0;
  const total = area.map((a, p) => (p === black ? a : a + KOMI));
  return { area, total, winner: total[0] > total[1] ? 0 : 1 };
}

export function getTurn(state) {
  if (state.phase === 'play') return { player: state.turn, private: false };
  if (state.phase === 'count') return { player: state.agree[0] ? 1 : 0, private: false, simultaneous: true };
  return null;
}

const sameCells = (a, b) => a.length === b.length && a.map(Number).sort((x, y) => x - y).every((v, k) => v === b[k]);

/** Both agreed on the same marking: the host's phone (on one phone, the phone) ends the count. */
export function autoMove(state, player) {
  if (player === 0 && state.phase === 'count' && state.agree[0] && state.agree[1]) return { type: 'finish', dead: state.dead, board: state.board, captures: state.captures, result: score(state) };
  return null;
}

export function getResult(state) {
  return state.phase === 'over' && state.result ? { winner: state.result.winner } : null;
}

// ----------------------------------------------------------------- render
const num = (x) => String(x).replace('.', ','); // 6,5 in Turkish

const seenPhase = new WeakMap(); // container -> the phase it last showed

export function render(state, viewer, container, sendMove, ctx = {}) {
  const players = ctx.players || ['Oyuncu 1', 'Oyuncu 2'];
  const online = ctx.mode === 'online';
  const n = state.size;
  const mine = !online || viewer === state.turn;
  const counting = state.phase === 'count';
  const black = state.black === 1 ? 1 : 0;
  const white = 1 - black;
  const canMark = counting && (!online || !state.agree[viewer]);
  const dead = new Set(state.dead);
  const pad = 0.6;
  const W = n - 1 + 2 * pad;
  const board = svg('svg', { class: 'go-board', viewBox: `0 0 ${W} ${W}`, role: 'group', 'aria-label': 'Go tahtası' });
  board.append(svg('rect', { x: 0, y: 0, width: W, height: W, rx: 0.2, fill: '#e8c88a' }));
  for (let k = 0; k < n; k++) {
    board.append(svg('line', { x1: pad, y1: pad + k, x2: pad + n - 1, y2: pad + k, stroke: '#5b4a2a', 'stroke-width': 0.04 }));
    board.append(svg('line', { x1: pad + k, y1: pad, x2: pad + k, y2: pad + n - 1, stroke: '#5b4a2a', 'stroke-width': 0.04 }));
  }
  const stars = n === 9 ? [2, 4, 6] : [3, 6, 9];
  stars.forEach((r) => stars.forEach((c) => { if (n === 9 && (r === 4) !== (c === 4) && !(r === 4 && c === 4)) return; board.append(svg('circle', { cx: pad + c, cy: pad + r, r: 0.09, fill: '#5b4a2a' })); }));
  const stones = [];
  for (let i = 0; i < n * n; i++) {
    const r = Math.floor(i / n);
    const c = i % n;
    const v = state.board[i];
    const x = pad + c;
    const y = pad + r;
    if (v !== null) stones.push({ x, y, v, i });
    const clickable = counting ? (canMark && v !== null) : (mine && state.phase === 'play' && v === null);
    const act = () => sendMove({ type: counting ? 'dead' : 'place', cell: i });
    board.append(svg('rect', {
      x: x - 0.5, y: y - 0.5, width: 1, height: 1, fill: 'transparent', class: `go-cell ${clickable ? 'free' : ''} ${v === null ? 'empty' : ''}`,
      role: 'button', 'aria-disabled': clickable ? null : 'true', 'aria-label': `${r + 1}. satır ${c + 1}. sütun${v == null ? '' : `, ${v === black ? 'siyah' : 'beyaz'}${dead.has(i) ? ' (ölü)' : ''}`}`,
      onClick: clickable ? act : null,
      ...(clickable ? pressKeys(act) : {}), // the keyboard and screen readers reach the free points too
    }));
  }
  // stones live on a canvas laid over the lines (forced dark modes turned black SVG stones white);
  // the SVG underneath keeps the board and the tap targets
  const PX = 720;
  const k = PX / W;
  const layer = el('canvas', { class: 'go-stones', width: PX, height: PX, 'aria-hidden': 'true' });
  const g = layer.getContext && layer.getContext('2d');
  if (g) {
    stones.forEach(({ x, y, v, i }) => {
      drawDisc(g, x * k, y * k, 0.46 * k, v === black ? '#151515' : '#f7f7f7', { alpha: dead.has(i) ? 0.35 : 1, rim: v === black ? '#000' : '#9a9a9a', lineWidth: 0.03 * k });
      if (state.last === i && !counting) {
        g.beginPath(); g.arc(x * k, y * k, 0.16 * k, 0, Math.PI * 2);
        g.lineWidth = 0.06 * k; g.strokeStyle = v === black ? '#fff' : '#111'; g.stroke();
      }
      if (dead.has(i)) {
        g.fillStyle = '#c62828'; g.font = `700 ${Math.round(0.6 * k)}px system-ui, sans-serif`;
        g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('×', x * k, y * k);
      }
    });
  }
  const boardBox = el('div', { class: 'go-wrap' }, board, layer);
  const caps = el('div', { class: 'c4-legend' }, el('span', {}, el('span', { class: 'go-black' }, '⚫'), ` ${players[black]}: ${state.captures[black]} esir`), el('span', {}, `⚪ ${players[white]}: ${state.captures[white]} esir`), el('span', { class: 'muted' }, `${n}×${n} · komi ${num(KOMI)}`));
  if (state.phase === 'over') {
    const R = state.result;
    draw(container,
      el('div', { class: 'status-line' }, el('strong', {}, `${players[R.winner]} kazandı (${R.winner === black ? 'siyah' : 'beyaz'}): ${num(R.total[R.winner])} – ${num(R.total[1 - R.winner])}`)),
      el('p', { class: 'hint' }, `Alan: siyah ${R.area[black]}, beyaz ${R.area[white]} + komi ${num(KOMI)}.`),
      boardBox, caps,
    );
    return null;
  }
  // the counting row comes up where "Pas (sayıma geç)" was tapped, and "Pas" where "Oyuna dön" was:
  // right after the phase changes they ignore taps for a moment, so a double tap presses neither
  const before = seenPhase.get(container);
  seenPhase.set(container, state.phase);
  const phaseChanged = before != null && before !== state.phase;
  if (counting) {
    const est = score(state);
    const row = el('div', { class: 'row', style: { justifyContent: 'center', gap: '8px' } },
      el('button', { type: 'button', class: 'btn btn-primary', disabled: online && state.agree[viewer], onClick: () => sendMove({ type: 'agree', dead: state.dead, marks: state.marks || 0 }) }, online ? (state.agree[viewer] ? 'Onayladın' : 'Onayla') : `Onayla (${players[state.agree[0] ? 1 : 0]})`),
      el('button', { type: 'button', class: 'btn btn-secondary', onClick: () => sendMove({ type: 'resume' }) }, 'Oyuna dön'),
    );
    // the same header as in play (the board stays where it was) and the row where "Pas" was; the
    // score below keeps two lines' room, so an agreement appearing or reset moves nothing
    draw(container,
      el('div', { class: 'status-line two' }, el('strong', {}, 'Sayım: ölü grupları işaretleyin')),
      boardBox,
      phaseChanged ? armAfter(row) : row,
      el('p', { class: 'hint two-lines' }, `Şu an: siyah ${num(est.total[black])} – beyaz ${num(est.total[white])} (komi dahil). ${state.agree[0] ? `${players[0]} onayladı. ` : ''}${state.agree[1] ? `${players[1]} onayladı. ` : ''}`),
      caps,
    );
    // a short phone: "Onayla" on screen as the count begins
    if (phaseChanged) keysIntoView(row);
    return null;
  }
  const who = state.turn === black ? '⚫' : '⚪';
  // "Pas" stays in the layout (hidden) on the other player's turn: the page keeps its length, so a
  // page scrolled to its end does not move the board after every move (as satranc.js keeps "Pes")
  const passBtn = el('button', {
    type: 'button', class: 'btn btn-secondary btn-block', disabled: !mine, style: { visibility: mine ? '' : 'hidden' }, 'aria-hidden': mine ? null : 'true',
    onClick: () => { if (mine) sendMove({ type: 'pass' }); },
  }, state.passes ? 'Pas (sayıma geç)' : 'Pas');
  draw(container,
    el('div', { class: 'status-line two' }, el('strong', {}, mine ? `${who} ${players[state.turn]}, sıra sende${state.passes ? ' (rakip pas geçti)' : ''}` : `${who} ${players[state.turn]} düşünüyor…`)),
    boardBox,
    phaseChanged ? armAfter(passBtn) : passBtn,
    caps,
  );
  return null;
}

export default { id: 'go', meta, setup, applyMove, render, getTurn, getResult, autoMove };
