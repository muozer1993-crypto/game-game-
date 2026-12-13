// Gizli Kelime — each player holds a secret word for the opponent; players take turns
// guessing. Feedback is either Wordle colours or "+n −m" counts. The same core also
// powers Gizli Sayı (4 distinct digits) via createGame({ kind: 'number' }).
//
// Secrets never leave the owner's device: the `setSecret` move carries the word in a
// `secret` field that the session strips before sending; guesses are scored on the
// owner's device by autoMove(), which sends only the result.
import { el, render as draw, keysIntoView, toast } from '../js/ui/dom.js';
import { createKeyboard } from '../js/ui/keyboard.js';
import { normalizeWord, isTurkishWord, upperTR, nameSuffix } from '../js/lib/tr.js';
import { toggled, carried, checkObjection } from '../js/lib/objections.js';
import { unlistedMark, objectionList } from '../js/ui/disputes.js';
import { nextButton } from '../js/ui/next.js';
import { announce } from '../js/ui/a11y.js';

// ----------------------------------------------------------------- scoring
/** Wordle marks with the standard rule for repeated letters. */
export function scoreWordle(secret, guess) {
  const s = [...secret];
  const g = [...guess];
  const marks = new Array(g.length).fill('absent');
  const remaining = {};
  for (let i = 0; i < g.length; i++) {
    if (g[i] === s[i]) marks[i] = 'correct';
    else remaining[s[i]] = (remaining[s[i]] || 0) + 1;
  }
  for (let i = 0; i < g.length; i++) {
    if (marks[i] === 'correct') continue;
    if (remaining[g[i]] > 0) { marks[i] = 'present'; remaining[g[i]]--; }
  }
  return marks;
}

/** Classic "+n −m": n right letters in the right place, m right letters in the wrong place. */
export function scorePlusMinus(secret, guess) {
  const marks = scoreWordle(secret, guess);
  return {
    plus: marks.filter((m) => m === 'correct').length,
    minus: marks.filter((m) => m === 'present').length,
  };
}

export function isSolved(result, length) {
  if (!result) return false;
  if (Array.isArray(result)) return result.length === length && result.every((m) => m === 'correct');
  return result.plus === length;
}

/** Keyboard colouring from a list of scored Wordle guesses (correct > present > absent). */
export function keyStates(guesses) {
  const rank = { absent: 1, present: 2, correct: 3 };
  const out = {};
  for (const g of guesses) {
    if (!Array.isArray(g.result)) continue;
    [...g.word].forEach((ch, i) => {
      const m = g.result[i];
      if (!out[ch] || rank[m] > rank[out[ch]]) out[ch] = m;
    });
  }
  return out;
}

export function randomNumberSecret(length = 4, rnd = Math.random) {
  const digits = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
  for (let i = digits.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [digits[i], digits[j]] = [digits[j], digits[i]];
  }
  if (digits[0] === '0') [digits[0], digits[1]] = [digits[1], digits[0]];
  return digits.slice(0, length).join('');
}

function fail(msg) {
  throw new Error(msg);
}

// ----------------------------------------------------------------- game factory
/**
 * @param {object} cfg
 * @param {'word'|'number'} cfg.kind
 * @param {string} cfg.id
 * @param {object} cfg.meta
 */
const MARK_TEXT = { correct: 'doğru yerde', present: 'var ama yeri yanlış', absent: 'yok' };

/**
 * A guess and its score in words, for screen readers: "KALEM: K doğru yerde, A var ama yeri yanlış,
 * L yok, …" (+/− scoring: "KALEM: 2 doğru yerde, 1 yanlış yerde"; not scored yet: "KALEM: puanlanıyor").
 */
export function feedbackWords(word, result, show = upperTR) {
  const chars = [...(word || '')];
  if (Array.isArray(result)) return `${show(word)}: ${chars.map((ch, i) => `${show(ch)} ${MARK_TEXT[result[i]] || ''}`.trim()).join(', ')}`;
  if (result) return `${show(word)}: ${result.plus} doğru yerde, ${result.minus} yanlış yerde`;
  return `${show(word)}: puanlanıyor`;
}

export function createGame(cfg) {
  const kind = cfg.kind;
  const isNumber = kind === 'number';
  // noun forms for messages: nominative, accusative, "your ...", genitive
  const N = isNumber
    ? { nom: 'sayı', acc: 'sayıyı', my: 'sayın', gen: 'sayının' }
    : { nom: 'kelime', acc: 'kelimeyi', my: 'kelimen', gen: 'kelimenin' };
  // what the viewer has typed but not sent yet; a re-render (e.g. the opponent's move
  // arriving online) must not wipe it
  const drafts = new Map();
  let draftsFor = null; // state.id the drafts belong to

  function validateWord(state, raw, ctx, what, unlisted = false) {
    const word = isNumber ? String(raw || '').trim() : normalizeWord(raw || '');
    if (!word) fail(isNumber ? 'Bir sayı yaz' : 'Bir kelime yaz');
    if (word.length !== state.length) fail(`${state.length} ${isNumber ? 'haneli' : 'harfli'} olmalı`);
    if (isNumber) {
      if (!/^[0-9]+$/.test(word)) fail('Yalnızca rakam kullanılabilir');
      if (new Set(word).size !== word.length) fail('Rakamlar birbirinden farklı olmalı');
      if (word[0] === '0') fail('Sayı 0 ile başlayamaz');
    } else {
      if (!isTurkishWord(word)) fail('Yalnızca Türkçe harfler kullanılabilir');
      // The sending device validated against its own list; do not re-check remote moves,
      // so that two devices with different list versions never diverge.
      // A word the list does not have goes through only when the player said so: the move then says
      // it is unlisted, the word is marked and the opponent may object to it at the end.
      if (ctx.dict && !ctx.remote && !unlisted && !ctx.dict.has(word)) fail(what === 'secret' ? 'Bu kelime listede yok; listeden bir kelime seç' : 'Kelime listesinde yok');
    }
    return word;
  }

  function setup(options = {}) {
    const length = isNumber ? 4 : Math.min(6, Math.max(4, Number(options.length) || 5));
    const maxGuesses = Number(options.maxGuesses);
    return {
      kind,
      id: String(options.seed ?? ''), // new every game (app passes a fresh seed)
      length,
      feedback: isNumber ? 'plusminus' : (options.feedback === 'plusminus' ? 'plusminus' : 'wordle'),
      // manual: each player types a secret for the opponent; random: one random secret each;
      // shared: both players hunt the same random secret, held by player 0's device
      secretMode: ['manual', 'random', 'shared'].includes(options.secretMode) ? options.secretMode : 'manual',
      shared: options.secretMode === 'shared',
      maxGuesses: Number.isFinite(maxGuesses) && maxGuesses > 0 ? maxGuesses : 0,
      phase: 'secret', // secret | play | over
      ready: [false, false],
      secrets: [null, null],   // only known on the owner's device (both in single-phone mode)
      guesses: [[], []],       // guesses[p] = [{ word, result }] — result null until scored
      solved: [null, null],    // number of guesses it took, or null
      gaveUp: null,
      revealed: [null, null],
      unlistedSecret: [false, false], // a secret the word list does not have (the opponent may object at the end)
      review: false,           // over, and the objections to unlisted words are being made
      objected: [],            // `s${owner}` (a secret) or `g${owner}:${index}` (a guess) objected to
    };
  }

  /** Secrets and guesses the word list does not have, as objection items. */
  function reviewItems(state) {
    const items = [];
    for (const p of [0, 1]) {
      if (state.unlistedSecret && state.unlistedSecret[p]) items.push({ id: `s${p}`, owner: p, word: state.secrets[p] || state.revealed[p] || '…', detail: `tuttuğu ${N.nom}` });
    }
    // a word both players tried "yine de" counts as accepted by both: neither may object to it
    // (the guesses are known on both phones, so both list the same items)
    const tried = [0, 1].map((p) => new Set(state.guesses[p].filter((g) => g.unlisted).map((g) => g.word)));
    for (const p of [0, 1]) {
      state.guesses[p].forEach((g, i) => { if (g.unlisted && !tried[1 - p].has(g.word)) items.push({ id: `g${p}:${i}`, owner: p, word: g.word, detail: `${i + 1}. tahmini` }); });
    }
    return items;
  }

  /** The game is over: objections first if anyone used a word the list does not have. */
  const toOver = (state) => ({ ...state, phase: 'over', review: reviewItems(state).length > 0 });
  const ownerOfItem = (id) => Number(String(id).slice(1, 2));

  /** Which player's device holds the secret that guesser `g` is hunting. */
  const ownerOf = (state, g) => (state.shared ? 0 : 1 - g);

  const pendingOf = (state, p) => {
    const list = state.guesses[p];
    const last = list[list.length - 1];
    return last && last.result == null ? list.length - 1 : -1;
  };

  function whoseTurn(state) {
    const [n0, n1] = [state.guesses[0].length, state.guesses[1].length];
    return n0 > n1 ? 1 : 0;
  }

  function checkOver(state) {
    const [n0, n1] = [state.guesses[0].length, state.guesses[1].length];
    if (pendingOf(state, 0) >= 0 || pendingOf(state, 1) >= 0) return state;
    // shared word: both see every guess, so the first to find it wins at once (the other could
    // otherwise just copy the answer off the screen to draw)
    if (state.shared && (state.solved[0] != null || state.solved[1] != null)) return toOver(state);
    if (n0 !== n1) return state;
    const anySolved = state.solved[0] != null || state.solved[1] != null;
    const exhausted = state.maxGuesses > 0 && n0 >= state.maxGuesses;
    if (anySolved || exhausted) return toOver(state);
    return state;
  }

  function applyMove(state, player, move, ctx = {}) {
    if (!move || typeof move !== 'object') fail('Geçersiz hamle');
    switch (move.type) {
      case 'setSecret': {
        if (state.phase !== 'secret') fail(`Gizli ${N.nom} artık değiştirilemez`);
        if (state.shared && player !== 0) fail(`Ortak ${N.acc} oyunu kuran seçer`);
        if (state.ready[player]) fail(`Gizli ${N.my} zaten hazır`);
        const secrets = state.secrets.slice();
        const unlisted = !isNumber && !state.shared && !!move.unlisted;
        if (move.secret && move.secret.word != null) {
          secrets[player] = validateWord(state, move.secret.word, ctx, 'secret', unlisted);
        }
        const ready = state.shared ? [true, true] : state.ready.slice();
        ready[player] = true;
        const unlistedSecret = (state.unlistedSecret || [false, false]).slice();
        unlistedSecret[player] = unlisted;
        const next = { ...state, secrets, ready, unlistedSecret };
        if (ready[0] && ready[1]) next.phase = 'play';
        return next;
      }
      case 'guess': {
        if (state.phase !== 'play') fail('Şu anda tahmin yapılamaz');
        if (player !== whoseTurn(state)) fail('Sıra sende değil');
        if (pendingOf(state, player) >= 0) fail('Önceki tahmin puanlanıyor');
        if (pendingOf(state, 1 - player) >= 0) fail('Rakibin tahmini puanlanıyor');
        if (state.maxGuesses > 0 && state.guesses[player].length >= state.maxGuesses) fail('Tahmin hakkın bitti');
        const unlisted = !isNumber && !!move.unlisted;
        const word = validateWord(state, move.word, ctx, 'guess', unlisted);
        if (state.guesses[player].some((g) => g.word === word)) fail('Bunu zaten denedin');
        const guesses = state.guesses.map((l) => l.slice());
        guesses[player].push(unlisted ? { word, result: null, unlisted: true } : { word, result: null });
        return { ...state, guesses };
      }
      case 'feedback': {
        if (state.phase !== 'play') fail('Oyun bu aşamada değil');
        const g = move.guesser;
        if (g !== 0 && g !== 1) fail('Geçersiz hamle');
        if (player !== ownerOf(state, g)) fail(`Puanı ${N.gen} sahibi verir`);
        const idx = pendingOf(state, g);
        if (idx < 0 || idx !== move.index) fail('Puanlanacak tahmin yok');
        const result = move.result;
        const valid = state.feedback === 'wordle'
          ? Array.isArray(result) && result.length === state.length && result.every((m) => ['correct', 'present', 'absent'].includes(m))
          : result && Number.isInteger(result.plus) && Number.isInteger(result.minus) && result.plus >= 0 && result.minus >= 0 && result.plus + result.minus <= state.length;
        if (!valid) fail('Geçersiz puan');
        const guesses = state.guesses.map((l) => l.slice());
        const hit = isSolved(result, state.length);
        // the guess that finds the word is the hunted word itself: a made-up secret is disputed through
        // the secret, never by its own holder objecting to the guess that found it
        guesses[g][idx] = hit ? { word: guesses[g][idx].word, result } : { ...guesses[g][idx], result };
        const solved = state.solved.slice();
        if (hit) solved[g] = idx + 1;
        return checkOver({ ...state, guesses, solved });
      }
      case 'giveup': {
        if (state.phase !== 'play') fail('Şu anda pes edilemez');
        if (player !== whoseTurn(state)) fail('Sıra sende değil');
        return toOver({ ...state, gaveUp: player });
      }
      case 'object': {
        if (state.phase !== 'over' || !state.review) fail('İtiraz oyun bitince yapılır');
        const item = reviewItems(state).find((it) => it.id === move.id);
        checkObjection(item, player, ctx);
        return { ...state, objected: toggled(state.objected, item.id, !!move.on) };
      }
      case 'next': { // closes the objections; they travel with the move as the presser saw them
        if (state.phase !== 'over' || !state.review) fail('Önce oyun bitsin');
        const objected = carried(move.objected, reviewItems(state).map((it) => it.id), state.objected || []);
        return { ...state, objected, review: false };
      }
      case 'reveal': {
        if (state.phase !== 'over') fail(`Oyun bitmeden ${N.nom} açıklanamaz`);
        if (state.revealed[player] != null) return state;
        const revealed = state.revealed.slice();
        revealed[player] = String(move.word);
        return { ...state, revealed };
      }
      default:
        fail(`Bilinmeyen hamle: ${move.type}`);
    }
    return state;
  }

  function autoMove(state, player, ctx = {}) {
    if (state.phase === 'secret') {
      if (state.ready[player] || state.secretMode === 'manual') return null;
      if (state.shared && player !== 0) return null;
      let word;
      if (isNumber) word = randomNumberSecret(state.length);
      else {
        const pool = ctx.common && ctx.common[String(state.length)];
        if (!pool || !pool.length) return null;
        word = pool[Math.floor(Math.random() * pool.length)];
      }
      return { type: 'setSecret', secret: { word } };
    }
    if (state.phase === 'play') {
      if (!state.secrets[player]) return null;
      for (const g of [0, 1]) {
        if (ownerOf(state, g) !== player) continue;
        const idx = pendingOf(state, g);
        if (idx < 0) continue;
        const guess = state.guesses[g][idx].word;
        const result = state.feedback === 'wordle'
          ? scoreWordle(state.secrets[player], guess)
          : scorePlusMinus(state.secrets[player], guess);
        return { type: 'feedback', guesser: g, index: idx, result };
      }
      return null;
    }
    if (state.phase === 'over') {
      if (state.revealed[player] == null && state.secrets[player]) return { type: 'reveal', word: state.secrets[player] };
    }
    return null;
  }

  function getTurn(state) {
    if (state.phase === 'secret') {
      const p = state.ready[0] ? (state.ready[1] ? null : 1) : 0;
      // typed secrets: on two phones both type at once, so the host locking in first is no turn
      // passing to the guest (no buzz, no tap guard mid-word); one phone still hands over (private)
      const manual = state.secretMode === 'manual';
      return p == null ? null : { player: p, private: manual, simultaneous: manual };
    }
    if (state.phase === 'play') return { player: whoseTurn(state), private: false };
    return null;
  }

  function getResult(state) {
    if (state.phase !== 'over' || state.review) return null;
    // whoever used a word that was objected to loses (both: a draw), whatever else happened
    const faults = [0, 1].map((p) => (state.objected || []).some((id) => ownerOfItem(id) === p));
    if (faults[0] && faults[1]) return { draw: true };
    if (faults[0] || faults[1]) return { winner: faults[0] ? 1 : 0 };
    if (state.gaveUp != null) return { winner: 1 - state.gaveUp, gaveUp: state.gaveUp }; // the end panel says who gave up
    const [a, b] = state.solved;
    if (a != null && b != null) return { draw: true };
    if (a != null) return { winner: 0 };
    if (b != null) return { winner: 1 };
    return { draw: true };
  }

  // --------------------------------------------------------------- render
  const layout = isNumber ? 'digits' : 'tr';
  const unit = isNumber ? 'rakam' : 'harf';
  const show = (w) => (isNumber ? w : upperTR(w));

  function tileRow(word, result, length, { small = false, pending = false } = {}) {
    const chars = [...(word || '')];
    const tiles = [];
    for (let i = 0; i < length; i++) {
      const ch = chars[i] || '';
      const mark = Array.isArray(result) ? result[i] : '';
      tiles.push(el('span', {
        class: `tile ${small ? 'small' : ''} ${ch ? 'filled' : ''} ${mark}`,
        'aria-label': ch ? `${show(ch)}${mark ? `, ${MARK_TEXT[mark]}` : ''}` : null,
      }, show(ch)));
    }
    const hasPm = (result && !Array.isArray(result)) || (pending && currentFeedback === 'plusminus');
    // a guess (scored or on its way) is named as a whole: its letters and what each one got
    const label = word && (result || pending) ? feedbackWords(word, result, show) : null;
    const row = el('div', { class: `tile-row ${small ? 'compact' : ''} ${pending ? 'pending-row' : ''} ${hasPm ? 'with-pm' : ''}`, role: label ? 'group' : null, 'aria-label': label }, tiles);
    if (result && !Array.isArray(result)) {
      row.append(el('span', { class: 'pm' },
        el('span', { class: 'pm-plus' }, `+${result.plus}`), ' ',
        el('span', { class: 'pm-minus' }, `−${result.minus}`)));
    } else if (pending) {
      row.append(el('span', { class: 'pm muted' }, '…'));
    }
    return row;
  }

  let currentFeedback = 'wordle'; // set by render()/board() so tileRow can size +/- rows

  /**
   * A word the list does not have: the first Enter shows `text(word)` and returns null, the second
   * (same word) returns true, so the word goes out marked; a listed word (or any number) returns false.
   */
  // verb: what the second ↵ does ('seçmek' for the secret, 'denemek' for a guess), for the warning up top
  function unlistedConfirm(ctx, length, text, key, typedNow, verb = 'denemek') {
    const memo = `warn:${key}`; // kept in drafts: a redraw (the other phone's move) must not undo the warning
    let warned = drafts.get(memo) ?? null;
    const note = el('p', { class: 'hint rejected-note', hidden: true });
    if (warned !== null && warned === normalizeWord(typedNow || '')) { note.textContent = text(warned); note.hidden = false; } else warned = null;
    return {
      note,
      clear() { if (warned !== null) { warned = null; drafts.delete(memo); note.hidden = true; } },
      /**
       * `tried`: guesses already made; a repeat is not warned about but sent as it was (unlisted),
       * so the game refuses it at once with the real reason ("Bunu zaten denedin")
       */
      check(raw, tried = []) {
        if (isNumber || !ctx.dict) return false;
        const word = normalizeWord(raw || '');
        if (word.length !== length || !isTurkishWord(word) || ctx.dict.has(word)) return false;
        if (tried.some((g) => g.word === word)) return true;
        if (warned === word) return true;
        warned = word;
        drafts.set(memo, word);
        note.textContent = text(word);
        note.hidden = false;
        // the note sits below the keyboard, out of sight on a short phone: say it at the top too
        toast(`${show(word)} listede yok: yine de ${verb} için tekrar ↵`, { kind: 'error', duration: 3500, top: true });
        return null;
      },
    };
  }

  function board(guesses, state, opts = {}) {
    currentFeedback = state.feedback;
    const rows = guesses.map((g) => {
      const row = tileRow(g.word, g.result, state.length, { small: opts.small, pending: g.result == null });
      if (g.unlisted) row.append(unlistedMark()); // a guess the list does not have: open to an objection
      return row;
    });
    if (!rows.length) rows.push(el('p', { class: 'hint' }, 'Henüz tahmin yok.'));
    return el('div', { class: 'tiles' }, rows);
  }

  let seenScored = null; // how many guesses of each player were scored when this device last drew the game

  function render(state, viewer, container, sendMove, ctx = {}) {
    const players = ctx.players || ['Oyuncu 1', 'Oyuncu 2'];
    const online = ctx.mode === 'online';
    const opp = 1 - viewer;
    const cleanups = [];
    const you = (p) => (p === viewer ? 'Sen' : players[p]);
    currentFeedback = state.feedback;
    if (draftsFor !== state.id) { drafts.clear(); draftsFor = state.id; }

    // ---- secret phase
    if (state.phase === 'secret') {
      if (state.shared && viewer !== 0) {
        draw(container,
          el('div', { class: 'status-line' }, el('span', { class: 'muted' }, `Ortak ${isNumber ? 'sayı' : 'kelime'} seçiliyor…`)),
          el('div', { class: 'spinner', 'aria-hidden': 'true' }),
        );
        return null;
      }
      if (state.ready[viewer]) {
        drafts.delete(`secret:${viewer}`);
        draw(container,
          el('div', { class: 'status-line' }, el('strong', {}, `Gizli ${N.my} hazır.`)),
          el('p', { class: 'hint' }, `${players[opp]} gizli ${isNumber ? 'sayısını' : 'kelimesini'} seçiyor…`),
          el('div', { class: 'spinner', 'aria-hidden': 'true' }),
        );
        return null;
      }
      if (state.secretMode !== 'manual') {
        draw(container, el('p', { class: 'hint' }, `${isNumber ? 'Rastgele sayı seçilemedi.' : 'Yaygın kelime listesi yüklenemediği için gizli kelime seçilemedi.'} Ayarlardan "Herkes rakibine seçsin" seçeneğini dene.`));
        return null;
      }
      const draftKey = `secret:${viewer}`;
      let typed = (drafts.get(draftKey) || '').slice(0, state.length);
      const rowBox = el('div', { class: 'tiles' });
      const drawRow = () => { drafts.set(draftKey, typed); draw(rowBox, tileRow(typed, null, state.length)); };
      drawRow();
      const warn = unlistedConfirm(ctx, state.length, (w) => `${show(w)} kelime listesinde yok. Yine de seçmek için tekrar ↵ bas: işaretli kalır, oyun bitince ${players[opp]} itiraz ederse kaybedersin.`, draftKey, typed, 'seçmek');
      const kbBox = el('div');
      const kb = createKeyboard(kbBox, {
        layout,
        onKey: (k) => { if (typed.length < state.length) { typed += k; drawRow(); warn.clear(); } },
        onBackspace: () => { typed = typed.slice(0, -1); drawRow(); warn.clear(); },
        onEnter: () => {
          const unlisted = warn.check(typed);
          if (unlisted === null) return; // warned: the next Enter holds it
          sendMove(unlisted ? { type: 'setSecret', unlisted: true, secret: { word: typed } } : { type: 'setSecret', secret: { word: typed } });
        },
      });
      cleanups.push(() => kb.destroy());
      draw(container,
        el('div', { class: 'status-line' }, el('strong', {}, `${players[viewer]}, ${players[opp]} için gizli ${isNumber ? 'bir sayı' : 'bir kelime'} seç`)),
        el('p', { class: 'hint' }, isNumber
          ? 'Rakamları birbirinden farklı 4 haneli bir sayı. Rakibin bunu bulmaya çalışacak.'
          : `${state.length} harfli bir kelime (listede yoksa iki kez onaylarsın). Rakibin bunu bulmaya çalışacak.`),
        rowBox,
        kbBox,
        warn.note,
      );
      return () => cleanups.forEach((fn) => fn());
    }

    // ---- over
    if (state.phase === 'over') {
      drafts.clear();
      const mySecret = state.secrets[viewer] || state.revealed[viewer];
      const oppSecret = state.secrets[opp] || state.revealed[opp];
      const lines = [];
      if (state.gaveUp != null) lines.push(`${players[state.gaveUp]} pes etti.`);
      else {
        for (const p of [0, 1]) {
          lines.push(state.solved[p] != null ? `${players[p]} ${state.solved[p]}. tahminde buldu.` : `${players[p]} bulamadı.`);
        }
      }
      const items = reviewItems(state);
      const objected = state.objected || [];
      if (objected.length) {
        const faulty = [0, 1].filter((p) => objected.some((id) => ownerOfItem(id) === p));
        if (!state.review) lines.push(faulty.length === 2 ? 'İkinizin de kelimesine itiraz edildi: berabere.' : `${nameSuffix(players[faulty[0]], 'in')} kelimesine itiraz edildi: ${players[1 - faulty[0]]} kazandı.`);
      }
      const reviewNow = () => {
        if (!objected.length) return 'Şu an itiraz yok.';
        const faulty = [0, 1].filter((p) => objected.some((id) => ownerOfItem(id) === p));
        return `Şu anki itirazlarla ${faulty.length === 2 ? 'berabere' : `${players[1 - faulty[0]]} kazanır`}.`;
      };
      const objections = items.length ? [
        objectionList({
          items, objected, players, viewer, online, sendMove: state.review ? sendMove : null,
          effect: state.review
            ? `Listede olmayan (?) bir kelime sence geçersizse itiraz et: itiraz edilen kelimeyi kullanan kaybeder (ikinizinkine de itiraz edilirse berabere).${online ? ' Sonra odayı kuran sonucu açar.' : ''}`
            : null,
        }),
        state.review ? nextButton(ctx, sendMove, 'Sonucu gör', { move: () => ({ type: 'next', objected: state.objected }), waitForPeer: items.some((it) => it.owner === 0) }) : null,
      ] : null;
      const sharedSecret = state.secrets[0] || state.revealed[0];
      draw(container,
        el('div', { class: 'status-line' }, el('strong', {}, state.review ? `${lines.join(' ')} Önce itirazlar:` : lines.join(' ')),
          // before "Sonucu gör": what the objections so far give, in a line that is there from the start
          state.review ? el('div', { class: 'muted review-now' }, reviewNow()) : null),
        objections,
        state.shared
          ? el('div', { class: 'reveal' },
            el('div', { class: 'muted' }, `Ortak ${isNumber ? 'sayı' : 'kelime'}:`),
            el('div', { class: 'word' }, sharedSecret ? show(sharedSecret) : '…'))
          : el('div', { class: 'reveal' },
            el('div', { class: 'muted' }, `${nameSuffix(players[opp], 'in')} tuttuğu ${isNumber ? 'sayı' : 'kelime'} (senin aradığın):`),
            el('div', { class: 'word' }, oppSecret ? show(oppSecret) : '…'),
            el('div', { class: 'muted', style: { marginTop: '8px' } }, 'Senin tuttuğun:'),
            el('div', { class: 'word' }, mySecret ? show(mySecret) : '…'),
          ),
        el('div', { class: 'two-col' },
          el('div', {}, el('div', { class: 'col-title' }, `${you(viewer)} (${state.guesses[viewer].length})`), board(state.guesses[viewer], state, { small: true })),
          el('div', {}, el('div', { class: 'col-title' }, `${you(opp)} (${state.guesses[opp].length})`), board(state.guesses[opp], state, { small: true })),
        ),
      );
      return null;
    }

    // ---- play
    const turn = whoseTurn(state);
    const mine = viewer === turn;
    const myPending = pendingOf(state, viewer) >= 0;
    const myGuesses = state.guesses[viewer];
    const oppGuesses = state.guesses[opp];
    const left = state.maxGuesses ? state.maxGuesses - myGuesses.length : null;

    drafts.delete('secret:0');
    drafts.delete('secret:1');
    const draftKey = `play:${viewer}:${myGuesses.length}`;
    let typed = mine && !myPending ? (drafts.get(draftKey) || '') : '';
    const currentRow = el('div', { class: 'tiles' });
    const drawCurrent = () => {
      drafts.set(draftKey, typed);
      if (mine && !myPending) draw(currentRow, tileRow(typed, null, state.length));
      // not this player's turn: the row keeps its room, so the keyboard does not drop when the turn comes back
      else draw(currentRow, el('div', { style: { visibility: 'hidden' }, 'aria-hidden': 'true' }, tileRow('', null, state.length)));
    };
    drawCurrent();

    const warn = unlistedConfirm(ctx, state.length, (w) => `${show(w)} kelime listesinde yok. Yine de denemek için tekrar ↵ bas: işaretli kalır, oyun bitince ${players[opp]} itiraz ederse kaybedersin.`, draftKey, typed);
    const kbBox = el('div');
    const kb = createKeyboard(kbBox, {
      layout,
      onKey: (k) => { if (!mine || myPending) return; if (typed.length < state.length) { typed += k; drawCurrent(); warn.clear(); } },
      onBackspace: () => { if (!mine || myPending) return; typed = typed.slice(0, -1); drawCurrent(); warn.clear(); },
      onEnter: () => {
        if (!mine || myPending) return;
        const unlisted = warn.check(typed, myGuesses);
        if (unlisted === null) return;
        sendMove(unlisted ? { type: 'guess', word: typed, unlisted: true } : { type: 'guess', word: typed });
      },
    });
    kb.setDisabled(!mine || myPending);
    // in shared mode both players hunt the same word, so the opponent's clues count too
    if (state.feedback === 'wordle') kb.setKeyStates(keyStates(state.shared ? myGuesses.concat(oppGuesses) : myGuesses));
    cleanups.push(() => kb.destroy());

    // On a shared phone the previous player's scored row would otherwise vanish the moment
    // the turn passes, so show the opponent's last guess up top.
    const lastOpp = oppGuesses.length ? oppGuesses[oppGuesses.length - 1] : null;
    const oppSolved = state.solved[opp] != null;
    const mySolved = state.solved[viewer] != null;
    const lastChance = oppSolved && !mySolved && mine;

    // the "last guess" news goes in the status line (two lines of room) and below the keyboard:
    // nothing new appears above the board, so the keys do not drop when that turn comes
    let status;
    if (myPending) status = el('span', { class: 'muted' }, 'Tahminin puanlanıyor…');
    else if (lastChance) status = el('strong', {}, `Son tahminin, ${players[viewer]}!`);
    else if (mine) status = el('strong', {}, `Sıra sende, ${players[viewer]}: ${myGuesses.length + 1}. tahmin${left != null ? ` (${left} hak)` : ''}`);
    else if (mySolved) status = el('strong', {}, `Buldun! ${players[opp]} son tahminini yapıyor…`);
    else status = el('span', { class: 'muted' }, `${players[turn]} tahmin ediyor…`);
    const lastChanceNote = lastChance ? el('p', { class: 'hint notice' }, `${players[opp]} ${N.acc} buldu. Bu son tahminin: bulursan berabere, bulamazsan kaybedersin.`) : null;
    const notices = [];
    if (!state.shared && state.unlistedSecret && state.unlistedSecret[opp]) notices.push(el('p', { class: 'hint' }, unlistedMark(), ` ${nameSuffix(players[opp], 'in')} tuttuğu kelime listede yok: oyun bitince itiraz edebilirsin.`));
    if (!state.shared && state.unlistedSecret && state.unlistedSecret[viewer]) notices.push(el('p', { class: 'hint' }, unlistedMark(), ` Tuttuğun kelime listede yok: oyun bitince ${players[opp]} itiraz edebilir.`));
    const lastOppView = !online && lastOpp && lastOpp.result
      ? el('div', { class: 'last-opp' },
        el('div', { class: 'col-title' }, `${nameSuffix(players[opp], 'in')} son tahmini`),
        el('div', { class: 'tiles' }, tileRow(lastOpp.word, lastOpp.result, state.length, { small: true })))
      : null;

    // the list stays open across redraws (the other phone's guess arriving): closing by itself would
    // shrink the page and move the keyboard just as the turn comes back
    const openKey = `oppOpen:${viewer}`;
    const oppDetails = el('details', { class: 'rules', open: !!drafts.get(openKey), onToggle: (e) => { if (e.target.open) drafts.set(openKey, true); else drafts.delete(openKey); } },
      el('summary', {}, `${players[opp]} — tahminleri (${oppGuesses.length})`),
      board(oppGuesses, state, { small: true }),
    );

    draw(container,
      // two lines of room: "Sıra sende, <name>: …" wraps on a narrow phone, "… tahmin ediyor…" does not,
      // and the keyboard must not drop when the turn comes back
      el('div', { class: 'status-line two' }, status),
      state.shared ? el('p', { class: 'hint' }, `İkiniz de aynı ${isNumber ? 'sayıyı' : 'kelimeyi'} arıyorsunuz; önce bulan kazanır.`) : null,
      notices,
      lastOppView,
      el('p', { class: 'hint' }, state.feedback === 'wordle'
        ? 'Yeşil: doğru harf doğru yerde · Sarı: harf var, yeri yanlış · Gri: yok'
        : `+ doğru ${unit} doğru yerde · − doğru ${unit} yanlış yerde`),
      el('div', { class: 'col-title active' }, `${players[viewer]} — tahminlerin`),
      board(myGuesses, state),
      currentRow,
      kbBox,
      warn.note,
      lastChanceNote,
      oppDetails,
      // hidden, not removed, while waiting: the page keeps its length, so a page scrolled to the end does not move
      el('div', { class: 'row', style: { marginTop: '10px', visibility: mine && !myPending ? '' : 'hidden' }, 'aria-hidden': mine && !myPending ? null : 'true' },
        el('button', { type: 'button', class: 'btn btn-secondary btn-small', disabled: !mine || myPending, onClick: () => { if (mine && !myPending && confirm('Pes ediyor musun? Bu turu kaybedersin.')) sendMove({ type: 'giveup' }); } }, 'Pes'),
      ),
    );
    // the guess list grows above the keyboard: keep GİR on screen, also while waiting, so the page
    // scrolls right after your own guess and not when the turn comes back
    keysIntoView(kbBox);
    // screen readers hear each guess once it is scored: session.js says the turn line after this draw,
    // so the news goes out just after it, with that line
    const scored = [0, 1].map((p) => state.guesses[p].filter((g) => g.result != null));
    const news = seenScored && seenScored.id === state.id
      ? [0, 1].filter((p) => scored[p].length > seenScored.n[p]).map((p) => {
        const g = scored[p][scored[p].length - 1];
        return `${p === viewer ? 'Tahminin' : `${nameSuffix(players[p], 'in')} tahmini`} ${feedbackWords(g.word, g.result, show)}`;
      })
      : [];
    seenScored = { id: state.id, n: scored.map((list) => list.length) };
    if (news.length) {
      queueMicrotask(() => {
        const line = typeof container.querySelector === 'function' ? container.querySelector('.status-line') : null;
        announce(`${news.join('. ')}.${line ? ` ${line.textContent}` : ''}`, players);
      });
    }
    return () => cleanups.forEach((fn) => fn());
  }

  return { id: cfg.id, meta: cfg.meta, setup, applyMove, autoMove, render, getTurn, getResult, whoseTurn };
}

export const meta = {
  group: 'kelime',
  name: 'Gizli Kelime',
  icon: '🟩',
  description: 'Karşılıklı Wordle: rakibinin tuttuğu kelimeyi ondan önce bul.',
  rules: [
    'Her oyuncu rakibi için gizli bir kelime tutar: kendisi yazar ya da ayarlara göre liste rastgele seçer. "Ortak rastgele kelime" seçilirse ikiniz aynı rastgele kelimeyi ararsınız. Sırayla tahmin edilir; önce bulan kazanır.',
    'İki oyuncu aynı turda bulursa berabere sayılır; ilk başlayanın avantajı yoktur. Ortak kelimede ise ilk bulan hemen kazanır: ikiniz de bütün tahminleri gördüğünüz için diğerine son tahmin hakkı verilmez.',
    'Renkli mod: yeşil doğru harf doğru yerde, sarı harf var ama yeri yanlış, gri harf yok. Tekrar eden harflerde Wordle kuralı uygulanır.',
    '"+ −" modu: yalnızca sayılar söylenir (+2 −1 gibi), hangi harfin doğru olduğu söylenmez. Daha zordur.',
    'Tahminler kelime listesiyle doğrulanır. Tahmin hakkı biten iki oyuncu da bulamazsa berabere.',
    'Listede olmayan bir kelimeyi gizli kelime ya da tahmin olarak yine de kullanabilirsin (iki kez onaylarsın): işaretli (?) görünür, oyun bitince rakibin itiraz edebilir. İtiraz edilen kelimeyi kullanan kaybeder (ikinize de itiraz edildiyse berabere); ikinizin de tahmin olarak denediği kelimeye itiraz edilmez. Sonuca iki telefonda odayı kuran geçer.',
  ].join('\n'),
  data: ['dictionary', 'common'],
  settings: [
    {
      key: 'secretMode', label: 'Gizli kelimeyi kim seçsin?', type: 'select', default: 'manual',
      help: 'Kendiniz seçerseniz her oyuncu rakibi için bir kelime yazar; rastgelede liste seçer. Ortakta ikiniz aynı kelimeyi ararsınız.',
      options: [
        { value: 'manual', label: 'Herkes rakibine seçsin' },
        { value: 'random', label: 'Rastgele, ayrı kelimeler' },
        { value: 'shared', label: 'Ortak rastgele kelime' },
      ],
    },
    { key: 'length', label: 'Harf sayısı', type: 'select', default: 5, options: [{ value: 4, label: '4 harf' }, { value: 5, label: '5 harf' }, { value: 6, label: '6 harf' }] },
    { key: 'feedback', label: 'Geri bildirim', type: 'select', default: 'wordle', options: [{ value: 'wordle', label: 'Renkli (Wordle)' }, { value: 'plusminus', label: '+ − sayıları (zor)' }] },
    { key: 'maxGuesses', label: 'Tahmin hakkı', type: 'select', default: 8, options: [{ value: 6, label: '6' }, { value: 8, label: '8' }, { value: 10, label: '10' }, { value: 0, label: 'Sınırsız' }] },
  ],
};

export default createGame({ kind: 'word', id: 'gizli-kelime', meta });
