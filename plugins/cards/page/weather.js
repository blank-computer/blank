// Weather on Home: no place is built in. Until one is set the piece says "Choose a place", and opening it takes a town's
// name through this server (Open-Meteo geocoding, no key). Once set it shows today and the days after.
import { day, h, time, when } from './bits.js';

const OLD = 2 * 36e5;
const near = 'M7.2 18.5a4.2 4.2 0 0 1-.5-8.4 5.6 5.6 0 0 1 10.8 1.2 3.7 3.7 0 0 1-.4 7.2Z';
const high = 'M7.4 15.5a3.9 3.9 0 0 1-.5-7.8 5.3 5.3 0 0 1 10.2 1.1 3.4 3.4 0 0 1-.4 6.7Z';
const cloud = d => `<path class="cloud" d="${d}"/>`, falls = d => `<path class="falls" d="${d}"/>`;
const rays = (x, y, r) => Array.from({ length: 8 }, (_, i) => {
  const a = i * Math.PI / 4, at = d => `${(x + d * Math.cos(a)).toFixed(1)} ${(y + d * Math.sin(a)).toFixed(1)}`;
  return `M${at(r + 2)}L${at(r + 3.6)}`;
}).join('');
const sun = (x, y, r) => `<circle class="sun" cx="${x}" cy="${y}" r="${r}"/><path class="rays" d="${rays(x, y, r)}"/>`;
const signs = {
  sun: sun(12, 12, 4.8),
  moon: '<path class="moon" d="M19.3 14.4A8 8 0 1 1 9.6 4.7a6.4 6.4 0 0 0 9.7 9.7Z"/>',
  'sun behind cloud': sun(15.8, 8, 3.6) + cloud(near),
  'moon behind cloud': '<path class="moon" d="M21.4 9.8A5 5 0 1 1 15.4 3.6a4 4 0 0 0 6 6.2Z"/>' + cloud(near),
  cloud: cloud(near),
  fog: cloud(high) + falls('M5 18.4h14M7.5 21.4h9'),
  rain: cloud(high) + falls('M8.6 18.2l-1 2.8M12.7 18.2l-1 2.8M16.8 18.2l-1 2.8'),
  snow: cloud(high) + falls('M8 18.6v.1M12 18.6v.1M16 18.6v.1M10 21.4v.1M14 21.4v.1'),
  storm: cloud(high) + '<path class="bolt" d="M13 13.6l-3.4 4.8h2.8l-1 4 3.8-5.2h-2.9Z"/>',
  wind: falls('M3.5 9.5h10.2a2.6 2.6 0 1 0-2.4-3.6M3.5 14h14a2.6 2.6 0 1 1-2.4 3.6'),
  up: falls('M3.5 19h17M7 15.5a5 5 0 0 1 10 0M12 7.5V3m-2.4 2.2L12 2.8l2.4 2.4'),
  down: falls('M3.5 19h17M7 15.5a5 5 0 0 1 10 0M12 3v4.5M9.6 5.3 12 7.7l2.4-2.4'),
};
const draw = (name, size) => {
  const it = h('span.sky', { 'aria-hidden': true });
  it.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}">${signs[name]}</svg>`;
  return it;
};

// WMO weather codes in a few plain signs and words.
function sky(code, light = true) {
  if (code === null || code === undefined) return ['cloud', ''];
  if (code < 2) return [light ? 'sun' : 'moon', code || !light ? 'Clear' : 'Sunny'];
  if (code === 2) return [light ? 'sun behind cloud' : 'moon behind cloud', 'Partly cloudy'];
  if (code === 3) return ['cloud', 'Cloudy'];
  if (code < 50) return ['fog', 'Fog'];
  if (code < 60) return ['rain', 'Drizzle'];
  if (code < 70) return ['rain', 'Rain'];
  if (code < 80 || code === 85 || code === 86) return ['snow', 'Snow'];
  return code < 90 ? ['rain', 'Showers'] : ['storm', 'Storms'];
}
const deg = t => t === null || t === undefined ? '–' : `${Math.round(t)}°`;
const chance = n => n === null || n === undefined ? '–' : `${Math.round(n)}%`;
const winds = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const harm = uv => uv < 3 ? 'low' : uv < 6 ? 'moderate' : uv < 8 ? 'high' : uv < 11 ? 'very high' : 'extreme';
const today = (w, now) => (w.days ?? []).find(d => day(d.sunrise, now) === 'Today');

// What the Home piece shows.
export function glance(w, now) {
  if (!w) return { label: 'Weather: choose a place', kids: [draw('cloud', 34), h('small', null, 'Choose a place')] };
  if (!w.now) return { label: `Weather in ${w.place}, waiting for a reading`, kids: [draw('cloud', 34), h('b', null, '–'), h('small', null, w.place)] };
  const [sign, word] = sky(w.now.code, w.now.day), top = today(w, now)?.top ?? null, old = now - w.at > OLD;
  const small = old ? day(w.at, now) === 'Today' ? `at ${time(w.at)}` : when(w.at, now).split(' ')[0] : top !== null && `Top ${deg(top)}`;
  return {
    label: `Weather in ${w.place}: ${deg(w.now.temp)}${word && `, ${word.toLowerCase()}`}${top !== null ? `, top today ${deg(top)}` : ''}${old ? `, as it was ${when(w.at, now)}` : ''}`,
    kids: [draw(sign, 34), h('b', null, deg(w.now.temp)), small && h('small', null, small)],
  };
}

export function details(w, now) {
  const [sign, word] = sky(w.now.code, w.now.day), it = today(w, now), old = now - w.at > OLD;
  const hours = (w.hours ?? []).filter(x => x.at > now).filter((_, i) => i % 2 === 0).slice(0, 6);
  const days = (w.days ?? []).filter(d => d.sunrise > now && d !== it).slice(0, 4);
  const n = old ? null : w.now.uv, most = it?.uv ?? null;
  const uv = n !== null && n !== undefined ? `${Math.round(n)} now${most === null ? '' : `, top ${Math.round(Math.max(most, n))}`}`
    : most !== null && `${Math.round(most)}, ${harm(Math.round(most))}`;
  const fact = (sign, name, value) => value && h('p', { 'aria-label': `${name}: ${value}` }, sign ? draw(sign, 20) : h('i', null, name), h('span', null, value));
  return [
    h('div.plate.now', null, draw(sign, 72), h('b', null, deg(w.now.temp)),
      h('p', null, h('strong', null, word || w.place), h('span', null, `Feels like ${deg(w.now.feels)}`), it && h('span', null, `Top ${deg(it.top)}, low ${deg(it.low)}`)),
      old && h('small', null, `As it was ${day(w.at, now) === 'Today' ? 'at ' : ''}${when(w.at, now)}`)),
    hours.length > 0 && h('div.plate.hours', null, hours.map(x => {
      const [s, label] = sky(x.code, x.day);
      return h('p', { 'aria-label': `${time(x.at)}: ${label} ${deg(x.temp)}, chance of rain ${chance(x.rain)}` },
        h('small', null, time(x.at).replace(':00', '')), draw(s, 28), h('b', null, deg(x.temp)), h('small', null, chance(x.rain)));
    })),
    h('div.plate.facts', null,
      fact('wind', 'Wind', w.now.wind !== null && `${Math.round(w.now.wind)} km/h${w.now.from === null ? '' : ` ${winds[Math.round(w.now.from / 45) % 8]}`}`),
      fact(null, 'UV', uv),
      fact('up', 'Sunrise', it && time(it.sunrise)),
      fact('down', 'Sunset', it?.sunset && time(it.sunset))),
    days.length > 0 && h('div.plate.days', null, days.map(d => {
      const [s, label] = sky(d.code), name = new Date(d.sunrise).toLocaleDateString('en-GB', { weekday: 'long' });
      return h('p', { 'aria-label': `${name}: ${label}, chance of rain ${chance(d.rain)}, low ${deg(d.low)}, top ${deg(d.top)}` },
        h('span', null, name), draw(s, 26), h('small', null, chance(d.rain)), h('small', null, deg(d.low)), h('b', null, deg(d.top)));
    })),
  ].filter(Boolean);
}

export function weatherView({ el, about, leave, fetch: load, onPicked }) {
  let now = null, editing = false, results = null, status = '', saving = false, req = 0, abort = null, drawn = '';
  const field = h('input', { type: 'text', placeholder: 'Town or city', 'aria-label': 'Town or city', autocomplete: 'off', enterkeyhint: 'search' });
  const go = h('button.place-go', { type: 'submit' }, 'Search');
  const form = h('form.place-form', { onsubmit: e => { e.preventDefault(); return search(); } }, field, go);
  const list = h('div.place-list');
  const note = h('p.place-note', { role: 'status' });
  const cancel = h('button.place-change', { type: 'button', onclick: () => { editing = false; results = null; status = ''; paint(true); } }, 'Cancel');
  const credit = () => h('small.weather-credit', null, 'Weather by Open-Meteo');

  field.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      if (now && editing) { editing = false; results = null; status = ''; paint(true); }
      else { field.blur(); el.focus({ preventScroll: true }); }
    }
  });

  function stop() { abort?.abort(); abort = null; req++; }

  function renderPicker() {
    go.disabled = saving;
    field.disabled = saving;
    note.textContent = status;
    note.hidden = !status;
    cancel.hidden = !now;
    list.replaceChildren(...(results ?? []).map(r => h('button.place-row', { type: 'button', disabled: saving, onclick: () => pick(r) },
      h('b', null, r.name), r.region && h('small', null, r.region))));
    list.hidden = !(results?.length);
  }

  async function search() {
    const q = field.value.trim();
    if (!q || saving) return;
    stop();
    const mine = ++req, ac = abort = new AbortController();
    results = null; status = 'Looking up places…';
    renderPicker();
    try {
      const r = await load(`/weather/search?q=${encodeURIComponent(q)}`, { cache: 'no-store', signal: ac.signal });
      const data = await r.json().catch(() => null);
      if (mine !== req) return;
      if (!r.ok) { status = 'Couldn’t look up places right now.'; return renderPicker(); }
      results = Array.isArray(data?.results) ? data.results : [];
      status = results.length ? '' : 'No places found.';
      renderPicker();
    } catch (err) {
      if (err?.name === 'AbortError' || mine !== req) return;
      status = 'Couldn’t look up places right now.';
      renderPicker();
    }
  }

  async function pick(place) {
    if (saving) return;
    stop();
    saving = true; status = `Setting ${place.name}…`;
    renderPicker();
    try {
      const r = await load('/weather/place', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(place) });
      const data = await r.json().catch(() => null);
      saving = false;
      if (!r.ok) { status = data?.error ?? 'Could not save that place.'; return renderPicker(); }
      now = data?.weather ?? { place: place.name, at: null };
      editing = false; results = null; status = ''; field.value = '';
      onPicked?.(now);
      paint(true);
    } catch {
      saving = false; status = 'Could not save that place.';
      renderPicker();
    }
  }

  function openPicker() {
    editing = true; results = null; status = ''; field.value = '';
    paint(true);
    if (!matchMedia('(pointer: coarse)').matches) field.focus();
  }

  function paint(force = false) {
    const picking = !now || editing;
    el.classList.toggle('picking', picking);
    if (picking) {
      renderPicker();
      if (!force && el.querySelector('.place-pick')) return;
      drawn = '';
      el.replaceChildren(leave(),
        h('div.plate.place-pick', null,
          h('div.place-head', null, h('h3', null, now ? 'Change place' : 'Choose a place'), cancel),
          h('p', null, 'Enter a town or city for your local forecast.'),
          form, note, list),
        h('div.weather-foot', null, credit()));
      return;
    }
    const t = about.now(), key = `${Math.floor(t / 60000)}|${JSON.stringify(now)}`;
    if (!force && key === drawn) return;
    drawn = key;
    const change = h('button.place-change', { type: 'button', onclick: openPicker }, 'Change place');
    if (!now.now) {
      el.replaceChildren(leave(),
        h('div.plate.place-pick', null,
          h('div.place-head', null, h('h3', null, now.place), change),
          h('p', null, 'Waiting for the weather reading.')),
        h('div.weather-foot', null, credit()));
      return;
    }
    el.replaceChildren(leave(),
      ...details(now, t),
      h('div.weather-foot', null, h('span.weather-place', null, now.place, change), credit()));
  }

  return {
    show(w, anew = false) {
      now = w;
      if (anew) { stop(); editing = false; results = null; status = ''; saving = false; field.value = ''; }
      paint(anew);
      if (anew && !now && !matchMedia('(pointer: coarse)').matches) field.focus();
    },
    close() { stop(); editing = false; saving = false; },
  };
}
