// The start of a song game, for one player on this phone: the artist list first (when "Dinlediğimiz
// sanatçılar" is on), then the smart mix made here (when "Bizi tanıyan karışım" is on). The smart mix
// asks nothing of a player the game already knows; the first time, it asks for one artist they like.
// What this player's phone made (picked names, added artists' songs, the mix) goes out in one move.
import { el, toast } from './dom.js';
import { keepArtistPick, ownArtists } from './artist-pick.js';
import { packOwn, OWN_MAX_BYTES, normKey } from '../lib/songs.js';
import { searchArtists } from '../lib/deezer.js';
import { hasTaste, addSeed, buildMix, knownArtists, skipTaste } from '../lib/taste.js';

const flows = new Map(); // `${key}` -> this player's start: { step, artists, own, node }

const bytes = (x) => (typeof TextEncoder === 'function' ? new TextEncoder().encode(JSON.stringify(x)).length : JSON.stringify(x).length * 3);

/**
 * @param {HTMLElement} container
 * @param {{ key: string, name: string, list: boolean, smart: boolean, pickOpts: object, send: (move: object) => void }} opts
 *   list: show the artist list; smart: make the smart mix; pickOpts: the artist list's options.
 */
export function renderStartPick(container, opts) {
  let f = flows.get(opts.key);
  if (!f) {
    f = { step: opts.list ? 'list' : 'smart', artists: [], own: [], node: null };
    flows.set(opts.key, f);
    if (flows.size > 20) flows.delete(flows.keys().next().value);
  }
  const show = (node) => { // the same screen stays as it is (typed text, focus) when the game redraws
    if (f.node !== node) f.node = node;
    if (container.firstChild !== node || container.childNodes.length !== 1) container.replaceChildren(node);
  };
  const send = (mix) => {
    if (f.step === 'sent') return;
    f.step = 'sent';
    const room = OWN_MAX_BYTES - bytes(f.own);
    opts.send({ type: 'pick', artists: f.artists, own: f.own, mix: packOwn(mix || [], Math.max(2000, room)) });
  };
  const build = () => {
    f.step = 'build';
    const known = knownArtists(opts.name, 4).map((a) => a.name);
    const node = el('div', { class: 'sp-wait' },
      el('h2', { class: 'ap-title' }, `${opts.name} için şarkılar hazırlanıyor…`),
      el('div', { class: 'spinner', 'aria-hidden': 'true' }),
      known.length ? el('p', { class: 'hint' }, `Bildiğin sanatçılardan ve onlara benzeyenlerden: ${known.join(', ')}…`) : null);
    show(node);
    buildMix(opts.name).then((mix) => {
      if (!mix.length) toast('Deezer\'dan şarkı gelmedi: bu oyun bilinen Türkçe şarkılarla', { kind: 'error', duration: 4000 });
      send(mix);
    }, () => send([]));
  };
  const ask = () => {
    f.step = 'ask';
    const input = el('input', { type: 'search', class: 'input', id: 'sp-search', placeholder: 'Ör. Duman, Sezen Aksu, Metallica…', autocomplete: 'off', inputmode: 'search', 'aria-label': 'Sevdiğin bir sanatçı' });
    const results = el('div', { class: 'ap-chips sp-results', 'aria-live': 'polite' });
    let timer = null;
    let seq = 0;
    const lookup = async () => {
      const q = input.value.trim();
      const mine = ++seq;
      if (q.length < 2) { results.replaceChildren(); return; }
      results.replaceChildren(el('span', { class: 'hint' }, 'Aranıyor…'));
      try {
        const found = await searchArtists(q, 6);
        if (mine !== seq) return;
        results.replaceChildren(...(found.length
          ? found.map((a) => el('button', { type: 'button', class: 'ap-chip', onClick: () => { addSeed(opts.name, a); build(); } }, a.name))
          : [el('span', { class: 'hint' }, 'Bu adla bir sanatçı çıkmadı.')]));
      } catch (err) {
        if (mine === seq) results.replaceChildren(el('span', { class: 'hint' }, `${err.message || "Deezer'a ulaşılamadı"}.`));
      }
    };
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(lookup, 350); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); lookup(); } });
    const node = el('div', { class: 'sp-ask' },
      el('h2', { class: 'ap-title' }, `${opts.name}, seni tanıyalım`),
      el('p', { class: 'hint' }, 'Sevdiğin bir sanatçıyı yaz ve listeden seç. Oyun ondan ve ona benzeyenlerden başlar; Şarkıyı Bil\'de hangi şarkıları bildiğine bakarak her oyunda biraz daha sana göre çalar. Bunu yalnız bir kez sorar (geçersen de sormaz, oynadıkça öğrenir).'),
      input,
      results,
      el('div', { class: 'section' },
        el('button', { type: 'button', class: 'btn btn-secondary btn-block', onClick: () => { skipTaste(opts.name); send([]); } }, 'Geç: bilinen Türkçe şarkılarla başla')));
    show(node);
  };
  const smartStep = () => {
    if (!hasTaste(opts.name) && f.artists.length) {
      // the artists just picked from the list are the first thing the game knows about this player
      const ids = new Map(ownArtists(opts.name).map((a) => [normKey(a.name), a.id]));
      for (const a of f.artists.slice(0, 12)) addSeed(opts.name, { name: a, id: ids.get(normKey(a)) });
    }
    if (hasTaste(opts.name)) build(); else ask();
  };

  if (f.step === 'list') {
    keepArtistPick(container, opts.key, {
      ...opts.pickOpts,
      ownBudget: opts.smart ? OWN_MAX_BYTES / 2 : OWN_MAX_BYTES,
      onDone: (artists, own) => {
        f.artists = artists;
        f.own = own || [];
        if (opts.smart) smartStep(); else send([]);
      },
    });
    return;
  }
  if (f.step === 'smart') { smartStep(); return; }
  if (f.node && f.step !== 'sent') show(f.node);
}
