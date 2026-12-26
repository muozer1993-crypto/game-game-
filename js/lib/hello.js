// The greeting two phones exchange when they connect carries what each has shown in earlier games
// (js/app.js histories). PeerJS's JSON channel refuses a message of 16,300 bytes or more and the
// connection dies with it, so past a budget the lists go out without their oldest sightings: the
// newest ones are what keeps the next games fresh.

export const HELLO_MAX_BYTES = 15000;

const jsonBytes = (o) => new TextEncoder().encode(JSON.stringify(o)).byteLength;

/**
 * `base`: the greeting's other fields. `lists`: { tabu, ...others }, each [key, time] oldest first.
 * Tabu's list keeps its own field (older phones read only that one); the others go in `seen`.
 */
export function boundedHello(base, lists, max = HELLO_MAX_BYTES) {
  const msg = (l) => ({ ...base, tabuSeen: l.tabu || [], seen: Object.fromEntries(Object.keys(l).filter((k) => k !== 'tabu').map((k) => [k, l[k]])) });
  let cur = lists;
  for (let size = jsonBytes(msg(cur)); size > max; size = jsonBytes(msg(cur))) {
    const keep = max / size; // < 1: every non-empty list loses at least its oldest entry
    cur = Object.fromEntries(Object.entries(cur).map(([k, l]) => [k, l.slice(l.length - Math.floor(l.length * keep))]));
  }
  return msg(cur);
}

/**
 * What a phone sends when it connects: the greeting (boundedHello) and, for every list the greeting
 * had to cut, that list again in a message of its own, { t: 'seen', k, list, clock }, which drops
 * oldest sightings only if the one list still does not fit. The other phone then counts every
 * sighting; older builds ignore 'seen' and keep what the greeting carried.
 */
export function helloMessages(base, lists, max = HELLO_MAX_BYTES) {
  const hello = boundedHello(base, lists, max);
  const sent = (k) => (k === 'tabu' ? hello.tabuSeen : hello.seen[k]);
  const more = Object.keys(lists).filter((k) => sent(k).length < lists[k].length).map((k) => {
    const one = (list) => ({ t: 'seen', k, list, clock: base.clock });
    let list = lists[k];
    for (let size = jsonBytes(one(list)); size > max; size = jsonBytes(one(list))) list = list.slice(list.length - Math.floor(list.length * (max / size)));
    return one(list);
  });
  return [hello, ...more];
}

/** How a name reads on the screen: "Ali" and "ali " are the same name (as the records count them). */
const nameKey = (n) => String(n).trim().toLocaleLowerCase('tr-TR');

/**
 * The room's two names as both phones show them, host first, from the names the greetings carried.
 * A guest who came with the host's name ("Ali" and "ali") is shown as "ali (2)", so that the lobby,
 * the scoreboard, the end panel and the records can tell the two apart. The greetings keep the names
 * as typed: both phones work the pair out the same way.
 */
export function roomPlayers(host, guest) {
  return nameKey(host) === nameKey(guest) ? [host, `${guest} (2)`] : [host, guest];
}
