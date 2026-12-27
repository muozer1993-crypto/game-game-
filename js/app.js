// Screen flow: menu -> setup -> play (-> result -> new round) ; menu -> online -> setup/play.
import { games, groups, findGame } from '../games/index.js';
import { APP_VERSION } from './version.js';
import { Session, ADVANCE_GUARD_MS } from './session.js';
import { el, render, clear, toast, toastHost, liftToast, keepToastClear, armAfter, reducedMotion } from './ui/dom.js';
import { clockPause } from './ui/timer.js';
import { announce, liveRegion, focusMark, restoreFocus } from './ui/a11y.js';
import { createScoreboard } from './ui/scoreboard.js';
import { load, save, remove, keys } from './lib/storage.js';
import { loadDictionary, loadCommonWords } from './lib/words.js';
import { loadLinks } from './lib/links.js';
import { randomSeed, shuffle, createRng } from './lib/rng.js';
import { nameSuffix, capitalizeTR } from './lib/tr.js';
import { generateRoomCode, createHost, joinRoom, normalizeRoomCode, getIceServers } from './net/peer.js';
import { gatherCandidates, checkSignalling, verdictFor } from './net/icetest.js';
import { setSoundEnabled, playEnd } from './lib/sfx.js';
import { helloMessages, roomPlayers } from './lib/hello.js';
import { DEFAULT_PLAYERS } from './lib/players.js';

const app = document.getElementById('app');
const QUESTIONS_URL = new URL('../data/questions.json', import.meta.url);
const TRIVIA_URL = new URL('../data/trivia.json', import.meta.url);
const TABU_URL = new URL('../data/tabu.json', import.meta.url);
const DOGRULUK_URL = new URL('../data/dogruluk.json', import.meta.url);
const SONGS_URL = new URL('../data/sarkilar.json', import.meta.url);

const prefs = {
  players: load('players', DEFAULT_PLAYERS),
  theme: load('theme', 'auto'),
  onlineName: load('online-name', ''),
  vibrate: load('vibrate', true) !== false, // buzz when it becomes your turn online
  sound: load('sound', true) !== false, // sound effects (ball clicks, dice, end-of-game tune)
  favorites: (load('favorites', []) || []).filter((id) => typeof id === 'string'), // game ids starred on the menu
};

setSoundEnabled(prefs.sound);

// ---------------------------------------------------------------- theme
function applyTheme(theme) {
  prefs.theme = theme;
  save('theme', theme);
  if (theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  const dark = theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  // index.html has one per system scheme (for the moment before this script runs): both follow the chosen theme
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.setAttribute('content', dark ? '#14111d' : '#f6f4fb');
}
applyTheme(prefs.theme);
// "Sistem": the status-bar colour follows a light/dark switch made while the app is open
try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (prefs.theme === 'auto') applyTheme('auto'); }); } catch { /* old browser */ }
toastHost(); // the live regions exist (empty) before the first message, so that message is announced
liveRegion();

// ---------------------------------------------------------------- data
const jsonCache = new Map();
function loadJson(url) {
  if (!jsonCache.has(url.href)) {
    jsonCache.set(url.href, fetch(url)
      .then((r) => { if (!r.ok) throw new Error(`Veri yüklenemedi (${r.status})`); return r.json(); })
      .catch((err) => { jsonCache.delete(url.href); throw err; }));
  }
  return jsonCache.get(url.href);
}
const loadQuestions = () => loadJson(QUESTIONS_URL);

// What this phone has shown in earlier games (Tabu cards, quiz questions, truth-or-dare cards), as
// [key, when shown] oldest first. A new game deals the ones not seen yet first, then the longest-unseen
// ones (games/tabu.js buildDeck, js/lib/rng.js freshFirst). Online, the phone that sets the game up also
// counts the other phone's list (sent with its greeting); the times say which sighting is more recent,
// however long either list is.
const seenEntries = (list) => (Array.isArray(list) ? list.filter((e) => Array.isArray(e) && typeof e[0] === 'string' && Number.isFinite(e[1])) : []);
function seenHistory(storeKey, peerKey, max) {
  let memory = null; // read from storage once, then kept in memory (storage may be off or full)
  const h = {
    /** This phone's list. */
    own() {
      if (!memory) memory = seenEntries(load(storeKey, null)).slice(-max);
      return memory.slice();
    },
    /** Keys a new game should deal last, oldest first: hosting online, the other phone's sightings count too. */
    get() {
      const last = new Map();
      const put = (list) => list.forEach(([w, t]) => { if (!(last.get(w) >= t)) last.set(w, t); });
      put(h.own());
      const peer = online.peerSeen && online.peerSeen[peerKey];
      if (online.transport && online.role === 'host' && peer) put(peer);
      return [...last.keys()].sort((a, b) => last.get(a) - last.get(b));
    },
    /** `keys`: what the game on screen has shown so far, in the order it was shown. */
    add(keys) {
      if (!keys.length) return;
      const old = h.own();
      const tail = old.slice(-keys.length);
      if (tail.length === keys.length && tail.every(([w], i) => w === keys[i])) return; // nothing new
      const shown = new Set(keys);
      const t0 = Math.max(Date.now(), old.length ? old[old.length - 1][1] + 1 : 0);
      memory = old.filter(([w]) => !shown.has(w)).concat(keys.map((w, i) => [w, t0 + i])).slice(-max);
      save(storeKey, memory);
    },
    /** The other phone's list from its greeting, moved onto this phone's clock (`sentAt`: its clock then). */
    fromPeer(list, sentAt) {
      if (!Array.isArray(list)) return null;
      const shift = Number.isFinite(sentAt) ? Date.now() - sentAt : 0;
      return seenEntries(list).slice(-max).map(([w, t]) => [w, t + shift]);
    },
  };
  return h;
}
const tabuHistory = seenHistory('tabu-seen', 'tabu', 600);
// the other kinds travel in the greeting's `seen` (Tabu's list keeps its own field for older phones)
const histories = {
  trivia: seenHistory('trivia-seen', 'trivia', 500),
  dogruluk: seenHistory('dogruluk-seen', 'dogruluk', 300),
  questions: seenHistory('questions-seen', 'questions', 300),
  ibre: seenHistory('ibre-seen', 'ibre', 60),
};

/** Load whatever data the game declares in meta.data and return the ctx for the session. */
async function loadGameData(game) {
  const needs = game.meta.data || [];
  const ctx = {};
  if (needs.includes('dictionary')) ctx.dict = await loadDictionary();
  if (needs.includes('common')) ctx.common = await loadCommonWords();
  if (needs.includes('questions')) {
    ctx.questions = await loadQuestions();
    ctx.customQuestions = load('custom-questions', []);
    ctx.questionsHistory = histories.questions;
  }
  if (needs.includes('trivia')) {
    ctx.trivia = await loadJson(TRIVIA_URL);
    ctx.triviaHistory = histories.trivia;
  }
  if (needs.includes('tabu')) {
    ctx.tabu = await loadJson(TABU_URL);
    ctx.tabuHistory = tabuHistory;
  }
  if (needs.includes('dogruluk')) {
    ctx.dogruluk = await loadJson(DOGRULUK_URL);
    ctx.dogrulukHistory = histories.dogruluk;
  }
  if (needs.includes('songs')) ctx.songs = await loadJson(SONGS_URL);
  if (needs.includes('links')) ctx.links = await loadLinks();
  if (needs.includes('ibre')) ctx.ibreHistory = histories.ibre;
  return ctx;
}

// ---------------------------------------------------------------- navigation
let currentScreen = 'menu';
let teardown = null; // called when leaving the current screen
let updateReady = false; // a new version took over while another screen was open: reload at the next menu
let tournament = null; // { ids, index, wins, draws, results, players, onlineHost } while a tournament runs

function setScreen(name, cleanupFn) {
  if (closeRules) closeRules(); // the rules window belongs to the screen being left
  if (teardown) { try { teardown(); } catch (err) { console.warn(err); } }
  teardown = cleanupFn || null;
  currentScreen = name;
  // a game's setup and play screens wear its category's colour (css: html[data-group]), the tournament and the
  // records the trophy's gold, the others the brand's
  const setupGame = name.startsWith('setup-') ? findGame(name.slice(6)) : null;
  const group = setupGame ? setupGame.meta.group : ['tournament', 'tournament-result', 'records'].includes(name) ? 'fav' : null;
  if (group) document.documentElement.dataset.group = group;
  else delete document.documentElement.dataset.group;
  app.dataset.screen = name.startsWith('setup-') ? 'setup' : name; // css: the screen's own gutters on a narrow phone
  keepToastClear(); // a message still up keeps clear of the new screen's "Başla" bar
  if (location.hash !== `#${name}`) {
    // The history holds at most two entries: the menu and the current screen. Screens reached
    // from another screen replace that entry, so an evening of rounds never piles up stale
    // entries that would turn the back button into a no-op.
    if (name === 'menu') {
      // back to the menu entry itself when we are on the screen entry above it (no duplicate menus)
      if (history.state && history.state.app) { ignorePop = true; history.back(); } else history.replaceState(null, '', '#menu');
    } else if (history.state && history.state.app) history.replaceState({ app: true }, '', `#${name}`);
    else history.pushState({ app: true }, '', `#${name}`);
  }
  window.scrollTo(0, 0);
  // the tab title says the screen, and the keyboard and screen readers start at its title (the old
  // focus left with the old screen)
  let title = SCREEN_TITLES[name] || '';
  if (name.startsWith('setup-')) { const g = findGame(name.slice(6)); title = g ? `${g.meta.name}: ayarlar` : ''; }
  document.title = title ? `${title} — Oyun Gecesi` : 'Oyun Gecesi';
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (currentScreen !== name || (a && a !== document.body)) return;
      const h = app.querySelector('h1');
      if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }
    });
  }
}
const SCREEN_TITLES = { records: 'Skor tablosu', tournament: 'Turnuva', 'tournament-result': 'Turnuva sonucu', online: 'İki telefon', 'online-wait': 'Oda', 'online-lobby': 'Oda' };
let ignorePop = false; // a popstate we caused ourselves (history.back() from setScreen)
let closeRules = null; // closes the open rules window ("?"), if any

/**
 * Asked before leaving the play screen: a game under way, or a tournament with games still to play
 * (once left it cannot be picked up again). Null when nothing would be lost.
 */
function leavePlayQuestion() {
  const t = tournament;
  if (t && t.index < t.ids.length) return `Turnuva bitsin mi? ${t.index}/${t.ids.length} oyun oynandı; turnuvaya geri dönülemez.`;
  // the guest's tournament is the host's (what its 'start' carried): leaving it ends it on both phones
  const g = online.role === 'guest' ? online.tournament : null;
  if (g) {
    const total = Number(g.total) || 0;
    const played = (Number(g.index) || 0) + (activeSession && activeSession.ended ? 1 : 0);
    if (played < total) return `Turnuva bitsin mi? ${played}/${total} oyun oynandı; turnuvaya geri dönülemez.`;
  }
  return activeSession && !activeSession.ended ? 'Oyundan çıkılsın mı?' : null;
}

window.addEventListener('popstate', () => {
  // Browser / Android back button.
  if (ignorePop) { ignorePop = false; return; }
  if (currentScreen === 'menu') return;
  if (reconnectOverlay) {
    // under "Bağlantı koptu" the back gesture is that window's "Çık": the same question, the same leave
    if (!exitReconnect()) history.pushState({ app: true }, '', `#${currentScreen}`);
    return;
  }
  if (closeRules) {
    // the back gesture closes the rules window, as its "Tamam" does; the game stays
    closeRules();
    history.pushState({ app: true }, '', `#${currentScreen}`);
    return;
  }
  if (currentScreen === 'play') {
    const question = leavePlayQuestion();
    if (question && !confirm(question)) {
      history.pushState({ app: true }, '', '#play');
      return;
    }
    if (online.transport && !online.resuming && !reconnectOverlay) { showOnlineLobby({ notify: true }); return; }
  }
  // In a room, the back button does what the header arrow does on that screen: back to the
  // lobby, not out of the room (showMenu would send 'leave' and kick the other phone out too).
  const inRoom = online.transport && online.players && !online.resuming && !reconnectOverlay;
  if (inRoom && (currentScreen.startsWith('setup-') || currentScreen === 'tournament' || currentScreen === 'tournament-result')) {
    showOnlineLobby({ notify: currentScreen === 'tournament-result' });
    return;
  }
  if (currentScreen === 'online-wait' && online.transport) {
    // the back gesture after returning from the share sheet must not close the room by accident
    if (online.role === 'host' && !confirm('Oda kapatılsın mı? Arkadaşın bu kodla bağlanamaz.')) { history.pushState({ app: true }, '', '#online-wait'); return; }
    leaveOnline(); showOnline(); return;
  }
  if (currentScreen === 'online-lobby' && online.transport && !confirm('Odadan çıkılsın mı? Rakibin bağlantısı kesilir.')) {
    history.pushState({ app: true }, '', '#online-lobby');
    return;
  }
  showMenu();
});

function header(title, { onBack, left, right } = {}) {
  return el('header', { class: 'topbar' },
    onBack ? el('button', { type: 'button', class: 'btn btn-icon', 'aria-label': 'Geri', onClick: onBack }, '←') : left || el('span'),
    el('h1', { class: 'topbar-title' }, title),
    right || el('span'),
  );
}

// ---------------------------------------------------------------- menu
/** @param {{ notice?: [string, string] }} [opts] notice: a toast just shown, kept across the update reload */
export function showMenu({ notice } = {}) {
  if (online.transport || online.resuming || reconnectOverlay) { closeReconnect(); leaveOnline(); } // tells the other device we left
  tournament = null;
  if (updateReady) {
    // the new version (and the relay settings it brought) takes over here, as the toast promised
    setScreen('menu');
    // why we left the room ("Rakip odadan ayrıldı") is shown again after the reload; other toasts
    // still on screen ("Yeni sürüm hazır", "sürümleri farklı", …) would be stale on the new page
    if (Array.isArray(notice)) {
      try { sessionStorage.setItem('oyun-gecesi:toast', JSON.stringify(notice)); } catch { /* storage blocked */ }
    }
    setTimeout(() => location.reload(), 150); // lets the 'leave' message go out first
    return;
  }
  setScreen('menu');
  // the theme: a 44-px button that shows the choice's emoji; the select lies on it unseen and opens the
  // phone's own list, so the two header buttons match and the title area stays centred
  const THEME_ICONS = { auto: '🌓', light: '☀️', dark: '🌙' };
  const themeIcon = el('span', { 'aria-hidden': 'true' });
  const themeSelect = el('select', { class: 'select', 'aria-label': 'Tema', onChange: (e) => { applyTheme(e.target.value); themeIcon.textContent = THEME_ICONS[prefs.theme] || '🌓'; } },
    el('option', { value: 'auto' }, '🌓 Sistem'),
    el('option', { value: 'light' }, '☀️ Açık'),
    el('option', { value: 'dark' }, '🌙 Koyu'),
  );
  themeSelect.value = prefs.theme;
  themeIcon.textContent = THEME_ICONS[prefs.theme] || '🌓';
  const themePick = el('span', { class: 'theme-pick' }, themeIcon, themeSelect);
  const soundBtn = el('button', { type: 'button', class: 'btn btn-icon btn-secondary' });
  const showSound = () => {
    soundBtn.textContent = prefs.sound ? '🔊' : '🔇';
    soundBtn.setAttribute('aria-label', prefs.sound ? 'Sesler açık (kapatmak için dokun)' : 'Sesler kapalı (açmak için dokun)');
    soundBtn.setAttribute('aria-pressed', String(prefs.sound));
  };
  soundBtn.addEventListener('click', () => {
    prefs.sound = !prefs.sound;
    save('sound', prefs.sound);
    setSoundEnabled(prefs.sound);
    showSound();
    toast(prefs.sound ? 'Ses efektleri açık' : 'Ses efektleri kapalı');
  });
  showSound();

  render(app,
    // the hero: a night sky with the five categories' colours as party lights
    el('header', { class: 'hero' },
      // the title first for the keyboard and screen readers (the focus lands on it); css puts the bar above it
      el('h1', { class: 'hero-title' }, 'Oyun ', el('span', { class: 'hero-title-glow' }, 'Gecesi')),
      el('div', { class: 'topbar hero-bar' },
        soundBtn,
        el('div', { class: 'hero-deco', 'aria-hidden': 'true' }, ['🎲', '🎴', '🧠', '🔤'].map((e) => el('span', {}, e))),
        themePick),
      el('p', { class: 'hero-lead' }, 'İki kişilik oyunlar. Tek telefonda elden ele ya da iki telefonda oda koduyla.'),
      quickRow((game) => showSetup(game)),
    ),
    el('div', { class: 'mode-row' },
      el('button', { type: 'button', class: 'btn mode-card mode-online', onClick: showOnline },
        el('span', { class: 'mode-icon', 'aria-hidden': 'true' }, '📲'),
        el('span', { class: 'mode-title' }, 'İki telefonda oyna'),
        el('span', { class: 'mode-sub' }, 'oda kodu ile')),
      el('button', { type: 'button', class: 'btn mode-card mode-tour', 'data-group': 'fav', onClick: () => showTournamentSetup() },
        el('span', { class: 'mode-icon', 'aria-hidden': 'true' }, '🏆'),
        el('span', { class: 'mode-title' }, 'Oyun gecesi turnuvası'),
        el('span', { class: 'mode-sub' }, 'art arda birkaç oyun')),
    ),
    searchBox(),
    gameSections((game) => showSetup(game)),
    el('footer', { class: 'footer muted' },
      el('button', { type: 'button', class: 'linkish', onClick: showRecords }, '🏅 Skor tablosu'), ' ',
      el('a', { href: 'tests/index.html' }, 'Testler'), ' ',
      el('a', { href: 'README.md' }, 'Kaynak ve lisanslar'),
    ),
  );
}

/** Game cards grouped into sections (used by the menu and the online lobby). */
/** All-time records between every pair of players, per game. */
export function showRecords() {
  setScreen('records');
  const rows = [];
  for (const key of keys('record:')) {
    const m = key.match(/^record:([^:]+):(.*)\|(.*)$/);
    const rec = load(key, null);
    if (!m || !rec || !Array.isArray(rec.wins)) continue;
    const stored = Array.isArray(rec.names) && rec.names.length === 2;
    const names = stored ? rec.names.map(String) : [capitalizeTR(m[2]), capitalizeTR(m[3])]; // old records: from the key
    rows.push({ key, pair: `${m[2]}|${m[3]}`, stored, game: findGame(m[1]), gameId: m[1], names, wins: rec.wins, draws: rec.draws || 0, rounds: rec.rounds || 0 });
  }
  const pairs = new Map(); // grouped by the lowercased key pair; shown with the stored display names when any record has them
  for (const r of rows) {
    const id = r.pair;
    if (!pairs.has(id)) pairs.set(id, { names: r.names, rows: [], wins: [0, 0], draws: 0, rounds: 0 });
    const pr = pairs.get(id);
    if (r.stored && !pr.stored) { pr.names = r.names; pr.stored = true; }
    pr.rows.push(r);
    pr.wins[0] += r.wins[0]; pr.wins[1] += r.wins[1]; pr.draws += r.draws; pr.rounds += r.rounds;
  }
  const sections = [...pairs.values()].sort((x, y) => y.rounds - x.rounds).map((pr) => el('section', { class: 'section card records-pair' },
    // head to head: name, score, name (the text reads as before: "Ayşe 3 – 1 Mehmet")
    el('h2', { class: 'section-title records-h2' },
      el('span', { class: `rp-name${pr.wins[0] > pr.wins[1] ? ' ahead' : ''}` }, pr.names[0]), ' ',
      el('span', { class: 'rp-score' }, `${pr.wins[0]} – ${pr.wins[1]}`), ' ',
      el('span', { class: `rp-name right${pr.wins[1] > pr.wins[0] ? ' ahead' : ''}` }, pr.names[1])),
    el('p', { class: 'muted records-sub' }, `${pr.rounds} tur${pr.draws ? `, ${pr.draws} berabere` : ''}`),
    el('div', { class: 'records-list' }, pr.rows.sort((x, y) => y.rounds - x.rounds).map((r) => el('div', { class: 'records-row', 'data-group': r.game ? r.game.meta.group : null },
      el('span', { class: 'records-game' }, r.game ? [miniIcon(r.game), ` ${r.game.meta.name}`] : r.gameId),
      el('span', { class: 'records-score' }, `${r.wins[0]} – ${r.wins[1]}`, r.draws ? [' ', el('span', { class: 'records-draws' }, `${r.draws} berabere`)] : null)))),
    el('button', {
      type: 'button', class: 'btn btn-small btn-danger-quiet records-reset',
      onClick: () => { if (confirm(`${pr.names[0]} – ${pr.names[1]} skorları silinsin mi?`)) { pr.rows.forEach((r) => remove(r.key)); showRecords(); } },
    }, 'Bu çiftin skorlarını sıfırla'),
  ));
  render(app,
    header('Skor tablosu', { onBack: showMenu }),
    sections.length ? sections : el('section', { class: 'section card empty-card' },
      el('div', { class: 'empty-emoji', 'aria-hidden': 'true' }, '🏅'),
      el('p', { class: 'lead' }, 'Henüz kayıtlı skor yok. Bir oyun bitince kazanan burada birikir (oyuncu adlarına göre).'),
      el('button', { type: 'button', class: 'btn btn-primary', onClick: showMenu }, 'Oyunlara dön')),
  );
}

// ---------------------------------------------------------------- tournament
/** Pick several games to play back to back; every game's winner scores a point. */
export function showTournamentSetup({ onlineHost = false } = {}) {
  setScreen('tournament');
  const names = prefs.players.slice();
  // the games and the count picked for the last tournament come back ("Yeni turnuva" keeps them)
  const last = load('tour-choice', null);
  const lastIds = last && Array.isArray(last.ids) ? last.ids.filter((id) => findGame(id)) : [];
  const chosen = new Set(lastIds.length ? lastIds : games.map((g) => g.id));
  let count = last && [0, 3, 5, 7].includes(last.count) ? last.count : 5;
  const nameFields = onlineHost
    ? el('div', { class: 'field' }, el('div', { class: 'muted' }, `Oyuncular: ${online.players[0]} (sen) ve ${online.players[1]}`))
    : el('div', { class: 'names' }, [0, 1].map((i) => el('div', { class: 'field' },
      el('label', { for: `name-${i}` }, `${i + 1}. oyuncu`),
      el('input', { type: 'text', class: 'input', id: `name-${i}`, maxlength: 40, autocomplete: 'off', value: names[i], onBeforeinput: guardName, onInput: (e) => { names[i] = fitNameInput(e.target); } }))));
  const countSelect = el('select', { class: 'select', id: 'tour-count', onChange: (e) => { count = Number(e.target.value); } },
    [3, 5, 7].map((n) => el('option', { value: String(n) }, `${n} oyun`)), el('option', { value: '0' }, 'Seçilen oyunların hepsi'));
  countSelect.value = String(count);
  const boxes = [];
  // how many games are ticked, beside "Turnuvayı başlat" (the list is long: its top is off screen)
  const countNote = el('span', { class: 'tour-count-note', 'aria-live': 'polite' });
  const showCount = () => render(countNote, el('strong', {}, String(chosen.size)), ' oyun seçili');
  const groupBox = (g) => {
    const list = games.filter((game) => game.meta.group === g.id);
    // a heading for screen readers' heading list (role: an h3 would take the headings' line height),
    // and its games' checkboxes grouped under its name
    return el('div', { class: 'tour-group', 'data-group': g.id },
      el('div', { class: 'col-title', role: 'heading', 'aria-level': '3', id: `tour-title-${g.id}` }, el('span', { class: 'cat-icon', 'aria-hidden': 'true' }, GROUP_ICONS[g.id] || '🎲'), g.title),
      el('div', { class: 'tour-games', role: 'group', 'aria-labelledby': `tour-title-${g.id}` }, list.map((game) => {
        const cb = el('input', { type: 'checkbox', id: `tour-${game.id}`, onChange: (e) => { if (e.target.checked) chosen.add(game.id); else chosen.delete(game.id); showCount(); } });
        cb.checked = chosen.has(game.id);
        boxes.push(cb);
        return el('label', { class: 'tour-game', for: `tour-${game.id}` }, cb, ' ', miniIcon(game), ` ${game.meta.name}`);
      })));
  };
  const setAll = (on) => { boxes.forEach((cb) => { cb.checked = on; }); games.forEach((g) => (on ? chosen.add(g.id) : chosen.delete(g.id))); showCount(); };
  showCount();
  const start = () => {
    const pool = games.filter((g) => chosen.has(g.id));
    if (!pool.length) { toast('En az bir oyun seç', { kind: 'error' }); return; }
    const players = onlineHost ? online.players : names.map((n, i) => n.trim() || DEFAULT_PLAYERS[i]);
    if (!onlineHost && samePlayers(players)) { toast('İki oyuncunun adı farklı olmalı', { kind: 'error' }); return; }
    if (!onlineHost) { prefs.players = players; save('players', players); }
    save('tour-choice', { ids: [...chosen], count });
    const order = shuffle(createRng(randomSeed()), pool).map((g) => g.id);
    const ids = count ? Array.from({ length: count }, (_, i) => order[i % order.length]) : order;
    tournament = { ids, index: 0, wins: [0, 0], draws: 0, results: [], players, onlineHost };
    startTournamentGame();
  };
  render(app,
    header('Oyun gecesi turnuvası', { onBack: () => (onlineHost ? showOnlineLobby() : showMenu()) }),
    el('p', { class: 'lead' }, 'Seçtiğin oyunlardan rastgele bir sıra kurulur; her oyunun kazananı 1 puan alır, sonda toplam puana bakılır. Her oyun kendi kayıtlı ayarlarıyla başlar.'),
    el('section', { class: 'section card setup-card' }, nameFields, el('div', { class: 'field' }, el('label', { for: 'tour-count' }, 'Kaç oyun?'), countSelect)),
    el('section', { class: 'section card tour-card' },
      el('div', { class: 'tour-head' },
        el('h2', { class: 'section-title' }, 'Oyunlar'),
        el('span', { class: 'tour-all' }, el('button', { type: 'button', class: 'btn btn-small', onClick: () => setAll(true) }, 'Hepsi'), ' ', el('button', { type: 'button', class: 'btn btn-small', onClick: () => setAll(false) }, 'Hiçbiri'))),
      groups.map(groupBox)),
    el('div', { class: 'action-bar tour-start' }, countNote, el('button', { type: 'button', class: 'btn btn-primary btn-big', onClick: start }, 'Turnuvayı başlat')),
  );
}

async function startTournamentGame() {
  const t = tournament;
  if (!t) { showMenu(); return; }
  const game = findGame(t.ids[t.index]);
  if (!game) { showMenu(); return; }
  const options = { ...settingsForm(game).values, seed: randomSeed() };
  try {
    const ctx = await loadGameData(game);
    if (tournament !== t) return; // the user left meanwhile
    const info = { index: t.index, total: t.ids.length, wins: t.wins.slice(), results: t.results.slice() };
    if (t.onlineHost) {
      if (!online.transport || online.resuming) { // the link dropped while the data loaded: keep the room
        if (online.resuming || reconnectOverlay) toast('Bağlantı yok; yeniden bağlanınca "Sonraki oyun"a tekrar bas', { kind: 'error', duration: 4000 });
        return;
      }
      startOnlineGame(game, options, ctx, [0, 0], info);
    } else {
      showPlay({ game, options, players: t.players, ctx, mode: 'local', self: null, scores: [0, 0] });
    }
  } catch (err) {
    console.error(err);
    toast(err.message || 'Veri yüklenemedi', { kind: 'error', duration: 4000 });
    showMenu();
  }
}

/** "Ayşe turnuvayı kazandı: 2–1" and the game-by-game list: the host's result screen, and the guest's last game panel. */
function tournamentSummary(wins, results, players) {
  const [a, b] = wins;
  // "Ayşe turnuvayı kazandı: 2–1" / "Berabere: 1–1", the winner large and the score kept on one line
  const score = el('span', { class: 'result-score' }, `${Math.max(a, b)}–${Math.min(a, b)}`);
  const line = a === b
    ? el('span', { class: 'result-text' }, el('strong', { class: 'result-name' }, 'Berabere'), ': ', score)
    : el('span', { class: 'result-text' }, el('strong', { class: 'result-name' }, players[a > b ? 0 : 1]), ' turnuvayı kazandı: ', score);
  const draws = results.filter((r) => r.winner == null).length;
  return [
    el('div', { class: 'result-banner' }, el('span', { class: 'result-emoji', 'aria-hidden': 'true' }, a === b ? '🤝' : '🏆'), line),
    el('p', { class: 'muted tour-sub' }, `${results.length} oyun${draws ? `, ${draws} berabere` : ''}`),
    el('section', { class: 'section card tour-results' }, el('div', { class: 'records-list' }, results.map((r, i) => {
      const game = findGame(r.id);
      return el('div', { class: 'records-row', 'data-group': game ? game.meta.group : null }, el('span', {}, `${i + 1}. `, game ? [miniIcon(game), ` ${game.meta.name}`] : r.id), el('span', { class: 'records-score' }, r.winner == null ? 'berabere' : players[r.winner]));
    }))),
  ];
}

function showTournamentResult() {
  const t = tournament;
  if (!t) { showMenu(); return; }
  setScreen('tournament-result');
  const onlineHost = t.onlineHost;
  render(app,
    header('Turnuva sonucu', { onBack: () => (onlineHost ? showOnlineLobby({ notify: true }) : showMenu()) }),
    tournamentSummary(t.wins, t.results.slice(), t.players),
    el('div', { class: 'row end-actions end-long', style: { marginTop: '12px' } },
      el('button', { type: 'button', class: 'btn btn-primary btn-big', onClick: () => showTournamentSetup({ onlineHost }) }, 'Yeni turnuva'),
      el('button', { type: 'button', class: 'btn btn-secondary btn-big', onClick: () => (onlineHost ? showOnlineLobby({ notify: true }) : showMenu()) }, onlineHost ? 'Lobiye dön' : 'Ana menü'),
    ),
  );
}

/** Lower case without Turkish marks: "sarki" finds "Şarkı Süresi", "kizma" finds "Kızma Birader". */
const foldTR = (x) => String(x).toLocaleLowerCase('tr-TR').replace(/[şçğıöüâîû]/g, (c) => ({ ş: 's', ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ü: 'u', â: 'a', î: 'i', û: 'u' })[c]);

/** Filters the game cards below by name as you type (46 games are a long list). */
function searchBox() {
  // nothing matches: say so, instead of an empty gap that looks like a list that failed to load
  const none = el('p', { class: 'muted search-none', role: 'status', hidden: true });
  const input = el('input', {
    type: 'search', class: 'input', id: 'game-search', placeholder: 'Oyun ara…', autocomplete: 'off', 'aria-label': 'Oyun ara',
    onInput: (e) => {
      const raw = e.target.value.trim();
      const q = foldTR(raw);
      let shown = 0;
      document.querySelectorAll('.game-card-wrap').forEach((card) => {
        const name = (card.querySelector('.game-name') || {}).textContent || '';
        card.hidden = !!q && !foldTR(name).includes(q);
        if (!card.hidden) shown += 1;
      });
      document.querySelectorAll('#app section.section').forEach((sec) => {
        const cards = sec.querySelectorAll('.game-card-wrap');
        if (cards.length) sec.hidden = ![...cards].some((c) => !c.hidden);
      });
      none.hidden = !q || shown > 0;
      none.textContent = none.hidden ? '' : `"${raw}" adında bir oyun yok.`;
    },
  });
  return el('div', { class: 'field search-field' }, input, none);
}

/** Shortcuts above the list: the game played last and a random pick. */
function quickRow(onPick) {
  const last = findGame(load('last-game', null));
  const random = () => onPick(games[Math.floor(Math.random() * games.length)]);
  // one row: on a narrow phone with both shortcuts the words in .quick-pre are left to screen readers
  // ("⭕ XOX", "🔀 Rastgele"), and a long name is cut with "…"
  return el('div', { class: `quick-row${last ? ' has-last' : ''}` },
    last ? el('button', { type: 'button', class: 'btn btn-secondary btn-small quick-last', onClick: () => onPick(last) },
      miniIcon(last), ' ', el('span', { class: 'quick-label' }, el('span', { class: 'quick-pre' }, 'Son oynanan: '), last.meta.name)) : null,
    el('button', { type: 'button', class: 'btn btn-secondary btn-small quick-random', onClick: random },
      '🔀 ', el('span', { class: 'quick-label' }, 'Rastgele', el('span', { class: 'quick-pre' }, ' oyun'))),
  );
}

const isFavorite = (game) => prefs.favorites.includes(game.id);
function toggleFavorite(game) {
  prefs.favorites = isFavorite(game) ? prefs.favorites.filter((id) => id !== game.id) : prefs.favorites.concat([game.id]);
  save('favorites', prefs.favorites);
}

/** A game's emoji in a line of text (lists, the shortcut), on a small light disc: a black one (♟️ ⚫ ♠️) shows on a dark page too. */
const miniIcon = (game) => el('span', { class: 'mini-icon', 'aria-hidden': 'true' }, game.meta.icon || '🎲');

/** The categories' badges (menu sections, the setup screen's category, the tournament's game list): none is a game's own icon. */
const GROUP_ICONS = { kelime: '🔤', tanisma: '💬', zeka: '🧠', masa: '🏰', kart: '🎴', fav: '⭐' };

/** Game cards grouped into sections; starred games sit in a "Favoriler" section on top. */
function gameSections(onPick) {
  const wrap = el('div', { class: 'game-sections' });
  const build = () => {
    const card = (game) => {
      const fav = isFavorite(game);
      return el('div', { class: 'game-card-wrap', 'data-group': game.meta.group || null },
        el('button', { type: 'button', class: 'card game-card', onClick: () => onPick(game) },
          el('div', { class: 'game-icon', 'aria-hidden': 'true' }, game.meta.icon || '🎲'),
          el('div', { class: 'game-text' },
            el('div', { class: 'game-name' }, game.meta.name),
            el('div', { class: 'game-desc' }, game.meta.description),
          )),
        el('button', {
          type: 'button', class: `fav-btn ${fav ? 'on' : ''}`, 'aria-label': `${game.meta.name}: ${fav ? 'favorilerden çıkar' : 'favorilere ekle'}`, 'aria-pressed': fav ? 'true' : 'false',
          onClick: (e) => {
            toggleFavorite(game); build(); const q = document.getElementById('game-search'); if (q && q.value) q.dispatchEvent(new Event('input'));
            // the list was rebuilt: the focus goes back to this game's star (now in or out of "Favoriler");
            // the page scrolls after it only for the keyboard (a tap's click has a detail)
            const star = [...wrap.querySelectorAll('.fav-btn')].find((b) => (b.getAttribute('aria-label') || '').startsWith(`${game.meta.name}:`));
            if (star && star.getClientRects().length) star.focus({ preventScroll: e.detail !== 0 });
          },
        }, fav ? '★' : '☆'),
      );
    };
    // each category's section in its own colour, with its emoji badge (data-group: css)
    const section = (title, list, group) => el('section', { class: 'section cat-section', 'data-group': group || null },
      el('h2', { class: 'section-title cat-title' }, el('span', { class: 'cat-icon', 'aria-hidden': 'true' }, GROUP_ICONS[group] || '🎲'), title),
      el('div', { class: 'game-list' }, list.map(card)));
    const favs = games.filter(isFavorite);
    const used = new Set(favs.map((g) => g.id));
    const sections = favs.length ? [section('Favoriler', favs, 'fav')] : [];
    groups.forEach((g) => {
      const list = games.filter((game) => game.meta.group === g.id && !used.has(game.id));
      list.forEach((game) => used.add(game.id));
      if (list.length) sections.push(section(g.title, list, g.id));
    });
    const rest = games.filter((game) => !used.has(game.id));
    if (rest.length) sections.push(section('Diğer', rest));
    wrap.replaceChildren(...sections);
  };
  build();
  return wrap;
}

// ---------------------------------------------------------------- setup
function settingsForm(game) {
  const stored = load(`settings:${game.id}`, {});
  const values = {};
  const fields = (game.meta.settings || []).map((s) => {
    let value = stored[s.key] !== undefined ? stored[s.key] : s.default;
    // settings saved by an older version may no longer match the options
    if (s.type === 'select' && !s.options.some((o) => String(o.value) === String(value))) value = s.default;
    if (s.type === 'number') value = clamp(Number(value), s);
    if (s.type === 'toggle') value = !!value;
    values[s.key] = value;
    const helpId = s.help ? `help-${s.key}` : null; // the help text is read with its control
    let input;
    if (s.type === 'select') {
      input = el('select', { class: 'select', id: `set-${s.key}`, 'aria-describedby': helpId, onChange: (e) => { values[s.key] = coerce(s, e.target.value); } },
        s.options.map((o) => el('option', { value: String(o.value) }, o.label)));
      input.value = String(value);
    } else if (s.type === 'toggle') {
      input = el('input', { type: 'checkbox', id: `set-${s.key}`, 'aria-describedby': helpId, onChange: (e) => { values[s.key] = e.target.checked; } });
      input.checked = !!value;
    } else {
      input = el('input', {
        type: 'number', class: 'input', id: `set-${s.key}`, min: s.min, max: s.max, step: s.step || 1, inputmode: 'numeric', 'aria-describedby': helpId,
        onChange: (e) => { values[s.key] = e.target.value === '' ? s.default : clamp(Number(e.target.value), s); e.target.value = values[s.key]; },
      });
      input.value = value;
    }
    return el('div', { class: `field ${s.type === 'toggle' ? 'field-toggle' : ''}` },
      el('label', { for: `set-${s.key}` }, s.label),
      input,
      s.help ? el('div', { class: 'help muted', id: helpId }, s.help) : null,
    );
  });
  return { fields, values };
}

function coerce(setting, raw) {
  const opt = setting.options.find((o) => String(o.value) === String(raw));
  return opt ? opt.value : raw;
}

function clamp(n, s) {
  if (!Number.isFinite(n)) return s.default;
  if (s.min !== undefined) n = Math.max(s.min, n);
  if (s.max !== undefined) n = Math.min(s.max, n);
  return n;
}

/**
 * Setup screen for a game. In online mode (host) the players are fixed and the
 * options are sent to the guest when the game starts.
 */
export function showSetup(game, { onlineHost = false } = {}) {
  setScreen(`setup-${game.id}`);
  const { fields, values } = settingsForm(game);
  const names = prefs.players.slice();

  const nameFields = onlineHost
    ? el('div', { class: 'field' }, el('div', { class: 'muted' }, `Oyuncular: ${online.players[0]} (sen) ve ${online.players[1]}`))
    : el('div', { class: 'names' },
      [0, 1].map((i) => el('div', { class: 'field' },
        el('label', { for: `name-${i}` }, `${i + 1}. oyuncu`),
        el('input', {
          type: 'text', class: 'input', id: `name-${i}`, maxlength: 40, autocomplete: 'off',
          value: names[i], onBeforeinput: guardName, onInput: (e) => { names[i] = fitNameInput(e.target); showRecord(); },
        }),
      )),
    );

  const extra = el('div');
  if (game.setupExtra) {
    try { game.setupExtra(extra, { load, save }); } catch (err) { console.warn(err); }
  }
  // the record line follows the names in the fields, so that "Sıfırla" resets the pair shown there
  const record = el('div');
  function showRecord() { render(record, recordView(game, onlineHost ? online.players : names.map((n, i) => n.trim() || DEFAULT_PLAYERS[i]))); }
  showRecord();

  const startBtn = el('button', { type: 'button', class: 'btn btn-primary btn-big btn-block' }, 'Başla');
  startBtn.addEventListener('click', async () => {
    const players = onlineHost ? online.players : names.map((n, i) => n.trim() || DEFAULT_PLAYERS[i]);
    // the scoreboard, the end panel and the records could not say who won
    if (!onlineHost && samePlayers(players)) { toast('İki oyuncunun adı farklı olmalı', { kind: 'error' }); return; }
    if (!onlineHost) { prefs.players = players; save('players', players); }
    save(`settings:${game.id}`, values);
    save('last-game', game.id);
    startBtn.disabled = true;
    startBtn.textContent = 'Yükleniyor…';
    try {
      const ctx = await loadGameData(game);
      const options = { ...values, seed: randomSeed() };
      if (onlineHost && (!online.transport || online.resuming)) { // the room dropped while the data loaded
        if (currentScreen === `setup-${game.id}`) { // otherwise the room was left meanwhile: nothing to say
          toast('Bağlantı yok; yeniden bağlanınca tekrar dene', { kind: 'error', duration: 4000 });
          startBtn.disabled = false;
          startBtn.textContent = 'Başla';
        }
        return;
      }
      if (onlineHost) startOnlineGame(game, options, ctx);
      else showPlay({ game, options, players, ctx, mode: 'local', self: null });
    } catch (err) {
      console.error(err);
      toast(err.message || 'Veri yüklenemedi', { kind: 'error', duration: 4000 });
      startBtn.disabled = false;
      startBtn.textContent = 'Başla';
    }
  });

  const group = groups.find((g) => g.id === game.meta.group);
  render(app,
    header(game.meta.name, { onBack: onlineHost ? showOnlineLobby : showMenu }),
    // the game's card: its emoji, its category (in the category's colour) and what it is about
    el('div', { class: 'setup-hero' },
      el('div', { class: 'setup-icon', 'aria-hidden': 'true' }, game.meta.icon || '🎲'),
      el('div', { class: 'setup-hero-text' },
        group ? el('span', { class: 'cat-pill' }, el('span', { 'aria-hidden': 'true' }, `${GROUP_ICONS[group.id] || '🎲'} `), group.title) : null,
        el('p', { class: 'lead' }, game.meta.description))),
    // the rules open in the same sheet as the game's "?" (its "Tamam" and × always on screen)
    el('button', { type: 'button', class: 'rules-card rules-open', 'aria-haspopup': 'dialog', onClick: () => showRulesOverlay(game) },
      el('span', { class: 'sum-icon', 'aria-hidden': 'true' }, '📖'), el('span', { class: 'rules-open-label' }, 'Kurallar'),
      el('span', { class: 'rules-open-hint' }, 'nasıl oynanır?')),
    el('section', { class: 'section card setup-card' }, onlineHost ? null : el('h2', { class: 'section-title' }, 'Oyuncular'), nameFields, record),
    fields.length ? el('section', { class: 'section card setup-card' }, el('h2', { class: 'section-title' }, 'Ayarlar'), fields) : null,
    extra,
    // "Başla" stays at the bottom of the screen while the settings scroll under it
    el('div', { class: 'action-bar setup-start' }, startBtn),
  );
}

// ---------------------------------------------------------------- all-time record per game and player pair
const NAME_MAX = 20; // UTF-16 units, as the fields' old maxlength
/**
 * A name cut to 20 units at a whole character: an emoji made of several (a family, a flag) is kept
 * whole or left out, never cut in the middle into a different emoji (the fields allow more, so the
 * browser does not cut it first).
 */
function fitName(v) {
  const s = String(v);
  if (s.length <= NAME_MAX) return s;
  const parts = typeof Intl !== 'undefined' && Intl.Segmenter
    ? [...new Intl.Segmenter('tr', { granularity: 'grapheme' }).segment(s)].map((x) => x.segment)
    : Array.from(s);
  let out = '';
  for (const part of parts) { if (out.length + part.length > NAME_MAX) break; out += part; }
  return out.replace(/\u200d+$/, '');
}
function fitNameInput(input) {
  const v = fitName(input.value);
  if (v !== input.value) { // (a paste, or an input method the guard below cannot stop): cut, the caret stays
    const at = Math.min(typeof input.selectionStart === 'number' ? input.selectionStart : v.length, v.length);
    input.value = v;
    try { input.setSelectionRange(at, at); } catch { /* not a text field */ }
  }
  return v;
}
/** Typed text that does not fit a full name is not put in at all (as maxlength did): the rest of the name and the caret stay as they are. */
function guardName(e) {
  if (e.inputType !== 'insertText' || !e.data || e.isComposing) return;
  const input = e.target;
  const room = NAME_MAX - (input.value.length - (input.selectionEnd - input.selectionStart));
  if (e.data.length > room) e.preventDefault();
}
const recordName = (n) => String(n).trim().toLocaleLowerCase('tr-TR').replace(/[|:]/g, ' ');
/** The two names would read the same on the scoreboard and in the records ("Ali" and "ali"). */
const samePlayers = (players) => recordName(players[0]) === recordName(players[1]);
// records are stored with the pair in alphabetical order so that both seat orders share one key
const recordSwapped = (players) => recordName(players[0]) > recordName(players[1]);
function recordKey(gameId, players) {
  const [a, b] = players.map(recordName);
  return a <= b ? `record:${gameId}:${a}|${b}` : `record:${gameId}:${b}|${a}`;
}
function loadRecord(gameId, players) {
  const rec = load(recordKey(gameId, players), null);
  if (!rec || !Array.isArray(rec.wins)) return null;
  const swapped = recordSwapped(players);
  return { wins: swapped ? [rec.wins[1], rec.wins[0]] : rec.wins.slice(), draws: rec.draws || 0, rounds: rec.rounds || 0 };
}
function bumpRecord(gameId, players, result) {
  const rec = loadRecord(gameId, players) || { wins: [0, 0], draws: 0, rounds: 0 };
  rec.rounds += 1;
  if (result.draw) rec.draws += 1; else rec.wins[result.winner] += 1;
  const swapped = recordSwapped(players);
  const names = players.map((n) => String(n).trim());
  // the display names travel with the record: the key is lowercased and cannot restore "Ayşe N."
  save(recordKey(gameId, players), { wins: swapped ? [rec.wins[1], rec.wins[0]] : rec.wins, draws: rec.draws, rounds: rec.rounds, names: swapped ? [names[1], names[0]] : names });
}
function recordView(game, players) {
  const rec = loadRecord(game.id, players);
  if (!rec || !rec.rounds) return null;
  const box = el('div', { class: 'record' });
  render(box,
    // "🏆 Ayşe 3 – 1 Mehmet · 4 tur": the scores between the names, kept on one line
    el('span', { class: 'record-text' }, '🏆 Bu oyunda: ', el('b', {}, players[0]), ' ', el('b', { class: 'record-score' }, `${rec.wins[0]} – ${rec.wins[1]}`), ' ', el('b', {}, players[1]),
      `${rec.draws ? `, ${rec.draws} berabere` : ''} · ${rec.rounds} tur`),
    ' ',
    el('button', { type: 'button', class: 'btn btn-small btn-danger-quiet', onClick: (e) => {
      // the line goes away with its button: the focus goes to the top of its card (not a name field:
      // a phone would open its keyboard), so Tab carries on through the names
      const card = e.currentTarget === document.activeElement && box.closest('section');
      remove(recordKey(game.id, players)); box.remove();
      const top = card && (card.querySelector('h2') || card.firstElementChild);
      if (top) { top.setAttribute('tabindex', '-1'); top.style.outline = 'none'; top.focus({ preventScroll: true }); }
      announce('Skor sıfırlandı.');
    } }, 'Sıfırla'),
  );
  return box;
}

function rulesBody(game) {
  const text = game.meta.rules || '';
  return el('div', { class: 'rules-body' }, text.split('\n').filter(Boolean).map((line) => el('p', {}, line)));
}

// ---------------------------------------------------------------- play
let activeSession = null;

/**
 * @param {object} p
 * @param {object} p.game
 * @param {object} p.options
 * @param {string[]} p.players
 * @param {object} p.ctx
 * @param {'local'|'online'} p.mode
 * @param {0|1|null} p.self
 * @param {object} [p.initialState]   guest side: state received from the host
 * @param {number[]} [p.scores]
 */
export function showPlay(p) {
  const scores = p.scores || [0, 0];
  const isOnline = p.mode === 'online';
  const gameBox = el('div', { class: 'game-box' });
  const scoreBox = el('div');
  const actions = el('div', { class: 'play-actions' });

  const exit = () => {
    const question = leavePlayQuestion();
    if (question && !confirm(question)) return;
    if (isOnline) { showOnlineLobby({ notify: true }); } else showMenu();
  };

  const rulesBtn = el('button', { type: 'button', class: 'btn btn-icon', 'aria-label': 'Kurallar', onClick: () => showRulesOverlay(p.game) }, '?');

  setScreen('play', () => {
    if (activeSession) { activeSession.destroy(); activeSession = null; }
  });
  if (p.game.meta.group) document.documentElement.dataset.group = p.game.meta.group; // the game's colour (css)
  liftToast(); // a note still up from the lobby (the version note) must not lie over the game's keypad
  document.title = `${p.game.meta.name} — Oyun Gecesi`;

  const updateScore = () => {
    const turn = activeSession ? activeSession.currentTurn() : null;
    // simultaneous games: online nobody is 'on turn'; on one phone only the player holding it (private turn)
    const highlight = turn && !(turn.simultaneous && (isOnline || !turn.private)) ? turn.player : null;
    render(scoreBox, createScoreboard({ players: p.players, scores, turn: highlight, self: p.self }));
  };

  const session = new Session({
    game: p.game,
    options: p.options,
    players: p.players,
    container: gameBox,
    mode: p.mode,
    self: p.self,
    transport: isOnline ? online.transport : null,
    tag: isOnline ? (online.gameNo || 0) : null, // a guest's "ready" from an earlier game must not count here
    ctx: { ...p.ctx, vibrate: prefs.vibrate },
    onChange: updateScore,
    // the record is written as soon as the game is decided: leaving while the last shot still plays
    // out (Bilardo's end panel waits for the balls) must not lose it
    // (a team game, İbre, has no winner to record)
    onResult: (result) => { if (!result.together) bumpRecord(p.game.id, p.players, result); },
    onEnd: (result) => {
      playEnd(!!result.draw);
      let text;
      let resultLine; // the same words, the winner large in the game's colour (the banner's text reads as `text`)
      if (result.draw) {
        text = result.together ? `Birlikte ${result.together}!` : 'Berabere!';
        resultLine = el('span', { class: 'result-text' }, el('strong', { class: 'result-name' }, text));
      } else {
        const pts = Number(result.points) > 0 ? Number(result.points) : 1;
        scores[result.winner] += pts;
        const gaveUp = result.gaveUp === 0 || result.gaveUp === 1 ? `${p.players[result.gaveUp]} pes etti: ` : '';
        text = `${gaveUp}${p.players[result.winner]} kazandı!${pts > 1 ? ` (+${pts} puan)` : ''}`;
        resultLine = el('span', { class: 'result-text' },
          gaveUp ? [el('span', { class: 'result-pre' }, gaveUp.trim()), ' '] : null,
          el('strong', { class: 'result-name' }, p.players[result.winner]), ' kazandı!',
          pts > 1 ? el('span', { class: 'result-pts' }, ` (+${pts} puan)`) : null);
      }
      announce(text, p.players); // screen readers hear the result
      updateScore();
      // tournament bookkeeping: the host (or the single phone) keeps the tally; the guest shows what the host sent
      const t = tournament && (!isOnline || p.self === 0) ? tournament : null;
      let tally = null;
      let guestResults = null; // the guest's last game: the host's list of the earlier games plus this one
      if (t) {
        if (result.draw) t.draws += 1; else t.wins[result.winner] += 1;
        t.results.push({ id: p.game.id, winner: result.draw ? null : result.winner });
        t.index += 1;
        tally = { index: t.index, total: t.ids.length, wins: t.wins };
      } else if (isOnline && p.self === 1 && online.tournament) {
        const info = online.tournament;
        const wins = Array.isArray(info.wins) ? info.wins.slice() : [0, 0];
        if (!result.draw) wins[result.winner] += 1;
        tally = { index: Number(info.index) + 1, total: Number(info.total), wins };
        if (tally.index >= tally.total && Array.isArray(info.results) && info.results.length === tally.index - 1) {
          guestResults = info.results.map((r) => ({ id: String(r && r.id), winner: r && (r.winner === 0 || r.winner === 1) ? r.winner : null }))
            .concat({ id: p.game.id, winner: result.draw ? null : result.winner });
        }
      }
      // "Turnuva 2/5: Ayşe 1 – 1 Mehmet", with dots for the games played and the score in a pill
      const tallyLine = tally ? el('div', { class: 'result-tally' },
        tally.total <= 12 ? el('span', { class: 'tally-dots', 'aria-hidden': 'true' }, Array.from({ length: tally.total }, (_, k) => el('i', { class: k < tally.index ? 'on' : '' }))) : null,
        el('span', { class: 'tally-step' }, `Turnuva ${tally.index}/${tally.total}:`), ' ',
        el('span', { class: 'tally-names' }, `${p.players[0]} `, el('span', { class: 'tally-score' }, `${tally.wins[0]} – ${tally.wins[1]}`), ` ${p.players[1]}`)) : null;
      let again;
      let stack = false; // a long first button ("Sonraki oyun: …", the guest's waiting line) gets the row to itself
      let longFirst = false; // a fairly long one ("Turnuva sonucu"): halves only where it fits on one line
      if (t) {
        const last = t.index >= t.ids.length;
        stack = !last;
        longFirst = last; // "Turnuva sonucu"
        const nextGame = last ? null : findGame(t.ids[t.index]);
        again = el('button', {
          type: 'button', class: 'btn btn-primary btn-big',
          onClick: async (e) => {
            if (last) { showTournamentResult(); return; }
            const b = e.currentTarget; // the next game's data may take a moment (the song list is large)
            const label = b.textContent;
            b.disabled = true;
            b.textContent = 'Yükleniyor…';
            await startTournamentGame();
            if (b.isConnected) { b.disabled = false; b.textContent = label; }
          },
        }, last ? 'Turnuva sonucu' : `Sonraki oyun: ${nextGame ? nextGame.meta.name : '?'}`);
      } else if (isOnline && p.self === 1 && online.tournament) {
        stack = !(tally && tally.index >= tally.total);
        again = el('span', { class: 'muted' }, tally && tally.index >= tally.total ? 'Turnuva bitti.' : `${online.players ? online.players[0] : 'Odayı kuran'} sonraki oyunu başlatacak…`);
      } else {
        // end-pair: "Yeni tur" and the button beside it keep equal widths, whatever the first one says
        again = el('button', { type: 'button', class: `btn btn-primary btn-big end-pair${isOnline && p.self === 0 ? ' rematch-btn' : ''}` }, el('span', { class: 'next-label' }, 'Yeni tur'));
        if (isOnline && p.self !== 0) {
          again.textContent = 'Yeni tur iste';
          again.addEventListener('click', () => {
            const focused = document.activeElement === again;
            online.transport.send({ t: 'rematch' }); again.disabled = true; again.textContent = 'İstendi ✓'; // (one line: nothing moves)
            // the disabled button drops the focus: the result line takes it (not "Lobiye dön" beside
            // it: a second Enter must not leave), and the request is said
            const banner = focused && actions.querySelector('.result-banner');
            if (banner) { banner.setAttribute('tabindex', '-1'); banner.style.outline = 'none'; banner.focus({ preventScroll: true }); }
            announce(`Yeni tur istendi; ${p.players[0]} başlatınca başlar.`, p.players);
          });
        } else {
          again.addEventListener('click', () => {
            const options = { ...p.options, seed: randomSeed() };
            if (isOnline) startOnlineGame(p.game, options, p.ctx, scores);
            else showPlay({ ...p, options, scores });
          });
        }
      }
      const shareText = `${p.game.meta.name}: ${p.players[0]} ${scores[0]} – ${scores[1]} ${p.players[1]}${result.together ? ` (birlikte ${result.together})` : result.draw ? ' (son tur berabere)' : ` (son turu ${p.players[result.winner]} aldı)`} · Oyun Gecesi ${location.origin}${location.pathname}`;
      const shareBtn = (navigator.share || (navigator.clipboard && navigator.clipboard.writeText))
        ? el('button', { type: 'button', class: 'btn btn-small linkish-btn', onClick: async () => {
          try {
            if (navigator.share) await navigator.share({ text: shareText });
            else { await navigator.clipboard.writeText(shareText); toast('Sonuç panoya kopyalandı'); }
          } catch (err) { if (!err || err.name !== 'AbortError') toast('Paylaşılamadı', { kind: 'error' }); }
        } }, '📤 Sonucu paylaş')
        : null;
      render(actions,
        el('div', { class: 'result-banner' }, el('span', { class: 'result-emoji', 'aria-hidden': 'true' }, result.draw ? '🤝' : '🏆'), resultLine, tallyLine),
        guestResults ? tournamentSummary(tally.wins, guestResults, p.players) : null,
        el('div', { class: `row end-actions${stack ? ' end-stack' : longFirst ? ' end-long' : ''}` }, again, el('button', { type: 'button', class: 'btn btn-secondary btn-big', onClick: exit }, isOnline ? 'Lobiye dön' : 'Ana menü')),
        shareBtn ? el('div', { class: 'row', style: { justifyContent: 'center', marginTop: '6px' } }, shareBtn) : null,
      );
      // a game can end on a quick tap (Refleks): that tap must not also press a button that appears under the finger
      const shownAt = Date.now();
      actions.addEventListener('click', (e) => { if (Date.now() - shownAt < 600) { e.stopPropagation(); e.preventDefault(); } }, { capture: true });
      // after the game's last screen is drawn (the session renders it right after onEnd), so the
      // target is where the panel really ends up below a taller final screen
      requestAnimationFrame(() => { if (actions.isConnected) actions.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); });
    },
  });
  activeSession = session;
  online.session = isOnline ? session : null;

  render(app,
    header(p.game.meta.name, { onBack: exit, right: rulesBtn }),
    scoreBox,
    isOnline ? emojiBar() : null,
    gameBox,
    actions,
  );
  session.start(p.initialState);
  if (isOnline) flushOnlineQueue();
}

// ---------------------------------------------------------------- emoji reactions (two phones)
const EMOJIS = ['👍', '😂', '😮', '😅', '🔥', '🤝'];
let lastEmojiAt = 0;
function emojiBar() {
  return el('div', { class: 'emoji-bar', role: 'group', 'aria-label': 'Tepki gönder' }, EMOJIS.map((e) => el('button', {
    type: 'button', class: 'emoji-btn', 'aria-label': `tepki ${e}`,
    onClick: () => {
      if (!online.transport || Date.now() - lastEmojiAt < 1200) return; // no flooding
      lastEmojiAt = Date.now();
      online.transport.send({ t: 'emoji', e });
      showReaction(e, null);
    },
  }, e)));
}
let reactionTimer = null;
function showReaction(e, name) {
  let box = document.getElementById('reaction');
  if (!box) { box = el('div', { id: 'reaction', class: 'reaction', role: 'status', 'aria-live': 'polite' }); document.body.append(box); }
  box.replaceChildren(el('span', { class: 'reaction-emoji' }, e), name ? el('span', { class: 'reaction-name' }, name) : null);
  box.classList.add('show');
  clearTimeout(reactionTimer);
  reactionTimer = setTimeout(() => box.classList.remove('show'), 1600);
}

let rulesOverlay = null; // the open rules sheet (made inert under "Bağlantı koptu")
function showRulesOverlay(game) {
  if (closeRules) closeRules(); // one window at a time
  const opener = document.activeElement;
  const close = () => {
    if (closeRules === close) { closeRules = null; rulesOverlay = null; }
    overlay.remove();
    if (!reconnectOverlay) app.inert = false;
    window.removeEventListener('keydown', onKey, true);
    if (opener && opener.focus) opener.focus({ preventScroll: true }); // the "?" may sit half off screen: no scroll on close
  };
  const onKey = (e) => {
    if (reconnectOverlay) return; // "Bağlantı koptu" is on top: its keys are its own
    // Swallow keys while the dialog is open (the game keyboard listens on window too).
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return; // the browser's own shortcuts (Alt+Home, Ctrl+PageDown) stay its own
    if (body.contains(document.activeElement)) return; // the body scrolls by itself
    const page = body.clientHeight * 0.85;
    const by = { ArrowDown: 40, ArrowUp: -40, PageDown: page, PageUp: -page }[e.key];
    if (by) { e.preventDefault(); body.scrollBy({ top: by }); }
    else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); body.scrollTo({ top: e.key === 'Home' ? 0 : body.scrollHeight }); }
  };
  const body = el('div', { class: 'sheet-body' }, rulesBody(game));
  const okBtn = el('button', { type: 'button', class: 'btn btn-primary btn-block', onClick: close }, 'Tamam');
  // a sheet: the title and a × at the top, "Tamam" at the bottom, both always on screen; the rules scroll between them
  const overlay = el('div', { class: 'overlay', onClick: (e) => { if (e.target === overlay) close(); } },
    el('div', { class: 'card overlay-card rules-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': `${game.meta.name} kuralları`, tabindex: '-1' },
      el('div', { class: 'sheet-head' },
        el('h2', {}, `${game.meta.name} — Kurallar`),
        el('button', { type: 'button', class: 'btn btn-icon sheet-close', 'aria-label': 'Kapat', onClick: close }, '×')),
      body,
      el('div', { class: 'sheet-foot' }, okBtn),
    ),
  );
  window.addEventListener('keydown', onKey, true);
  // the screen behind takes no focus and no clicks while the rules are open (Tab stays in the window;
  // Enter must not play a move on a board behind it)
  app.inert = true;
  document.body.append(overlay);
  closeRules = close;
  rulesOverlay = overlay;
  okBtn.focus({ preventScroll: true }); // the button sits below long rules: focusing it must not scroll the title away
}

// ---------------------------------------------------------------- online
const online = {
  transport: null,
  role: null,       // 'host' | 'guest'
  self: null,       // 0 host, 1 guest
  code: null,       // room code (kept for reconnecting)
  resuming: false,  // a reconnect is in progress: 'hello' is replaced by 'resume'
  players: null,
  session: null,
  queue: [],        // moves that arrived while the guest was still loading the game
  busy: false,      // guest is loading data for a 'start'
  round: 0,         // bumped on every 'start'/'lobby' so stale loads and moves are dropped
  ctxCache: {},
  tournament: null, // guest side: { index, total, wins } carried by the host's 'start'
  peerSeen: null,   // the other phone's histories ({ tabu, trivia, dogruluk, questions }), from its 'hello'
  peerName: null,   // the other phone's name as its greeting carried it (players[] may show it as "Ali (2)")
};
/** The room's names from the other phone's greeting: host first; a guest with the host's name reads "Ali (2)" on both phones. */
function setRoomPlayers(other) {
  online.peerName = other;
  online.players = online.role === 'host' ? roomPlayers(online.myName, other) : roomPlayers(other, online.myName);
}

/** The greeting: name, build, and what this phone has shown in earlier games, with its clock to line the times up (lists too long for it follow in 'seen' messages, see js/lib/hello.js). */
// `reply`: the answer to the other phone's greeting, sent when that greeting closed our reconnect window
const sendHello = (t, { reply = false } = {}) => helloMessages(
  { t: 'hello', name: online.myName, v: APP_VERSION, clock: Date.now(), ...(reply ? { reply: true } : {}) },
  { tabu: tabuHistory.own(), ...Object.fromEntries(Object.entries(histories).map(([k, h]) => [k, h.own()])) },
).forEach((m) => t.send(m));

function leaveOnline({ silent = false } = {}) {
  if (online.transport) {
    if (!silent) { try { online.transport.send({ t: 'leave' }); } catch { /* ignore */ } }
    online.transport.close();
  }
  online.transport = null;
  online.role = null;
  online.self = null;
  online.code = null;
  online.resuming = false;
  online.players = null;
  online.peerSeen = null;
  online.session = null;
  online.queue = [];
  online.busy = false;
  online.tournament = null;
  online.round++;
}

/** The link a friend opens to land on the join screen with the code filled in. */
export function inviteLink(code) {
  const url = new URL(location.pathname, location.href);
  url.search = `?oda=${code}`;
  return url.href;
}

async function shareInvite(code) {
  const url = inviteLink(code);
  const text = `Oyun Gecesi: odaya katıl, kod ${code}`;
  if (navigator.share) {
    try { await navigator.share({ title: 'Oyun Gecesi', text, url }); return; } catch (err) { if (err && err.name === 'AbortError') return; }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Davet bağlantısı kopyalandı; arkadaşına gönder');
  } catch {
    toast('Kopyalanamadı: bağlantıyı elle seçip kopyala', { kind: 'error' });
  }
}

export function showOnline({ code: presetCode = '' } = {}) {
  // leaving the screen cancels a pending "Oda kur" / "Odaya katıl": a late result must not hijack
  // whatever screen the user is on by then (a relayed join can take 10-25 s)
  let pending = null;
  setScreen('online', () => { if (pending) { pending.abort(); pending = null; } });
  let name = prefs.onlineName;
  const nameInput = el('input', {
    type: 'text', class: 'input', id: 'online-name', maxlength: 40, value: name, placeholder: 'Adın',
    onBeforeinput: guardName, onInput: (e) => { name = fitNameInput(e.target); },
  });
  const codeInput = el('input', {
    type: 'text', class: 'input input-code', id: 'room-code', maxlength: 5, autocapitalize: 'characters', autocomplete: 'off',
    placeholder: 'ODA KODU', onInput: (e) => { e.target.value = e.target.value.toLocaleUpperCase('tr-TR').replace(/[^A-Z0-9]/g, ''); },
  });
  if (presetCode) codeInput.value = normalizeRoomCode(presetCode);
  // progress and errors are said as they come; while connecting (both buttons disabled) the focus waits here
  const status = el('p', { class: 'muted status', role: 'status', tabindex: '-1', style: { outline: 'none' } });
  const holdFocus = () => { const a = document.activeElement; if (a === hostBtn || a === joinBtn || a === document.body) status.focus({ preventScroll: true }); };
  // a failure's explanation sits below both cards: on a short screen it is out of sight, so bring it up
  const showWhy = () => requestAnimationFrame(() => { if (status.isConnected) status.scrollIntoView({ block: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' }); });
  const vibrateInput = el('input', { type: 'checkbox', id: 'pref-vibrate', onChange: (e) => { prefs.vibrate = e.target.checked; save('vibrate', prefs.vibrate); } });
  vibrateInput.checked = prefs.vibrate;
  const getName = () => { const n = name.trim() || 'Oyuncu'; prefs.onlineName = n; save('online-name', n); return n; };

  // a friend's invite link: joining is what to do, so "Odaya katıl" is the main button (and its card comes first)
  const invited = !!presetCode;
  const hostBtn = el('button', { type: 'button', class: `btn ${invited ? 'btn-secondary' : 'btn-primary'} btn-big btn-block` }, 'Oda kur');
  const joinBtn = el('button', { type: 'button', class: `btn ${invited ? 'btn-primary' : 'btn-secondary'} btn-big btn-block` }, 'Odaya katıl');

  // connection self-test: which WebRTC paths this device has (two phones on different networks need the relay)
  const testBox = el('div');
  const testBtn = el('button', { type: 'button', class: 'btn btn-secondary btn-block' }, 'Bağlantı testi');
  testBtn.addEventListener('click', async () => {
    testBtn.disabled = true;
    const live = el('p', { class: 'hint' }, 'Sunucular deneniyor… (12 sn kadar sürer)');
    render(testBox, el('div', { class: 'spinner', 'aria-hidden': 'true' }), live);
    const servers = await getIceServers();
    const [sig, ice] = await Promise.all([
      checkSignalling(),
      gatherCandidates(servers, { timeoutMs: 12000, onProgress: (s) => { live.textContent = `Bulunan yollar: doğrudan ${s.host}, STUN ${s.srflx}, TURN ${s.relay}…`; } }),
    ]);
    const v = verdictFor(ice.summary, sig, ice.errors);
    const mark = (ok) => el('span', { class: `badge ${ok ? 'match' : 'fail'}` }, ok ? '✓' : '✗'); // a failure in the danger colour, not a grey "n/a"
    const row = (label, ok, detail) => el('div', { class: 'ice-row' }, el('span', {}, label), el('span', { class: 'ice-detail' }, detail || '', ' ', mark(ok)));
    render(testBox,
      el('div', { class: `card ice-card ${v.ok ? 'ok' : 'bad'}` },
        row('Eşleştirme sunucusu (0.peerjs.com)', sig),
        row('Doğrudan yol (aynı ağ)', ice.summary.host > 0, `${ice.summary.host}`),
        row('STUN (genel adres)', ice.summary.srflx > 0, `${ice.summary.srflx}`),
        row('TURN aktarma (farklı ağlar)', ice.summary.relay > 0, `${ice.summary.relay}${ice.summary.relay ? ` (udp ${ice.summary.relayUdp}, tcp ${ice.summary.relayTcp})` : ''}`),
        ice.errors.length ? el('div', { class: 'muted ice-errors' }, ice.errors.slice(0, 4).map((e) => el('div', {}, `${e.url || 'sunucu'}: ${e.code || ''} ${e.text || 'hata'}`))) : null,
        el('p', { class: `ice-verdict ${v.ok ? 'notice' : 'rejected-note'}` }, v.text),
        el('p', { class: 'hint' }, `${(ice.ms / 1000).toFixed(1).replace('.', ',')} sn${ice.complete ? '' : ' (süre doldu)'} · Denenen TURN: ${[...new Set(servers.filter((s) => String(s.urls).startsWith('turn')).map((s) => (Array.isArray(s.urls) ? s.urls[0] : s.urls).replace(/^turns?:/, '').replace(/[:?].*$/, '')))].join(', ') || 'yok'}. İkiniz de bu testi yapın: farklı ağlardan oynamak için TURN satırı iki telefonda da ✓ olmalı.`),
      ),
    );
    testBtn.disabled = false;
  });

  // no network at all: say so at once instead of after the signalling server's timeout
  const offline = () => {
    if (typeof navigator === 'undefined' || navigator.onLine !== false) return false;
    status.textContent = 'İnternet bağlantısı yok: Wi-Fi ya da mobil veriyi açıp yeniden dene.';
    status.classList.add('rejected-note');
    toast('İnternet bağlantısı yok', { kind: 'error' });
    return true;
  };

  hostBtn.addEventListener('click', async () => {
    if (offline()) return;
    const myName = getName();
    holdFocus();
    hostBtn.disabled = true; joinBtn.disabled = true;
    status.classList.remove('rejected-note');
    status.textContent = 'Oda açılıyor…';
    const ctrl = new AbortController();
    pending = ctrl;
    try {
      const code = generateRoomCode();
      const transport = await createHost(code, { onStatus: (s) => { status.textContent = s; }, signal: ctrl.signal });
      if (ctrl.signal.aborted) { transport.close(); return; } // the user left the screen meanwhile
      pending = null;
      online.transport = transport;
      online.role = 'host'; online.self = 0;
      wireTransport(myName);
      if (online.transport !== transport) return; // it closed at once (its own handler has shown why)
      showOnlineWaiting(transport.code);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      pending = null;
      console.error(err);
      status.textContent = err.message || 'Oda açılamadı'; // stays on screen (a toast is gone in seconds)
      status.classList.add('rejected-note');
      toast('Oda açılamadı', { kind: 'error', top: true }); // (at the top: the explanation below stays readable)
      showWhy();
      hostBtn.disabled = false; joinBtn.disabled = false;
    }
  });

  joinBtn.addEventListener('click', async () => {
    const myName = getName();
    const code = normalizeRoomCode(codeInput.value);
    if (code.length < 4) { toast('Oda kodunu gir', { kind: 'error' }); codeInput.focus(); return; }
    if (offline()) return;
    holdFocus();
    hostBtn.disabled = true; joinBtn.disabled = true;
    status.classList.remove('rejected-note');
    status.textContent = 'Bağlanılıyor…';
    const ctrl = new AbortController();
    pending = ctrl;
    try {
      const transport = await joinRoom(code, { onStatus: (s) => { status.textContent = s; }, signal: ctrl.signal });
      if (ctrl.signal.aborted) { transport.close(); return; } // the user left the screen meanwhile
      pending = null;
      online.transport = transport;
      online.role = 'guest'; online.self = 1;
      wireTransport(myName);
      if (online.transport !== transport) return; // it closed at once (its own handler has shown why)
      showOnlineWaiting(transport.code);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      pending = null;
      console.error(err);
      status.textContent = err.message || 'Bağlanılamadı';
      status.classList.add('rejected-note');
      toast('Bağlanılamadı', { kind: 'error', top: true }); // (at the top: the explanation below stays readable)
      showWhy();
      hostBtn.disabled = false; joinBtn.disabled = false;
    }
  });

  const hostCard = el('section', { class: 'section card online-card online-host' }, el('h2', { class: 'section-title cat-title' }, el('span', { class: 'cat-icon', 'aria-hidden': 'true' }, '🏠'), 'Oda kur'), hostBtn);
  const joinCard = el('section', { class: 'section card online-card online-join' },
    el('h2', { class: 'section-title cat-title' }, el('span', { class: 'cat-icon', 'aria-hidden': 'true' }, '🔑'), 'Odaya katıl'),
    el('div', { class: 'field' }, el('label', { for: 'room-code' }, 'Oda kodu'), codeInput),
    joinBtn,
  );
  render(app,
    header('İki telefonda oyna', { onBack: showMenu }),
    el('p', { class: 'lead' }, presetCode
      ? `Davet bağlantısıyla geldin: oda kodu ${normalizeRoomCode(presetCode)}. Adını yaz ve "Odaya katıl"a bas.`
      : 'Biriniz oda kurar, kodu söyler ya da davet bağlantısını gönderir; diğeri katılır. İkiniz de internete bağlı olmalısınız.'),
    el('section', { class: 'section card online-me' },
      el('div', { class: 'field' }, el('label', { for: 'online-name' }, 'Adın'), nameInput),
      el('div', { class: 'field field-toggle' },
        el('label', { for: 'pref-vibrate' }, 'Sıra bana gelince telefon titresin'),
        vibrateInput),
    ),
    invited ? joinCard : hostCard,
    invited ? hostCard : joinCard,
    status,
    el('section', { class: 'section' }, testBtn, testBox),
    el('details', { class: 'rules rules-card' }, el('summary', {}, el('span', { class: 'sum-icon', 'aria-hidden': 'true' }, '💡'), 'Nasıl çalışır?'),
      el('div', { class: 'rules-body' },
        el('p', {}, 'Bağlantı PeerJS ile doğrudan iki telefon arasında kurulur (WebRTC). Oda kodu yalnızca eşleşme için kullanılır; oyun verisi bir sunucuda saklanmaz.'),
        el('p', {}, 'Gizli Kelime\'de gizli kelime karşı telefona hiç gönderilmez: tahminler kelimenin sahibinin telefonunda puanlanır, karşıya yalnızca sonuç gider.'),
        el('p', {}, 'Bazı mobil operatör ağlarında doğrudan bağlantı kurulamayabilir; o zaman ikiniz de aynı Wi-Fi\'ye bağlanmayı deneyin.'),
      )),
  );
}

function wireTransport(myName, { resume = false } = {}) {
  const t = online.transport;
  online.myName = myName;
  online.code = t.code;
  if (!resume) online.players = null;
  if (online.session) online.session.transport = t;
  t.onMessage((msg) => handleOnlineMessage(msg));
  if (t.onAttemptFailed) {
    t.onAttemptFailed((reason) => {
      if (online.transport !== t) return;
      toast(`Arkadaşın bağlanmayı denedi ama olmadı: ${reason && reason.message ? reason.message : 'ağ engeli'}. Oda açık, tekrar deneyebilir.`, { kind: 'error', duration: 9000 });
    });
  }
  t.onClose(() => {
    if (online.transport !== t) return; // an old transport we already replaced
    // Mid-game (or in the lobby with a known opponent) offer to reconnect instead of dropping everything.
    const inRoom = online.players && (online.session || currentScreen === 'online-lobby' || (online.role === 'host' && (currentScreen.startsWith('setup-') || currentScreen === 'tournament' || currentScreen === 'tournament-result')));
    if (inRoom) {
      if (reconnectOverlay) { if (reconnectRetry) reconnectRetry(); } else showReconnect();
      return;
    }
    leaveOnline({ silent: true });
    toast('Bağlantı koptu', { kind: 'error', duration: 4000 });
    showMenu({ notice: ['Bağlantı koptu', 'error'] });
  });
  t.onOpen(() => {
    // Decided when the channel opens, not when the handler was registered: the host keeps its
    // handlers across a replacement connection (the guest reconnecting after a drop the host never
    // noticed) and must then offer a resume, not a fresh greeting that would reset the guest.
    // A finished game whose screen the host left (tournament result, a new tournament's setup) is
    // still the game the guest shows: resume it (nothing moves); a greeting would send both to the lobby.
    if (online.session && (!online.session.destroyed || online.session.ended)) t.send({ t: 'resume', received: online.session.received, name: online.myName, gameNo: online.gameNo || 0 });
    else sendHello(t);
  });
}

/** Overlay shown when the connection drops mid-game; both sides re-establish the same room. */
let reconnectOverlay = null;
let reconnectRetry = null; // restarts the attempt loop while the overlay is open
let reconnectFocus = null; // the field the player was typing in when the overlay came up
let reconnectMark = null;  // ... or the cell or key that had the focus (js/ui/a11y.js focusMark: it survives a redraw)
// keys outside the overlay reach no game (a keypad also listens to a hardware keyboard on window)
const reconnectKeys = (e) => { if (!(reconnectOverlay && reconnectOverlay.contains(e.target))) e.stopPropagation(); };
function showReconnect() {
  if (reconnectOverlay) return;
  clockPause.begin(); // nobody can play meanwhile: the game clocks stand still
  // ... and that holds for the keyboard too: the screen behind takes no focus and no typing
  const active = document.activeElement;
  reconnectFocus = active && active !== document.body && app.contains(active) ? active : null;
  reconnectMark = focusMark(app);
  if (reconnectFocus && reconnectFocus.blur) reconnectFocus.blur();
  app.inert = true;
  if (rulesOverlay) rulesOverlay.inert = true;
  window.addEventListener('keydown', reconnectKeys, true);
  const status = el('p', { class: 'muted', style: { minHeight: '1.4em' } }, 'Bağlantı koptu.');
  announce('Bağlantı koptu. Yeniden bağlanılıyor.'); // screen readers hear why the game stopped
  const retryBtn = el('button', { type: 'button', class: 'btn btn-primary btn-block' }, 'Yeniden bağlan');
  const exitBtn = el('button', { type: 'button', class: 'btn btn-secondary btn-block', onClick: exitReconnect }, 'Çık');
  // the window comes up whenever the link drops, under a finger that may be on its way to the board:
  // its buttons ignore taps for a moment (the backdrop still catches them), so that tap is not "Çık"
  reconnectOverlay = el('div', { class: 'overlay' },
    armAfter(el('div', { class: 'card overlay-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Bağlantı koptu', tabindex: '-1', style: { outline: 'none' } },
      el('h2', {}, 'Bağlantı koptu'),
      el('p', {}, `Oda kodu ${online.code}. İkiniz de "Yeniden bağlan" deyince oyun kaldığı yerden sürer.`),
      status, retryBtn, el('div', { style: { height: '8px' } }), exitBtn), ADVANCE_GUARD_MS));
  document.body.append(reconnectOverlay);
  // the keyboard and screen readers go into the window ("Yeniden bağlan" is disabled while it tries)
  reconnectOverlay.firstChild.focus({ preventScroll: true });
  let attempting = false;
  const myOverlay = reconnectOverlay;
  const attempt = async () => {
    if (attempting) return;
    attempting = true;
    retryBtn.disabled = true;
    const old = online.transport;
    online.transport = null;
    if (old) { try { old.close(); } catch { /* ignore */ } }
    online.resuming = true;
    const code = online.code;
    const role = online.role;
    const deadline = Date.now() + 120000;
    let t = null;
    while (!t && Date.now() < deadline && reconnectOverlay === myOverlay) {
      try {
        if (role === 'host') t = await createHost(code, { keepCode: true, attempts: 1, onStatus: (s) => { status.textContent = s; } });
        else t = await joinRoom(code, { onStatus: (s) => { status.textContent = s; } });
      } catch (err) {
        status.textContent = `${err.message || 'Bağlanılamadı'} — tekrar deneniyor…`;
        await new Promise((r) => setTimeout(r, 4000));
      }
    }
    attempting = false;
    // the player left (Çık / back) while we were connecting: throw the late result away
    if (reconnectOverlay !== myOverlay || online.code !== code) { if (t) { try { t.close(); } catch { /* ignore */ } } return; }
    if (!t) { retryBtn.disabled = false; status.textContent = 'Bağlanılamadı. Tekrar dene ya da çık.'; return; }
    online.transport = t;
    wireTransport(online.myName, { resume: true });
    status.textContent = role === 'host' ? 'Oda yeniden açıldı, rakip bekleniyor…' : 'Bağlandı, oyun eşitleniyor…';
  };
  reconnectRetry = attempt;
  retryBtn.addEventListener('click', attempt);
  attempt();
}
/** "Çık" on that window, and the back gesture while it is up: asks, then leaves the room. False if the player stays. */
function exitReconnect() {
  if (!confirm('Odadan çıkılsın mı? Oyun kaldığı yerden sürdürülemez.')) return false;
  reconnectFocus = null; reconnectMark = null; closeReconnect(); leaveOnline({ silent: true }); showMenu();
  return true;
}
/** The host is choosing a game or a tournament (a link coming back must not send it to the lobby). */
const choosingScreen = () => currentScreen.startsWith('setup-') || currentScreen === 'tournament' || currentScreen === 'tournament-result';
function closeReconnect() {
  clockPause.end();
  app.inert = !!closeRules; // the rules window may still be open over the screen
  const rulesBack = rulesOverlay && reconnectOverlay && rulesOverlay.inert;
  if (rulesOverlay) rulesOverlay.inert = false;

  window.removeEventListener('keydown', reconnectKeys, true);
  if (reconnectOverlay) {
    reconnectOverlay.remove(); reconnectOverlay = null;
    // back to the field being typed in, if the screen still shows it (a replayed move may have redrawn it)
    const back = reconnectFocus && (reconnectFocus.isConnected ? reconnectFocus : reconnectFocus.id && document.getElementById(reconnectFocus.id));
    if (rulesBack) { const ok = rulesOverlay.querySelector('.sheet-foot .btn'); if (ok) ok.focus({ preventScroll: true }); }
    else if (back && back.focus) back.focus({ preventScroll: true });
    else if (reconnectMark) restoreFocus(app, reconnectMark); // the same cell or key, else the turn line
  }
  reconnectFocus = null;
  reconnectMark = null;
  reconnectRetry = null;
  online.resuming = false;
}
if (typeof window !== 'undefined' && load('debug', false)) {
  window.__oyun = { online, drop: () => { if (online.transport) online.transport.simulateDrop(); }, dropSilently: () => { if (online.transport) online.transport.simulateSilentDrop(); } };
}

function showOnlineWaiting(code) {
  setScreen('online-wait');
  const isHost = online.role === 'host';
  render(app,
    header('Oda', { onBack: () => { if (isHost && !confirm('Oda kapatılsın mı? Arkadaşın bu kodla bağlanamaz.')) return; leaveOnline(); showOnline(); } }),
    el('section', { class: 'section card center room-card' },
      el('div', { class: 'muted room-label' }, 'Oda kodu'),
      el('div', { class: 'room-code' }, code),
      isHost
        ? el('p', {}, 'Kodu arkadaşına söyle ya da davet bağlantısını gönder. Katılınca oyun seçimi açılacak. Bu ekranı açık tut.')
        : el('p', {}, 'Bağlanıldı, odayı kuranın oyun seçmesi bekleniyor…'),
      isHost ? el('button', { type: 'button', class: 'btn btn-primary btn-block', onClick: () => shareInvite(code) }, 'Davet bağlantısını gönder') : null,
      isHost ? el('div', { class: 'invite-link muted' }, inviteLink(code)) : null,
      el('div', { class: 'spinner', 'aria-hidden': 'true' }),
    ),
  );
}

function showOnlineLobby({ notify = false } = {}) {
  if (!online.transport || !online.players) { showMenu(); return; }
  tournament = null;
  online.tournament = null;
  online.session = null; // the lobby has no game: a torn-down session must never be offered for resume
  if (notify) online.transport.send({ t: 'lobby' });
  if (online.role === 'host') {
    setScreen('online-lobby');
    render(app,
      header('Oyun seç', { onBack: () => { leaveOnline(); showMenu(); } }),
      el('p', { class: 'lead lobby-lead' }, `${online.players[1]} bağlandı. Bir oyun seç.`),
      el('button', { type: 'button', class: 'btn btn-secondary btn-block lobby-tour', 'data-group': 'fav', style: { marginBottom: '12px' }, onClick: () => showTournamentSetup({ onlineHost: true }) }, '🏆 Turnuva (art arda birkaç oyun)'),
      gameSections((game) => showSetup(game, { onlineHost: true })),
    );
  } else {
    setScreen('online-lobby');
    render(app,
      header('Oda', { onBack: () => { leaveOnline(); showMenu(); } }),
      el('section', { class: 'section card center room-card' },
        el('p', {}, `${online.players[0]} oyun seçiyor…`),
        el('div', { class: 'spinner', 'aria-hidden': 'true' }),
      ),
    );
  }
}

function startOnlineGame(game, options, ctx, scores, tournamentInfo = null) {
  if (!online.transport) return;
  const state0 = game.setup(options, { ...ctx, players: online.players, mode: 'online', self: 0, options });
  online.gameNo = (online.gameNo || 0) + 1; // identifies this game in resume messages
  online.lastStart = { t: 'start', gameId: game.id, options, state0, players: online.players, scores: scores || [0, 0], tournament: tournamentInfo, gameNo: online.gameNo };
  online.transport.send(online.lastStart);
  showPlay({ game, options, players: online.players, ctx, mode: 'online', self: 0, initialState: state0, scores });
}

function flushOnlineQueue() {
  const q = online.queue;
  online.queue = [];
  for (const msg of q) handleOnlineMessage(msg);
}

/**
 * The other phone runs another build. The older one fetches the new version at once (an installed
 * app has no reload button; the update reloads the page on the menu, see 'controllerchange'), and
 * each phone is told which of the two has to refresh.
 */
function versionMismatch(theirs, other) {
  // a long note for 9 s: it stays at the bottom (over the game list in the lobby), never over the
  // header, the lobby line and "Turnuva" at the top
  const num = (v) => parseInt(String(v).replace(/\D/g, ''), 10) || 0;
  if (num(theirs) > num(APP_VERSION)) {
    try { navigator.serviceWorker.getRegistration().then((r) => r && r.update()).catch(() => {}); } catch { /* no service worker */ }
    toast(`Uygulaman eski (${APP_VERSION}, ${nameSuffix(other, 'de')} ${theirs}): yeni sürüm iniyor, ana menüye dönünce sayfa yenilenecek (olmazsa uygulamayı kapatıp aç)`, { kind: 'error', duration: 9000, top: false });
  } else if (num(theirs) >= 110) { // from v110 on the older phone fetches the update itself (above)
    toast(`${other} eski sürümde (${theirs}, sende ${APP_VERSION}): ana menüye dönünce onun sayfası yenilenecek, sonra yeniden bağlanın`, { kind: 'error', duration: 9000, top: false });
  } else {
    toast(`${other} eski sürümde (${theirs}, sende ${APP_VERSION}): uygulamayı kapatıp yeniden açsın (ya da sayfayı yenilesin), sonra yeniden bağlanın`, { kind: 'error', duration: 9000, top: false });
  }
}

async function handleOnlineMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.t) {
    case 'hello': {
      const other = String(msg.name || 'Oyuncu').slice(0, 20);
      const before = online.players ? online.peerName : null; // the opponent so far (as it greeted)
      // what the other phone has already shown: a game this phone sets up avoids it too
      const seen = msg.seen && typeof msg.seen === 'object' ? msg.seen : {};
      online.peerSeen = { tabu: tabuHistory.fromPeer(msg.tabuSeen, msg.clock) };
      for (const [k, h] of Object.entries(histories)) online.peerSeen[k] = h.fromPeer(seen[k], msg.clock);
      setRoomPlayers(other);
      // a stale cached build on one phone would desync the games: say so before anything starts
      const mismatch = !!msg.v && msg.v !== APP_VERSION;
      if (mismatch) versionMismatch(String(msg.v).slice(0, 12), other);
      const hadGame = !!(activeSession && !activeSession.destroyed);
      if (online.resuming) {
        closeReconnect();
        if (activeSession) { activeSession.destroy(); activeSession = null; }
        online.session = null;
        if (!msg.reply) sendHello(online.transport, { reply: true }); // it may never have got our greeting
        // with a game running the other side evidently started over; from the lobby it is just the link coming back
        // (the version warning above says more, and stays)
        if (!mismatch) toast(hadGame ? 'Rakip yeniden başladı; oyun baştan kurulacak' : 'Bağlantı yeniden kuruldu', { duration: hadGame ? 4000 : 2500 });
      } else if (msg.reply && before === other) {
        // the other phone's answer to our greeting: this phone already acted on the link coming back
        // (and may have started a game since; the answer must not send it to the lobby)
        return;
      }
      // the link came back while the host was choosing a game or a tournament: the choices stay on
      // screen (the guest waits in the lobby), unless someone else joined: the screen names the players
      if (online.role === 'host' && !hadGame && choosingScreen() && (before == null || before === other)) return;
      showOnlineLobby();
      return;
    }
    case 'seen': { // a history the greeting before it had to cut, sent whole (js/lib/hello.js)
      const h = msg.k === 'tabu' ? tabuHistory : Object.hasOwn(histories, msg.k) ? histories[msg.k] : null;
      if (h && online.peerSeen) online.peerSeen[msg.k] = h.fromPeer(msg.list, msg.clock);
      return;
    }
    case 'resume': {
      // the other device reconnected mid-game: send it the moves it missed, and ask for ours
      if (!online.session) {
        // we have no game to resume (fresh page): treat it as a greeting
        const other = String(msg.name || 'Oyuncu').slice(0, 20);
        setRoomPlayers(other);
        sendHello(online.transport);
        if (online.role === 'host' && choosingScreen()) return; // the choices stay (see 'hello')
        showOnlineLobby();
        return;
      }
      if ((Number(msg.gameNo) || 0) !== (online.gameNo || 0)) {
        // the other side is in a different game (a new round started while it was away): the host's
        // current game is authoritative, so it re-sends the start; the guest just waits for it
        if (online.role === 'host' && online.lastStart) {
          online.transport.send(online.lastStart);
          // the moves the host already made in this game went down with the old link: replay them
          // after the start (as plain moves: a guest still loading the game's data queues them)
          for (const m of online.session.ownMovesFrom(0)) online.transport.send(m);
          closeReconnect();
        }
        return;
      }
      online.transport.send({ t: 'resumeMoves', moves: online.session.ownMovesFrom(Number(msg.received) || 0), received: online.session.received, gameNo: online.gameNo || 0 });
      return;
    }
    case 'resumeMoves': {
      if (!online.session) return;
      if ((Number(msg.gameNo) || 0) !== (online.gameNo || 0)) { closeReconnect(); return; } // moves of another game
      for (const m of msg.moves || []) online.session.receive(m);
      if (online.resuming) {
        // reply with what the other side missed, then both are in sync
        online.transport.send({ t: 'resumeMoves', moves: online.session.ownMovesFrom(Number(msg.received) || 0), received: online.session.received, final: true, gameNo: online.gameNo || 0 });
      }
      closeReconnect();
      // no redraw here: every replayed move already drew its screen, and a redraw would stop a playing
      // clip and clear half-typed answers
      if (online.session) online.session.resendAsk(); // a "Hazırım" sent while the link was down never arrived
      // a message the replay itself raised ("… sayılmadı") stays on screen: it says more than this
      const shown = typeof document !== 'undefined' && document.getElementById('toast');
      if (!(shown && shown.classList.contains('show') && shown.classList.contains('error'))) toast('Bağlantı yeniden kuruldu', { duration: 2500 });
      return;
    }
    case 'start': {
      if (online.role !== 'guest') return;
      const game = findGame(msg.gameId);
      if (!game) { toast('Bu oyun bu sürümde yok', { kind: 'error' }); return; }
      const round = ++online.round;   // moves of an earlier round must not reach the new session
      online.gameNo = Number(msg.gameNo) || 0;
      closeReconnect();               // a start also answers a pending resume
      online.queue = [];
      online.busy = true;
      online.session = null;
      if (activeSession) { activeSession.destroy(); activeSession = null; }
      try {
        const ctx = online.ctxCache[game.id] || (online.ctxCache[game.id] = await loadGameData(game));
        if (round !== online.round || !online.transport) return; // a newer start/lobby/leave won
        online.busy = false;
        online.tournament = msg.tournament && typeof msg.tournament === 'object' ? msg.tournament : null;
        showPlay({ game, options: msg.options, players: msg.players || online.players, ctx, mode: 'online', self: 1, initialState: msg.state0, scores: msg.scores });
      } catch (err) {
        if (round !== online.round) return;
        online.busy = false;
        online.queue = [];
        console.error(err);
        toast(err.message || 'Veri yüklenemedi', { kind: 'error', duration: 4000 });
      }
      return;
    }
    case 'move': {
      if (online.busy) { online.queue.push(msg); return; }
      if (!online.session) return; // no game on this device: drop it
      online.session.receive(msg);
      return;
    }
    case 'rematch': {
      // the host's "Yeni tur" button says it, as "· Ayşe hazır" does; a toast when it cannot be seen
      const who = online.players ? online.players[1] : 'Rakip';
      const btn = typeof document !== 'undefined' && document.querySelector('.rematch-btn');
      let shown = false;
      if (btn && !btn.classList.contains('next-ready')) {
        btn.classList.add('next-ready');
        // a small badge on the button's edge: the button keeps its size, nothing on the panel moves
        const tag = el('span', { class: 'rematch-tag' }, el('span', { class: 'rematch-who' }, who), el('span', {}, '\u00a0istiyor')); // a long name is cut, "istiyor" stays
        btn.append(tag);
        const r = tag.getBoundingClientRect();
        shown = r.height > 0 && r.top >= 0 && r.bottom <= innerHeight;
      } else shown = !!btn;
      // no toast once the new round is running (the host's "Yeni tur" and this request crossed)
      const running = online.session && !online.session.ended && !online.session.destroyed;
      if (!shown && !running) toast(`${who} yeni tur istiyor`, { duration: 3000 });
      return;
    }
    case 'ask': { // the guest is ready for the next round; only the host moves the game on
      if (online.role !== 'host' || !online.session) return;
      // the button says it ("· Ayşe hazır"); a toast only when no such button can be seen (none yet, or below the fold)
      if (online.session.receiveAsk(msg) && !online.session.ask.marked) toast(`${online.players ? online.players[1] : 'Rakip'} hazır: sonrakine geçebilirsin`, { duration: 3000 });
      return;
    }
    case 'emoji': {
      if (!EMOJIS.includes(msg.e) || !online.players) return;
      showReaction(msg.e, online.players[online.role === 'host' ? 1 : 0]);
      return;
    }
    case 'lobby': {
      online.round++;        // cancels a start that is still loading
      online.queue = [];
      online.busy = false;
      // a finished tournament's summary stays on the host's screen until the host leaves it
      const tournamentDone = currentScreen === 'tournament-result' || (tournament && tournament.index >= tournament.ids.length);
      // only a game screen is left: on the host's own setup screens ('setup-…', 'tournament') nothing
      // has started, and the other phone's 'lobby' is only its answer to the host's own (or crossed it)
      if (currentScreen === 'play' && !tournamentDone) {
        // after a finished game the other phone quit nothing: it went back to pick the next one (or it
        // ended the tournament between two games)
        const finished = activeSession && activeSession.ended;
        const tourCut = tournament && tournament.index < tournament.ids.length;
        toast(tourCut ? 'Rakip turnuvayı bitirdi' : finished ? 'Rakip lobiye döndü' : 'Rakip oyundan ayrıldı', { duration: 3000 });
        // answer with our own 'lobby' so that a guest whose message crossed our 'start' comes back too
        showOnlineLobby({ notify: true });
        // the lobby's game cards come up where the board was: a tap already on its way must not open a game
        armAfter(app, ADVANCE_GUARD_MS);
      } else if (tournamentDone && currentScreen !== 'online-lobby') toast('Rakip lobiye döndü', { duration: 3000 });
      return;
    }
    case 'leave': {
      leaveOnline({ silent: true });
      toast('Rakip odadan ayrıldı', { kind: 'error', duration: 4000 });
      showMenu({ notice: ['Rakip odadan ayrıldı', 'error'] });
      return;
    }
    default:
      console.warn('Bilinmeyen mesaj', msg);
  }
}

// ---------------------------------------------------------------- boot
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(new URL('../sw.js', import.meta.url)).catch((err) => console.warn('SW kaydı başarısız', err));
  });
  // An app left open for days (or brought back from the background) looks for a new version too,
  // not only a page load: one small request for sw.js, at most every 30 minutes.
  let lastUpdateCheck = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || Date.now() - lastUpdateCheck < 30 * 60 * 1000) return;
    lastUpdateCheck = Date.now();
    navigator.serviceWorker.getRegistration().then((r) => r && r.update()).catch(() => { /* offline: next time */ });
  });
  // A new version has installed and taken over: reload on the menu, otherwise tell the user.
  let hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) { hadController = true; return; } // first install, nothing to refresh
    if (currentScreen === 'menu' && !online.transport) location.reload();
    else {
      updateReady = true;
      document.documentElement.classList.add('update-ready'); // a line under the title until the reload
      toast('Yeni sürüm hazır: ana menüye dönünce sayfa yenilenecek', { duration: 4000 });
    }
  });
}

// A friend's invite link (…?oda=KOD) opens the join screen with the code filled in; the
// home-screen shortcuts (manifest) open the two-phone screen or a random game directly;
// …?oyun=<id> (e.g. ?oyun=sarki-suresi) opens that game's setup screen.
const bootParams = new URLSearchParams(location.search);
const invitedCode = bootParams.get('oda');
const bootScreen = bootParams.get('ekran');
const bootGame = findGame(bootParams.get('oyun') || '');
// (a path of '//…' would be read as another host: the browser refuses it, and links built from it fail)
const cleanPath = location.pathname.replace(/^\/+/, '/');
if (invitedCode || bootScreen || bootParams.has('oyun')) history.replaceState(null, '', cleanPath);
else if (cleanPath !== location.pathname) history.replaceState(history.state, '', cleanPath + location.search + location.hash);
if (invitedCode) showOnline({ code: invitedCode });
else if (bootScreen === 'online') { showMenu(); showOnline(); }
else if (bootScreen === 'rastgele') { showMenu(); showSetup(games[Math.floor(Math.random() * games.length)]); }
else if (bootGame) { showMenu(); showSetup(bootGame); }
else showMenu();
try { // the message that was on the screen when the page reloaded for a new version
  const saved = sessionStorage.getItem('oyun-gecesi:toast');
  if (saved) {
    sessionStorage.removeItem('oyun-gecesi:toast');
    const [text, kind] = JSON.parse(saved);
    if (text) toast(String(text), { kind: kind === 'error' ? 'error' : undefined, duration: 4000 });
  }
} catch { /* storage blocked */ }
