import { test, assert } from './runner.js';
import mem, { flipNews } from '../games/hafiza.js';
import { wordLabel, guessNews } from '../games/adam-asmaca.js';
import { feedbackWords } from '../games/gizli-kelime.js';
import c4, { landing, arrowCell } from '../games/dort-baglanti.js';
import { stepSelection, keyDigit } from '../games/sudoku.js';
import { cellLabel } from '../games/harf-avi.js';

test('hafıza: açılan kart, eşleşme ve eşleşmeme sözle söylenir; aynı tahta ikinci kez söylenmez', () => {
  let s = mem.setup({ seed: 3, size: 12 });
  let seen = flipNews(s, null);
  assert.equal(seen.text, null); // the first draw says nothing
  const a = 0;
  const twin = s.cards.findIndex((c, i) => i !== a && c.sym === s.cards[a].sym);
  s = mem.applyMove(s, s.turn, { type: 'flip', card: a });
  let n = flipNews(s, seen.mark);
  assert.equal(n.text, `1. kart: ${s.cards[a].sym}`);
  assert.equal(flipNews(s, n.mark).text, null); // a redraw of the same board
  s = mem.applyMove(s, s.turn, { type: 'flip', card: twin });
  n = flipNews(s, n.mark);
  assert.ok(n.text.includes('Eşleşti') && n.text.includes(`${twin + 1}. kart`), n.text);
  const other = s.cards.findIndex((c) => c.matched === null);
  const wrong = s.cards.findIndex((c, i) => c.matched === null && c.sym !== s.cards[other].sym && i !== other);
  s = mem.applyMove(s, s.turn, { type: 'flip', card: other });
  n = flipNews(s, n.mark);
  s = mem.applyMove(s, s.turn, { type: 'flip', card: wrong });
  n = flipNews(s, n.mark);
  assert.ok(n.text.includes('Eşleşmedi') && n.alone, n.text);
  s = mem.applyMove(s, s.turn, { type: 'hide' });
  assert.equal(flipNews(s, n.mark).text, null); // the cards closing: the turn line says the rest
});

test('adam asmaca: kelime satırı yazıyla, harf tahmininin sonucu sözle', () => {
  assert.equal(wordLabel(['k', null, null, 'i']), 'K _ _ İ, 4 harf');
  const base = { id: 'x', round: 0, lives: 6, wrong: 0, tried: [], wrongWords: [], revealed: ['k', null, null, null], word: null };
  const before = guessNews(base, null).mark;
  assert.equal(guessNews({ ...base, tried: ['k'] }, before).text, 'K: var');
  assert.equal(guessNews({ ...base, tried: ['e'], wrong: 2 }, before).text, 'E: yok, 4 can kaldı');
  assert.equal(guessNews({ ...base, wrongWords: ['kalem'], wrong: 1 }, before).text, 'KALEM: yanlış, 5 can kaldı');
  assert.equal(guessNews(base, before).text, null); // nothing new
  assert.equal(guessNews({ ...base, round: 1, tried: ['k'] }, before).text, null); // a new word
});

test('gizli kelime: puanlanan tahmin sözle söylenir', () => {
  assert.equal(feedbackWords('kalem', ['correct', 'present', 'absent', 'absent', 'correct']),
    'KALEM: K doğru yerde, A var ama yeri yanlış, L yok, E yok, M doğru yerde');
  assert.equal(feedbackWords('kalem', { plus: 2, minus: 1 }), 'KALEM: 2 doğru yerde, 1 yanlış yerde');
  assert.equal(feedbackWords('kalem', null), 'KALEM: puanlanıyor');
  assert.equal(feedbackWords('1234', { plus: 1, minus: 0 }, (w) => w), '1234: 1 doğru yerde, 0 yanlış yerde');
});

test('dört bağlantı: taşın düştüğü yer sözle (sütun, alttan sıra)', () => {
  let s = c4.setup({ seed: 0 });
  assert.equal(landing(s), null);
  s = c4.applyMove(s, s.turn, { type: 'drop', col: 2 });
  assert.equal(landing(s), '3. sütun, alttan 1. sıra');
  s = c4.applyMove(s, s.turn, { type: 'drop', col: 2 });
  assert.equal(landing(s), '3. sütun, alttan 2. sıra');
});

test('dört bağlantı: oklar sütun seçtirir, kenarda durur; Home / End ilk ve son sütun', () => {
  const s = c4.setup({ seed: 0 });
  const at = (r, c) => r * s.cols + c;
  assert.equal(arrowCell(s, at(0, 3), 'ArrowRight'), at(0, 4));
  assert.equal(arrowCell(s, at(0, 3), 'ArrowLeft'), at(0, 2));
  assert.equal(arrowCell(s, at(0, 3), 'ArrowDown'), at(1, 3));
  assert.equal(arrowCell(s, at(0, 3), 'ArrowUp'), at(0, 3)); // the top edge stops it
  assert.equal(arrowCell(s, at(2, 6), 'ArrowRight'), at(2, 6)); // the right edge too
  assert.equal(arrowCell(s, at(5, 0), 'ArrowDown'), at(5, 0));
  assert.equal(arrowCell(s, at(4, 5), 'Home'), at(4, 0));
  assert.equal(arrowCell(s, at(4, 1), 'End'), at(4, 6));
  assert.equal(arrowCell(s, at(4, 1), 'a'), null);
  assert.equal(arrowCell(s, at(4, 1), 'Enter'), null);
});

test('sudoku: oklar seçimi açık karelerde gezdirir, rakam tuşları yazar ve siler', () => {
  const givens = new Array(81).fill(0);
  givens[1] = 5; givens[2] = 3; // two given digits on the top row
  assert.equal(stepSelection(null, 'ArrowRight', givens), 0); // nothing selected: the first open cell
  assert.equal(stepSelection(0, 'ArrowRight', givens), 3); // the givens are passed over
  assert.equal(stepSelection(0, 'ArrowLeft', givens), 0); // the edge stops it
  assert.equal(stepSelection(0, 'ArrowDown', givens), 9);
  assert.equal(stepSelection(9, 'ArrowUp', givens), 0);
  assert.equal(stepSelection(80, 'ArrowDown', givens), 80);
  assert.equal(stepSelection(4, 'a', givens), 4);
  assert.equal(keyDigit('7'), 7);
  assert.equal(keyDigit('0'), 0);
  assert.equal(keyDigit('Backspace'), 0);
  assert.equal(keyDigit('Delete'), 0);
  assert.equal(keyDigit('a'), null);
  assert.equal(keyDigit('Enter'), null);
});

test('harf avı: tablodaki harf yeriyle söylenir (aynı harfli iki kare ayrılır)', () => {
  const cells = ['k', 'a', 'l', 'e', 'm', 'a', 'l', 'a', 'z', 'i', 'ö', 'ş', 'ç', 'j', 'p', 'v'];
  assert.equal(cellLabel(cells, 4, 0), 'K, 1. satır 1. sütun');
  assert.equal(cellLabel(cells, 4, 5), 'A, 2. satır 2. sütun');
  assert.equal(cellLabel(cells, 4, 7), 'A, 2. satır 4. sütun');
  assert.equal(cellLabel(cells, 4, 9), 'İ, 3. satır 2. sütun');
  assert.equal(cellLabel(['a'].concat(new Array(24).fill('e')), 5, 24), 'E, 5. satır 5. sütun');
});
