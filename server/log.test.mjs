import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { journal } from './log.mjs'

test('reopen preserves a broken middle and a complete final line, trimming only a cut tail', () => {
  const dir = mkdtempSync(join(tmpdir(), 'log-'))
  const file = join(dir, 'log.jsonl')
  try {
    assert.throws(() => journal(dir), /ENOENT/)
    const prefix = '{"seq":1}\nbad\n{"seq":3,"text":"⇒"}'
    for (const tail of ['', '\n{"seq":4,"text":"⇒']) {
      writeFileSync(file, prefix + tail)
      const log = journal(dir)
      assert.equal(log.events[1], null)
      assert.equal(log.append({ type: 'ui' }).seq, 4)
      log.close()
      assert.ok(readFileSync(file, 'utf8').startsWith(prefix + '\n{"type":"ui"'))
    }
  } finally { rmSync(dir, { recursive: true }) }
})
