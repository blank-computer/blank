// The person's own look: the name, the icon, the wallpaper, colours, letters, corners, depth and motion. It is one file of
// theirs, <home>/plugins/look/look.json, and plugins/looks/LOOK.md says what may be in it. It is read part by part: a part
// that is wrong or missing is as blank has it, so nothing in it can stop blank. Without the file this adds nothing to the page.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readDrawing, writeDrawing } from '../core/drawing.mjs'
import { letters } from '../plugins/cards/page/mark.mjs'

export const CONTRACT = 1
const LOOKS = join(import.meta.dirname,'../plugins/looks')
const PLAIN = {name:'blank',icon:null,wallpaper:'plain',colours:{ground:'#F5F4F4',sheet:'#FFFFFF',ink:'#121212',soft:'#5E5A59',accent:'#FB0248'},
  type:{titles:'inter',words:'inter',weight:600,size:1},corners:1,depth:'soft',motion:1,parts:'lines',signs:'drawn',air:1,width:1.55}
// Two more colours a look may name: the tray, else made from ground and sheet, and the words that stand on the ground, else ink and soft.
const MORE = ['tray','room']
const FONTS = Object.fromEntries(['fraunces','fredoka','newsreader','dmsans','instrument','geistmono'].map(n => [n,n + '.woff2']))
// A drawing is laid out by the widths of Inter Tight. Wider letters stand a little smaller in it, and so do the widest among words.
const DRAWN = {newsreader:100,dmsans:94,instrument:95,geistmono:80}, SMALL = {geistmono:' size-adjust: 93%;'}
export const WALLS = ['plain','hills','tide','sun','dots','garden']
const DEPTHS = ['soft','flat','thick','none','ink'], PARTS = ['lines','tiles','open'], SIGNS = ['drawn','plain','words']
// Existing installs whose look.json still names a theme from before they were removed keep the exact look they had.
const RETIRED = {
  lemon:{colours:{ground:'#F8F7CF',sheet:'#FCFBE0',tray:'#E8E695',ink:'#25250A',soft:'#4A4A1A',accent:'#D0003A'},type:{weight:600},parts:'lines',signs:'plain',corners:1,depth:'soft'},
  blush:{colours:{ground:'#FFEDF3',sheet:'#FFF3F7',tray:'#FFCFDF',ink:'#3A0A1E',soft:'#74364E',accent:'#C80038'},type:{weight:600},parts:'lines',signs:'plain',corners:1,depth:'soft'},
  mint:{colours:{ground:'#E9F8E7',sheet:'#F1FBEF',tray:'#C6E9C4',ink:'#0D2A14',soft:'#365A3E',accent:'#CC0038'},type:{weight:600},parts:'lines',signs:'plain',corners:1,depth:'soft'},
  plum:{colours:{ground:'#2B171A',sheet:'#61343D',tray:'#492A30',ink:'#FFECEF',soft:'#E9C9CF',accent:'#FF8A78'},type:{weight:600},parts:'lines',signs:'plain',corners:1,depth:'soft'},
  graphite:{colours:{ground:'#1C1C1D',sheet:'#414143',tray:'#353537',ink:'#F5F4F4',soft:'#C6C3C2',accent:'#FF7A98'},type:{weight:600},parts:'lines',signs:'plain',corners:1,depth:'soft'},
  night:{colours:{ground:'#10141C',sheet:'#1F2530',ink:'#F1EEE7',soft:'#A9ACB4',accent:'#F2B35B'},wallpaper:'tide',corners:0.9,depth:'soft',motion:1.25},
  library:{colours:{ground:'#EFE7D8',sheet:'#FBF7EE',ink:'#1F2A24',soft:'#59594B',accent:'#A63D2A'},type:{titles:'fraunces',words:'fraunces'},wallpaper:'garden',corners:0.12,depth:'flat',motion:1.1},
  playroom:{colours:{ground:'#CFEBF5',sheet:'#FFFFFF',ink:'#22264F',soft:'#474C78',accent:'#D1430F'},type:{titles:'fredoka',words:'fredoka'},wallpaper:'hills',corners:1.2,depth:'thick',motion:0.85},
}

/* Colour. */
const rgb = c => [1,3,5].map(i => parseInt(c.slice(i,i + 2),16))
const mix = (a, b, part) => '#' + rgb(a).map((v,i) => Math.round(v + (rgb(b)[i] - v) * part).toString(16).padStart(2,'0')).join('').toUpperCase()
const light = c => { const [r,g,b] = rgb(c).map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b }
export const contrast = (a, b) => { const [x,y] = [light(a),light(b)].sort((x,y) => y - x); return (x + .05) / (y + .05) }
// As far from `from` towards `to` as `text` can still be read on it.
function quiet(from, to, text, most = 1) {
  for (let part = most; part > 0; part -= .02) { const c = mix(from,to,part); if (contrast(c,text) >= 4.6) return c }
  return from
}
export function tones({ground,sheet,ink,soft,accent,tray:own,room}, parts = 'lines') {
  const dark = light(sheet) < light(ink), tray = own ? own : dark ? mix(ground,sheet,.35) : mix(ground,ink,.09)
  const on = c => contrast(c,'#000000') > contrast(c,'#FFFFFF') ? '#000000' : '#FFFFFF', piece = own ?? mix(tray,sheet,.5), both = room && parts !== 'tiles', full = both ? ground : mix(ink,sheet,.14)
  let low = accent
  for (let part = 0; part <= 1 && Math.min(contrast(low,piece),contrast(low,sheet)) < 4.5; part += .05) low = mix(accent,ink,part)
  // Where the accent would be lost on the ground, the button has the colour of the cards.
  const mic = contrast(accent,ground) >= 3 ? accent : sheet
  // Two colours that belong together: what is left stands in the room's own. As a tile it would be a hole in it.
  return {dark,ground,sheet,ink,soft,accent,tray,piece,full,low,mic,'on-mic':mic === accent ? on(accent) : ink,room:room ?? ink,'room-soft':room ?? soft,line:mix(tray,ink,.1),mid:mix(tray,ink,.36),word:mix(ink,sheet,.1),
    'on-accent':on(accent),'on-full':both ? room : (contrast(full,sheet) > contrast(full,ink) ? sheet : ink)}
}

/* Reading it. */
const no = why => { throw Error(why) }
const plainObject = v => v && typeof v === 'object' && !Array.isArray(v) ? v : no('is not an object')
const COLOUR = /^#[0-9a-f]{6}$/i
const CHECK = {
  name(v) {
    v = typeof v === 'string' ? v.normalize('NFC').trim().replace(/\s+/g,' ') : ''
    return /^[\p{L}\p{N}][\p{L}\p{N}\p{M} .’'&!+-]{0,23}$/u.test(v) ? v : no('is 1 to 24 letters, numbers or spaces')
  },
  wallpaper:(v, look) => WALLS.includes(v) ? v : typeof v === 'string' && v.includes('<') ? (own(v,1000,look.colours),v) : no(`is one of ${WALLS.join(', ')}, or a drawing`),
  icon:v => v === null ? v : typeof v === 'string' && v.includes('<') ? (own(v,100),v) : no('is a drawing for viewBox 0 0 100 100'),
  colours(v) {
    const all = {...PLAIN.colours,...plainObject(v)}
    for (const [k,c] of Object.entries(all)) {
      if (MORE.includes(k) && c === null) { delete all[k]; continue }
      if (!Object.hasOwn(PLAIN.colours,k) && !MORE.includes(k)) no(`have no ${k}, only ${[...Object.keys(PLAIN.colours),...MORE].join(', ')}`)
      if (typeof c !== 'string' || !COLOUR.test(c)) no(`need ${k} as #RRGGBB`)
      all[k] = c.toUpperCase()
    }
    const t = tones(all)
    for (const text of ['ink','soft']) for (const under of ['ground','sheet','tray','piece']) {
      const own = under === 'ground' && all.room, c = contrast(own ? t.room : t[text],t[under])
      if (c < 4.5) no(`cannot be read: ${own ? 'room' : text} on ${under === 'ground' || under === 'sheet' || all.tray ? under : `the tray (made from ground and sheet)`} is ${c.toFixed(1)} to 1, and 4.5 is the least`)
    }
    for (const under of ['ground','sheet','tray']) { const c = contrast(under === 'ground' ? t.mic : t.accent,t[under]); if (c < 3) no(`hide the accent: on ${under} it is ${contrast(t.accent,t[under]).toFixed(1)} to 1, and 3 is the least`) }
    return all
  },
  type(v, look, dir) {
    const all = {...PLAIN.type,...plainObject(v)}
    for (const [k,font] of Object.entries(all)) {
      if (!Object.hasOwn(PLAIN.type,k)) no(`has no ${k}, only ${Object.keys(PLAIN.type).join(', ')}`)
      if (k === 'weight') { if (!Number.isInteger(font) || font < 300 || font > 800) no('needs weight from 300 to 800'); continue }
      if (k === 'size') { if (!Number.isFinite(font) || font < 1 || font > 1.4) no('needs size from 1 to 1.4'); continue }
      if (font !== 'inter' && !Object.hasOwn(FONTS,font)) fontFile(dir,font)
    }
    return all
  },
  corners:v => Number.isFinite(v) && v >= 0 && v <= 1.2 ? v : no('is a number from 0 (square) to 1.2'),
  motion:v => Number.isFinite(v) && v >= .7 && v <= 1.4 ? v : no('is a number from 0.7 (quick) to 1.4 (slow)'),
  depth:v => DEPTHS.includes(v) ? v : no(`is one of ${DEPTHS.join(', ')}`),
  parts:v => PARTS.includes(v) ? v : no(`is one of ${PARTS.join(', ')}`),
  signs:v => SIGNS.includes(v) ? v : no(`is one of ${SIGNS.join(', ')}`),
  air:v => Number.isFinite(v) && v >= .8 && v <= 1.3 ? v : no('is a number from 0.8 (close) to 1.3 (wide open)'),
  width:v => Number.isFinite(v) && v >= 1.3 && v <= 1.9 ? v : no('is a number from 1.3 to 1.9'),
}
// A drawing of theirs is read by the short list every card's drawing is read by, so it can hold no script and load nothing.
function own(source, room, colours) {
  const tree = readDrawing(source.replace(/\sviewBox\s*=\s*("[^"]*"|'[^']*')/,''))
  // What says no colour is the ground.
  tree.at = {xmlns:'http://www.w3.org/2000/svg',viewBox:`0 0 ${room} ${room}`,...(colours && {fill:colours.ground,color:colours.ground})}
  // A wallpaper lies under words. With every colour on the ground's side of them, so is all that one lets through of another.
  if (room === 1000) for (const c of source.match(/#[\da-f]{3,8}\b|\b(?:white|black)\b/gi) ?? []) {
    const hex = {white:'#FFFFFF',black:'#000000'}[c.toLowerCase()] ?? (c.length < 6 ? '#' + [...c.slice(1,4)].map(x => x + x).join('') : c.slice(0,7))
    for (const words of colours.room ? [colours.room] : [colours.ink,colours.soft]) if (contrast(hex,words) < 4.5 || light(hex) < light(words) !== light(colours.ground) < light(words))
      no(`has ${c}, and words cannot be read on it. Bring it nearer to the ground ${colours.ground}`)
  }
  return writeDrawing(tree)
}
function fontFile(dir, name) {
  if (typeof name !== 'string' || !/^[\w-]{1,60}\.woff2$/.test(name)) no(`is inter, ${Object.keys(FONTS).join(', ')} or a .woff2 file in plugins/look`)
  const file = join(dir,name)
  let data
  try { if (dirname(realpathSync(file)) !== realpathSync(dir) || statSync(file).size > 600_000) throw 0; data = readFileSync(file) } catch { no(`has no font ${name} of at most 600 kB in plugins/look`) }
  if (data.toString('latin1',0,4) !== 'wOF2') no(`names ${name}, which is no woff2 font`)
  return file
}
// {look, wrong}: the whole look, and what in it could not be used, each with its reason.
export function check(given, dir) {
  const look = structuredClone(PLAIN), wrong = []
  if (!given || typeof given !== 'object' || Array.isArray(given)) return {look,wrong:['look.json is not an object']}
  if (given.contract !== CONTRACT) {
    // A name is a name in every contract.
    try { look.name = CHECK.name(given.name) } catch {}
    return {look,wrong:[`it was made for contract ${given.contract}, and this blank has ${CONTRACT}: see plugins/looks/LOOK.md`]}
  }
  const {contract,theme:base,...parts} = given
  if (base !== undefined) {
    if (Object.hasOwn(RETIRED,base)) {
      const of = RETIRED[base]
      Object.assign(look,structuredClone(of))
      look.colours = {...PLAIN.colours,...of.colours}
      look.type = {...PLAIN.type,...of.type}
    } else wrong.push(`unknown theme ${base}`)
  }
  for (const part of Object.keys(parts)) if (!Object.hasOwn(CHECK,part)) wrong.push(`there is no part ${part}`)
  // Colours first: a wallpaper is judged against them.
  for (const part of ['colours',...Object.keys(CHECK).filter(k => k !== 'colours')]) if (Object.hasOwn(parts,part)) {
    const v = parts[part], over = ['colours','type'].includes(part) && v && typeof v === 'object' && !Array.isArray(v) ? {...look[part],...v} : v
    try { look[part] = CHECK[part](over,look,dir) } catch (error) { wrong.push(`${part} ${error.message}`) }
  }
  return {look,wrong}
}
export function readLook(home) {
  const dir = join(home,'plugins/look')
  let text
  try { text = readFileSync(join(dir,'look.json'),'utf8') } catch { return {look:structuredClone(PLAIN),wrong:[],given:null} }
  let given = null
  try { if (text.length > 64_000) no('it is too long'); given = JSON.parse(text) } catch (error) { return {look:structuredClone(PLAIN),wrong:[`look.json cannot be read: ${error.message}`],given:null} }
  try { return {...check(given,dir),given} } catch (error) { return {look:structuredClone(PLAIN),wrong:[error.message],given:null} }
}
export const nameOf = home => readLook(home).look.name

/* Painting it. */
const svg = (room, inside, more = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${room} ${room}"${more}>${inside}</svg>`
// Each is drawn in the look's own colours, never stronger than the soft words can bear, and shown from its foot up.
export function wall({wallpaper,colours}) {
  if (wallpaper === 'plain') return null
  if (!WALLS.includes(wallpaper)) return own(wallpaper,1000,colours)
  const {ground,accent} = colours, ink = colours.room ?? colours.ink, soft = colours.room ?? colours.soft, q = (to, most) => quiet(ground,to,soft,most), sky = `<rect width="1000" height="1000" fill="${ground}"/>`
  // The accent as thin as paint in water: mixed straight into the ground, two far colours only make grey.
  const wash = mix(accent,tones(colours).dark ? '#000000' : '#FFFFFF',.68)
  if (wallpaper === 'hills') return svg(1000,sky + [[q(wash,.75),'M0 700C180 560 330 590 480 690S820 800 1000 610V1000H0Z'],[q(ink,.1),'M0 830C210 730 360 760 520 820S840 850 1000 740V1000H0Z'],[q(ink,.17),'M0 930C160 860 330 900 540 915S850 930 1000 850V1000H0Z']]
    .map(([c,d]) => `<path d="${d}" fill="${c}"/>`).join('') + `<circle cx="850" cy="470" r="46" fill="${q(wash,.85)}"/>`)
  if (wallpaper === 'tide') return svg(1000,sky + Array.from({length:12},(_,i) => { const y = 430 + i * 50 + i * i * .5
    return `<path d="M0 ${y}${Array.from({length:10},(_,k) => `Q${k * 100 + 50} ${y + (k % 2 ? 1 : -1) * (12 + i * 2.4)} ${k * 100 + 100} ${y}`).join('')}" fill="none" stroke="${q(i === 7 ? accent : ink,i === 7 ? .3 : .04 + i * .009)}" stroke-width="${3 + i * .9}"/>` }).join(''))
  if (wallpaper === 'sun') return svg(1000,sky + [620,500,390,290].map((r,i) => `<circle cx="500" cy="1000" r="${r}" fill="${q(wash,.13 + i * .13)}"/>`).join(''))
  if (wallpaper === 'dots') return svg(1000,sky + Array.from({length:24 * 25},(_,i) => { const x = i % 25, y = Math.floor(i / 25), near = y / 23, n = (x * 7919 + y * 104729 + x * y * 31) % 97 / 97
    return n < near * near * .95 ? `<rect x="${x * 40 + 4}" y="${y * 42 + 2}" width="32" height="32" fill="${q(n < .02 && y > 11 ? accent : ink,n < .02 && y > 11 ? .24 : .025 + near * near * .06)}"/>` : '' }).join(''))
  const leaf = 'M0 0C-34 -46 -30 -104 0 -150C30 -104 34 -46 0 0Z'
  const stem = (x, y, high, lean, c) => `<g transform="translate(${x} ${y}) rotate(${lean})"><path d="M0 0V${-high}" stroke="${c}" stroke-width="7" fill="none"/>${Array.from({length:Math.floor(high / 78)},(_,i) => [-52,52].map(a => `<path d="${leaf}" fill="${c}" transform="translate(0 ${-40 - i * 78}) rotate(${a}) scale(${(1 - i * .09).toFixed(2)})"/>`).join('')).join('')}<path d="${leaf}" fill="${c}" transform="translate(0 ${-high + 6}) scale(.72)"/></g>`
  return svg(1000,sky + stem(60,1010,560,5,q(ink,.09)) + stem(940,1010,600,-6,q(ink,.09)) + stem(210,1030,330,-9,q(ink,.14)) + stem(800,1030,350,9,q(ink,.14)) + stem(400,1060,260,6,q(ink,.11)) + stem(610,1050,230,-7,q(wash,.45)))
}
// Square to its edges for a phone, which cuts its own shape, or in the shape macOS gives its icons.
export function icon({name,icon,colours}, mac = false) {
  if (mac && !icon && name === 'blank') return svg(100,'<rect x="9.8" y="9.8" width="80.4" height="80.4" rx="18.2" fill="#FFFFFF"/>',' width="1024" height="1024"')
  let inside
  colours = {...colours,ink:colours.room ?? colours.ink,accent:tones(colours).mic}
  if (icon) inside = own(icon,100).replace('<svg ','<svg width="100" height="100" ')
  else {
    const all = letters(name) , it = name === 'blank' ? all : letters([...name][0]), wide = name === 'blank' ? 73 : 42
    if (it) {
      const k = Math.min(wide / it.w,name === 'blank' ? 1 : 52 / it.h), dot = name === 'blank' ? 0 : 7, x = 50 - (it.w * k + (dot && dot + 4)) / 2, y = 50 - it.h * k / 2
      inside = it.rects.map(([a,b,c,d]) => `<rect x="${(x + (a - it.x) * k).toFixed(2)}" y="${(y + (b - it.y) * k).toFixed(2)}" width="${(c * k + .04).toFixed(2)}" height="${(d * k + .04).toFixed(2)}" fill="${colours.ink}"/>`).join('')
        + (dot && `<rect x="${(x + it.w * k + 4).toFixed(2)}" y="${(y + (525 - it.y) * k - dot).toFixed(2)}" width="${dot}" height="${dot}" fill="${colours.accent}"/>` || '')
    } else inside = `<text x="50" y="52" font-family="system-ui,sans-serif" font-size="54" font-weight="600" text-anchor="middle" dominant-baseline="central" fill="${colours.ink}">${[...name][0].replace(/[<&]/g,'')}</text>`
  }
  const face = `<rect width="100" height="100" fill="${colours.ground}"/>${inside}`
  return mac ? svg(100,`<clipPath id="shape"><rect x="9.8" y="9.8" width="80.4" height="80.4" rx="18.2"/></clipPath><g clip-path="url(#shape)"><g transform="translate(9.8 9.8) scale(.804)">${face}</g></g>`,' width="1024" height="1024"') : svg(100,face,' width="512" height="512"')
}
// The picture of the icon, named for what it shows, so that a new wallpaper draws no new icon.
const iconOf = look => createHash('sha256').update(look.name + icon(look) + (look.name === 'blank' && !look.icon ? icon(look,true) : '')).digest('hex').slice(0,10)
export const picture = (home, look, kind) => join(home,'plugins/look',`${kind}-${iconOf(look)}.png`)
const ON_SHEET = '.tray, .card, .pic, .round, .go, .speak textarea, .keyline input, .asks > button'
// What the look changes on the page, as values of the names style.css gives them. Nothing at all where nothing is changed.
export function css(look, mark = '') {
  const out = [], root = {}, c = look.colours, same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  if (!same(c,PLAIN.colours) || look.depth !== 'soft') {
    const t = tones(c,look.parts), tri = x => rgb(x).join(' ')
    if (!same(c,PLAIN.colours)) {
      root['--ground'] = t.ground; root['--ink'] = t.room; root['--soft'] = t['room-soft']; root['--accent'] = t.accent
      // On cards and on the tray the words have their own colour again.
      if (c.room) {
        out.push(`${ON_SHEET} { --ink: ${t.ink}; --soft: ${t.soft}; color: ${t.ink}; }`)
        root['--look'] = `0 0 0 3px ${t.room}, var(--lift)`
      }
      if (t.mic !== t.accent) root['--c-on-mic'] = t['on-mic']
      for (const k of ['sheet','tray','piece','line','mid','full','word','low','on-accent','on-full']) root['--c-' + k] = t[k]
      Object.assign(root,{'--c-mic':t.mic,'--c-mic-low':mix(t.mic,t['on-accent'] === '#000000' ? '#000000' : t.ground,.08),'--c-glow':tri(t.mic),'--c-under':tri(t.soft),
        '--c-shadow':t.dark ? '0 0 0' : tri(mix(t.ink,'#000000',.2)),'--c-gleam':t.dark ? 'rgb(255 255 255 / .07)' : '#fff','color-scheme':t.dark ? 'dark' : 'light'})
    }
    const edge = t.dark ? 'rgb(255 255 255 / .11)' : t.line
    if (look.depth === 'flat') Object.assign(root,{'--lift':`0 0 0 1px ${mix(t.line,t.ink,.18)}`,'--c-near':`0 0 0 1px ${mix(t.line,t.ink,.1)}`})
    else if (['none','ink'].includes(look.depth)) {
      const none = '0 0 #0000', drawn = `0 0 0 1.5px ${t.ink}`, ink = look.depth === 'ink'
      // What waits under a card is a step from its colour to that of the room.
      const step = part => contrast(t.sheet,t.ground) < 1.15 ? mix(t.ground,t.room,.2 - part * .2) : mix(t.sheet,t.ground,part)
      Object.assign(root,{'--edges':look.depth,'--lift':ink ? drawn : none,'--c-near':ink ? drawn : none,'--c-mic':t.mic,'--c-mic-low':t.mic,'--c-pile':ink ? t.sheet : step(.3),'--c-pile-low':ink ? t.sheet : step(.55)})
      if (ink) root['--c-hair'] = t.ink
    }
    else if (look.depth === 'thick') { const under = mix(t.ground,t.ink,.3); Object.assign(root,{'--lift':`0 0 0 2px ${under}, 0 7px 0 1px ${under}`,'--c-near':`0 0 0 1.5px ${mix(t.line,t.ink,.12)}, 0 3px 0 .5px ${mix(t.line,t.ink,.12)}`}) }
    else if (t.dark) Object.assign(root,{'--lift':`inset 0 1px 0 rgb(255 255 255 / .07), 0 0 0 .5px ${edge}, 0 14px 30px -10px rgb(0 0 0 / .7)`,'--c-near':`inset 0 1px 0 rgb(255 255 255 / .07), 0 0 0 .5px ${edge}, 0 6px 12px -6px rgb(0 0 0 / .6)`})
  }
  if (look.corners !== 1) { root['--round'] = look.corners; if (look.corners < .6) root['--pill'] = Math.round(4 + look.corners * 32) + 'px' }
  if (look.motion !== 1) root['--tempo'] = look.motion
  if (look.parts !== 'lines') root['--parts'] = look.parts
  if (look.signs !== 'drawn') root['--signs'] = look.signs
  if (look.air !== 1) root['--air'] = look.air
  if (look.width !== PLAIN.width) root['--wide'] = look.width
  if (look.type.weight !== 600) root['--f-weight'] = look.type.weight
  // Thin titles are thin in a drawing too. Heavy ones are not: they would be wider than it was laid out for.
  if (look.type.weight < 500) root['--f-thin'] = 'yes'
  if (look.type.size !== 1) { root['--f-size'] = look.type.size; root['--f-close'] = `${(-.012 - (look.type.size - 1) * .06).toFixed(4)}em` }
  const face = (name, part, more) => out.push(`@font-face { font-family: "look ${name}"; src: url("/look/${part}.woff2${mark}") format("woff2"); font-weight: 100 900; font-display: block;${more} }`)
  for (const part of ['titles','words']) if (look.type[part] !== 'inter') {
    face(part,part,SMALL[look.type[part]] ?? '')
    root['--f-' + part] = `"look ${part}"`
  }
  if (DRAWN[look.type.titles]) { face('drawn','titles',` size-adjust: ${DRAWN[look.type.titles]}%;`); root['--f-drawn'] = '"look drawn"' }
  if (Object.keys(root).length) out.push(`:root { ${Object.entries(root).map(([k,v]) => `${k}: ${v};`).join(' ')} }`)
  if (look.wallpaper !== 'plain') out.push(`#page { background: var(--ground) url("/look/wall.svg${mark}") 50% 100% / cover no-repeat; }`)
  return out.join('\n')
}

/* Keeping it, and showing it. */
const drawingWords = 'only g, path, rect, circle, ellipse, line, polyline, polygon and text with plain attributes, no ids, url(), images or styles'
const TOOL = {name:'look',description:'Read or change how this whole place looks and what it is called. All of it is the person’s own: their name for it, the icon, the wallpaper behind the tray, colours, letters, corners, depth and motion. blank ships plain light grey; make any look they ask for from their own words. Use it when they ask, or say what they like. Send only what changes; it shows at once on every screen. Without anything it says how it is now. A wrong part is refused with the reason and nothing is changed. Afterwards say in one line what changed.',
  inputSchema:{type:'object',properties:{
    name:{type:'string',description:'What they call it, 1 to 24 letters.'},
    reset:{type:'boolean',description:'Set true to return colours, wallpaper, type, corners, depth, parts, signs, air, width and motion to plain light grey, keeping name and icon.'},
    wallpaper:{type:'string',description:`${WALLS.join(', ')}, drawn in the look’s colours. Or inline SVG of your own for viewBox 0 0 1000 1000, ${drawingWords}. A phone shows its middle and a laptop its lower part, the tray covers the centre, and words lie on it: use colours close to the ground.`},
    icon:{type:'string',description:`Inline SVG for viewBox 0 0 100 100, filled to its edges, ${drawingWords}. An empty string: the first letter of the name.`},
    colours:{type:'object',description:'Any of ground (the room), sheet (cards), ink (words), soft (quieter words), accent, and if wanted tray (Home’s sheet) and room (words that stand on the ground, where ink cannot be read), each #RRGGBB, tray and room also null. Dark looks have a dark ground and sheet and a light ink. Words need 4.5 to 1 and the accent 3 to 1.',properties:Object.fromEntries([...Object.keys(PLAIN.colours).map(k => [k,{type:'string'}]),...MORE.map(k => [k,{type:['string','null']}])]),additionalProperties:false},
    type:{type:'object',description:`titles and words, each inter, ${Object.keys(FONTS).join(', ')}, or the name of a .woff2 file already put in plugins/look. weight of the titles, 300 to 800, and their size, 1 to 1.4.`,properties:{titles:{type:'string'},words:{type:'string'},weight:{type:'integer'},size:{type:'number'}},additionalProperties:false},
    corners:{type:'number',description:'0 square, 1 as it came, 1.2 roundest.'},depth:{type:'string',enum:DEPTHS,description:'soft shadows, flat thin lines, thick edges like toys, none at all, or lines of ink.'},
    parts:{type:'string',enum:PARTS,description:'How the pieces of Home stand apart: hair lines on one tray, tiles with room between, or open on the ground.'},
    signs:{type:'string',enum:SIGNS,description:'drawn as it came, plain with the makers’ marks in one colour, or words only.'},
    air:{type:'number',description:'Room round the words on cards: 0.8 close, 1 as it came, 1.3 wide open.'},width:{type:'number',description:'How wide the tray and cards are for their height on a computer: 1.3 to 1.9, 1.55 as it came.'},motion:{type:'number',description:'0.7 quick, 1 as it came, 1.4 slow.'},
  },additionalProperties:false}}

export function looks(home, changed = () => {}) {
  const dir = join(home,'plugins/look'), file = join(dir,'look.json')
  let was = '', now
  const stamp = () => { const s = statSync(file,{throwIfNoEntry:false}); return s ? `${s.ino}-${s.mtimeMs}-${s.size}` : '-' }
  function read() {
    const at = stamp()
    if (at !== was) {
      was = at
      now = readLook(home)
      now.v = at === '-' ? '' : createHash('sha256').update(at).digest('hex').slice(0,10)
      if (now.wrong.length) console.error('The look: ' + now.wrong.join('. '))
    }
    return now
  }
  read()
  // It may also be changed by hand, or put back by an update. Seen within two seconds, without a restart.
  const timer = setInterval(() => { try { const old = now; if (read() !== old) changed() } catch {} },2000)
  timer.unref()
  const drawn = kind => existsSync(picture(home,read().look,kind))
  const applyAppLook = () => {
    if (process.env.BLANK_APP) execFile(join(process.env.BLANK_APP,'blank'),['look'],{timeout:30000},error => error && console.error('The app keeps its old look: ' + error.message))
  }
  function save(given) {
    const {wrong} = check(given,dir)
    if (wrong.length) throw Error(wrong.join('. ') + '. Nothing was changed.')
    const prevName = now?.look?.name
    mkdirSync(dir,{recursive:true,mode:0o700})
    writeFileSync(file + '.new',JSON.stringify(given,null,2) + '\n',{mode:0o600,flush:true})
    renameSync(file + '.new',file)
    read()
    changed()
    if (now.look.name !== prevName) applyAppLook()
  }
  function change({reset,...parts}) {
    const {given,wrong} = read(), old = given ?? {}
    if (!given && wrong.length) throw Error(`${wrong[0]}. Mend or remove plugins/look/look.json first.`)
    let next = {...old,contract:CONTRACT}
    if (reset) { next = {contract:CONTRACT,...(old.name && {name:old.name}),...(old.icon && {icon:old.icon})} }
    else if (old.theme && Object.hasOwn(RETIRED,old.theme) && Object.keys(parts).some(k => k !== 'name' && k !== 'icon' && parts[k] !== undefined)) {
      const base = structuredClone(RETIRED[old.theme])
      delete next.theme
      next = {...base,...next,colours:{...base.colours,...(next.colours ?? {})},...(base.type || next.type ? {type:{...(base.type ?? {}),...(next.type ?? {})}} : {})}
    }
    for (const [k,v] of Object.entries(parts)) {
      if (v === undefined) continue
      if (k === 'icon' && !v) delete next.icon
      else next[k] = ['colours','type'].includes(k) && v && typeof v === 'object' && next[k] ? {...next[k],...v} : v
    }
    save(next)
  }
  const says = () => { const {look,wrong} = read(); return {...look,...(wrong.length && {wrong})} }
  const tool = {...TOOL,async call(given = {}) {
    if (!Object.keys(given).length) return says()
    const before = read().given
    change(given)
    return {changed:Object.keys(given),now:says(),before}
  }}
  async function handle(req, res, route, {body,json,serve}, paired) {
    if (route !== '/manifest.webmanifest' && route !== '/look' && !route.startsWith('/look/')) return false
    const {look,v} = read(), send = (type, text) => { res.writeHead(200,{'Content-Type':type}).end(req.method === 'HEAD' ? undefined : text); return true }
    if (['GET','HEAD'].includes(req.method)) {
      if (v && req.url.endsWith('?' + v)) res.setHeader('Cache-Control','private, max-age=31536000, immutable')
      // The icon and name of a page are fetched by the phone itself, which brings no cookie. They say nothing of the conversation.
      if (route === '/manifest.webmanifest') return send('application/manifest+json',JSON.stringify({name:look.name,short_name:look.name,start_url:'/',scope:'/',display:'browser',
        background_color:look.colours.ground,theme_color:look.colours.ground,icons:[{src:'/look/icon.png',sizes:'512x512',type:'image/png'},{src:'/look/icon.svg',sizes:'any',type:'image/svg+xml'}]}))
      if (route === '/look/look.css') return send('text/css',css(look,'?' + now.v))
      if (route === '/look/icon.svg') return send('image/svg+xml',icon(look))
      if (route === '/look/icon-mac.svg') return send('image/svg+xml',icon(look,true))
      const paper = /^\/look\/wall(?:-([a-z]+))?\.svg$/.exec(route), it = paper && (!paper[1] || WALLS.includes(paper[1])) && wall({...look,...(paper[1] && {wallpaper:paper[1]})})
      if (it) return send('image/svg+xml',it)
      if (route === '/look/icon.png') { serve(req,res,drawn('phone') ? picture(home,look,'phone') : join(LOOKS,'blank.png')); return true }
      const font = /^\/look\/(titles|words)\.woff2$/.exec(route)?.[1], of = font && look.type[font]
      if (of && of !== 'inter') { serve(req,res,FONTS[of] ? join(LOOKS,'fonts',FONTS[of]) : fontFile(dir,of)); return true }
      json(res,{error:'not here'},404)
      return true
    }
    if (!paired(req)) { json(res,{error:'pair first'},401); return true }
    if (req.method !== 'POST') { json(res,{error:'unsupported method'},405); return true }
    // The page may name it and change its wallpaper, as the way in does. All else is asked for.
    if (route === '/look') {
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') { json(res,{error:'json only'},415); return true }
      const {name,wallpaper} = JSON.parse(await body(req))
      try { change({name,wallpaper:wallpaper === undefined || WALLS.includes(wallpaper) ? wallpaper : no('no such wallpaper')}) } catch (error) { json(res,{error:error.message},422); return true }
      json(res,{v:now.v,name:now.look.name,wallpaper:now.look.wallpaper})
      return true
    }
    // The page draws the icon as a picture, because no computer blank runs on is sure to be able to.
    const kind = /^\/look\/icon\/(phone|mac)$/.exec(route)?.[1], drawnFor = new URL(req.url,'http://x').searchParams.get('v')
    if (!kind) { json(res,{error:'not here'},404); return true }
    if (drawnFor !== iconOf(now.look) || !existsSync(file)) { json(res,{error:'the look has changed'},409); return true }
    if (drawn(kind)) { json(res,{ok:true}); return true }
    const png = await body(req,2_000_000)
    if (png.toString('latin1',1,4) !== 'PNG' || png.length < 100) { json(res,{error:'no png'},400); return true }
    const to = picture(home,now.look,kind)
    for (const f of readdirSync(dir)) if (f.startsWith(kind + '-') && f.endsWith('.png')) rmSync(join(dir,f),{force:true})
    writeFileSync(to + '.new',png,{mode:0o600}); renameSync(to + '.new',to)
    if (kind === 'mac') applyAppLook()
    json(res,{ok:true})
    return true
  }
  // A page of blank's as it is sent: with the person's name for it, and what shows their look.
  function dress(text) {
    const {look,v} = read(), safe = look.name.replaceAll('&','&amp;').replaceAll("'",'&#39;'), all = letters(look.name)
    if (look.name !== 'blank') text = text.replaceAll('{name}',safe).replace(/(<title>[^<]*)\bblank\b/,(_,a) => a + safe)
      .replace(/<svg id="mark"[^]*?<\/svg>/,`<svg id="mark" role="img" aria-label="${safe}" viewBox="${all ? `${all.x} ${all.y} ${all.w} ${all.h}` : '0 0 300 60'}" shape-rendering="crispEdges">${all ? all.rects.map(([x,y,w,h]) => `<path d="M${x} ${y}h${w}v${h}h${-w}z"/>`).join('') : `<text x="0" y="44" font-size="40" font-weight="600">${safe}</text>`}</svg>`)
    return text.replaceAll('{name}','blank').replace('content="#F5F4F4"',`content="${look.colours.ground}"`)
      .replace('<link rel="icon" href="data:,">',`<link rel="icon" href="/look/icon.svg?${v}"><link rel="apple-touch-icon" href="/look/icon.png?${v}"><meta name="apple-mobile-web-app-title" content="${safe}"><link rel="manifest" href="/manifest.webmanifest">`)
      .replace(/(?=<\/head>)|(?<=<\/style>)(?=\n<svg id="mark")/,`<link rel="stylesheet" id="look" href="/look/look.css?${v}">\n`)
  }
  return {tool,handle,change,read,dress,name:() => read().look.name,close:() => clearInterval(timer),
    // What every window is told: enough to know that it changed, and what it is called.
    now:() => { const {look,v} = read(); return {v,name:look.name,...(v && !(drawn('phone') && drawn('mac')) && {draw:iconOf(look)})} }}
}
