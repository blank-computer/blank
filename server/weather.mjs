// Weather for Home, from Open-Meteo (no API key). No place is built in: the person chooses a town, kept in
// <BLANK_HOME>/weather.json. Only this server asks Open-Meteo; the page never talks to external hosts.
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const PATIENCE = 8000

export function validPlace(it) {
  if (!it || typeof it !== 'object' || Array.isArray(it)) return null
  const name = typeof it.name === 'string' ? it.name.trim().replace(/\s+/g, ' ') : ''
  const region = typeof it.region === 'string' ? it.region.trim().replace(/\s+/g, ' ') : ''
  const latitude = Number(it.latitude), longitude = Number(it.longitude)
  const timezone = typeof it.timezone === 'string' && /^[\w/+.-]{1,64}$/.test(it.timezone.trim()) ? it.timezone.trim() : 'auto'
  if (!name || name.length > 80 || region.length > 120) return null
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return null
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return null
  return { name, ...(region && { region }), latitude, longitude, timezone }
}

export function readPlace(home) {
  try { return validPlace(JSON.parse(readFileSync(join(home, 'weather.json'), 'utf8'))) } catch { return null }
}

export function writePlace(home, given) {
  const place = validPlace(given)
  if (!place) throw new RangeError('invalid place')
  const file = join(home, 'weather.json')
  writeFileSync(file + '.new', JSON.stringify(place, null, 2) + '\n', { mode: 0o600, flush: true })
  renameSync(file + '.new', file)
  return place
}

export async function openMeteo(place, ask = fetch) {
  const url = 'https://api.open-meteo.com/v1/forecast?' + new URLSearchParams({
    latitude: String(place.latitude), longitude: String(place.longitude), timezone: place.timezone || 'auto',
    timeformat: 'unixtime', forecast_days: '6',
    current: 'temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m,wind_direction_10m,uv_index',
    hourly: 'temperature_2m,precipitation_probability,weather_code,is_day',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max,sunrise,sunset',
  })
  const res = await ask(url, { signal: AbortSignal.timeout(PATIENCE) })
  if (!res.ok) throw Error('Open-Meteo: ' + res.status)
  return res.json()
}

export async function geocode(query, ask = fetch) {
  const name = typeof query === 'string' ? query.trim().slice(0, 100) : ''
  if (!name) return []
  const url = 'https://geocoding-api.open-meteo.com/v1/search?' + new URLSearchParams({
    name, count: '6', language: 'en', format: 'json',
  })
  const res = await ask(url, { signal: AbortSignal.timeout(PATIENCE) })
  if (!res.ok) throw Error('Open-Meteo geocoding: ' + res.status)
  const data = await res.json()
  return (Array.isArray(data?.results) ? data.results : []).map(r => {
    const label = typeof r?.name === 'string' ? r.name.trim() : ''
    const region = [r?.admin1 && r.admin1 !== label ? r.admin1 : '', r?.country || ''].filter(Boolean).join(', ')
    return validPlace({ name: label, region, latitude: r?.latitude, longitude: r?.longitude, timezone: r?.timezone })
  }).filter(Boolean)
}

// Open-Meteo's answer in the few fields Home draws. A day is known by its sunrise. What it left out is null, never a number.
const real = n => Number.isFinite(n) ? n : null, ms = s => Number.isFinite(s) ? s * 1000 : null
export function reading(said, at, name) {
  const { current: c, hourly: h, daily: d } = said ?? {}
  if (!Number.isFinite(c?.temperature_2m)) throw Error('no temperature in the answer')
  return {
    place: name, at,
    now: {
      temp: c.temperature_2m, feels: real(c.apparent_temperature), code: real(c.weather_code), day: c.is_day !== 0,
      wind: real(c.wind_speed_10m), from: real(c.wind_direction_10m), uv: real(c.uv_index),
    },
    hours: (h?.time ?? []).map((t, i) => ({
      at: ms(t), temp: real(h.temperature_2m?.[i]), rain: real(h.precipitation_probability?.[i]),
      code: real(h.weather_code?.[i]), day: h.is_day?.[i] !== 0,
    })).filter(x => x.at > at - 3600_000).slice(0, 48),
    days: (d?.time ?? []).map((_, i) => ({
      sunrise: ms(d.sunrise?.[i]), sunset: ms(d.sunset?.[i]), top: real(d.temperature_2m_max?.[i]), low: real(d.temperature_2m_min?.[i]),
      rain: real(d.precipitation_probability_max?.[i]), uv: real(d.uv_index_max?.[i]), code: real(d.weather_code?.[i]),
    })).filter(x => x.sunrise),
  }
}

export function weather(home, { open = () => false, changed = () => {}, forecast = openMeteo, search: find = geocode, every = 30 * 60_000, now = Date.now } = {}) {
  let place = readPlace(home), current = null, asked = -Infinity, epoch = 0, stopped = false
  const known = () => !place ? null : current ?? { place: place.name, at: null }
  async function look(force = false) {
    if (stopped || !place || !forecast || (!force && (!open() || now() - asked < every))) return
    const mine = place, at = epoch
    asked = now()
    try {
      const next = reading(await forecast(mine), now(), mine.name)
      if (stopped || at !== epoch) return
      current = next
      changed()
    } catch (err) {
      if (!stopped) console.error('Weather could not be read: ' + err.message)
    }
  }
  async function choose(given) {
    const saved = writePlace(home, given)
    place = saved
    current = null
    asked = -Infinity
    epoch++
    changed()
    await look(true)
    return { place: saved, weather: known() }
  }
  async function search(query) {
    const q = typeof query === 'string' ? query.trim().slice(0, 100) : ''
    if (!q || !find) return []
    return find(q)
  }
  const timer = setInterval(() => { look() }, 60_000)
  timer.unref()
  return {
    known,
    place: () => place,
    look,
    choose,
    search,
    stop() { stopped = true; clearInterval(timer); changed = () => {} },
  }
}
