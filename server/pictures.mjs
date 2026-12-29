// One light copy of every picture, so a tile, a card and what opens all start
// from the same few kilobytes. A film lends its clearest early frame. The name
// of the copy carries the colour of its lower part, for the page to show first.
// ffmpeg makes them. On a Mac without it, sips and Quick Look do, which come with macOS; those names carry the size too.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { closeSync, copyFileSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

const PIECE = /^(\d+)\.([a-f0-9]{6})\.(?:webp|(\d+)x(\d+)\.(?:jpg|png))$/

const run = promisify(execFile)
// [the copy, its tone, its size and kind], in a folder of its own that the caller removes.
async function byMac(file, film, aside) {
  const sips = (...args) => run('/usr/bin/sips',args,{timeout:30000}).then(r => r.stdout), get = (out, name) => new RegExp(name + ': (\\S+)').exec(out)?.[1]
  if (film) {
    await run('/usr/bin/qlmanage',['-t','-s','1280','-o',aside,file],{timeout:30000})
    file = join(aside,basename(file) + '.png')
  }
  const was = await sips('-g','pixelWidth','-g','pixelHeight','-g','hasAlpha',file), scale = Math.min(1,1280 / get(was,'pixelWidth'),1600 / get(was,'pixelHeight'))
  const w = Math.max(1,Math.round(get(was,'pixelWidth') * scale)), h = Math.max(1,Math.round(get(was,'pixelHeight') * scale)), clear = get(was,'hasAlpha') === 'yes'
  const copy = join(aside,'copy'), rows = join(aside,'rows')
  await sips('-z',h,w,'-s','format',clear ? 'png' : 'jpeg',...(clear ? [] : ['-s','formatOptions','82']),file,'--out',copy)
  // Squeezed to three dots, one above the other: the lowest is wanted. A height below zero says the highest comes first.
  await sips('-z',3,1,'-s','format','bmp',copy,'--out',rows)
  const bmp = readFileSync(rows), at = bmp.readUInt32LE(10) + (bmp.readInt32LE(22) < 0 ? 2 * ((bmp.readUInt16LE(28) >> 3) + 3 & ~3) : 0)
  return [copy,Buffer.from([bmp[at + 2],bmp[at + 1],bmp[at]]).toString('hex'),`${w}x${h}.${clear ? 'png' : 'jpg'}`]
}

export function pictures(dir, source, changed) {
  mkdirSync(dir,{recursive:true})
  const known = new Map(), waiting = [], making = new Set()
  let closed = false, missing = false
  function keep(name) {
    const [,seq,tone,w,h] = PIECE.exec(name)
    if (w) return known.set(+seq,{src:'/picture/' + name,w:+w,h:+h,x:50,y:50,tone:'#' + tone})
    const head = Buffer.alloc(30), fd = openSync(join(dir,name))
    readSync(fd,head)
    closeSync(fd)
    known.set(+seq,{src:'/picture/' + name,w:head.readUInt16LE(26) & 0x3fff,h:head.readUInt16LE(28) & 0x3fff,x:50,y:50,tone:'#' + tone})
  }
  for (const name of readdirSync(dir)) if (PIECE.test(name)) keep(name)

  function make(seq) {
    if (process.platform === 'darwin' && missing) return makeByMac(seq)
    const {file,film} = source(seq), part = join(dir,seq + '.' + process.pid + '.part')
    const filter = `[0:v]${film ? 'thumbnail=8,' : ''}scale='min(iw,1280)':'min(ih,1600)':force_original_aspect_ratio=decrease:force_divisible_by=2,split[a][b];` +
      '[b]crop=iw:ih/3:0:ih*2/3,scale=1:1:flags=area[c]'
    const job = execFile('ffmpeg',['-v','error','-nostdin','-y','-threads','2',...(film ? ['-skip_frame','nokey'] : []),'-i',file,'-filter_complex',filter,
      '-map','[a]','-frames:v','1','-c:v','libwebp','-quality','82','-pix_fmt','yuv420p','-f','webp',part,
      '-map','[c]','-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','pipe:1'],{encoding:'buffer',timeout:30000},(error,tone) => {
      making.delete(job)
      if (closed) return rmSync(part,{force:true})
      if (error?.code === 'ENOENT' && process.platform === 'darwin') { missing = true; return makeByMac(seq) }
      if (error) rmSync(part,{force:true})
      else if (tone.length === 3) {
        const name = seq + '.' + tone.toString('hex') + '.webp'
        renameSync(part,join(dir,name))
        keep(name)
        changed()
      }
      next()
    })
    making.add(job)
  }
  async function makeByMac(seq) {
    const job = {kill() {}}
    making.add(job)
    let aside
    try {
      const {file,film} = source(seq)
      aside = mkdtempSync(join(tmpdir(),'picture-'))
      const [copy,tone,end] = await byMac(file,film,aside), name = `${seq}.${tone}.${end}`, part = join(dir,`${seq}.${process.pid}.part`)
      if (!closed) { copyFileSync(copy,part); renameSync(part,join(dir,name)); keep(name); changed() }
    } catch {} // as with ffmpeg: a picture that cannot be read has no copy
    finally { if (aside) rmSync(aside,{recursive:true,force:true}); making.delete(job); next() }
  }
  // Two at a time, whatever was asked for last first.
  function next() { while (!closed && making.size < 2 && waiting.length) make(waiting.pop()) }
  return {
    // Null until it is made, or for good when it cannot be.
    of(seq) {
      if (!known.has(seq)) { known.set(seq,null); waiting.push(seq); setImmediate(next) }
      return known.get(seq)
    },
    waiting:() => waiting.length + making.size,
    close() { closed = true; for (const job of making) job.kill() }
  }
}
