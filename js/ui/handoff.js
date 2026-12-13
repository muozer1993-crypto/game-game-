// "Pass the phone" screen used between turns in games with hidden information.
import { el, render } from './dom.js';
import { nameSuffix } from '../lib/tr.js';

/**
 * @param {HTMLElement} container
 * @param {{ name: string, note?: string, onReady: () => void }} opts
 */
export const READY_DELAY_MS = 700;

export function showHandoff(container, opts) {
  const screen = el('div', { class: 'handoff' },
    el('div', { class: 'handoff-icon', 'aria-hidden': 'true' }, '📱'),
    el('h2', { id: 'handoff-title' }, `Sıra ${nameSuffix(opts.name, 'de')}`),
    el('p', { id: 'handoff-text' }, 'Telefonu ona ver.'),
    opts.note ? el('p', { class: 'muted', id: 'handoff-note' }, opts.note) : null,
    // the button says the screen again when it takes the focus: the turn line said in the live region
    // (js/session.js) may be cut short by the focus coming here
    el('button', {
      type: 'button', class: 'btn btn-primary btn-big', disabled: true, onClick: opts.onReady,
      'aria-describedby': opts.note ? 'handoff-title handoff-text handoff-note' : 'handoff-title handoff-text',
    }, 'Hazırım'),
  );
  render(container, screen);
  // the move that handed over the phone was a tap: a quick double tap must not also press
  // "Hazırım" and show the next player's hidden cards to the one who just played
  const ready = screen.querySelector('button');
  setTimeout(() => {
    ready.disabled = false;
    // the keyboard carries on here (Enter), unless the player has gone to a control meanwhile (the
    // header's back button, the rules): the screen's title or turn line only holds the place (the
    // app puts it there, tabindex -1). A held-down Enter does not press it (js/session.js keyGuard)
    if (typeof document === 'undefined' || !ready.isConnected) return;
    const a = document.activeElement;
    const placeholder = !a || a === document.body || screen.contains(a) || (a.getAttribute('tabindex') === '-1' && !a.matches('button, input, select, textarea, a[href], summary'));
    if (placeholder) ready.focus({ preventScroll: true });
  }, READY_DELAY_MS);
  return screen;
}
