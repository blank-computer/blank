// Mind's wall. Three supplies the pinhole camera and ray/plane math. The browser
// composites the glass itself so text, hairlines and hit targets share one projection.
import { PerspectiveCamera, Vector3, Ray, Plane } from '/three.module.js'

const clamp = (n, a, b) => Math.max(a, Math.min(n, b))
const day = 86400000
const css = `
.m3 { position:absolute; inset:0; overflow:hidden; isolation:isolate; touch-action:none; user-select:none;
  font:500 13px/1.3 var(--ui); color:var(--ink); cursor:grab; background:linear-gradient(color-mix(in srgb,var(--ground) 52%, transparent) 0 100%),var(--grain,none),
  radial-gradient(ellipse at 38% 7%, #fff6, transparent 72%),var(--ground); }
.m3 * { box-sizing:border-box }
.m3>div,.m3>svg { position:absolute; top:0; left:0; transform-origin:0 0 }
.m3>svg { width:100%; height:100%; pointer-events:none; overflow:visible }
.m3 line { stroke:var(--sep-strong); stroke-width:1; stroke-linecap:round }
.m3 .pane { pointer-events:none; border-radius:21px; border:1px solid #fffd;
  background:linear-gradient(136deg,#fff4,transparent 46%,#fff2),color-mix(in srgb,var(--frost) 17%,transparent);
  box-shadow:inset 0 -2px 1px #fffa,0 0 0 1px color-mix(in srgb,var(--ink) 7%,transparent),
  1px 3px 0 -1px #fff7, 1px 4px 1px -1px color-mix(in srgb,var(--ink) 13%,transparent),
  6px 23px 36px -10px color-mix(in srgb,var(--ink) 13%,transparent) }
.m3 [data-key] { cursor:pointer; white-space:nowrap; text-align:center; transition:opacity .28s }
.m3 .project,.m3 .principles { display:flex; flex-direction:column; justify-content:center; gap:.3em;
  background-color:var(--ground); background-image:linear-gradient(154deg,#fff5,transparent),linear-gradient(var(--frost),var(--frost));
  border:var(--hair) solid color-mix(in srgb,var(--ink) 40%,transparent);
  box-shadow:inset 0 .08em 0 #fffd,0 .16em 0 -.08em var(--ground),0 .24em .08em -.08em var(--sep-strong),
    0 .7em 1em -.4em color-mix(in srgb,var(--ink) 19%,transparent);
  border-radius:.9em; padding:0 13px; text-align:left }
.m3 .principles { border-radius:99px; text-align:center; color:var(--muted); background:var(--frost); border-color:var(--sep-strong) }
.m3 .project.selected,.m3 .project:hover { border-color:var(--ink) }
.m3 .title { display:flex; gap:.4em; justify-content:space-between; align-items:baseline }
.m3 .clip { text-overflow:ellipsis; overflow:hidden }
.m3 .note,.m3 .past { color:var(--muted); font-weight:400; font-size:.885em }
.m3 .past { opacity:.75; font-size:.8em }
.m3 .person,.m3 .thread { display:grid; place-items:center; border-radius:50% }
.m3 .person::before { content:''; width:17px; height:17px; border:1.65px solid var(--ink); border-radius:50%;
  box-shadow:inset 0 2px 3px var(--sep-strong),0 1px 1px white }
.m3 .person span,.m3 .thread span { position:absolute; top:78%; max-width:136px; font-size:12px;
  text-shadow:0 0 4px var(--ground),0 0 4px var(--ground) }
.m3 .thread span { top:auto; bottom:80%; font-size:11px; font-weight:400 }
.m3 .thread::before { content:''; width:6px; height:6px; border-radius:50%; background:var(--ink) }
.m3 .waiting::before { background:var(--ground); border:2px solid var(--accent) }
.m3 .working::before { background:var(--accent); box-shadow:0 0 0 4px color-mix(in srgb,var(--accent) 14%,transparent);
  animation:m3-breathe 3s ease-in-out infinite }
.m3 .thread b { position:absolute; left:calc(50% + 6px); top:calc(50% - 9px); font:500 10px/14px var(--ui);
  color:var(--accent-mark); padding:0 4px; border-radius:12px; background:color-mix(in srgb,var(--accent) 15%,var(--ground)) }
.m3 .thread.idle b { color:var(--muted); background:var(--ground) }
.m3 .selected::before,.m3 .thread:hover::before { outline:1px solid var(--sep-strong); outline-offset:5px }
.m3 .loose { color:var(--muted); text-align:center; font-size:12px; line-height:24px; border:1px dashed var(--sep-strong); border-radius:16px }
.m3 line.pulse { stroke:var(--accent); stroke-width:2; stroke-dasharray:.13 1; animation:m3-flow 2.7s linear infinite;
  filter:drop-shadow(0 0 3px var(--accent)) }
@keyframes m3-flow { from { stroke-dashoffset:.13 } to { stroke-dashoffset:-1 } }
@keyframes m3-breathe { 50% { transform:scale(1.35); opacity:.78 } }
@media (prefers-reduced-motion:reduce) {
  .m3 [data-key] { transition:none }
  .m3 .working::before { animation:none }
  .m3 line.pulse { display:none }
}`

export function mount(host, { graph, focusedId = null, onFocus, onMove }) {
  function el(parent, tag, cls, text) {
    const e = document.createElement(tag)
    e.className = cls
    if (text != null) e.textContent = text
    parent.append(e)
    return e
  }
  const root = el(host, 'div', 'm3')
  el(root, 'style', '', css)
  // All materials use live CSS variables, including theme changes after mount.
  const theme = getComputedStyle(document.documentElement)
  const hitSize = parseFloat(theme.getPropertyValue('--control')) || 44
  const density = devicePixelRatio < 1.5 ? 2 : 1
  root.style.setProperty('--hair',density+'px')
  const panes = [-1,0,1].map(() => el(root, 'div', 'pane'))
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg')
  root.append(svg)
  svg.style.zIndex = 1
  const camera = new PerspectiveCamera()
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const items = new Map(), links = []
  let W = root.clientWidth || innerWidth, H = root.clientHeight || innerHeight, bounds, view, flight, raf, gesture
  let angle = { yaw:.39, pitch:.19 }
  const phone = () => W <= 719
  const active = n => n.working || n.waiting || n.state === 'working' || n.state === 'waiting'

  function add(n, z) {
    const dom = el(root, 'div', n.kind + (n.state ? ' '+n.state : ''))
    dom.dataset.key = n.id
    if (n.kind === 'project') {
      const title = el(dom,'div','title')
      el(title,'span','clip',n.title)
      if (n.past) el(title,'span','past',n.past+' past')
      if (n.note) el(dom,'div','clip note',n.note)
    } else if (n.kind === 'person' || n.kind === 'thread') {
      el(dom,'span','clip',n.title)
      if (n.workers || n.state === 'waiting') el(dom,'b','', n.workers || '!')
    } else dom.textContent = n.title
    const item = { ...n, pos:n.pos?.slice(), z, dom, threads:[] }
    items.set(n.id,item)
    return item
  }
  function connect(a,b) {
    function line(pulse) {
      const l = document.createElementNS(svg.namespaceURI,'line')
      if (pulse) {
        l.setAttribute('class','pulse')
        l.setAttribute('pathLength','1')
      }
      svg.append(l)
      links.push({a,b,l})
    }
    line(false)
    if (a.state === 'working') line(true)
  }
  function update(next) {
    if (gesture?.moving) { gesture.pending = next; return }
    for (const n of items.values()) n.dom.remove()
    items.clear()
    links.length = 0
    svg.replaceChildren()
    const now = Date.now(), today = new Date(now).setHours(0,0,0,0)
    const shelf = n => active(n) || n.at >= today ? 1 : n.at >= now - 7*day ? 0 : -1
    const threads = next.nodes.filter(n => n.kind === 'thread' && !n.parent &&
      (active(n) || n.at >= now - 7*day))
    for (const n of next.nodes) {
      if (n.pos && n.status !== 'done') add(n,n.kind === 'principles' ? -1 : shelf(n))
    }
    threads.sort((a,b) => (a.created ?? 0)-(b.created ?? 0) || (a.id<b.id ? -1 : 1))
    for (const t of threads) {
      const base = items.get(t.of) || items.get('loose') ||
        add({kind:'loose',id:'loose',title:'Loose',pos:[-3,-2.2]},-1)
      base.z = Math.max(base.z,shelf(t))
      base.threads.push(t)
    }
    for (const [a,b] of next.edges) {
      const x = items.get(a), y = items.get(b)
      if (!x || !y) continue
      connect(x,y)
      const person = x.kind === 'person' ? x : y, project = person === x ? y : x
      if (person.kind === 'person' && project.kind === 'project')
        person.z = person.linked = Math.max(person.linked ?? -1,project.z)
    }
    const board = [...items.values()]
    for (const base of board) {
      for (const t of base.threads) connect(add(t,base.z),base)
    }
    const xs = board.map(n => n.pos[0]), ys = board.map(n => n.pos[1])
    const left = Math.min(0,...xs)-.87, right = Math.max(0,...xs)+.87
    const top = Math.max(0,...ys)+.78, bottom = Math.min(0,...ys)-.61
    bounds = { left,top,w:right-left,h:top-bottom }
    highlight()
    if (!view) view = frame()
    draw()
  }

  function highlight() {
    const near = new Set([focusedId])
    for (const {a,b} of links) {
      if (a.id === focusedId) near.add(b.id)
      if (b.id === focusedId) near.add(a.id)
    }
    for (const n of items.values()) {
      n.selected = n.id === focusedId
      n.lit = !items.has(focusedId) || near.has(n.id)
      n.dom.classList.toggle('selected', n.selected)
      n.dom.style.opacity = n.lit ? 1 : .25
      if (n.kind === 'thread') n.dom.firstChild.hidden = !n.selected && n.state !== 'working'
    }
    for (const {a,b,l} of links) l.style.opacity = a.lit && b.lit ? 1 : .25
  }

  // The optical centre can slide away from the middle to leave the sheet clear.
  function aim(v) {
    camera.rotation.set(-v.pitch,v.yaw,0,'YXZ')
    camera.position.set(0,0,v.distance).applyQuaternion(camera.quaternion)
      .add(new Vector3(v.x,v.y,0))
    camera.aspect = W/H
    camera.fov = 360/Math.PI * Math.atan(H/(2*v.focal))
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
  }
  function point(v,x,y,z) {
    const p = new Vector3(x,y,z*v.depth).applyMatrix4(camera.matrixWorldInverse)
    const k = v.focal/-p.z
    return { x:v.cx+p.x*k, y:v.cy-p.y*k, k }
  }
  // At the instant of a toggle sample the live 2D camera, including manual
  // pan/zoom, and its unsaved thread offsets. Never write to the 2D layer.
  function flatView() {
    const v = frame(true)
    const world = document.querySelector('#board .m2 .world')
    if (world) {
      const m = new DOMMatrix(getComputedStyle(world).transform)
      const scale = 180*m.a
      v.focal = v.distance*scale
      v.cx = m.e+v.x*scale
      v.cy = m.f-v.y*scale
      for (const e of world.children) {
        const n = items.get(e.dataset.id)
        if (n?.kind === 'thread') n.flat = [parseFloat(e.style.left)/180,-parseFloat(e.style.top)/180]
      }
    }
    return v
  }
  function frame(flat = false) {
    const focus = items.has(focusedId)
    const board = [...items.values()].filter(n => n.pos)
    let nodes = board.filter(n => focus ? n.lit : n.z >= 0)
    if (!nodes.length) nodes = board
    // Keep nearby back-wall items in the overview without letting an old
    // project far away shrink the active workspace.
    else if (!focus) nodes = board.filter(n => n.z >= 0 || nodes.some(a =>
      Math.hypot(a.pos[0]-n.pos[0],a.pos[1]-n.pos[1]) < 2.5))
    const xs = nodes.map(n=>n.pos[0]), ys = nodes.map(n=>n.pos[1])
    if (!nodes.length) { xs.push(0); ys.push(0) }
    const sheet = (parseFloat(theme.getPropertyValue('--pane')) || 380) + 18
    const width = Math.max(1,W-(focus && !phone() ? sheet : 0))
    const height = Math.max(1,H*(focus && phone() ? .5 : 1))
    const distance = Math.max(5,Math.hypot(bounds.w,bounds.h)*1.55)
    const v = { x:(Math.min(...xs)+Math.max(...xs))/2, y:(Math.min(...ys)+Math.max(...ys))/2,
      distance, focal:distance, cx:0, cy:0, yaw:flat?0:angle.yaw, pitch:flat?0:angle.pitch, depth:flat?0:.84 }
    aim(v)
    const points = nodes.length ? nodes.map(n => point(v,...n.pos,n.z)) : [{x:0,y:0}]
    const l = Math.min(...points.map(p=>p.x)), r = Math.max(...points.map(p=>p.x))
    const t = Math.min(...points.map(p=>p.y)), b = Math.max(...points.map(p=>p.y))
    const scale = Math.max(1, Math.min(focus?280:211, (width-32)/(r-l+1.72),
      (height-55)/(b-t+1.35), (height-175)/Math.max(.01,b-t), (width-(phone()?108:246))/Math.max(.01,r-l)))
    v.focal *= scale
    v.cx = width/2-(r+l)*scale/2
    v.cy = height/2+17-(t+b)*scale/2
    return v
  }

  // Map a local rectangle to its actual plane. The last row performs the
  // perspective divide, including the shift away from the optical centre.
  function face(dom,p,w,h,center=true) {
    const m = camera.matrixWorldInverse.elements, f = view.focal
    const u = -m[2]/f, v = m[6]/f
    const matrix = [m[0]+view.cx*u,-m[1]+view.cy*u,0,u,
      -m[4]+view.cx*v,m[5]+view.cy*v,0,v, 0,0,1,0, p.x,p.y,0,1]
    // Give angled text enough pixels on a standard-density screen.
    const d = center ? density : 1
    dom.style.width = w*d+'px'
    dom.style.height = h*d+'px'
    dom.style.transform = 'matrix3d('+matrix+')'+(center?' scale('+(1/d)+') translate(-50%,-50%)':'')
  }
  function label(n,x,y,w,h) {
    n.x=x; n.y=y
    n.dom.style.width = w+'px'
    n.dom.style.height = h+'px'
    n.dom.style.transform = 'translate('+(x-w/2)+'px,'+(y-h/2)+'px)'
  }
  function draw() {
    aim(view)
    const {left,top,w,h} = bounds
    const depth = view.depth/.84
    const mix = (a,b) => a+(b-a)*depth
    panes.forEach((pane,i) => {
      const p = point(view,left,top,i-1)
      face(pane,p,w*p.k,h*p.k,false)
      pane.style.opacity = .76*depth
      pane.style.zIndex = i*3
    })
    for (const n of items.values()) {
      if (!n.pos) continue
      const p = point(view,...n.pos,n.z)
      n.x=p.x; n.y=p.y
      n.dom.style.zIndex = (n.selected?10:0)+4+n.z*3
      const small = p.k < 100
      if (n.kind === 'project' || n.kind === 'principles') {
        const pill = n.kind === 'principles'
        const k = p.k/180
        const width = mix((pill?88:168)*k,pill ? 109 : clamp(p.k*1.22,phone()?94:143,256))
        const height = mix((pill?26:54)*k,pill ? 33 : small ? 42 : 62)
        n.dom.style.fontSize = mix(13*k,small?11:13)*density+'px'
        n.dom.style.paddingInline = mix(12*k,small?7:13)*density+'px'
        const past = n.dom.querySelector('.past')
        if (past) past.hidden = width<127
        face(n.dom,p,width,height)
        n.rx = width*Math.cos(view.yaw)/2
        n.ry = height/2
      } else {
        const loose = n.kind === 'loose'
        label(n,p.x,p.y,loose?66:hitSize,loose?24:hitSize)
        n.rx=loose?25:10; n.ry=10
      }
      const count = n.threads.length
      if (!count) continue
      const named = n.threads.filter(t => t.state==='working' || t.id===focusedId).length
      const spread = n.kind === 'loose' ? Math.min(W*.35,184) : Math.max(32,n.rx*(small ? .72 : .83))
      const cols = Math.min(count, 1+Math.floor(spread/16))
      n.threads.forEach((t,i) => {
        const child = items.get(t.id)
        const row = Math.floor(i/cols), len = Math.min(cols,count-row*cols)
        const a = (i%cols-(len-1)/2)/Math.max(1,(len-1)/2)
        const span = Math.min(spread,(len-1)*38)
        const dx = a*span
        const dy = n.ry+(small?29:46)+row*34-11*a*a
        const flat = depth < 1 && child.flat && point(view,...child.flat,n.z)
        if (flat) label(child,mix(flat.x,p.x+dx),mix(flat.y,p.y-dy),30,30)
        else label(child,p.x+dx,p.y-dy,30,30)
        const title = child.dom.firstChild
        const badge = title.nextElementSibling
        if (badge) badge.style.left = small && a>0 ? '0px' : ''
        // Let titles grow away from the other dots in their arc.
        if (!title.hidden) {
          const limit = child.selected || named===1 ? 132 : Math.max(32,Math.min(94,2*spread/(len-1)))
          title.style.maxWidth = limit+'px'
          title.style.transform = 'translateX('+(a*(small ? 20 : 26))+'%)'
        }
        child.dom.style.zIndex = child.selected ? 14 : 5+n.z*3
        child.rx=child.ry=5
      })
    }
    for (const n of items.values()) if (n.kind === 'person') {
      const above = [...items.values()].some(b=>b.kind==='project' &&
        Math.abs(b.x-n.x)<b.rx+7 && Math.abs(b.y-n.y-23)<b.ry+6)
      n.dom.firstChild.style.top = above ? '-18%' : ''
    }
    for (const {a,b,l} of links) {
      const dx=b.x-a.x, dy=b.y-a.y
      const edge = n => n.kind==='project' ? 0 : Math.min(.5,n.rx/Math.hypot(dx,dy))
      const start=edge(a), end=edge(b)
      l.setAttribute('x1',a.x+start*dx); l.setAttribute('y1',a.y+start*dy)
      l.setAttribute('x2',b.x-end*dx); l.setAttribute('y2',b.y-end*dy)
    }
  }

  function stop() {
    cancelAnimationFrame(raf)
    flight?.()
    flight = null
  }
  function fly(target,duration=460) {
    stop()
    const from = view, start = performance.now()
    return new Promise(resolve => {
      flight = resolve
      function tick(now) {
        const t = reduced.matches ? 1 : clamp((now-start)/duration,0,1)
        const s = t*t*(3-2*t)
        view = {}
        for (const k in target) view[k] = from[k]+(target[k]-from[k])*s
        draw()
        if (t < 1) raf = requestAnimationFrame(tick)
        else { flight=null; resolve() }
      }
      tick(start)
    })
  }
  function focus(id) {
    focusedId=id
    highlight()
    fly(frame())
  }
  function fit() {
    angle = {yaw:.39,pitch:.19}
    if (focusedId) onFocus(null)
    focus(null)
  }
  function takeControl() {
    if (!flight) return
    stop()
    // A gesture can interrupt the entry animation, but must not leave
    // the shelves collapsed, or tilt using the previous camera angles.
    view.depth = .84
    draw()
  }
  function zoom(ratio,p) {
    const scale = clamp(view.focal*ratio/view.distance,12,900)*view.distance/view.focal
    view.focal *= scale
    view.cx = p.x+(view.cx-p.x)*scale
    view.cy = p.y+(view.cy-p.y)*scale
  }
  function tilt(dx,dy) {
    angle.yaw = view.yaw = clamp(view.yaw-dx*.005,-.61,.61)
    angle.pitch = view.pitch = clamp(view.pitch+dy*.005,-.35,.35)
  }
  function hit(p,z) {
    const dir = new Vector3(2*(p.x-view.cx)/W,-2*(p.y-view.cy)/H,.5)
      .unproject(camera).sub(camera.position).normalize()
    return new Ray(camera.position,dir).intersectPlane(
      new Plane(new Vector3(0,0,1),-z*view.depth), new Vector3())
  }
  const events = new AbortController(), pointers = new Map()
  const listen = (type,fn) => root.addEventListener(type,fn,{ signal:events.signal, passive:false })
  function local(e) {
    const r = root.getBoundingClientRect()
    return {x:e.clientX-r.left,y:e.clientY-r.top}
  }
  function pair() {
    const [a,b] = pointers.values()
    return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,Math.hypot(a.x-b.x,a.y-b.y))}
  }
  listen('contextmenu',e=>e.preventDefault())
  listen('wheel',e=>{
    e.preventDefault()
    takeControl()
    zoom(Math.exp(-e.deltaY*(e.deltaMode ? .04 : .0015)),local(e))
    draw()
  })
  let lastTap, hold
  listen('pointerdown',e=>{
    if (pointers.size >= 2 || e.button === 1) return
    takeControl()
    const p = local(e)
    root.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId,p)
    if (pointers.size === 2) {
      clearTimeout(hold)
      if (gesture.moving) {
        items.get(gesture.id).pos=gesture.origin
        gesture.moving=false
        if (gesture.pending) update(gesture.pending)
        else draw()
      }
      gesture = {pair:pair(),skip:true}
      return
    }
    const id = e.target.closest('[data-key]')?.dataset.key
    const n = items.get(id)
    const touch = e.pointerType === 'touch'
    gesture = {p,start:p,id,tilting:e.button === 2 || e.altKey}
    if (n?.pos && n.kind!=='loose' && !gesture.tilting) {
      gesture.origin = n.pos.slice()
      gesture.anchor = hit(p,n.z)
      if (touch) hold=setTimeout(()=>{gesture.ready=true},380)
      else gesture.ready=true
    }
  })
  listen('pointermove',e=>{
    if (!pointers.has(e.pointerId)) return
    const g = gesture, p = local(e)
    pointers.set(e.pointerId,p)
    if (pointers.size === 2) {
      const q = pair(), a = g.pair
      tilt(q.x-a.x,q.y-a.y)
      zoom(q.d/a.d,q)
      g.pair=q
    } else {
      if (g.skip || (!g.drag && Math.hypot(p.x-g.start.x,p.y-g.start.y)<5)) return
      clearTimeout(hold)
      g.drag=true
      const dx=p.x-g.p.x, dy=p.y-g.p.y
      const n = items.get(g.id)
      if (g.tilting) tilt(dx,dy)
      else if (g.ready && n && g.anchor) {
        const q = hit(p,n.z)
        if (!q) return
        g.moving=true
        n.pos=[g.origin[0]+q.x-g.anchor.x,g.origin[1]+q.y-g.anchor.y]
      } else { view.cx+=dx; view.cy+=dy }
      g.p=p
    }
    draw()
  })
  function release(e) {
    if (!pointers.delete(e.pointerId) || pointers.size) return
    clearTimeout(hold)
    const g = gesture
    gesture=null
    if (g.moving) {
      const pos = items.get(g.id).pos
      if (g.pending) update(g.pending)
      const n = items.get(g.id)
      if (!n) return
      n.pos=e.type==='pointerup'?pos:g.origin
      draw()
      if (e.type==='pointerup') onMove(n.id,pos.slice())
    } else if (!g.skip && !g.drag && !g.tilting && e.type==='pointerup') {
      const time=performance.now()
      if (!g.id && lastTap && time-lastTap.time<360 && Math.hypot(g.p.x-lastTap.x,g.p.y-lastTap.y)<30) {
        lastTap=null
        fit()
      } else {
        lastTap = g.id ? null : {...g.p,time}
        const id = g.id || null
        if (id !== focusedId) focus(id)
        onFocus(id)
      }
    }
  }
  listen('pointerup',release)
  listen('pointercancel',release)
  listen('lostpointercapture',release)
  update(graph)
  const resize = new ResizeObserver(()=>{
    if (!root.clientWidth || !root.clientHeight || (root.clientWidth===W && root.clientHeight===H)) return
    W=root.clientWidth; H=root.clientHeight
    stop()
    view=frame()
    draw()
  })
  resize.observe(root)
  return {
    update,focus,fit,
    transitionIn() { view=flatView(); return fly(frame(),600) },
    transitionOut() { return fly(flatView(),600) },
    dispose() {
      stop()
      clearTimeout(hold)
      events.abort()
      resize.disconnect()
      root.remove()
      items.clear()
      links.length=0
    }
  }
}
