// Small things every part uses.
export function h(tag, props, ...kids) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name);
  el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter(kid => kid || kid === 0));
  return el;
}

const paths = {
  plus: 'M12 5v14M5 12h14',
  send: 'M12 19V5m-6 6 6-6 6 6',
  mic: 'M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4',
  close: 'M6 6l12 12M18 6 6 18',
  open: 'M9 5.5 15.5 12 9 18.5',
  large: 'M14 5h5v5M19 5l-6 6M10 19H5v-5M5 19l6-6',
  turn: 'M20.6 10.6C19.6 8 16.2 6.2 12 6.2c-5 0-9 2.6-9 5.8s4 5.8 9 5.8h2.6M12 14.8l3 3-3 3',
  save: 'M12 4v11m-5-5 5 5 5-5M5 20h14',
  play: 'M8.2 5.6c0-1 1.1-1.7 2-1.1l9.2 6.3c.8.5.8 1.8 0 2.3l-9.2 6.4c-.9.6-2-.1-2-1.1Z',
};
export function icon(name, size = 24) {
  const span = h('span.icon');
  span.innerHTML = `<svg class="${name === 'play' ? 'solid' : ''}" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
  return span;
}

const date = (at, how) => new Date(at).toLocaleDateString('en-GB', how);
const days = (at, now) => Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 864e5);
const clock = new Intl.DateTimeFormat('en-AU', { hour: 'numeric', minute: '2-digit' });
const longDay = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
export const time = at => clock.format(at);
export const day = (at, now) => ['Today', 'Yesterday'][days(at, now)] ?? longDay.format(at);
// Shorter, beside a card: the time today, the day this week, and before that the date.
export function when(at, now) {
  const ago = days(at, now);
  return ago < 1 ? time(at) : ago < 7 ? `${ago < 2 ? 'Yesterday' : date(at, { weekday: 'long' })} ${time(at)}` : date(at, { day: 'numeric', month: 'long' });
}
export function since(from, now) {
  const s = Math.max(1, Math.round((now - from) / 1000));
  if (s < 60) return `${s} s`;
  const hours = Math.floor(s / 3600), minutes = Math.floor(s / 60) % 60;
  return [hours && `${hours} h`, minutes && `${minutes} min`].filter(Boolean).join(' ');
}

// A question is a card that only the page has, and it is known by its key.
export const asks = key => key?.[0] === '?';

export const calm = matchMedia('(prefers-reduced-motion: reduce)');
export const ease = 'cubic-bezier(.22,.61,.36,1)';
export const easeGo = 'cubic-bezier(.2,.55,.4,1)';
export const T = { fast: 140, move: 240, travel: 280 };
export const ms = n => calm.matches ? 1 : n;
// The phone app has a finer tick than a browser.
export const tick = ms => window.blankShell?.haptic ? blankShell.haptic('tick') : navigator.vibrate?.(ms);
// Letting go of a drag is not a tap on whatever was under it.
export function noClick() {
  const clear = () => removeEventListener('click', stop, true);
  // A tap on the controls is never the end of a swipe: the click of a swipe lands on what held the finger.
  const stop = e => { if (e.target.closest?.('#dock')) return; e.stopPropagation(); e.preventDefault(); clear(); };
  addEventListener('click', stop, true);
  setTimeout(clear, 40);
}
