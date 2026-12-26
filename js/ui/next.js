// The button that moves a game on to its next round (or to the result). One phone: an ordinary
// button. Two phones: only the room's host moves the game on (see js/session.js), so the two
// players can never both press it and have the second tap land on whatever the next screen puts
// under the finger. The guest's phone says "ready" instead, and the host's button shows it.
import { el } from './dom.js';
import { nameSuffix } from '../lib/tr.js';
import { announce } from './a11y.js';

const readyTag = (name) => el('span', { class: 'next-ready-tag' }, ` · ${name} hazır`);

/**
 * @param {object} ctx       the game's render context (players, mode, self, ask, requestNext)
 * @param {(move: object) => void} sendMove
 * @param {string} label     e.g. 'Sonraki el', 'Sonucu gör'
 * @param {object} [opts]
 * @param {object|(() => object)} [opts.move]  the move to send (a function is called at the tap,
 *   for moves that carry what the presser sees, like İsim Şehir's vetoes); default { type: 'next' }
 * @param {string} [opts.waitNote]  what the guest may not have finished, for the host's confirm (default: its objections)
 * @param {boolean} [opts.waitForPeer]  two phones: the guest still has something to do on this
 *   screen (objections); the host is asked to confirm moving on before the guest says it is ready
 * @param {object} [opts.style]
 * @param {string} [opts.className]
 */
export function nextButton(ctx, sendMove, label, opts = {}) {
  const { move = { type: 'next' }, style = { marginTop: '12px' }, className = 'btn btn-primary btn-big btn-block', waitForPeer = false, waitNote = 'itirazlarını bitirmemiş olabilir' } = opts;
  const players = (ctx && ctx.players) || ['Oyuncu 1', 'Oyuncu 2'];
  const ask = (ctx && ctx.ask) || {};
  const online = !!ctx && ctx.mode === 'online';
  if (!online || ctx.self === 0) {
    const ready = online && !!ask.peerAsked;
    return el('button', {
      type: 'button',
      class: `${className} next-btn${ready ? ' next-ready' : ''}`,
      style,
      onClick: () => {
        if (online && waitForPeer && !ask.peerAsked && typeof confirm === 'function'
          && !confirm(`${players[1]} henüz "Hazırım" demedi; ${waitNote}. Yine de geçilsin mi?`)) return;
        sendMove(typeof move === 'function' ? move() : move);
      },
    }, el('span', { class: 'next-label' }, label, ready ? readyTag(players[1]) : null));
  }
  const asked = !!ask.asked;
  const note = el('p', { class: 'hint next-ask-note' }, asked
    ? `${players[0]} "${label}" diyecek…`
    : `"${label}" düğmesi ${nameSuffix(players[0], 'de')} (odayı kuran). Hazır olunca haber ver.`);
  const button = el('button', {
    type: 'button',
    class: `${className.replace('btn-primary', 'btn-secondary')} next-btn`,
    disabled: asked,
    onClick: () => {
      // updated in place: redrawing the game would reset whatever else is on this screen
      if (!ctx.requestNext || !ctx.requestNext({ render: false })) return;
      const focused = typeof document !== 'undefined' && document.activeElement === button;
      button.disabled = true;
      button.textContent = 'Hazır olduğun iletildi ✓';
      note.textContent = `${players[0]} "${label}" diyecek…`;
      // the disabled button drops the focus: the note under it takes it (and is read), and the
      // confirmation is said; the next screen puts the focus on its turn line (js/ui/a11y.js)
      if (focused && note.isConnected) { note.setAttribute('tabindex', '-1'); note.style.outline = 'none'; note.focus({ preventScroll: true }); }
      announce('Hazır olduğun iletildi.', players);
    },
  }, asked ? 'Hazır olduğun iletildi ✓' : 'Hazırım');
  return el('div', { class: 'next-ask', style }, button, note);
}

/** Is this node inside the viewport? (No layout to ask, as in tests: yes.) */
const onScreen = (node) => {
  if (typeof node.getBoundingClientRect !== 'function' || typeof window === 'undefined' || !window.innerHeight) return true;
  const r = node.getBoundingClientRect();
  return r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight;
};

/**
 * Host: the guest said it is ready; mark the "next" buttons on the screen without redrawing it.
 * Returns how many of the marks can be seen (a button below the fold needs the toast as well).
 */
export function markNextReady(container, name) {
  if (!container || typeof container.querySelectorAll !== 'function') return 0;
  let n = 0;
  for (const b of container.querySelectorAll('.next-btn:not(.next-ready)')) {
    b.classList.add('next-ready');
    const tag = readyTag(name);
    (b.querySelector('.next-label') || b).append(tag); // one line with the label, not a second column
    if (onScreen(tag)) n++;
  }
  return n;
}
