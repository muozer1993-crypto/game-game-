// İbre — a scale between two ends ("Ucuz" – "Pahalı") with a hidden spot on it. One player sees the spot
// and gives one clue, the other sets the needle where the clue belongs; the closer, the more points.
// The players are one team: the points are shared, and the game ends with a total, not a winner.
import { el, render as draw } from '../js/ui/dom.js';
import { nextButton } from '../js/ui/next.js';
import { createRng, freshFirst } from '../js/lib/rng.js';
import { lowerTR } from '../js/lib/tr.js';

export const meta = {
  group: 'tanisma',
  name: 'İbre',
  icon: '🧭',
  description: 'İki uç arasında gizli bir yer: biriniz tek ipucu verir, öbürü ibreyi oraya koyar. Puan ortak.',
  rules: [
    'Ekrana iki uç gelir, örneğin "Ucuz" ile "Pahalı". Aradaki gizli yeri yalnız ipucu veren görür ve oraya uyan tek bir ipucu yazar: pahalıya yakınsa "iPhone", ortadaysa "sinema bileti" gibi. Sayı ve uçlardaki kelimeler yasak. Uçlar hoşuna gitmezse "Başka uçlar" ile değiştir.',
    'Öbürü ipucuna bakıp ibreyi koyar. Tam üstü 4, yakını 3 ya da 2 puan; uzağı puan getirmez.',
    'Her turda roller değişir. Rakip değil takımsınız: puan ortaktır, kazanan yoktur; kendi rekorunuzu geçmeye çalışın.',
  ].join('\n'),
  data: ['ibre'],
  handoffNote: 'Gizli yeri yalnız ipucu veren görmeli.',
  settings: [
    { key: 'rounds', label: 'Tur sayısı', type: 'select', default: 8, options: [{ value: 4, label: '4' }, { value: 8, label: '8' }, { value: 12, label: '12' }] },
  ],
};

/** [how far from the spot, on a scale of 0–100; points] */
export const BANDS = [[4, 4], [10, 3], [17, 2]];
export const CLUE_MAX = 40;

export const PAIRS = [
  ['Ucuz', 'Pahalı'], ['Sıkıcı', 'Heyecanlı'], ['Kolay', 'Zor'], ['Sessiz', 'Gürültülü'],
  ['Çocukça', 'Yaşlı işi'], ['Gereksiz', 'Şart'], ['Abartılıyor', 'Kıymeti bilinmiyor'], ['Kötü kokar', 'Güzel kokar'],
  ['Tek başına yapılır', 'Kalabalıkla yapılır'], ['Yazlık', 'Kışlık'], ['Hafif yemek', 'Ağır yemek'], ['Güvenli', 'Tehlikeli'],
  ['Çirkin', 'Güzel'], ['Annen kızar', 'Annen sevinir'], ['Köy işi', 'Şehir işi'], ['Sabah işi', 'Gece işi'],
  ['Kısa sürer', 'Bitmek bilmez'], ['Kötü hediye', 'Harika hediye'], ['Romantik değil', 'Çok romantik'], ['Herkes yapabilir', 'Yetenek ister'],
  ['Unutulur', 'Ömür boyu hatırlanır'], ['Yumuşak', 'Sert'], ['Tatlı', 'Acı'], ['Modası geçmiş', 'Tam moda'],
  ['Az tuzlu', 'Çok tuzlu'], ['Ayıp değil', 'Çok ayıp'], ['İlk buluşmada olmaz', 'İlk buluşmada tam olur'], ['Sakinleştirir', 'Sinir eder'],
  ['Hayvan olsa kedi', 'Hayvan olsa köpek'], ['Kötü film', 'Efsane film'], ['Küçük dert', 'Büyük dert'], ['Az bilinir', 'Herkes bilir'],
  ['Yavaş', 'Hızlı'], ['Küçük', 'Kocaman'], ['Soğuk yenir', 'Sıcak yenir'], ['Ucuz durur', 'Havalı durur'],
  ['Kötü alışkanlık', 'İyi alışkanlık'], ['Zayıf bahane', 'Sağlam bahane'], ['Pazartesi hissi', 'Cuma hissi'], ['Asla yemem', 'Her gün yerim'],
  ['Komik değil', 'Çok komik'], ['Korkutmaz', 'Çok korkutur'], ['Kitabı iyi', 'Filmi iyi'], ['Evde kalınır', 'Dışarı çıkılır'],
  ['Az para kazandırır', 'Çok para kazandırır'], ['Rahatsız', 'Rahat'], ['Temiz', 'Kirli'], ['Sade', 'Gösterişli'],
  ['Yalan', 'Gerçek'], ['Eskiden güzeldi', 'Şimdi daha güzel'], ['Mantık işi', 'Duygu işi'], ['Issız adada işe yaramaz', 'Issız adada hayat kurtarır'],
  ['Doğal', 'Yapay'], ['Kötü süper güç', 'Müthiş süper güç'], ['Şans işi', 'Emek işi'], ['Kaybolsa üzülmem', 'Kaybolsa yıkılırım'],
  ['Uyutur', 'Uyandırır'], ['Düz', 'Karmaşık'], ['Misafire çıkmaz', 'Misafire çıkar'], ['Affedilir', 'Affedilmez'],
];

function fail(msg) {
  throw new Error(msg);
}

export function points(target, guess) {
  const d = Math.abs(target - guess);
  const band = BANDS.find(([reach]) => d <= reach);
  return band ? band[1] : 0;
}

/** What is wrong with a clue for these ends, or ''. */
export function clueError(pair, raw) {
  const clue = String(raw ?? '').trim();
  if (!clue) return 'Önce bir ipucu yaz.';
  if (clue.length > CLUE_MAX) return `İpucu çok uzun (en fazla ${CLUE_MAX} karakter).`;
  if (/[\d%]/.test(clue)) return 'Sayı yasak, başka bir ipucu yaz.';
  const wordsOf = (s) => lowerTR(s).split(/[^\p{L}]+/u);
  const banned = pair.flatMap(wordsOf).filter((w) => w.length > 2);
  const hit = wordsOf(clue).find((w) => banned.includes(w));
  return hit ? `"${hit}" uçlarda geçiyor, başka bir ipucu yaz.` : '';
}

const pairId = (pair) => pair.join('|');

export function setup(options = {}, ctx = {}) {
  const rounds = [4, 8, 12].includes(Number(options.rounds)) ? Number(options.rounds) : 8;
  const seed = Number(options.seed) || 0;
  const rng = createRng(seed || 1);
  const recent = ctx.ibreHistory && typeof ctx.ibreHistory.get === 'function' ? ctx.ibreHistory.get() : [];
  const deck = freshFirst(rng, PAIRS, pairId, recent).map((pair) => ({ pair, target: 4 + Math.round(rng() * 92) }));
  return {
    id: String(options.seed ?? ''),
    rounds,
    first: seed % 2,    // gives the first clue; then in turn
    deck,               // the cards in order; `card` is the one on the table
    card: 0,
    round: 0,
    phase: 'clue',      // clue | guess | compare | over
    clue: '',
    log: [],            // finished rounds: { card, clue, guess, points }
  };
}

export const giverOf = (state) => (state.first + state.round) % 2;
export const total = (state) => state.log.reduce((s, r) => s + r.points, 0);

export function applyMove(state, player, move) {
  if (!move || typeof move !== 'object') fail('Geçersiz hamle');
  if (player !== 0 && player !== 1) fail('Geçersiz oyuncu');
  if (state.phase === 'over') fail('Oyun bitti');
  const giver = giverOf(state);
  const { pair, target } = state.deck[state.card];
  switch (move.type) {
    case 'swap': {
      if (state.phase !== 'clue' || player !== giver) fail('Uçları yalnız ipucu veren değiştirir');
      return { ...state, card: (state.card + 1) % state.deck.length };
    }
    case 'clue': {
      if (state.phase !== 'clue') fail('İpucu verildi');
      if (player !== giver) fail('İpucu sırası sende değil');
      const wrong = clueError(pair, move.text);
      if (wrong) fail(wrong);
      return { ...state, clue: String(move.text).trim(), phase: 'guess' };
    }
    case 'guess': {
      if (state.phase !== 'guess') fail('Şu anda ibre konmaz');
      if (player === giver) fail('İbreyi öbür oyuncu koyar');
      const guess = Number(move.value);
      if (!Number.isFinite(guess) || guess < 0 || guess > 100) fail('Geçersiz yer');
      return { ...state, phase: 'compare', log: state.log.concat({ card: state.card, clue: state.clue, guess, points: points(target, guess) }) };
    }
    case 'next': {
      if (state.phase !== 'compare') fail('Bu tur henüz bitmedi');
      if (state.round + 1 >= state.rounds) return { ...state, phase: 'over' };
      return { ...state, round: state.round + 1, card: (state.card + 1) % state.deck.length, phase: 'clue', clue: '' };
    }
    default:
      fail(`Bilinmeyen hamle: ${move.type}`);
  }
  return state;
}

export function getTurn(state) {
  if (state.phase === 'clue') return { player: giverOf(state), private: true };
  if (state.phase === 'guess') return { player: 1 - giverOf(state), private: false, note: 'İpucu hazır, gizli yer kapandı.' };
  return null;
}

/** A team game: no winner, `together` is what the two reached. */
export function getResult(state) {
  return state.phase === 'over' ? { draw: true, together: `${total(state)} / ${state.rounds * 4} puan` } : null;
}

// ----------------------------------------------------------------- render
const drafts = new Map(); // `${id}:${round}:clue` -> text, `${id}:${round}:guess` -> number
let draftsFor = null;

/** The scale with its two ends; the hidden spot and the needle when they are shown. */
function scale(pair, { target = null, needle = null, slider = null } = {}) {
  const band = (reach, pts) => {
    const from = Math.max(0, target - reach);
    const to = Math.min(100, target + reach);
    return el('i', { class: `ib-band b${pts}`, style: { left: `${from}%`, width: `${to - from}%` } });
  };
  return el('div', { class: 'ib-scale' },
    el('div', { class: 'ib-ends' }, el('span', {}, pair[0]), el('span', {}, pair[1])),
    el('div', { class: 'ib-bar' },
      el('div', { class: 'ib-track' },
        target == null ? null : BANDS.slice().reverse().map(([reach, pts]) => band(reach, pts)),
        needle == null ? null : el('i', { class: 'ib-needle', style: { left: `${needle}%` } })),
      slider));
}

const VERDICT = { 4: 'Tam isabet: 4 puan', 3: 'Çok yakın: 3 puan', 2: 'Yakın: 2 puan', 0: 'Kaçtı: 0 puan' };
const closing = (share) => (share >= 0.8 ? 'Birbirinizin aklını okuyorsunuz.' : share >= 0.55 ? 'Kafalar aynı yöne çalışıyor.' : share >= 0.3 ? 'Arada bir aynı yerdesiniz.' : 'Biriniz sağa, biriniz sola bakıyor.');

export function render(state, viewer, container, sendMove, ctx = {}) {
  if (draftsFor !== state.id) { drafts.clear(); draftsFor = state.id; }
  const players = ctx.players || ['Oyuncu 1', 'Oyuncu 2'];
  const giver = giverOf(state);
  const guesser = 1 - giver;
  const { pair, target } = state.deck[state.card];
  if (ctx.ibreHistory && typeof ctx.ibreHistory.add === 'function') ctx.ibreHistory.add([pairId(pair)]);
  const legend = el('div', { class: 'c4-legend' }, el('span', {}, `Ortak puan: ${total(state)}`), el('span', { class: 'muted' }, `${state.round + 1}. tur / ${state.rounds}`));
  const title = (text) => el('div', { class: 'status-line' }, el('strong', {}, text));
  const clueView = el('div', { class: 'ib-clue' }, state.clue);

  if (state.phase === 'over') {
    const sum = total(state);
    draw(container,
      title(`Birlikte ${sum} / ${state.rounds * 4} puan`),
      el('p', { class: 'hint' }, closing(sum / (state.rounds * 4))),
      el('div', { class: 'is-rounds' }, state.log.map((r) => el('div', { class: 'is-round card' },
        el('span', { class: 'ib-log' }, el('strong', {}, r.clue), el('span', { class: 'muted' }, state.deck[r.card].pair.join(' – '))),
        el('strong', { class: 'ib-pts' }, String(r.points))))),
    );
    return null;
  }

  if (state.phase === 'compare') {
    const last = state.log[state.log.length - 1];
    draw(container,
      title(VERDICT[last.points]),
      clueView,
      scale(pair, { target, needle: last.guess }),
      el('p', { class: 'hint two-lines' }, last.points ? `Çizgi ${players[guesser]} oyuncusunun koyduğu yer.` : `${players[giver]}, "${last.clue}" derken ne düşündüğünü anlat.`),
      legend,
      nextButton(ctx, sendMove, state.round + 1 >= state.rounds ? 'Sonucu gör' : 'Sonraki tur'),
    );
    return null;
  }

  if (state.phase === 'clue') {
    if (viewer !== giver) {
      draw(container, title(`${players[giver]} ipucu düşünüyor…`), scale(pair), el('p', { class: 'hint' }, 'İpucu gelince ibreyi sen koyacaksın.'), legend);
      return null;
    }
    const key = `${state.id}:${state.round}:clue`;
    const input = el('input', { type: 'text', class: 'input', id: 'ib-clue-input', maxlength: CLUE_MAX, autocomplete: 'off', value: drafts.get(key) || '', placeholder: 'Tek bir ipucu…', onInput: (e) => drafts.set(key, e.target.value) });
    const note = el('p', { class: 'hint two-lines rejected-note', 'aria-live': 'polite' });
    draw(container,
      title(`${players[giver]}, gizli yer burada`),
      scale(pair, { target }),
      el('form', { onSubmit: (e) => {
        e.preventDefault();
        const wrong = clueError(pair, input.value);
        note.textContent = wrong;
        if (wrong) { input.focus(); return; }
        sendMove({ type: 'clue', text: input.value.trim() });
      } },
      el('div', { class: 'field' }, el('label', { for: 'ib-clue-input' }, 'Renkli yere uyan bir ipucu yaz'), input),
      el('div', { class: 'row', style: { gap: '8px' } },
        el('button', { type: 'submit', class: 'btn btn-primary' }, 'İpucunu ver'),
        el('button', { type: 'button', class: 'btn btn-secondary', onClick: () => sendMove({ type: 'swap' }) }, 'Başka uçlar'))),
      note,
      legend,
    );
    return null;
  }

  // ---- guess
  if (viewer !== guesser) {
    draw(container, title(`${players[guesser]} ibreyi koyuyor…`), clueView, scale(pair, { target }), legend);
    return null;
  }
  const key = `${state.id}:${state.round}:guess`;
  const slider = el('input', { type: 'range', class: 'ib-slider', min: 0, max: 100, step: 0.5, 'aria-label': `İbrenin yeri: solda ${pair[0]}, sağda ${pair[1]}`, onInput: (e) => drafts.set(key, Number(e.target.value)) });
  slider.value = String(drafts.get(key) ?? 50);
  draw(container,
    title(`${players[guesser]}, bu nereye düşer?`),
    clueView,
    scale(pair, { slider }),
    el('p', { class: 'hint' }, 'İbreyi kaydır, yerini bulunca bırak.'),
    el('button', { type: 'button', class: 'btn btn-primary btn-big btn-block', onClick: () => sendMove({ type: 'guess', value: Number(slider.value) }) }, 'Buraya koyuyorum'),
    legend,
  );
  return null;
}

export default { id: 'ibre', meta, setup, applyMove, render, getTurn, getResult };
