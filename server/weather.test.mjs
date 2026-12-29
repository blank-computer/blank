// Weather widget: no built-in place, server-side Open-Meteo geocoding & forecast, <home>/weather.json persistence.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import WebSocket from 'ws'
import { empty } from '../core/state.mjs'
import { serve } from './server.mjs'
import { geocode, openMeteo, reading, readPlace, validPlace, writePlace } from './weather.mjs'

const until = async check => { for (let i = 0; i < 400; i++) { const hit = check(); if (hit) return hit; await wait(10) } throw Error('timeout ' + check) }

const INVENTED = { name: 'Alderbay', region: 'North Coast, Solis', latitude: -41.25, longitude: 146.75, timezone: 'Pacific/Auckland' }
const SECOND = { name: 'Briarhaven', region: 'Westreach, Solis', latitude: 51.45, longitude: -2.58, timezone: 'Europe/London' }

function sampleForecast(now = Date.now(), temp = 19.4) {
  const s = Math.floor(now / 1000)
  return {
    current: { temperature_2m: temp, apparent_temperature: temp - 1.2, weather_code: 2, is_day: 1, wind_speed_10m: 14.3, wind_direction_10m: 225, uv_index: 4.2 },
    hourly: {
      time: [s + 3600, s + 7200, s + 10800],
      temperature_2m: [temp + 1, temp + 2, temp + 1.5],
      precipitation_probability: [10, 20, 35],
      weather_code: [1, 2, 61],
      is_day: [1, 1, 0],
    },
    daily: {
      time: [s, s + 86400],
      sunrise: [s - 7200, s + 79200],
      sunset: [s + 28800, s + 115200],
      temperature_2m_max: [22.1, 20.5],
      temperature_2m_min: [11.4, 10.2],
      precipitation_probability_max: [30, 60],
      uv_index_max: [6.4, 5.1],
      weather_code: [2, 61],
    },
  }
}

test('validPlace, reading, geocode and openMeteo parse and validate without network', async t => {
  const home = mkdtempSync(join(tmpdir(), 'weather-unit-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))

  assert.equal(readPlace(home), null)
  assert.equal(validPlace(null), null)
  assert.equal(validPlace({ name: '', latitude: 0, longitude: 0 }), null)
  assert.equal(validPlace({ name: 'Bad', latitude: 95, longitude: 0 }), null)
  assert.equal(validPlace({ name: 'Bad', latitude: 0, longitude: 200 }), null)
  assert.deepEqual(validPlace({ ...INVENTED, timezone: 'bad tz!' }).timezone, 'auto')

  writePlace(home, INVENTED)
  assert.equal(statSync(join(home, 'weather.json')).mode & 0o777, 0o600)
  assert.deepEqual(readPlace(home), INVENTED)

  const now = Date.now(), parsed = reading(sampleForecast(now), now, INVENTED.name)
  assert.equal(parsed.place, 'Alderbay')
  assert.equal(parsed.now.temp, 19.4)
  assert.equal(parsed.now.uv, 4.2)
  assert.equal(parsed.hours.length, 3)
  assert.equal(parsed.days.length, 2)
  assert.throws(() => reading({ current: {} }, now, 'Alderbay'), /no temperature/)

  const seen = []
  const places = await geocode('Alder', async url => {
    seen.push(url)
    return Response.json({
      results: [
        { name: 'Alderbay', admin1: 'North Coast', country: 'Solis', latitude: -41.25, longitude: 146.75, timezone: 'Pacific/Auckland' },
        { name: 'Briarhaven', admin1: 'Briarhaven', country: 'Solis', latitude: 51.45, longitude: -2.58, timezone: 'Europe/London' },
      ],
    })
  })
  assert.match(seen[0], /^https:\/\/geocoding-api\.open-meteo\.com\/v1\/search\?/)
  assert.deepEqual(places.map(p => [p.name, p.region]), [['Alderbay', 'North Coast, Solis'], ['Briarhaven', 'Solis']])

  await openMeteo(INVENTED, async url => {
    seen.push(url)
    return Response.json(sampleForecast(now))
  })
  assert.match(seen[1], /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?/)
  assert.match(seen[1], /latitude=-41\.25/)
  assert.match(seen[1], /uv_index/)
})

test('no place is built in, choosing one persists in weather.json, updates open windows and survives restart', async t => {
  const home = mkdtempSync(join(tmpdir(), 'weather-srv-')), dir = join(home, 'threads/one')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'log.jsonl'), '')
  writeFileSync(join(dir, 'meta.json'), '{"deck":[]}')

  const calls = { search: [], forecast: [] }
  const weatherOpts = {
    async search(q) {
      calls.search.push(q)
      if (q === 'fail') throw Error('upstream down')
      return q.toLowerCase().includes('alder') ? [INVENTED, SECOND] : []
    },
    async forecast(place) {
      calls.forecast.push(place.name)
      return sampleForecast(Date.now(), place.name === 'Alderbay' ? 19.4 : 13.1)
    },
  }

  let app
  const startServer = async () => {
    app = serve(home, () => ({ state: empty, words: new Map(), targets: new Map(), projects: [] }), undefined, undefined, undefined, { weather: weatherOpts })
    app.http.listen(0, '127.0.0.1')
    await once(app.http, 'listening')
    return {
      url: 'http://127.0.0.1:' + app.http.address().port,
      auth: { authorization: 'Bearer ' + readFileSync(join(home, 'secret'), 'utf8').trim() },
    }
  }
  const stopServer = async () => { const was = app; app = null; await was?.close() }
  t.after(async () => { await stopServer(); rmSync(home, { recursive: true, force: true }) })

  let { url, auth } = await startServer()
  assert.equal(app.view().weather, null, 'no built-in place')
  assert.equal(existsSync(join(home, 'weather.json')), false)
  assert.equal(calls.forecast.length, 0, 'no forecast fetched before a place is chosen')

  // Unpaired requests are refused.
  assert.equal((await fetch(url + '/weather/search?q=Alder')).status, 401)
  assert.equal((await fetch(url + '/weather/place', { method: 'POST', body: JSON.stringify(INVENTED) })).status, 401)

  // Connect a WebSocket to verify live updates.
  const ws = new WebSocket(url.replace('http', 'ws') + '/ws', { headers: auth }), heard = []
  ws.on('message', raw => heard.push(JSON.parse(raw)))
  await once(ws, 'open')
  ws.send(JSON.stringify({ type: 'hello', device: 'd1' }))
  await until(() => heard.some(m => m.snapshot))
  assert.equal(heard[0].weather, null)

  // Search works through the server only.
  const found = await (await fetch(url + '/weather/search?q=Alder', { headers: auth })).json()
  assert.deepEqual(found.results, [INVENTED, SECOND])
  assert.deepEqual((await (await fetch(url + '/weather/search?q=', { headers: auth })).json()).results, [])
  assert.equal((await fetch(url + '/weather/search?q=fail', { headers: auth })).status, 502)

  // Invalid place is rejected.
  assert.equal((await fetch(url + '/weather/place', { method: 'POST', headers: auth, body: JSON.stringify({ name: '' }) })).status, 400)

  // Choosing a place saves weather.json, fetches forecast, and publishes over WS.
  const picked = await fetch(url + '/weather/place', { method: 'POST', headers: auth, body: JSON.stringify(INVENTED) })
  assert.equal(picked.status, 200)
  const body = await picked.json()
  assert.equal(body.place.name, 'Alderbay')
  assert.equal(body.weather.place, 'Alderbay')
  assert.equal(body.weather.now.temp, 19.4)
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'weather.json'), 'utf8')), INVENTED)
  await until(() => heard.some(m => m.weather?.place === 'Alderbay' && m.weather?.now?.temp === 19.4))

  ws.close()
  await stopServer()

  // After a restart, weather.json is loaded and forecast refreshes when a window connects.
  const next = await startServer()
  url = next.url
  auth = next.auth
  assert.equal(app.view().weather.place, 'Alderbay')
  const ws2 = new WebSocket(url.replace('http', 'ws') + '/ws', { headers: auth }), heard2 = []
  ws2.on('message', raw => heard2.push(JSON.parse(raw)))
  await once(ws2, 'open')
  ws2.send(JSON.stringify({ type: 'hello', device: 'd2' }))
  await until(() => heard2.some(m => m.weather?.now?.temp === 19.4))
  ws2.close()
})
