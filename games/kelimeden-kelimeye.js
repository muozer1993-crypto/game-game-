// Kelimeden Kelimeye — both players get the same two words and walk from the first to the second, one
// related word at a time; the fewest steps takes the round. Which words are close enough to step
// between comes from data/kelime-baglari.bin (js/lib/links.js); the way back is always the same.
import { el, render as draw } from '../js/ui/dom.js';
import { nextButton } from '../js/ui/next.js';
import { createTimer, pausedBetween } from '../js/ui/timer.js';
import { createRng } from '../js/lib/rng.js';
import { normalizeWord } from '../js/lib/tr.js';

export const meta = {
  group: 'kelime',
  name: 'Kelimeden Kelimeye',
  icon: '🪜',
  description: 'Bir kelimeden öbürüne, her adımda ilgili bir kelime yazarak git. Az adımda varan kazanır.',
  rules: [
    'İkinize de aynı başlangıç ve aynı hedef kelime gelir. Bulunduğun kelimeyle ilgili bir kelime yaz: yeterince yakınsa oraya geçersin, değilse olduğun yerde kalırsın. Sıra hedefe gelince onu yazarsın.',
    'Çubuk, bulunduğun kelimeyle hedefin kaç ortak kelimesi olduğunu gösterir: çok ortak kelime, hedefe tek kelimeyle varma şansı demektir.',
    'Turu az adımda varan alır. "İpucu" bir kelime söyler ve 1 adım sayılır; "Geri al" son adımı siler. Adımlar eşitse daha az reddedilen alır, o da eşitse ikinize birer puan. Hedefe varamayan puan alamaz.',
    'Yakınlık, Türkçe metinlerden öğrenilmiş kelime verisinden ve elle yazılmış çağrışımlardan gelir; arada sana doğal gelen bir kelimeyi reddedebilir. Kelimelerin yalın hâlini yaz: evler değil ev, gidiyor değil gitmek.',
    'Tek telefonda sırayla, iki telefonda aynı anda oynanır (biri bitirince öbürünün en çok 60 saniyesi kalır).',
  ].join('\n'),
  data: ['links'],
  handoffNote: 'Kelimeler ikinize de aynı; yolun rakibin bitirene kadar gizli.',
  settings: [
    { key: 'rounds', label: 'Tur sayısı', type: 'select', default: 3, options: [{ value: 1, label: '1' }, { value: 3, label: '3' }, { value: 5, label: '5' }] },
    { key: 'level', label: 'Zorluk', type: 'select', default: 'orta', options: [{ value: 'kolay', label: 'Kolay: yakın kelimeler' }, { value: 'orta', label: 'Orta' }, { value: 'zor', label: 'Zor: uzak kelimeler' }] },
    { key: 'seconds', label: 'Tur süresi', type: 'select', default: 180, options: [{ value: 120, label: '2 dk' }, { value: 180, label: '3 dk' }, { value: 300, label: '5 dk' }, { value: 0, label: 'Süresiz' }] },
  ],
};

export const GRACE_MS = 60000;
const MAX_PATH = 80;
/** How many words the start and the target may both be linked to, per level. */
export const LEVELS = { kolay: [10, 60], orta: [3, 9], zor: [0, 2] };

// the words a round starts from or goes to: common, concrete, all in the link data
export const POOL = (
  'kedi köpek kuş balık at inek koyun tavuk aslan kurt ayı fare yılan arı kelebek '
  + 'ağaç çiçek yaprak orman bahçe nehir dağ deniz ada göl çöl kum taş toprak rüzgar '
  + 'yağmur kar bulut fırtına güneş ay yıldız gökyüzü gece sabah kış yaz bahar kahve çay '
  + 'su süt ekmek peynir yumurta et pilav çorba şarap bira şeker tuz bal elma üzüm '
  + 'limon domates patates soğan masa sandalye yatak yastık halı lamba ayna dolap kapı pencere anahtar '
  + 'duvar merdiven mutfak banyo ev bina köprü yol sokak şehir köy pazar dükkan okul öğretmen '
  + 'öğrenci kitap defter kalem kağıt harf sözlük kütüphane doktor hemşire hastane ilaç diş göz kulak '
  + 'burun ağız el ayak parmak kalp kan kemik saç avukat hakim mahkeme polis hırsız hapishane '
  + 'asker savaş silah barış bayrak kral kraliçe saray kale para banka vergi altın elmas fabrika '
  + 'işçi maaş motor araba tekerlek bisiklet tren uçak pilot gemi liman bilet bavul harita gitar '
  + 'piyano davul keman şarkı dans sinema tiyatro sahne resim fotoğraf kamera şiir roman masal futbol '
  + 'basketbol gol hakem yarış oyun satranç bilgisayar telefon internet radyo televizyon gazete saat takvim rüya '
  + 'uyku aşk öfke korku gülmek ağlamak anne baba bebek çocuk kardeş düğün gelin yüzük hediye '
  + 'tatil otel plaj bayram cami kilise ateş duman buz cam demir elektrik ışık gölge şemsiye '
  + 'gözlük ayakkabı elbise şapka eldiven çanta cüzdan bıçak tabak bardak kaşık tencere fırın sabun havlu '
  + 'fırça makas iğne iplik düğme kutu'
).split(' ');

function fail(msg) {
  throw new Error(msg);
}

/** The words of round after round: not linked to each other, the level's share of common words, none twice. */
export function makePuzzles(links, rounds, level, seed) {
  if (!links) fail('Kelime bağları yüklenemedi');
  const rng = createRng(seed);
  const pool = POOL.filter((w) => links.has(w));
  const [min, max] = LEVELS[level];
  const used = new Set();
  const puzzles = [];
  for (let tries = 0; puzzles.length < rounds; tries++) {
    if (tries > 20000) fail('Kelime seçilemedi');
    const a = pool[Math.floor(rng() * pool.length)];
    const b = pool[Math.floor(rng() * pool.length)];
    if (a === b || used.has(a) || used.has(b) || links.linked(a, b)) continue;
    const c = links.common(a, b);
    if (tries < 10000 && (c < min || c > max)) continue;
    const best = links.path(a, b);
    if (!best) continue;
    used.add(a).add(b);
    puzzles.push({ a, b, best });
  }
  return puzzles;
}

export function setup(options = {}, ctx = {}) {
  const rounds = [1, 3, 5].includes(Number(options.rounds)) ? Number(options.rounds) : 3;
  const seconds = [0, 120, 180, 300].includes(Number(options.seconds)) && options.seconds !== undefined ? Number(options.seconds) : 180;
  const level = Object.hasOwn(LEVELS, options.level) ? options.level : 'orta';
  const puzzles = makePuzzles(ctx.links, rounds, level, Number(options.seed) || 1);
  return {
    id: String(options.seed ?? ''),
    rounds,
    seconds,
    puzzles,            // { a, b, best: a shortest way }
    round: 0,
    phase: 'play',      // play | compare | over
    answers: puzzles.map(() => [null, null]), // per round: { path, hints, rejects, done }
    scores: [0, 0],
  };
}

/** Steps taken: a hint costs one. */
export const cost = (ans) => ans.path.length - 1 + ans.hints;

/** The round's points for the two answers. */
export function roundPoints(x, y) {
  if (!x.done || !y.done) return [x.done ? 1 : 0, y.done ? 1 : 0];
  const d = cost(x) - cost(y) || x.rejects - y.rejects;
  return d === 0 ? [1, 1] : d < 0 ? [1, 0] : [0, 1];
}

/** A player's way as it counts: cut at the first step that is not allowed. */
export function checkPath(puzzle, path, links) {
  const out = [puzzle.a];
  const list = Array.isArray(path) ? path.slice(1, MAX_PATH) : [];
  for (const w of list) {
    const word = normalizeWord(w);
    if (links && !links.linked(out[out.length - 1], word)) break;
    out.push(word);
    if (word === puzzle.b) break;
  }
  return out;
}

const count = (n) => Math.max(0, Math.min(999, Math.floor(Number(n)) || 0));

export function applyMove(state, player, move, ctx = {}) {
  if (!move || typeof move !== 'object') fail('Geçersiz hamle');
  if (player !== 0 && player !== 1) fail('Geçersiz oyuncu');
  if (state.phase === 'over') fail('Oyun bitti');
  switch (move.type) {
    case 'submit': {
      if (state.phase !== 'play') fail('Bu tur bitti');
      if (state.answers[state.round][player]) fail('Bu turu zaten bitirdin');
      const puzzle = state.puzzles[state.round];
      const path = checkPath(puzzle, move.path, ctx.links);
      const answers = state.answers.map((l, i) => (i === state.round ? l.slice() : l));
      answers[state.round][player] = { path, hints: count(move.hints), rejects: count(move.rejects), done: path[path.length - 1] === puzzle.b };
      const [x, y] = answers[state.round];
      const both = x && y;
      const pts = both ? roundPoints(x, y) : [0, 0];
      return { ...state, answers, scores: state.scores.map((s, p) => s + pts[p]), phase: both ? 'compare' : 'play' };
    }
    case 'next': {
      if (state.phase !== 'compare') fail('Bu tur henüz bitmedi');
      const round = state.round + 1;
      return { ...state, round: Math.min(round, state.rounds - 1), phase: round >= state.rounds ? 'over' : 'play' };
    }
    default:
      fail(`Bilinmeyen hamle: ${move.type}`);
  }
  return state;
}

export function getTurn(state) {
  if (state.phase !== 'play') return null;
  const a = state.answers[state.round];
  const p = a[0] ? (a[1] ? null : 1) : 0;
  return p == null ? null : { player: p, private: true, simultaneous: true };
}

export function getResult(state) {
  if (state.phase !== 'over') return null;
  const [a, b] = state.scores;
  if (a === b) return { draw: true };
  return { winner: a > b ? 0 : 1 };
}

/** What typing `raw` at the end of `path` does: { word } to step there, or { error, reject } (reject: it counts). */
export function tryWord(links, path, raw) {
  const w = normalizeWord(raw).replace(/\s+/g, ' ');
  const cur = path[path.length - 1];
  if (!w) return { error: 'Bir kelime yaz.' };
  if (w.includes(' ')) return { error: 'Tek kelime yaz.' };
  if (w === cur) return { error: `Zaten "${cur}" kelimesindesin.` };
  if (path.includes(w)) return { error: `"${w}" kelimesinden geçtin; dönmek için "Geri al".` };
  if (!links.has(w)) return { error: `"${w}" listede yok. Yalın hâlini ya da başka bir kelimeyi dene.` };
  if (!links.linked(cur, w)) return { error: `"${w}", "${cur}" kelimesine yeterince yakın değil.`, reject: true };
  return { word: w };
}

// ----------------------------------------------------------------- render
const starts = new Map();
const caps = new Map();
const drafts = new Map(); // `${id}:${viewer}:${round}` -> { path, hints, rejects, text, note, bad }
let draftsFor = null;

const chips = (path, last) => el('div', { class: 'kk-path' }, path.map((w, i) => [
  i ? el('span', { class: 'kk-arrow', 'aria-hidden': 'true' }, '›') : null,
  el('span', { class: `kk-word${i === path.length - 1 && last ? ` ${last}` : ''}` }, w)]));
const summary = (ans) => (ans.done
  ? `${cost(ans)} adım${ans.hints ? ` (${ans.hints} ipucu)` : ''}${ans.rejects ? `, ${ans.rejects} ret` : ''}`
  : 'varamadı');

export function render(state, viewer, container, sendMove, ctx = {}) {
  const players = ctx.players || ['Oyuncu 1', 'Oyuncu 2'];
  const online = ctx.mode === 'online';
  const opp = 1 - viewer;
  const puzzle = state.puzzles[state.round];
  if (draftsFor !== state.id) { drafts.clear(); starts.clear(); caps.clear(); draftsFor = state.id; }
  const who = (p) => el('span', { class: 'kt-who' }, el('span', { class: 'kt-name' }, players[p]), el('span', { class: 'kt-score' }, `: ${state.scores[p]}`));
  const legend = el('div', { class: 'c4-legend kt-legend' }, who(0), who(1), el('span', { class: 'muted kt-bag' }, `${state.round + 1}. tur / ${state.rounds}`));
  const goal = (pz) => el('div', { class: 'kk-goal' }, el('strong', {}, pz.a), el('span', { 'aria-hidden': 'true' }, '→'), el('strong', { class: 'to' }, pz.b));

  if (state.phase === 'over') {
    const [a, b] = state.scores;
    draw(container,
      el('div', { class: 'status-line' }, el('strong', {}, a === b ? `Berabere: ${a}–${b}` : `${players[a > b ? 0 : 1]} kazandı: ${Math.max(a, b)}–${Math.min(a, b)}`)),
      legend,
      el('div', { class: 'is-rounds' }, state.puzzles.map((pz, i) => el('div', { class: 'is-round card' },
        el('strong', {}, `${pz.a} → ${pz.b}`),
        el('span', {}, [0, 1].map((p) => `${players[p]}: ${state.answers[i][p] ? summary(state.answers[i][p]) : '—'}`).join(' · '))))),
    );
    return null;
  }

  if (state.phase === 'compare') {
    const an = state.answers[state.round];
    const [x, y] = roundPoints(an[0], an[1]);
    const line = x && y ? 'eşit, ikinize birer puan.' : x || y ? `${players[x ? 0 : 1]} aldı.` : 'ikiniz de varamadınız.';
    draw(container,
      el('div', { class: 'status-line' }, el('strong', {}, `${state.round + 1}. tur: ${line}`)),
      goal(puzzle), legend,
      [0, 1].map((p) => el('div', { class: 'card kk-way' }, el('div', { class: 'col-title' }, `${players[p]}: ${summary(an[p])}`), chips(an[p].path, an[p].done ? 'won' : null))),
      el('div', { class: 'card kk-way' }, el('div', { class: 'col-title' }, `En kısa yollardan biri: ${puzzle.best.length - 1} adım`), chips(puzzle.best, 'won')),
      nextButton(ctx, sendMove, state.round + 1 >= state.rounds ? 'Sonucu gör' : 'Sonraki tur'),
    );
    return null;
  }

  // ---- play
  const mine = state.answers[state.round][viewer];
  if (mine) {
    draw(container,
      el('div', { class: 'status-line' }, el('strong', {}, mine.done ? `Vardın: ${summary(mine)}` : 'Bu turu bıraktın.')),
      el('p', { class: 'hint' }, `${players[opp]} yolunu arıyor…${online ? ` (en çok ${GRACE_MS / 1000} saniyesi kaldı)` : ''}`),
      el('div', { class: 'spinner', 'aria-hidden': 'true' }),
      goal(puzzle), chips(mine.path, mine.done ? 'won' : null), legend,
    );
    return null;
  }
  const links = ctx.links;
  const key = `${state.id}:${viewer}:${state.round}`;
  if (!starts.has(key)) starts.set(key, Date.now());
  let deadline = state.seconds ? starts.get(key) + state.seconds * 1000 : 0;
  const oppDone = !!state.answers[state.round][opp];
  let capped = false;
  if (online && oppDone) {
    if (!caps.has(key)) caps.set(key, Date.now() + GRACE_MS);
    const cap = caps.get(key);
    capped = !deadline || cap + pausedBetween(cap - GRACE_MS) <= deadline + pausedBetween(starts.get(key));
    if (capped) deadline = cap;
  }
  const draft = drafts.get(key) || { path: [puzzle.a], hints: 0, rejects: 0, text: '', note: '', bad: false };
  drafts.set(key, draft);
  let sent = false;
  const submit = () => { if (sent) return; sent = true; sendMove({ type: 'submit', path: draft.path.slice(), hints: draft.hints, rejects: draft.rejects }); };

  const timerBox = el('div');
  let timer = null;
  if (deadline) timer = createTimer(timerBox, { deadline, total: capped ? GRACE_MS : state.seconds * 1000, start: capped ? caps.get(key) - GRACE_MS : starts.get(key), onExpire: submit });
  // no time limit: the countdown that comes when the other player finishes has its place from the start
  else if (online) timerBox.append(el('div', { class: 'timer', style: { visibility: 'hidden' }, 'aria-hidden': 'true' }, el('span', { class: 'timer-text' }, '0:00'), el('div', { class: 'timer-bar' })));

  const nowLine = el('div', { class: 'status-line one' });
  const fill = el('i');
  const gaugeText = el('p', { class: 'hint kk-gauge-text' });
  const note = el('p', { class: 'hint two-lines', 'aria-live': 'polite' });
  const pathBox = el('div');
  const input = el('input', { type: 'text', class: 'input', maxlength: 30, autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'go', placeholder: 'İlgili bir kelime…', 'aria-label': 'Sıradaki kelime', 'data-draft': key });
  input.value = draft.text;
  const undo = el('button', { type: 'button', class: 'btn btn-secondary', onClick: () => { if (draft.path.length > 1) { draft.path.pop(); say('Son adım geri alındı.'); refresh(); } } }, 'Geri al');
  const say = (text, bad = false) => { draft.note = text; draft.bad = bad; };
  const refresh = () => {
    const cur = draft.path[draft.path.length - 1];
    const near = links.linked(cur, puzzle.b);
    const common = links.common(cur, puzzle.b);
    draw(nowLine, el('strong', {}, `${cur} kelimesindesin`));
    // 40 words in common already is a lot: the bar's length follows the square root
    fill.style.width = `${near ? 100 : Math.min(92, Math.round(92 * Math.sqrt(common / 40)))}%`;
    fill.className = near ? 'near' : '';
    gaugeText.textContent = near ? `Hedef yakında: "${puzzle.b}" yazabilirsin.` : common ? `Hedefle ${common} ortak kelimesi var.` : 'Hedefle ortak kelimesi yok.';
    note.textContent = draft.note;
    note.classList.toggle('rejected-note', draft.bad);
    draw(pathBox, chips(draft.path, 'now'));
    undo.disabled = draft.path.length < 2;
  };
  const step = (word) => {
    draft.path.push(word);
    draft.text = ''; input.value = '';
    if (word === puzzle.b || draft.path.length >= MAX_PATH) { say(''); submit(); return; }
    say(`"${word}" kabul.`);
    refresh();
  };
  input.addEventListener('input', () => { draft.text = input.value; });
  const form = el('form', { class: 'kk-form', onSubmit: (e) => {
    e.preventDefault();
    const r = tryWord(links, draft.path, input.value);
    if (r.word) { step(r.word); return; }
    if (r.reject) draft.rejects += 1;
    say(r.error, true);
    refresh();
    input.select();
  } }, input, el('button', { type: 'submit', class: 'btn btn-primary' }, 'Yaz'));
  const hint = () => {
    const w = links.hint(draft.path[draft.path.length - 1], puzzle.b, draft.path);
    if (!w) { say('Buradan gidilecek yeni kelime kalmadı; geri al.', true); refresh(); return; }
    draft.hints += 1;
    say(`İpucu: "${w}" yazabilirsin (1 adım sayıldı).`);
    refresh();
  };
  refresh();
  // a redraw (the other phone finished) replaces the box being typed in: the caret stays where it was
  const old = typeof document !== 'undefined' ? document.activeElement : null;
  const caret = old && old.tagName === 'INPUT' && old.getAttribute('data-draft') === key && typeof old.selectionStart === 'number' ? [old.selectionStart, old.selectionEnd] : null;
  draw(container,
    timerBox,
    goal(puzzle),
    online ? el('p', { class: 'hint rejected-note is-grace' }, oppDone ? `Son ${GRACE_MS / 1000} saniye: ${players[opp]} bitirdi.` : '') : null,
    nowLine,
    el('div', { class: 'kk-gauge', 'aria-hidden': 'true' }, fill),
    gaugeText,
    form,
    note,
    pathBox,
    el('div', { class: 'row', style: { justifyContent: 'center', gap: '8px', marginTop: '10px' } },
      undo,
      el('button', { type: 'button', class: 'btn btn-secondary', onClick: hint }, 'İpucu'),
      el('button', { type: 'button', class: 'btn btn-secondary', onClick: () => { if (confirm('Bu turu bırakmak istiyor musun?')) submit(); } }, 'Bırak'),
    ),
    legend,
  );
  if (caret) queueMicrotask(() => { if (input.isConnected) { input.focus({ preventScroll: true }); try { input.setSelectionRange(caret[0], caret[1]); } catch { /* ignore */ } } });
  return () => { if (timer) timer.stop(); };
}

export default { id: 'kelimeden-kelimeye', meta, setup, applyMove, render, getTurn, getResult };
