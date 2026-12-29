// The light copy of a picture, by whatever this computer has: ffmpeg, or on a Mac without it what comes with macOS.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { deflateSync, crc32 } from 'node:zlib'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pictures } from './pictures.mjs'

const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type),data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out,4); out.writeUInt32BE(crc32(body),body.length + 4); return out }
// Red above, green in its lowest third.
function png(w, h) {
  const head = Buffer.alloc(13), rows = Buffer.alloc(h * (1 + w * 3))
  head.writeUInt32BE(w); head.writeUInt32BE(h,4); head[8] = 8; head[9] = 2
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rows[y * (1 + w * 3) + 1 + x * 3 + (y >= h * 2 / 3 ? 1 : 0)] = 200
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',head),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))])
}
const can = process.platform === 'darwin' || spawnSync('ffmpeg',['-version']).status === 0
test('a large picture gets a small copy with its size and the colour of its lower part, and a broken one gets none',{skip:!can},async t => {
  const dir = mkdtempSync(join(tmpdir(),'pictures-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  writeFileSync(join(dir,'1'),png(2400,1200)); writeFileSync(join(dir,'2'),'no picture')
  const make = () => pictures(join(dir,'out'),seq => ({file:join(dir,String(seq)),film:false}),() => {})
  let all = make()
  all.of(2); all.of(1)
  for (let i = 0; i < 200 && all.waiting() || i < 2; i++) await wait(50)
  const it = all.of(1), [r,g,b] = it.tone.slice(1).match(/../g).map(x => parseInt(x,16))
  assert.deepEqual([it.w,it.h],[1280,640])
  assert.ok(g > 120 && r < 90 && b < 90,it.tone)
  assert.equal(all.of(2),null)
  all.close()
  all = make()
  assert.deepEqual(all.of(1),it,'known again after a restart')
  all.close()
})
