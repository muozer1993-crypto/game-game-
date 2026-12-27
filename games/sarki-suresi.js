// Şarkı Süresi — a song comes up and both players guess how long it is (m:ss); the guess closer to
// the real length takes the round. Normal mode shows the title; hard mode hides it and plays a clip
// instead. The songs come from the personal list (favourite bands weighted) or from the bands the
// two players pick at the start (see js/lib/songs.js).
import { el, render as draw, toast, scrollKeeper, keysIntoView } from '../js/ui/dom.js';
import { nextButton } from '../js/ui/next.js';
import { createKeyboard } from '../js/ui/keyboard.js';
import { createClipPlayer, clipReady } from '../js/ui/clip.js';
import { rememberedPicks } from '../js/ui/artist-pick.js';
import { renderStartPick } from '../js/ui/start-pick.js';
import { tastePanel } from '../js/ui/taste-panel.js';
import { markPlayed } from '../js/lib/taste.js';
import { pickSongs, mixPool, topUp, pickGroups, hasAudio, fmt, sourceSettings, sourcesFrom, needsPick, silentArtists, noSharedPick, OWN_DEPTHS, unpackOwn, withExtra } from '../js/lib/songs.js';

export { fmt, hasAudio, pickSongs };

const ROUND_OPTIONS = [5, 10, 15];
const CLIP_OPTIONS = [10, 15, 20, 30];
export const RESERVE = 6; // extra songs drawn for hard mode, swapped in when a song's sound will not load

export const meta = {
  group: 'tanisma',
  name: 'Şarkı Süresi',
  icon: '⏱️',
  description: 'Bir şarkı gelir: kaç dakika sürüyor? Gerçek süreye yakın tahmin eden turu alır.',
  rules: [
    'Bir şarkı gelir. İkiniz de şarkının kaç dakika sürdüğünü tahmin edersiniz (ör. 4:32). Gerçek süreye daha yakın olan turu alır; eşitlikte kimse puan almaz.',
    'Normal: şarkının adı ve grubu yazar. Zor: ad gizlidir, ▶ düğmesi şarkıdan seçtiğiniz kadar saniye çalar (internet gerekir); ad ancak ikiniz de tahmin edince açıklanır.',
    'İki telefonda şarkı ikinize birden gelir, ikiniz aynı anda tahmin edersiniz (kimse beklemez); ikiniz de girince sonuç açılır. Sonraki şarkıya odayı kuran geçer, öbürü "Hazırım" der.',
    'Tek telefonda önce biri tahminini gizlice girer ve telefonu verir, sonra öbürü girer; ardından ikiniz de sonucu görürsünüz. İlk tahmin eden her şarkıda değişir.',
    'Süreyi dakika ve saniye olarak art arda yazarsın: 4 3 2 → 4:32. Oyun sonunda çok tur alan kazanır; eşitlikte tahminlerinin gerçek süreden toplam sapması az olan kazanır.',
    'Bizi tanıyan karışım (varsayılan): oyun ilk seferde her oyuncuya sevdiği bir sanatçıyı sorar; şarkılar ikinizin bildiği sanatçıların ve onlara benzeyenlerin Deezer radyosundan gelir (Şarkıyı Bil\'de neyi bildiğinizi de hatırlar). Her seferinde yeni şarkılar, son çalınanlar tekrar gelmez.',
    'Öbür kaynaklar da açılabilir, işaretlenenler eşit pay alır: Mustafa\'nın listesi (favori ayarına göre Katatonia, Opeth, Anathema, Antimatter sık), bilinen Türkçe şarkılar ya da oyun başında ikinizin işaretlediği sanatçılar (yarısı birinin, yarısı öbürünün seçtiklerinden; sanatçılar kendi aralarında eşit, ikinizin de seçtiği sanatçılar iki pay alır). Seçerken listede olmayan bir sanatçıyı Deezer\'dan ekleyebilirsin: onun en bilinen şarkıları gelir (kaç tane olduğu ayarlardan). Zor modda sesi olmayan şarkı çıkmaz.',
  ].join('\n'),
  data: ['songs'],
  handoffNote: 'Tahminler gizli: ekranı yalnızca sırası gelen görmeli.',
  settings: [
    {
      key: 'mode', label: 'Oyun türü', type: 'select', default: 'normal',
      options: [
        { value: 'normal', label: 'Normal: şarkının adı yazar' },
        { value: 'hard', label: 'Zor: ad gizli, şarkı çalar' },
      ],
    },
    { key: 'rounds', label: 'Şarkı sayısı', type: 'select', default: 10, options: ROUND_OPTIONS.map((n) => ({ value: n, label: String(n) })) },
    { key: 'clip', label: 'Zor modda çalma süresi', type: 'select', default: 20, options: CLIP_OPTIONS.map((n) => ({ value: n, label: `${n} saniye` })) },
    ...sourceSettings(),
  ],
};

function fail(msg) {
  throw new Error(msg);
}

/** Signed difference guess − real: "+1:05", "−0:22" or "tam isabet". */
export function fmtDiff(guess, real) {
  const d = guess - real;
  if (d === 0) return 'tam isabet';
  return `${d > 0 ? '+' : '−'}${fmt(Math.abs(d))}`;
}

/** Microwave-style entry: the digits typed so far ("432") shown as a clock ("4:32"). */
export function clockFromDigits(digits) {
  if (!digits) return '–:––';
  const n = digits.padStart(3, '0');
  return `${Number(n.slice(0, -2))}:${n.slice(-2)}`;
}

/** Typed digits → { seconds } or { error }. */
export function parseDigits(digits) {
  if (!digits) return { error: 'Önce bir süre yaz' };
  const n = digits.padStart(3, '0');
  const m = Number(n.slice(0, -2));
  const s = Number(n.slice(-2));
  if (s > 59) return { error: 'Saniye 59\'dan büyük olamaz' };
  const total = m * 60 + s;
  if (total < 1) return { error: 'Süre sıfır olamaz' };
  return { seconds: total };
}

/** Draw the game's songs (plus a reserve in hard mode) from the mix the settings and picks describe. */
function drawSongs(state, data) {
  const hard = state.mode === 'hard';
  const pool = mixPool(data, { sources: state.sources, favor: state.favor, picks: state.picks, pickMode: state.pickMode, needAudio: hard, mix: state.mix });
  const want = state.count + (hard ? RESERVE : 0);
  const all = topUp(pickSongs(pool, { count: want, favor: 'high', seed: state.seed, needAudio: hard }), data, state, want, hard);
  return { songs: all.slice(0, state.count), reserve: all.slice(state.count) };
}

export function setup(options = {}, ctx = {}) {
  const mode = options.mode === 'hard' ? 'hard' : 'normal';
  const count = ROUND_OPTIONS.includes(Number(options.rounds)) ? Number(options.rounds) : 10;
  const clipSec = CLIP_OPTIONS.includes(Number(options.clip)) ? Number(options.clip) : 20;
  const sources = sourcesFrom(options);
  const state = {
    mode, count, clipSec, sources,
    pickMode: options.pickMode === 'ortak' ? 'ortak' : 'birlesim',
    favor: ['high', 'mid', 'none'].includes(options.favor) ? options.favor : 'high',
    seed: Number(options.seed) || 1,
    picks: [null, null],                     // bands each player picked (when that source is on)
    extra: [null, null],                     // songs of the artists each player added from Deezer and of their smart mix (with the pick)
    mix: [null, null],                       // each player's smart mix (Deezer radios around the artists they know)
    ownDepth: OWN_DEPTHS.includes(Number(options.ownDepth)) ? Number(options.ownDepth) : OWN_DEPTHS[0],
    songs: [],                               // one per round: { a, t, s, p?, dz? }
    reserve: [],                             // hard mode: swapped in when a song's sound will not load
    revealed: [],                            // hard mode: rounds whose title both phones show (a phone could not play it)
    guesses: [],                             // guesses[round][player] in seconds
    index: 0,                                // current round
    phase: needsPick(sources) ? 'pick' : 'guess', // pick | guess | reveal | over
  };
  if (state.phase === 'guess') {
    Object.assign(state, drawSongs(state, ctx.songs));
    state.guesses = state.songs.map(() => [null, null]);
  }
  return state;
}

/** The player who guesses first in round i on one phone (alternates). */
export const firstGuesser = (i) => i % 2;

/** A song's identity; guesses and swaps name the song they are about, so a crossing swap cannot mix them up. */
export const songKeyOf = (song) => (song ? `${song.a}|${song.t}` : '');

/** 0 | 1 who took round i, -1 for a tie, null while the round is open. */
export function roundWinner(state, i) {
  const [g0, g1] = state.guesses[i];
  if (g0 == null || g1 == null) return null;
  const real = state.songs[i].s;
  const d0 = Math.abs(g0 - real);
  const d1 = Math.abs(g1 - real);
  if (d0 === d1) return -1;
  return d0 < d1 ? 0 : 1;
}

/** Rounds taken and the total distance of the guesses from the real lengths (seconds). */
export function scoreOf(state, p) {
  let points = 0;
  let error = 0;
  state.guesses.forEach((g, i) => {
    if (g[0] == null || g[1] == null) return;
    if (roundWinner(state, i) === p) points += 1;
    error += Math.abs(g[p] - state.songs[i].s);
  });
  return { points, error };
}

export function applyMove(state, player, move, ctx = {}) {
  if (!move || typeof move !== 'object') fail('Geçersiz hamle');
  if (move.type === 'pick') { // both at once on two phones: the songs are drawn once both lists are in, in either order
    if (state.phase !== 'pick') fail('Grup seçimi bitti');
    if (state.picks[player] != null) fail('Seçimini yaptın');
    const list = Array.isArray(move.artists) ? move.artists.filter((a) => typeof a === 'string').slice(0, 300) : [];
    const picks = state.picks.slice();
    picks[player] = list;
    const extra = (state.extra || [null, null]).slice();
    const mix = (state.mix || [null, null]).slice();
    mix[player] = unpackOwn(move.mix);
    extra[player] = unpackOwn(move.own).concat(mix[player]);
    const next = { ...state, picks, extra, mix };
    if (picks[0] != null && picks[1] != null) {
      Object.assign(next, drawSongs(next, withExtra(ctx.songs, next.extra)));
      next.guesses = next.songs.map(() => [null, null]);
      next.phase = 'guess';
    }
    return next;
  }
  const online = ctx.mode === 'online';
  if (move.type === 'swap') { // hard mode: this song's sound will not load, the next reserve song takes its place
    if (state.phase !== 'guess') fail('Şarkı değiştirilemez');
    if (Number(move.round) !== state.index) fail('Bu şarkının sırası geçti');
    // both phones may find the same song silent: the second swap names a song that is already gone
    if (move.song != null && move.song !== songKeyOf(state.songs[state.index])) fail('Bu şarkı zaten değişti');
    const g = state.guesses[state.index];
    // one phone swaps before the first guess only; two phones guess at once, so a guess made for the
    // silent song (the other phone had not seen the swap yet) is void on both phones
    if (!online && (g[0] != null || g[1] != null)) fail('Tahmin verildi, şarkı değiştirilemez');
    if (!state.reserve.length) fail('Yedek şarkı kalmadı');
    const songs = state.songs.slice();
    const reserve = state.reserve.slice();
    songs[state.index] = reserve.shift();
    const guesses = state.guesses.map((x, k) => (k === state.index ? [null, null] : x.slice()));
    // a reveal of the old song (crossing this swap) is for a song that is gone
    const revealed = (state.revealed || []).filter((k) => k !== state.index);
    return { ...state, songs, reserve, guesses, revealed };
  }
  if (move.type === 'reveal') { // hard mode: a phone cannot play this song, so both phones show its title
    if (state.mode !== 'hard' || state.phase !== 'guess') fail('Şarkının adı açılamaz');
    if (Number(move.round) !== state.index) fail('Bu şarkının sırası geçti');
    if (move.song != null && move.song !== songKeyOf(state.songs[state.index])) fail('Bu şarkı zaten değişti');
    const revealed = state.revealed || [];
    if (revealed.includes(state.index)) return state;
    return { ...state, revealed: [...revealed, state.index].sort((a, b) => a - b) };
  }
  if (move.type === 'guess') {
    if (state.phase !== 'guess') fail('Şu an tahmin sırası değil');
    if (Number(move.round) !== state.index) fail('Bu şarkının sırası geçti');
    if (move.song != null && move.song !== songKeyOf(state.songs[state.index])) fail('Şarkı değişti; yeni şarkıya tahmin et');
    if (state.guesses[state.index][player] != null) fail('Tahminini verdin');
    if (!online) { // one phone: one after the other, behind a cover; two phones: both at once
      const turn = getTurn(state);
      if (!turn || turn.player !== player) fail('Sıra sende değil');
    }
    const secs = Number(move.seconds);
    if (!Number.isInteger(secs) || secs < 1 || secs > 3599) fail('Geçersiz süre');
    const guesses = state.guesses.map((g) => g.slice());
    guesses[state.index][player] = secs;
    const both = guesses[state.index][0] != null && guesses[state.index][1] != null;
    return { ...state, guesses, phase: both ? 'reveal' : 'guess' };
  }
  if (move.type === 'next') {
    if (state.phase !== 'reveal') fail('Önce ikiniz de tahmin edin');
    const index = state.index + 1;
    if (index >= state.songs.length) return { ...state, phase: 'over' };
    return { ...state, index, phase: 'guess' };
  }
  return fail('Geçersiz hamle');
}

export function getTurn(state) {
  // pick and guess: one phone takes them in turn, two phones do them at the same time
  if (state.phase === 'pick') return { player: state.picks[0] == null ? 0 : 1, private: false, simultaneous: true, note: 'Önce dinlediğin sanatçıları seçeceksin.' };
  if (state.phase === 'guess') {
    const f = firstGuesser(state.index);
    const g = state.guesses[state.index];
    return { player: g[f] == null ? f : 1 - f, private: true, simultaneous: true };
  }
  // the reveal is looked at together: it belongs to nobody, so on one phone the next song's first
  // guess always comes behind a "give the phone" screen (its guesser may be the one holding it now)
  if (state.phase === 'reveal') return { player: null, private: false, simultaneous: true };
  return null;
}

export function getResult(state) {
  if (state.phase !== 'over') return null;
  const a = scoreOf(state, 0);
  const b = scoreOf(state, 1);
  if (a.points !== b.points) return { winner: a.points > b.points ? 0 : 1 };
  if (a.error !== b.error) return { winner: a.error < b.error ? 0 : 1 };
  return { draw: true };
}

// ----------------------------------------------------------------- render
// The guess screen stays as it is while the other phone's guess comes in (two phones guess at
// once): its clip keeps playing and the typed digits stay. The session tears the old screen down
// before every render, so a kept screen is only destroyed if the render after it does not take it back.
const keptGuess = new WeakMap(); // container -> { key, nodes, setStatus, destroy, dropping, dead }
const ortakTold = new Set(); // games (by seed) already told that no band was picked by both
const roundMem = new WeakMap();  // container -> { key, state, swapping }: the newest state for the async sound check

function release(container, entry) {
  entry.dropping = true;
  Promise.resolve().then(() => {
    if (!entry.dropping || entry.dead) return;
    entry.dead = true;
    entry.destroy();
    if (keptGuess.get(container) === entry) keptGuess.delete(container);
  });
}

const playedMarked = new Set(); // games (by seed) whose songs are marked as played on this phone

export function render(state, viewer, container, sendMove, ctx = {}) {
  const players = ctx.players || ['Oyuncu 1', 'Oyuncu 2'];
  const online = ctx.mode === 'online';

  if (state.phase === 'pick') {
    // two phones choose at the same time; one phone hands over after the first list
    if (state.picks[viewer] != null) {
      draw(container,
        el('p', { class: 'hint' }, state.sources.srcSecim ? `Seçimin alındı. ${players[1 - viewer]} dinlediği sanatçıları seçiyor…` : `Şarkıların hazır. ${players[1 - viewer]} için şarkılar hazırlanıyor…`),
        el('div', { class: 'spinner', 'aria-hidden': 'true' }));
      return null;
    }
    renderStartPick(container, {
      key: `${state.seed}:${viewer}`,
      name: players[viewer],
      list: !!state.sources.srcSecim,
      smart: !!state.sources.srcAkilli,
      send: sendMove,
      pickOpts: {
        groups: pickGroups(ctx.songs),
        playerName: players[viewer],
        otherPicks: state.picks[1 - viewer],
        pickMode: state.pickMode,
        otherSources: Object.values(state.sources || {}).filter(Boolean).length - 1,
        silent: state.mode === 'hard' ? silentArtists(ctx.songs) : null,
        depth: state.ownDepth,
      },
    });
    return null;
  }
  // the songs of this game do not come back soon in the smart mix
  if (state.songs.length && !playedMarked.has(state.seed)) { playedMarked.add(state.seed); markPlayed(state.songs); }

  const n = state.songs.length;
  const i = state.index;
  const song = state.songs[i];
  // 'only bands both picked' and there were none: say once that every picked band plays
  if (state.pickMode === 'ortak' && state.phase !== 'over' && state.sources && state.sources.srcSecim && !ortakTold.has(state.seed)) {
    ortakTold.add(state.seed);
    if (noSharedPick(withExtra(ctx.songs, state.extra), state.picks, state.mode === 'hard')) toast('Ortak grubunuz çıkmadı: ikinizin seçtiği bütün gruplardan çalınıyor', { duration: 5000 });
  }
  const scores = [scoreOf(state, 0), scoreOf(state, 1)];
  // twoLines: the line keeps two lines' room, so a shorter text arriving while the player types does not move the keypad
  const status = (extra, twoLines = false) => el('div', { class: 'status-line' },
    el('div', {}, el('strong', {}, `${players[0]} ${scores[0].points} – ${scores[1].points} ${players[1]}`)),
    el('div', { class: twoLines ? 'muted two-lines' : 'muted' }, extra),
  );

  if (state.phase === 'guess') {
    const g = state.guesses[i];
    const first = firstGuesser(i);
    const key = `${i}:${songKeyOf(song)}`;
    let mem = roundMem.get(container);
    if (!mem || mem.key !== key) {
      // two phones: the other phone found the song silent and swapped it after this guess went in;
      // the guess screen comes back, so say why
      const was = mem && mem.state;
      if (online && was && was.phase === 'guess' && was.index === i && was.guesses[i][viewer] != null) {
        toast('Şarkının sesi açılmadı, yerine yeni şarkı geldi: tahminini yeniden yap', { duration: 4000 });
      }
      mem = { key, state, swapping: false };
      roundMem.set(container, mem);
    }
    mem.state = state;
    const other = 1 - viewer;
    const statusText = online
      ? `Şarkı ${i + 1}/${n} · ${g[other] != null ? `${players[other]} tahminini yaptı, sıra sende` : 'ikiniz aynı anda tahmin ediyorsunuz'}`
      : `Şarkı ${i + 1}/${n} · ${viewer === first ? `Önce sen tahmin ediyorsun, sonra ${players[other]}.` : `${players[first]} tahminini yaptı; şimdi sen.`}`;

    if (g[viewer] != null) { // two phones: this guess is in, the other phone is still on it
      draw(container,
        status(`Şarkı ${i + 1}/${n}`),
        el('div', { class: 'card ss-card' }, state.mode === 'hard'
          ? el('div', { class: 'ss-secret' }, '🎧 Gizli şarkı')
          : [el('div', { class: 'ss-artist' }, song.a), el('div', { class: 'ss-title' }, song.t)]),
        el('p', { class: 'hint' }, `Tahminin alındı: ${fmt(g[viewer])}. ${players[other]} tahmin ediyor…`),
        el('div', { class: 'spinner', 'aria-hidden': 'true' }),
      );
      return null;
    }

    const skey = `${key}:${viewer}`;
    const old = keptGuess.get(container);
    if (old && old.key === skey && !old.dead) { // the same screen, still being used: put it back
      old.dropping = false;
      const back = scrollKeeper(container); // keysIntoView's scroll stays: the keys stay under the finger
      container.replaceChildren(...old.nodes);
      back();
      old.setStatus(statusText);
      old.showTitle((state.revealed || []).includes(i));
      return () => release(container, old);
    }

    let clip = null;
    let card;
    let showTitle = () => {}; // hard mode: shows or hides the song's title (see below)
    const kbBox = el('div');
    if (state.mode === 'hard') {
      // the song's title, shown when a phone cannot play it: its room is kept from the start, so the
      // keypad does not move when it appears
      const fallback = el('div', { class: 'ss-fallback', style: { visibility: 'hidden' }, 'aria-hidden': 'true' },
        el('div', { class: 'ss-artist' }, song.a), el('div', { class: 'ss-title' }, song.t));
      showTitle = (on) => {
        const appears = on && fallback.style.visibility === 'hidden';
        fallback.style.visibility = on ? '' : 'hidden';
        fallback.setAttribute('aria-hidden', on ? 'false' : 'true');
        if (appears) keysIntoView(kbBox); // a short phone: the title grows the card, GİR stays on screen
      };
      showTitle((state.revealed || []).includes(i));
      // this phone cannot play the song: both phones show its title (a phone alone with it would know more)
      const reveal = () => {
        const now = mem.state;
        if (entry.dead || roundMem.get(container) !== mem || !now || now.phase !== 'guess' || now.index !== i || (now.revealed || []).includes(i)) return;
        sendMove({ type: 'reveal', round: i, song: songKeyOf(song) });
      };
      // a song whose sound will not load is swapped for a reserve song before anyone guesses it; on two
      // phones only the host decides (a guest whose own network fails would use up every reserve song)
      if (!mem.swapping) {
        clipReady(song).then((ok) => {
          const now = mem.state;
          // entry.dead: this guess screen is gone (the guess went in and the phone was handed over)
          if (ok || entry.dead || mem.swapping || roundMem.get(container) !== mem || !now || now.phase !== 'guess' || now.index !== i) return;
          const gg = now.guesses[i];
          // a guess is in, the reserve is used up, or this is the guest: the title is shown instead
          if (gg[0] != null || gg[1] != null || !now.reserve.length || !ctx.isHost) { reveal(); return; }
          mem.swapping = true;
          sendMove({ type: 'swap', round: i, song: songKeyOf(song) });
        });
      }
      if (state.songs[i + 1]) clipReady(state.songs[i + 1]).catch(() => {});
      clip = createClipPlayer(song, {
        seconds: state.clipSec,
        note: 'Dinle, süresini tahmin et. İstersen tekrar çalabilirsin.',
        onFail: () => { showTitle(true); reveal(); },
      });
      card = el('div', { class: 'card ss-card ss-hard' }, el('div', { class: 'ss-secret' }, '🎧 Gizli şarkı'), clip.root, fallback);
    } else {
      card = el('div', { class: 'card ss-card' }, el('div', { class: 'ss-artist' }, song.a), el('div', { class: 'ss-title' }, song.t));
    }
    let typed = '';
    let sent = false;
    const display = el('div', { class: 'ss-time empty' }, clockFromDigits(''));
    const update = () => { display.textContent = clockFromDigits(typed); display.classList.toggle('empty', !typed); };
    const kb = createKeyboard(kbBox, {
      layout: 'digits',
      onKey: (k) => { if (!sent && typed.length < 4) { typed += k; update(); } },
      onBackspace: () => { if (!sent) { typed = typed.slice(0, -1); update(); } },
      onEnter: () => {
        if (sent) return;
        const parsed = parseDigits(typed);
        if (parsed.error) { toast(parsed.error, { kind: 'error' }); return; }
        sent = true;
        kb.setDisabled(true);
        sendMove({ type: 'guess', round: i, seconds: parsed.seconds, song: songKeyOf(song) });
        // refused (the song changed under it, say): the screen is still this one, so let the player try again
        if (kbBox.isConnected && entry && !entry.dropping) { sent = false; kb.setDisabled(false); }
      },
    });
    const statusBox = status(statusText, online); // two phones: the other guess changes this text under the typing finger
    draw(container,
      statusBox,
      card,
      el('p', { class: 'hint' }, 'Kaç dakika sürüyor? Dakika ve saniyeyi art arda yaz: 4 3 2 → 4:32'),
      display,
      kbBox,
    );
    keysIntoView(kbBox);
    const entry = {
      key: skey,
      nodes: [...container.childNodes],
      setStatus: (text) => { const m = statusBox.querySelector('.muted'); if (m) m.textContent = text; },
      showTitle: (on) => showTitle(on),
      destroy: () => { kb.destroy(); if (clip) clip.destroy(); },
      dropping: false,
      dead: false,
    };
    keptGuess.set(container, entry);
    return () => release(container, entry);
  }

  if (state.phase === 'reveal') {
    const g = state.guesses[i];
    const w = roundWinner(state, i);
    const last = i + 1 >= n;
    draw(container,
      status(`Şarkı ${i + 1}/${n}`),
      el('div', { class: 'card ss-card' },
        el('div', { class: 'ss-artist' }, song.a),
        el('div', { class: 'ss-title' }, song.t),
        el('div', { class: 'ss-real' }, fmt(song.s)),
        el('div', { class: 'muted' }, 'gerçek süre'),
        el('div', { class: 'ss-guesses' }, [0, 1].map((p) => el('div', { class: `ss-guess ${w === p ? 'win' : ''}` },
          el('span', { class: 'ss-who' }, players[p]),
          el('strong', {}, fmt(g[p])),
          el('span', { class: 'ss-diff' }, fmtDiff(g[p], song.s)),
        ))),
        el('div', { class: 'ss-verdict' }, w === -1 ? 'Berabere: bu turda kimse puan almadı.' : `Turu ${players[w]} aldı!`),
      ),
      nextButton(ctx, sendMove, last ? 'Sonucu gör' : 'Sonraki şarkı', { style: null }),
    );
    return null;
  }

  // over
  const rows = state.songs.map((s, k) => {
    const g = state.guesses[k];
    const w = roundWinner(state, k);
    return el('div', { class: 'compare-item card' },
      el('div', { class: 'q' }, `${k + 1}. ${s.a} — ${s.t} · ${fmt(s.s)}`),
      el('div', { class: 'ans' }, `${players[0]}: ${fmt(g[0])} (${fmtDiff(g[0], s.s)}) · ${players[1]}: ${fmt(g[1])} (${fmtDiff(g[1], s.s)})`),
      el('span', { class: `badge ${w === -1 ? 'close' : 'match'}` }, w === -1 ? 'berabere' : players[w]),
    );
  });
  draw(container,
    el('div', { class: 'status-line' },
      el('div', {}, el('strong', {}, `${players[0]}: ${scores[0].points} tur · toplam sapma ${fmt(scores[0].error)}`)),
      el('div', {}, el('strong', {}, `${players[1]}: ${scores[1].points} tur · toplam sapma ${fmt(scores[1].error)}`)),
    ),
    el('div', { class: 'compare-list' }, rows),
  );
  return null;
}

/** The setup screen: what the game learned about the two players ("Oyun sizi ne kadar tanıyor?"). */
export const setupExtra = (container) => tastePanel(container);

export default { id: 'sarki-suresi', meta, setup, applyMove, render, getTurn, getResult, setupExtra };
// the remembered picks helper is re-exported for the standalone page and tests
export { rememberedPicks };
