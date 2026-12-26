// "Oyun sizi ne kadar tanıyor?" on the song games' setup screen: for the two names in the fields, the
// artists the game knows each player best by (the smart mix plays around them), or that it has not
// met them yet, and a "Sıfırla" that forgets what it learned. Shown while the game will play the smart
// mix ("Bizi tanıyan karışım" ticked, or no source ticked: the game falls back to it); it follows the
// name fields and the source switches as they change. A game's setupExtra.
import { el } from './dom.js';
import { playerKey, sourcesFrom, SOURCES } from '../lib/songs.js';
import { knownArtists, loadTaste, forgetTaste } from '../lib/taste.js';
import { DEFAULT_PLAYERS } from '../lib/players.js';

export const PANEL_ARTISTS = 6;

/** The players the panel shows: the names as the game will use them (trimmed, an empty field's default), each player once. */
export function panelNames(typed, defaults = DEFAULT_PLAYERS) {
  const out = [];
  (typed || []).forEach((n, i) => {
    const name = String(n == null ? '' : n).trim() || defaults[i] || '';
    if (name && !out.some((x) => playerKey(x) === playerKey(name))) out.push(name);
  });
  return out;
}

/**
 * What the panel says about one player, from knownArtists() and loadTaste(): `artists` the names of
 * the best-known ones (the chips), `note` when there are none, `canReset` when there is something to forget.
 */
export function tasteView(known, taste) {
  const t = taste || {};
  const met = Object.keys(t.artists || {}).length > 0 || !!t.skipped; // as hasTaste: the game does not ask again
  const artists = (known || []).map((a) => a && a.name).filter(Boolean).slice(0, PANEL_ARTISTS);
  let note = null;
  if (!artists.length) note = met ? "Henüz öne çıkan bir sanatçı yok: Şarkıyı Bil'de oynadıkça öğrenir" : 'Henüz tanımıyor: ilk oyunda sevdiğin bir sanatçıyı soracak';
  return { artists, note, canReset: met || (Array.isArray(t.learned) && t.learned.length > 0) };
}

/** Whether the game will play the smart mix with these source switches ({ srcAkilli: true, … }): the game's own rule. */
export const smartMixOn = (ticked) => !!sourcesFrom(ticked || {}).srcAkilli;

/** The panel in the setup screen's extra box; the fields it follows are found once the screen is drawn. */
export function tastePanel(container) {
  const rows = el('div', { class: 'taste-rows' });
  const panel = el('section', { class: 'section card setup-card taste-panel', hidden: true, 'aria-labelledby': 'taste-title' },
    el('h2', { class: 'section-title', id: 'taste-title' }, 'Oyun sizi ne kadar tanıyor?'),
    rows);
  container.replaceChildren(panel);
  let inputs = [];
  let toggles = [];

  const row = (name) => {
    const v = tasteView(knownArtists(name, PANEL_ARTISTS), loadTaste(name));
    const reset = () => {
      if (!window.confirm(`${name} için öğrenilenler silinsin mi? Oyun ilk seferdeki gibi sevdiği bir sanatçıyı yeniden sorar.`)) return;
      forgetTaste(name);
      draw();
      // nothing is left to forget (the button is off): the focus goes to what the row says now
      const after = [...rows.querySelectorAll('.taste-row')].find((r) => r.dataset.key === playerKey(name));
      const note = after && after.querySelector('.taste-note');
      if (note) note.focus();
    };
    return el('div', { class: 'taste-row', 'data-key': playerKey(name) },
      el('div', { class: 'taste-head' },
        el('span', { class: 'taste-name' }, name),
        el('button', { type: 'button', class: 'btn btn-small', disabled: !v.canReset, 'aria-label': `${name}: öğrenilenleri sıfırla`, onClick: reset }, 'Sıfırla')),
      v.artists.length
        ? el('ul', { class: 'taste-chips', 'aria-label': `${name} için en iyi bildiği sanatçılar` }, v.artists.map((a) => el('li', { class: 'taste-chip' }, a)))
        : el('p', { class: 'muted taste-note', tabindex: '-1' }, v.note));
  };
  function draw() {
    const names = panelNames(inputs.map((i) => i.value));
    const ticked = Object.fromEntries(toggles.map((t) => [t.id.slice(4), t.checked]));
    panel.hidden = !inputs.length || !names.length || (toggles.length > 0 && !smartMixOn(ticked));
    if (!panel.hidden) rows.replaceChildren(...names.map(row));
  }
  // setupExtra runs before the screen is drawn: the name fields and the switch are in it a moment later
  let tries = 0;
  const wire = () => {
    if (!panel.isConnected) { if (tries++ < 5) setTimeout(wire, 0); return; }
    inputs = [0, 1].map((i) => document.getElementById(`name-${i}`)).filter(Boolean); // none online: the panel stays hidden
    toggles = SOURCES.map((s) => document.getElementById(`set-${s.key}`)).filter(Boolean);
    inputs.forEach((i) => i.addEventListener('input', draw));
    toggles.forEach((t) => t.addEventListener('change', draw));
    draw();
  };
  Promise.resolve().then(wire);
}
