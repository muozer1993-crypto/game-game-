// Yalancı Zar — liar's dice for two. Both roll their dice in secret; players take turns
// raising the bid ("there are at least 3 fives on the table, ones count as any face") until
// one calls the other a liar. All dice are revealed: if the bid holds, the challenger loses a
// die, otherwise the bidder does. Whoever runs out of dice loses.
import { el, render as draw, keysIntoViewOnce } from '../js/ui/dom.js';
import { nextButton } from '../js/ui/next.js';
import { diceOnce } from '../js/lib/sfx.js';
import { createRng } from '../js/lib/rng.js';
import { nameSuffix } from '../js/lib/tr.js';

export const meta = {
  group: 'kart',
  name: 'Yalancı Zar',
  icon: '🤥',
  description: 'Zarların gizli; masadaki zarlar üstüne blöf yap, rakibin blöfünü yakala.',
  rules: [
    'İkiniz de zarlarınızı gizlice atarsınız (varsayılan 5 zar). Sırası gelen, masadaki bütün zarlar hakkında bir teklif verir: "en az 3 tane 5 var" gibi. Birler jokerdir: teklif edilen yüz yerine sayılır (ayarlardan kapatılabilir; kapalıyken birler de teklif edilebilen sıradan bir yüzdür).',
    'Rakip ya teklifi yükseltir (daha çok zar ya da aynı sayıda daha yüksek yüz) ya da "Yalan!" der. O zaman zarlar açılır: teklif tutuyorsa "Yalan!" diyen, tutmuyorsa teklifi veren bir zar kaybeder.',
    'Zarı kaybeden yeni eli başlatır. Zarı kalmayan oyunu kaybeder. Tek telefonda her teklifte telefon el değiştirir; iki telefonda herkes kendi zarını görür.',
  ].join('\n'),
  data: [],
  handoffNote: 'Zarlarını rakibin görmemeli.',
  settings: [
    { key: 'dice', label: 'Kişi başı zar', type: 'select', default: 5, options: [{ value: 3, label: '3' }, { value: 4, label: '4' }, { value: 5, label: '5' }] },
    { key: 'wild', label: 'Birler joker', type: 'toggle', default: true },
  ],
};

export const FACES = ['', '⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];

function fail(msg) {
  throw new Error(msg);
}

/** Dice for `round`: deterministic from the seed so that both devices see the same rolls. */
export function rollDice(seed, round, counts) {
  return counts.map((n, p) => {
    const rng = createRng(((Number(seed) || 1) + round * 7919 + p * 104729) >>> 0);
    return Array.from({ length: n }, () => 1 + Math.floor(rng() * 6)).sort((a, b) => a - b);
  });
}

export function setup(options = {}) {
  const n = [3, 4, 5].includes(Number(options.dice)) ? Number(options.dice) : 5;
  const wild = options.wild !== false && options.wild !== 'false';
  const seed = Number(options.seed) || 1;
  const counts = [n, n];
  return {
    id: String(options.seed ?? ''),
    seed,
    wild,
    counts,            // dice left per player
    dice: rollDice(seed, 0, counts),
    round: 0,
    turn: seed % 2,    // who bids next: the first bid of a game alternates with the seed
    bid: null,         // { q, f, by }
    phase: 'bid',      // bid | reveal | over
    last: null,        // { bid, count, loser, dice } after a challenge
    history: [],       // losers per round
  };
}

/** How many dice on the table show `face` (ones too when wild). */
export function countFace(dice, face, wild) {
  return dice.flat().filter((d) => d === face || (wild && d === 1)).length;
}

export const totalDice = (state) => state.counts[0] + state.counts[1];

/** Lowest face that can be bid: ones are wild (never bid on their own) unless that rule is off. */
export const lowFace = (wild = true) => (wild ? 2 : 1);

/** Is {q, f} a legal raise over the current bid? */
export function isRaise(bid, q, f, total, wild = true) {
  if (!Number.isInteger(q) || !Number.isInteger(f) || q < 1 || q > total || f < lowFace(wild) || f > 6) return false;
  if (!bid) return true;
  return q > bid.q || (q === bid.q && f > bid.f);
}

/** The smallest legal raise, or null when the bid is already at the top. */
export function minRaise(bid, total, wild = true) {
  if (!bid) return { q: 1, f: lowFace(wild) };
  if (bid.f < 6) return { q: bid.q, f: bid.f + 1 };
  return bid.q < total ? { q: bid.q + 1, f: lowFace(wild) } : null;
}

export function applyMove(state, player, move) {
  if (!move || typeof move !== 'object') fail('Geçersiz hamle');
  if (player !== 0 && player !== 1) fail('Geçersiz oyuncu');
  if (state.phase === 'over') fail('Oyun bitti');
  switch (move.type) {
    case 'bid': {
      if (state.phase !== 'bid') fail('Önce zarlar açılsın');
      if (player !== state.turn) fail('Sıra sende değil');
      const q = Number(move.q);
      const f = Number(move.f);
      if (!isRaise(state.bid, q, f, totalDice(state), state.wild)) fail('Teklif öncekinden yüksek olmalı');
      return { ...state, bid: { q, f, by: player }, turn: 1 - player };
    }
    case 'challenge': {
      if (state.phase !== 'bid') fail('Önce zarlar açılsın');
      if (player !== state.turn) fail('Sıra sende değil');
      if (!state.bid) fail('Henüz teklif yok');
      const count = countFace(state.dice, state.bid.f, state.wild);
      const holds = count >= state.bid.q;
      const loser = holds ? player : state.bid.by;
      const counts = state.counts.slice();
      counts[loser] -= 1;
      return { ...state, counts, phase: 'reveal', last: { bid: state.bid, count, holds, loser, dice: state.dice }, history: state.history.concat([loser]) };
    }
    case 'next': {
      if (state.phase !== 'reveal') fail('Bu el henüz bitmedi');
      const loser = state.last.loser;
      if (state.counts[loser] === 0) return { ...state, phase: 'over' };
      const round = state.round + 1;
      return { ...state, round, dice: rollDice(state.seed, round, state.counts), bid: null, turn: loser, phase: 'bid' };
    }
    default:
      fail(`Bilinmeyen hamle: ${move.type}`);
  }
  return state;
}

export function getTurn(state) {
  if (state.phase !== 'bid') return null; // the reveal is looked at together
  return { player: state.turn, private: true };
}

export function getResult(state) {
  if (state.phase !== 'over') return null;
  return { winner: state.counts[0] === 0 ? 1 : 0 };
}

// ----------------------------------------------------------------- render
const drafts = new Map(); // `${id}:${round}:${player}` -> { q, f } being composed
let draftsFor = null;

function diceRow(dice, { hit = null, wild = false, hidden = false } = {}) {
  return el('div', { class: 'yz-dice' }, dice.map((d) => el('span', {
    class: `yz-die ${hidden ? 'hidden' : ''} ${hit != null && (d === hit || (wild && d === 1)) ? 'hit' : ''}`,
    'aria-label': hidden ? 'gizli zar' : String(d),
  }, hidden ? '🎲' : FACES[d])));
}

export function render(state, viewer, container, sendMove, ctx = {}) {
  diceOnce(`yz:${state.id}:${state.round}`); // every round starts with fresh dice
  const players = ctx.players || ['Oyuncu 1', 'Oyuncu 2'];
  const online = ctx.mode === 'online';
  const opp = 1 - viewer;
  if (draftsFor !== state.id) { drafts.clear(); draftsFor = state.id; }
  const bidText = (b) => `${b.q} × ${FACES[b.f]}`;
  const legend = el('div', { class: 'c4-legend' }, el('span', {}, `${players[0]}: ${state.counts[0]} zar`), el('span', {}, `${players[1]}: ${state.counts[1]} zar`), el('span', { class: 'muted' }, `${state.round + 1}. el`));

  if (state.phase === 'over') {
    const w = getResult(state).winner;
    draw(container,
      el('div', { class: 'status-line' }, el('strong', {}, `${players[w]} kazandı! ${nameSuffix(players[1 - w], 'in')} zarı kalmadı.`)),
      legend,
      el('p', { class: 'hint' }, `${state.history.length} el oynandı.`),
    );
    return null;
  }

  if (state.phase === 'reveal') {
    const L = state.last;
    draw(container,
      el('div', { class: 'status-line' }, el('strong', {}, `${players[L.bid.by]} dedi: en az ${bidText(L.bid)}. Masada ${L.count} tane var → teklif ${L.holds ? 'tutuyor' : 'tutmuyor'}. ${players[L.loser]} bir zar kaybetti.`)),
      legend,
      el('div', { class: 'col-title' }, players[0]), diceRow(L.dice[0], { hit: L.bid.f, wild: state.wild }),
      el('div', { class: 'col-title' }, players[1]), diceRow(L.dice[1], { hit: L.bid.f, wild: state.wild }),
      state.wild ? el('p', { class: 'hint' }, 'Birler joker sayıldı.') : null,
      nextButton(ctx, sendMove, state.counts[L.loser] === 0 ? 'Sonucu gör' : 'Sonraki el'),
    );
    return null;
  }

  // ---- bidding
  // a long name wraps the turn line: then both bidding screens keep two lines for it, so the bid and
  // the dice do not move when the turn passes
  const statusCls = players.some((n) => [...String(n)].length > 9) ? 'status-line two' : 'status-line';
  const mine = state.dice[viewer];
  const total = totalDice(state);
  // one line in a card of the same size before and after the first bid (a long name is cut, never
  // the bid): the dice and the bid controls below stay put when the turn passes
  const current = state.bid
    ? el('div', { class: 'yz-bid card' }, el('span', { class: 'muted yz-by' }, `${players[state.bid.by]} dedi:`), ' ', el('strong', {}, `en az ${bidText(state.bid)}`))
    : el('div', { class: 'yz-bid card' }, el('span', { class: 'muted yz-by' }, 'İlk teklif henüz verilmedi.'));
  const myDice = [el('div', { class: 'col-title' }, `Zarların (${mine.length})`), diceRow(mine), el('div', { class: 'col-title' }, `${players[opp]} — ${state.counts[opp]} zar`), diceRow(Array(state.counts[opp]).fill(0), { hidden: true })];
  if (state.turn !== viewer) {
    draw(container,
      el('div', { class: statusCls }, el('strong', {}, `${players[opp]} düşünüyor…`)),
      // the spinner sits where the bid controls are on your turn: the bid and the dice keep their place
      current, ...myDice,
      el('div', { class: 'spinner', 'aria-hidden': 'true' }),
      legend,
    );
    return null;
  }
  const key = `${state.id}:${state.round}:${viewer}:${state.bid ? `${state.bid.q}${state.bid.f}` : ''}`;
  const min = minRaise(state.bid, total, state.wild);
  const draft = drafts.get(key) || { ...(min || { q: total, f: 6 }) };
  drafts.set(key, draft);
  const qLabel = el('strong', { class: 'yz-q', 'aria-live': 'polite' }); // "−" / "+" say the new count
  const bidBtn = el('button', { type: 'button', class: 'btn btn-primary btn-big', onClick: () => { if (isRaise(state.bid, draft.q, draft.f, total, state.wild)) sendMove({ type: 'bid', q: draft.q, f: draft.f }); } });
  const faces = [1, 2, 3, 4, 5, 6].filter((f) => f >= lowFace(state.wild)); // from 2 when ones are wild, else from 1
  const faceBtns = faces.map((f) => el('button', { type: 'button', class: 'btn btn-secondary yz-face', 'aria-label': `yüz ${f}`, onClick: () => { draft.f = f; update(); } }, FACES[f]));
  const update = () => {
    qLabel.textContent = String(draft.q);
    faceBtns.forEach((b, i) => { b.classList.toggle('selected', faces[i] === draft.f); b.setAttribute('aria-pressed', String(faces[i] === draft.f)); }); // the picked face, for screen readers
    const ok = isRaise(state.bid, draft.q, draft.f, total, state.wild);
    bidBtn.disabled = !ok;
    bidBtn.textContent = min ? `Teklif: en az ${draft.q} × ${FACES[draft.f]}` : 'Teklif yükseltilemez';
  };
  update();
  const actions = el('div', { class: 'yz-actions' },
    bidBtn,
    state.bid ? el('button', { type: 'button', class: 'btn btn-danger btn-big', onClick: () => sendMove({ type: 'challenge' }) }, 'Yalan!') : null,
  );
  draw(container,
    el('div', { class: statusCls }, el('strong', {}, `${players[viewer]}, sıra sende`)),
    current,
    ...myDice,
    el('p', { class: 'hint' }, min ? `Masada toplam ${total} zar var.${state.wild ? ' Birler joker.' : ''}${state.bid ? ' Teklifi yükselt ya da "Yalan!" de.' : ''}` : 'Teklif en üst düzeyde: tek seçenek "Yalan!" demek.'),
    el('div', { class: 'yz-controls' },
      el('div', { class: 'yz-qty' },
        el('button', { type: 'button', class: 'btn btn-secondary', 'aria-label': 'azalt', onClick: () => { if (draft.q > 1) { draft.q -= 1; update(); } } }, '−'),
        qLabel,
        el('button', { type: 'button', class: 'btn btn-secondary', 'aria-label': 'artır', onClick: () => { if (draft.q < total) { draft.q += 1; update(); } } }, '+'),
      ),
      el('div', { class: 'yz-faces' }, faceBtns),
    ),
    actions,
    legend,
  );
  // a short phone: the bid button and "Yalan!" on screen when the turn starts (once per turn, so a
  // redraw of the same turn leaves the page where the player scrolled it)
  keysIntoViewOnce(actions, container, key);
  return null;
}

export default { id: 'yalanci-zar', meta, setup, applyMove, render, getTurn, getResult };
