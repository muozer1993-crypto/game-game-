// Tiny DOM helpers. el('button', { class: 'btn', onClick: fn }, 'Metin')

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, value);
  }
  append(node, children);
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Like el() but creates SVG elements. svg('circle', { cx: 10, cy: 10, r: 4 }) */
export function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.setAttribute('class', value);
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else node.setAttribute(key, value);
  }
  append(node, children);
  return node;
}

/** The phone asks for less motion: long replays (sowing, a pawn's walk, rolling balls) play faster. */
export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A board cell drawn in SVG (Go, Hex, Noktalar ve Kutular) as a button for the keyboard and screen
 * readers: Tab reaches it, Enter or Space plays it.
 */
export function pressKeys(act) {
  return { tabindex: '0', role: 'button', onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } } };
}

export function append(parent, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return parent;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

/**
 * Taking a focused element (a key, a tile) out of the page makes the browser pull the page scroll
 * back while the container is empty. Call before emptying a container; the returned function puts
 * the scroll back once the new content is in (a redraw of a scrolled screen stays put).
 */
export function scrollKeeper(container) {
  if (typeof document === 'undefined' || typeof scrollTo !== 'function') return () => {};
  const a = document.activeElement;
  if (!a || a === document.body || !container || typeof container.contains !== 'function' || !container.contains(a)) return () => {};
  if (typeof scrollY !== 'number') return () => {}; // (read only now: reading the scroll lays the page out)
  const y = scrollY;
  return () => { if (scrollY !== y) scrollTo(0, y); };
}

/**
 * A short phone: once the screen is laid out, scroll just enough that the whole box (a keypad, GİR
 * included) is on screen. Nothing happens when it already is.
 */
const viewKeys = new WeakMap(); // owner -> the key keysIntoViewOnce last scrolled for

/**
 * keysIntoView, only when `key` differs from the last one for `owner` (a new turn, a new word): a redraw
 * of the same screen leaves the page where the player scrolled it, instead of pulling it back down.
 */
export function keysIntoViewOnce(box, owner, key) {
  if (!owner || viewKeys.get(owner) === key) return;
  viewKeys.set(owner, key);
  keysIntoView(box);
}

export function keysIntoView(box) {
  if (typeof requestAnimationFrame !== 'function' || typeof innerHeight !== 'number') return;
  requestAnimationFrame(() => {
    if (box.isConnected && box.getBoundingClientRect().bottom > innerHeight) box.scrollIntoView({ block: 'end' });
  });
}

/**
 * Buttons that come up where the finger just was (an amount row after "Yükselt", "Pes" after "Zar
 * at"): they ignore taps for a moment, so a double tap does not press them.
 */
export function armAfter(node, ms = 350) {
  if (!node || !node.style) return node;
  node.style.pointerEvents = 'none';
  setTimeout(() => { node.style.pointerEvents = ''; }, ms);
  return node;
}

/** Replace the content of a container with the given children. */
export function render(container, ...children) {
  const back = scrollKeeper(container);
  clear(container);
  append(container, children);
  back();
  return container;
}

let toastTimer = null;
let toastSeq = 0;
/**
 * Would the toast, in its spot at the bottom, lie over a key, button or field? The probes cover the
 * toast's real size (a long message wraps to several lines); `spot` marks its lower edge, and the
 * toast itself takes no pointer events, so the probes see what lies under it.
 */
function coversControls(host, spot) {
  try {
    const bottom = spot.getBoundingClientRect().top;
    const height = host.offsetHeight;
    const width = host.offsetWidth;
    const left = (document.documentElement.clientWidth - width) / 2;
    for (const y of [bottom - height * 0.75, bottom - height * 0.25]) {
      for (const f of [0.1, 0.5, 0.9]) {
        const hit = document.elementFromPoint(left + width * f, y);
        if (hit && hit.closest('button, input, textarea, select, a, .key, [role="button"]')) return true;
      }
    }
  } catch { /* no layout (tests): keep the bottom */ }
  return false;
}

/**
 * The toast's live region, made empty when the app starts: a screen reader announces text put into
 * a region it already knows, not one that arrives with its text already in it.
 */
export function toastHost() {
  let host = document.getElementById('toast');
  if (!host) {
    host = el('div', { id: 'toast', class: 'toast', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' });
    document.body.append(host);
  }
  return host;
}

/**
 * Where a message at the top goes: just below the screen's title bar while that bar is on screen (a
 * message on the title would leave a clipped title peeking out), else near the top edge (css default).
 */
function placeTop(host) {
  try {
    const bar = document.querySelector('#app .topbar:not(.hero-bar)'); // the menu's hero bar sits above its title
    const bottom = bar ? bar.getBoundingClientRect().bottom : 0;
    if (bottom > 0) host.style.setProperty('--toast-top', `${Math.round(bottom + 6)}px`);
    else host.style.removeProperty('--toast-top');
  } catch { /* no layout (tests) */ }
}

/**
 * A message at the bottom keeps clear of a "Başla" bar (setup, tournament): when the bar's button lies
 * where the message would sit (the bar stuck at the bottom of the screen, or resting there under a short
 * page's last card), the message goes just above the bar; else it keeps its place at the bottom.
 */
function clearOfBar(host, spot) {
  try {
    host.style.removeProperty('--toast-bottom');
    spot.style.removeProperty('--toast-bottom');
    const bar = document.querySelector('#app .action-bar');
    if (!bar) return;
    const low = spot.getBoundingClientRect().top; // the message's lower edge at its usual place
    const high = low - host.offsetHeight;
    const hit = [...bar.querySelectorAll('button')].some((b) => { const r = b.getBoundingClientRect(); return r.height > 0 && r.top < low && r.bottom > high; });
    if (!hit) return;
    const lift = `${Math.round(document.documentElement.clientHeight - bar.getBoundingClientRect().top + 8)}px`;
    host.style.setProperty('--toast-bottom', lift);
    spot.style.setProperty('--toast-bottom', lift);
  } catch { /* no layout (tests) */ }
}

/** A new screen is drawn under a message at the bottom: it looks again for a "Başla" bar there. */
export function keepToastClear() {
  if (typeof document === 'undefined' || typeof requestAnimationFrame !== 'function') return;
  requestAnimationFrame(() => {
    const host = document.getElementById('toast');
    const spot = document.getElementById('toast-spot');
    if (host && spot && host.classList.contains('show')) clearOfBar(host, spot);
  });
}

/** Short non-blocking message at the bottom of the screen (or the top, see below). */
export function toast(message, { duration = 2200, kind = '', top } = {}) {
  const host = toastHost();
  let spot = document.getElementById('toast-spot');
  if (!spot) {
    spot = el('div', { id: 'toast-spot', class: 'toast-spot', 'aria-hidden': 'true' });
    document.body.append(spot);
  }
  const seq = ++toastSeq;
  // top: at the top of the screen, clear of a keypad at the bottom (kept while it fades out).
  // Not given: an error goes to the top too when at the bottom it would hide a key or button (a
  // wrong entry is fixed with ⌫ or GİR right there, and the message must not hide them)
  const auto = top === undefined && kind === 'error';
  host.textContent = message;
  clearOfBar(host, spot); // (before the look below: an error there is judged where it will really sit)
  let place = (auto ? coversControls(host, spot) : top) ? ' top' : '';
  if (place) placeTop(host);
  host.className = `toast show ${kind}${place}`.replace(/\s+/g, ' ').trim();
  clearTimeout(toastTimer);
  // it fades out where it is now (liftToast may have moved it to the top meanwhile)
  toastTimer = setTimeout(() => { host.className = host.classList.contains('top') ? 'toast top' : 'toast'; }, duration);
  // a caller often shows the message and then draws the next screen ("Bağlantı koptu", then the
  // menu): before that screen is painted, look again at what it has at the bottom
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (seq !== toastSeq || !host.classList.contains('show')) return;
      clearOfBar(host, spot);
      if (!auto) return;
      const now = coversControls(host, spot) ? ' top' : '';
      if (now) placeTop(host); // the next screen's title bar may sit elsewhere
      if (now !== place) { place = now; host.classList.toggle('top', !!now); }
    });
  }
}

/**
 * A game screen opens under a note kept at the bottom (the version note shown in the lobby): the
 * game may put a keypad there a moment later, so the note moves to the top for the rest of its time.
 */
export function liftToast() {
  const host = typeof document === 'undefined' ? null : document.getElementById('toast');
  if (host && host.classList.contains('show')) { placeTop(host); host.classList.add('top'); }
}
