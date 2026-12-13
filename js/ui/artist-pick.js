// "Which artists do you listen to?" — chips with a search box; the choice is remembered per player
// name. An artist the lists do not have can be found on Deezer and added: its best-known songs are
// fetched when the player is done and go into the game with the pick.
import { el, render, toast } from './dom.js';
import { load, save } from '../lib/storage.js';
import { normKey, playerKey, normalizeAnswer, packOwn } from '../lib/songs.js';
import { searchArtists, topTracks } from '../lib/deezer.js';
import { nameSuffix } from '../lib/tr.js';

const KEY = (name) => `song-picks:${playerKey(name)}`;
const OWN_KEY = (name) => `song-own:${playerKey(name)}`; // artists this player added from Deezer: [{ id, name }]
// before v141 these keys used normKey (English lower case only): read that one when the new key is missing
const stored = (prefix, name) => load(`${prefix}${playerKey(name)}`, null) ?? load(`${prefix}${normKey(name)}`, []);

export const rememberedPicks = (name) => (stored('song-picks:', name) || []).filter((a) => typeof a === 'string');
export const ownArtists = (name) => (stored('song-own:', name) || []).filter((a) => a && Number.isInteger(a.id) && typeof a.name === 'string');
const fansText = (n) => (n >= 1e6 ? `${Math.round(n / 1e5) / 10} M` : n >= 1e3 ? `${Math.round(n / 1e3)} B` : String(n));

/**
 * @param {HTMLElement} container
 * @param {{ groups: { title: string, artists: string[] }[], playerName: string, otherPicks?: string[]|null, onDone: (picked: string[]) => void,
 *   pickMode?: string, otherSources?: number, silent?: Set<string>, depth?: number }} opts
 *   pickMode 'ortak': only bands both pick play; otherSources: how many other ticked sources bring songs
 *   too; silent: bands (normKey) none of whose songs can play a clip, in a game that needs the sound;
 *   depth: how many of an added artist's best-known songs come in. onDone(picked, own) gets the
 *   picked names and the added artists' songs packed for the move (packOwn).
 */
export function renderArtistPick(container, opts) {
  const listed = opts.groups || [{ title: '', artists: opts.artists || [] }];
  const inLists = new Set(listed.flatMap((g) => g.artists).map(normKey));
  // the artists added from Deezer that the lists do not have, in their own group at the top
  let own = ownArtists(opts.playerName).filter((a) => !inLists.has(normKey(a.name)));
  const ownGroup = () => ({ title: 'Eklediğin sanatçılar', artists: own.map((a) => a.name) });
  let groups = [ownGroup(), ...listed];
  let all = groups.flatMap((g) => g.artists);
  const known = new Set(all.map(normKey));
  const picked = new Set(rememberedPicks(opts.playerName).filter((a) => known.has(normKey(a))).map(normKey));
  const other = new Set((opts.otherPicks || []).map(normKey));
  const silent = opts.silent || new Set();
  const count = el('span', { class: 'ap-count' });
  const grid = el('div', { class: 'ap-grid' });
  const search = el('input', { type: 'search', class: 'input', id: 'ap-search', placeholder: 'Sanatçı ara…', autocomplete: 'off', inputmode: 'search' });
  const done = el('button', { type: 'button', class: 'btn btn-primary btn-big btn-block' });
  let fetching = false;
  const update = () => {
    if (fetching) return;
    count.textContent = picked.size ? `${picked.size} sanatçı seçildi` : 'Henüz seçim yok';
    done.textContent = picked.size ? `Tamam (${picked.size} sanatçı)` : 'Seçmeden geç';
    for (const c of grid.querySelectorAll('.ap-chip')) c.classList.toggle('selected', picked.has(c.dataset.key));
  };
  const chip = (a) => el('button', {
    type: 'button',
    class: `ap-chip ${picked.has(normKey(a)) ? 'selected' : ''} ${other.has(normKey(a)) ? 'other' : ''}`,
    dataset: { key: normKey(a) },
    'aria-pressed': picked.has(normKey(a)) ? 'true' : 'false',
    onClick: (e) => {
      const k = normKey(a);
      if (picked.has(k)) picked.delete(k); else picked.add(k);
      e.currentTarget.setAttribute('aria-pressed', picked.has(k) ? 'true' : 'false');
      update();
    },
  }, a, silent.has(normKey(a)) ? ' 🔇' : '');
  const draw = () => {
    const q = normKey(search.value);
    const qa = normalizeAnswer(search.value); // "sebnem" finds "Şebnem Ferah"
    render(grid, groups.map((g) => {
      if (g.searchOnly && !q) return null; // a long tail that only the search box reaches
      const names = g.artists.filter((a) => !q || normKey(a).includes(q) || (qa && normalizeAnswer(a).includes(qa)));
      if (!names.length) return null;
      return el('div', { class: 'ap-group' },
        g.title ? el('h3', { class: 'ap-group-title' }, g.title) : null,
        el('div', { class: 'ap-chips' }, names.map(chip)),
      );
    }));
    update();
  };
  // Deezer: any artist by name; tapping one adds it to this player's own artists (kept on the phone)
  const dzBtn = el('button', { type: 'button', class: 'btn btn-secondary btn-small ap-dz-btn', hidden: true });
  const dzBox = el('div', { class: 'ap-dz', 'aria-live': 'polite' });
  let dzSeq = 0;
  const showDzBtn = () => {
    const q = search.value.trim();
    dzBtn.hidden = q.length < 2;
    dzBtn.textContent = `"${q}" için Deezer'da ara`;
  };
  const addOwn = (a) => {
    if (inLists.has(normKey(a.name))) { // the lists have it: pick it there
      picked.add(normKey(a.name));
    } else {
      if (!own.some((o) => o.id === a.id || normKey(o.name) === normKey(a.name))) {
        own = [{ id: a.id, name: a.name }, ...own].slice(0, 60);
        save(OWN_KEY(opts.playerName), [...own, ...ownArtists(opts.playerName).filter((o) => inLists.has(normKey(o.name)))].slice(0, 60));
      }
      groups = [ownGroup(), ...listed];
      all = groups.flatMap((g) => g.artists);
      for (const n of all) known.add(normKey(n));
      picked.add(normKey(a.name));
    }
    render(dzBox);
    search.value = '';
    showDzBtn();
    draw();
    toast(`${a.name} eklendi`);
  };
  dzBtn.addEventListener('click', async () => {
    const q = search.value.trim();
    if (q.length < 2) return;
    const seq = ++dzSeq;
    render(dzBox, el('p', { class: 'hint' }, 'Deezer\'da aranıyor…'));
    try {
      const found = await searchArtists(q);
      if (seq !== dzSeq) return;
      if (!found.length) { render(dzBox, el('p', { class: 'hint' }, `Deezer'da "${q}" diye bir sanatçı çıkmadı.`)); return; }
      render(dzBox,
        el('div', { class: 'ap-group-title' }, "Deezer'dan ekle"),
        el('div', { class: 'ap-chips' }, found.map((a) => el('button', {
          type: 'button', class: 'ap-chip ap-dz-chip',
          'aria-label': `${a.name} ekle, ${fansText(a.fans)} hayran`,
          onClick: () => addOwn(a),
        }, `+ ${a.name}`, el('span', { class: 'ap-fans' }, ` · ${fansText(a.fans)}`)))));
    } catch (err) {
      if (seq !== dzSeq) return;
      render(dzBox, el('p', { class: 'hint' }, `${err.message || "Deezer'a ulaşılamadı"}. Bağlantını kontrol edip yeniden dene.`));
    }
  });
  search.addEventListener('input', () => { draw(); showDzBtn(); });
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !dzBtn.hidden) { e.preventDefault(); dzBtn.click(); } });
  done.addEventListener('click', async () => {
    if (fetching) return;
    const list = all.filter((a) => picked.has(normKey(a)));
    save(KEY(opts.playerName), list);
    // the added artists picked now: their best-known songs come from Deezer (kept on the phone a week)
    const mine = own.filter((a) => picked.has(normKey(a.name)));
    let packed = [];
    if (mine.length) {
      fetching = true;
      done.disabled = true;
      done.textContent = `Şarkılar getiriliyor… (${mine.length} sanatçı)`;
      const got = await Promise.allSettled(mine.map((a) => topTracks(a, opts.depth || 10)));
      const tracks = got.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
      const failed = mine.filter((a, i) => got[i].status !== 'fulfilled' || !got[i].value.length).map((a) => a.name);
      if (failed.length) toast(`${failed.join(', ')}: şarkıları Deezer'dan gelmedi, bu oyunda çalmaz`, { kind: 'error', duration: 5000 });
      packed = packOwn(tracks, opts.ownBudget);
      fetching = false;
      done.disabled = false;
      if (!container.isConnected) return; // the game was left meanwhile
    }
    // the next screen is a new one (one phone: the other player's list): with nothing of this list
    // focused, the redraw does not put this list's scroll back (see scrollKeeper in dom.js)
    const a = typeof document !== 'undefined' ? document.activeElement : null;
    if (a && a !== document.body && container.contains(a) && typeof a.blur === 'function') a.blur();
    opts.onDone(list, packed);
  });
  render(container,
    el('h2', { class: 'ap-title' }, `${opts.playerName}, dinlediğin sanatçıları seç`),
    el('p', { class: 'hint' }, [
      opts.otherPicks ? 'Kesikli çerçeveliler rakibinin seçtikleri.' : null,
      opts.pickMode === 'ortak'
        ? 'Yalnız ikinizin de seçtiği gruplar çalar (ortak grup yoksa ikinizin seçtiklerinin hepsi).'
        : 'Seçilen gruplardan gelen şarkıların yarısı senin, yarısı rakibinin seçtiklerinden; ikinizin de seçtiği gruplar iki pay alır.',
      opts.otherSources > 0 ? 'Ayarlarda işaretli öbür kaynaklar da şarkı getirir.' : null,
      silent.size ? '🔇: bu grubun şarkılarının sesi yok, bu oyunda çalmaz.' : null,
      "Listede olmayan bir sanatçıyı yukarıya yazıp \"Deezer'da ara\" ile ekleyebilirsin: onun en bilinen şarkıları çalar. Seçimin bu telefonda adınla hatırlanır.",
    ].filter(Boolean).join(' ')),
    el('div', { class: 'ap-tools' },
      search,
      el('button', { type: 'button', class: 'btn btn-small', onClick: () => { picked.clear(); update(); } }, 'Temizle'),
    ),
    dzBtn,
    dzBox,
    count,
    grid,
    el('div', { class: 'section' }, done),
  );
  draw();
  return { destroy: () => {} };
}

const kept = new WeakMap(); // container -> { key, nodes }

/**
 * renderArtistPick, but drawing it again with the same key puts the same screen back (search text
 * and ticks intact): on two phones both pick at once, and the other phone's list arriving redraws
 * the game while this player is still choosing.
 */
export function keepArtistPick(container, key, opts) {
  const k = kept.get(container);
  if (k && k.key === key) {
    // already on the screen: leave it (re-inserting would take the focus from the search box)
    const same = container.childNodes.length === k.nodes.length && k.nodes.every((n, i) => container.childNodes[i] === n);
    if (!same) container.replaceChildren(...k.nodes);
    return;
  }
  renderArtistPick(container, opts);
  kept.set(container, { key, nodes: [...container.childNodes] });
  // a new list (one phone: the other player's turn to choose) starts at the top: title, search box
  if (typeof scrollY === 'number' && scrollY > 0 && typeof scrollTo === 'function') scrollTo(0, 0);
}
