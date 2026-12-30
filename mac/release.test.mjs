import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync } from 'node:zlib'
import { build, offer, unpack } from './release.mjs'

const root = resolve(import.meta.dirname,'..')
const notes = {what:'Cards open faster.',why:'Less waiting on your phone.',downside:'The first visit takes longer.'}
function release(t) {
  const out = mkdtempSync(join(tmpdir(),'release-')), src = join(out,'source')
  t.after(() => rmSync(out,{recursive:true,force:true}))
  const {privateKey,publicKey} = generateKeyPairSync('ed25519')
  for (const name of ['package-lock.json','LICENSE','core','server','plugins','mac']) cpSync(join(root,name),join(src,name),{
    recursive:true,verbatimSymlinks:true,filter:path => !path.endsWith('/node_modules')})
  const pkg = JSON.parse(readFileSync(join(root,'package.json')))
  pkg.blank.publicKey = publicKey.export({format:'der',type:'spki'}).toString('base64')
  writeFileSync(join(src,'package.json'),JSON.stringify({...pkg,version:'3.0.0-pre.10'}))
  const r = build(src,out,'early',notes,privateKey)
  const manifest = join(out,'early.json'), file = join(out,r.archive), dir = join(out,'blank')
  const put = release => writeFileSync(manifest,JSON.stringify({release,signature:sign(null,Buffer.from(JSON.stringify(release)),privateKey).toString('base64')}))
  const find = (version = '3.0.0-pre.2') => offer({source:out,channel:'early'},{...pkg,version})
  return {r,find,put,manifest,out,dir,file,pkg,src,privateKey}
}

test('signed release, relative archive, channel and preview order, nothing newer',async t => {
  const {find,r,out,dir,manifest,pkg} = release(t)
  assert.deepEqual(await find(),r)
  assert.equal(await find(r.version),undefined)
  assert.equal(await find('3.0.0'),undefined)
  assert.equal(await find('4.0.0-pre.1'),undefined)
  cpSync(manifest,join(out,'steady.json'))
  await assert.rejects(offer({source:out},pkg))
  await unpack(out,r,dir)
  const shim = lstatSync(join(dir,'mac/shims/cc'))
  assert.ok(shim.isFile() && shim.mode & 0o100)
  assert.deepEqual(readFileSync(join(dir,'server/start.mjs')),readFileSync(join(root,'server/start.mjs')))
})

test('refuse a changed signature, record format, address, hash or byte count before unpacking',async t => {
  const {r,find,put,out,dir,file,manifest} = release(t)
  const bad = JSON.parse(readFileSync(manifest))
  bad.release.notes.why = 'Wrong.'
  writeFileSync(manifest,JSON.stringify(bad))
  await assert.rejects(find())
  for (const change of [{record:4},{archive:'../somewhere'}]) { put({...r,...change}); await assert.rejects(find()) }
  for (const change of [{size:r.size - 1},{size:r.size + 1},{sha256:'0'.repeat(64)}]) {
    put({...r,...change})
    await assert.rejects(unpack(out,await find(),dir))
    assert.ok(!existsSync(dir))
  }
  writeFileSync(file,Buffer.alloc(r.size))
  await assert.rejects(unpack(out,r,dir))
})

test('even an authenticated archive cannot name an outside file or a link',async t => {
  const {r,find,put,out,dir,file} = release(t)
  for (const [name,kind] of [['../escape','file'],['a/../../escape','file'],['/escape','file'],['x\\y','file'],['a','symlink'],['a','hardlink']]) {
    const data = gzipSync(JSON.stringify([['normal','file',''],[name,kind,'']]))
    writeFileSync(file,data)
    put({...r,sha256:createHash('sha256').update(data).digest('hex'),size:data.length})
    await assert.rejects(unpack(out,await find(),dir))
    assert.ok(!existsSync(dir) && !existsSync(join(out,'escape')))
  }
})

test('https uses the same channel names and rejects insecure or oversized responses',async t => {
  const {manifest,pkg} = release(t)
  const source = 'https://updates.invalid/latest/'
  t.mock.method(globalThis,'fetch',async (url,{redirect}) => {
    assert.equal(String(url),source+'early.json')
    assert.equal(redirect,'error')
    return new Response(readFileSync(manifest))
  })
  assert.equal((await offer({source,channel:'early'},pkg)).channel,'early')
  await assert.rejects(offer({source:'http://updates.invalid'},pkg))
  writeFileSync(manifest,Buffer.alloc(16385))
  await assert.rejects(offer({source,channel:'early'},pkg))
})

test('unpack requires an executable mac/blank and distribution builds require the bundled Claude provider',async t => {
  const {src,out,dir,pkg,privateKey} = release(t)
  chmodSync(join(src,'mac/blank'),0o600)
  const bad = build(src,out,'early',notes,privateKey)
  await assert.rejects(unpack(out,bad,dir),/Invalid blank release/)
  assert.throws(() => build(src,out,'early',notes,privateKey,{requireProvider:true}),/Invalid blank release/)
  chmodSync(join(src,'mac/blank'),0o700)
  rmSync(join(src,'server/pi/claude-code'),{recursive:true})
  assert.throws(() => build(src,out,'early',notes,privateKey,{requireProvider:true}),/Invalid blank release/)
  mkdirSync(join(src,'server/pi/claude-code/src'),{recursive:true})
  writeFileSync(join(src,'server/pi/claude-code/src/provider.ts'),'export const createClaudeCodeProvider = () => null\n')
  const good = build(src,out,'early',notes,privateKey,{requireProvider:true})
  await unpack(out,good,dir)
  assert.ok(lstatSync(join(dir,'mac/blank')).mode & 0o100)
  assert.ok(existsSync(join(dir,'mac/app/main.mjs')))
  assert.ok(existsSync(join(dir,'server/pi/claude-code/src/provider.ts')))
})
