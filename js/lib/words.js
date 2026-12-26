// Loads the word lists under data/ once and caches them.
//  - data/words-tr.txt   : one lowercase word per line, used to validate words
//  - data/common-tr.json : { "4": [...], "5": [...], "6": [...] } common words for secrets
import { normalizeWord } from './tr.js';

const DICT_URL = new URL('../../data/words-tr.txt', import.meta.url);
const COMMON_URL = new URL('../../data/common-tr.json', import.meta.url);

let dictPromise = null;
let commonPromise = null;

/**
 * The words of a list file (one per line; blank lines and '#' comments skipped) as a Set.
 * ~280k lines in one go froze a mid-range phone for 2 s at the start of Kelime Tahtası, so the set
 * is built `chunk` lines at a time and the page gets to draw (and take taps) between the slices.
 * @param {string} text @param {number} [chunk] @returns {Promise<Set<string>>}
 */
export async function wordSetFromText(text, chunk = 20000) {
  const lines = text.split('\n');
  const set = new Set();
  for (let i = 0; i < lines.length; i += chunk) {
    if (i) await new Promise((resolve) => setTimeout(resolve, 0));
    const end = Math.min(i + chunk, lines.length);
    for (let j = i; j < end; j++) {
      const w = lines[j].trim();
      if (w && w[0] !== '#') set.add(w);
    }
  }
  return set;
}

/** @returns {Promise<{has(word: string): boolean, size: number}>} */
export function loadDictionary() {
  if (!dictPromise) {
    dictPromise = fetch(DICT_URL)
      .then((r) => {
        if (!r.ok) throw new Error(`Kelime listesi yüklenemedi (${r.status})`);
        return r.text();
      })
      .then((text) => wordSetFromText(text))
      .then((set) => ({
        has: (word) => set.has(normalizeWord(word)),
        size: set.size,
      }))
      .catch((err) => {
        dictPromise = null;
        throw err;
      });
  }
  return dictPromise;
}

/** @returns {Promise<Record<string, string[]>>} */
export function loadCommonWords() {
  if (!commonPromise) {
    commonPromise = fetch(COMMON_URL)
      .then((r) => {
        if (!r.ok) throw new Error(`Yaygın kelime listesi yüklenemedi (${r.status})`);
        return r.json();
      })
      .catch((err) => {
        commonPromise = null;
        throw err;
      });
  }
  return commonPromise;
}

/** Build a dictionary object from an array (used by tests and the "no list" fallback). */
export function dictionaryFrom(words) {
  const set = new Set(words.map(normalizeWord));
  return { has: (w) => set.has(normalizeWord(w)), size: set.size };
}
