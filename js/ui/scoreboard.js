// Scoreboard: two player chips (an initial, the name and the score), the one whose turn it is lit.
import { el } from './dom.js';

/** The first character of a name as the reader sees it: an emoji made of several code points stays whole. */
function firstChar(s) {
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    const first = new Intl.Segmenter('tr', { granularity: 'grapheme' }).segment(s)[Symbol.iterator]().next().value;
    return first ? first.segment : '';
  }
  return Array.from(s)[0] || '';
}

/**
 * The two chips' marks: the players' initials ("İ" for "ilknur"); when both start alike, the seat numbers
 * the default names end in ("Oyuncu 1", "Oyuncu 2"), else two letters, else 1 and 2.
 */
export function initials(players) {
  const names = players.map((n) => String(n || '').trim().normalize('NFC'));
  const one = names.map((n) => (n ? firstChar(n).toLocaleUpperCase('tr-TR') : '?'));
  if (one[0] !== one[1]) return one;
  const digits = names.map((n) => (n.match(/(\d+)$/) || [])[1]);
  if (digits[0] && digits[1] && digits[0] !== digits[1] && digits.every((d) => d.length <= 2)) return digits;
  const two = names.map((n, i) => {
    const rest = Array.from(n.slice(firstChar(n).length))[0] || '';
    return one[i] + rest.toLocaleLowerCase('tr-TR');
  });
  return two[0] !== two[1] && two.every((t) => /^\p{L}{2}$/u.test(t)) ? two : ['1', '2'];
}

/**
 * @param {{ players: string[], scores: number[], turn?: number|null, self?: number|null }} opts
 */
export function createScoreboard(opts) {
  const marks = initials(opts.players);
  const cells = opts.players.map((name, i) => {
    const self = opts.self === i;
    // on two phones your own chip says so with a small badge by the score: the name keeps its whole line
    const you = self ? el('span', { class: 'score-you', 'aria-hidden': 'true' }, 'sen') : null;
    const value = String(opts.scores[i] ?? 0);
    return el('div', {
      class: `score-cell p${i} ${opts.turn === i ? 'active' : ''} ${self ? 'self' : ''}`,
    },
      el('span', { class: 'score-avatar', 'aria-hidden': 'true' }, marks[i]),
      el('div', { class: 'score-text' },
        el('div', { class: 'score-name' }, name, self ? el('span', { class: 'sr-only' }, ' (sen)') : null),
        el('div', { class: 'score-value' }, i === 1 ? [you, value] : [value, you]), // the badge on the inner side
      ),
    );
  });
  return el('div', { class: 'scoreboard' }, cells[0], el('div', { class: 'score-sep' }, '–'), cells[1]);
}
