// Is the conversation there, and whole? Looked at before the engine opens the store: opening makes a file that is
// missing, writes to one that is damaged, and drops a write-ahead log it cannot read. Looking changes no file and
// makes none beside it.
import { closeSync, linkSync, mkdirSync, openSync, readSync, rmSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const size = file => statSync(file, { throwIfNoEntry: false })?.size ?? 0;
const NAME = 'The file with its conversation, pi-durable/one.sqlite,';
const LOG = 'The newest part of its conversation, pi-durable/one.sqlite-wal,';

// What is wrong with the store, in words for him, or null. Without `id` the conversation need not be in it yet.
export function missing(file, id) {
  if (!statSync(file, { throwIfNoEntry: false })) return `${NAME} is missing.`;
  if (!size(file + '-wal')) return size(file) || id === undefined ? look(file, '?immutable=1', id) : `${NAME} is empty.`;
  if (!whole(file + '-wal')) return `${LOG} is damaged.`;
  // Reading a log makes a file beside the store. So it is read under other names, in a folder made for this.
  const aside = `${dirname(file)}-look`, name = join(aside, basename(file));
  rmSync(aside, { recursive: true, force: true });
  try {
    mkdirSync(aside, { mode: 0o700 });
    for (const end of ['', '-wal']) linkSync(file + end, name + end);
    return look(name, '', id);
  } catch (e) {
    return `${NAME} could not be looked at (${e.code ?? e.message}).`;
  } finally { rmSync(aside, { recursive: true, force: true }); }
}

function look(file, query, id) {
  let db;
  try {
    const url = pathToFileURL(file);
    url.search = query;
    db = new DatabaseSync(url, { readOnly: true });
    // Every page: about 2 seconds for 430 MB read from the disk, a tenth of one when it is in memory.
    if (db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok') return `${NAME} is damaged.`;
    if (id === undefined) return null;
    const has = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'conversations'").get() && db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(id);
    return has ? null : `${NAME} does not have it.`;
  } catch (e) {
    return `${NAME} is damaged and does not open (${e.message}).`;
  } finally { db?.close(); }
}

// SQLite reads its log up to the first frame that is not right and drops the rest without a word. After a kill that is
// proper: the last frame may be half written, and older ones follow it. A frame of this log after a wrong one is not.
function whole(wal) {
  const fd = openSync(wal, 'r');
  try {
    const head = Buffer.alloc(32);
    if (readSync(fd, head, 0, 32, 0) < 32) return false;
    const magic = head.readUInt32BE(0), page = head.readUInt32BE(8);
    if ((magic & ~1) >>> 0 !== 0x377f0682 || page < 512 || page > 65536 || page & (page - 1)) return false;
    const word = magic & 1 ? 'readUInt32BE' : 'readUInt32LE';
    const sum = ([a, b], bytes) => {
      for (let i = 0; i < bytes.length; i += 8) { a = a + bytes[word](i) + b >>> 0; b = b + bytes[word](i + 4) + a >>> 0; }
      return [a, b];
    };
    const is = ([a, b], bytes, at) => a === bytes.readUInt32BE(at) && b === bytes.readUInt32BE(at + 4);
    let at = sum([0, 0], head.subarray(0, 24)), broken = false;
    if (!is(at, head, 24)) return false;
    const frame = Buffer.alloc(24 + page);
    for (let from = 32; ; from += frame.length) {
      const got = readSync(fd, frame, 0, frame.length, from);
      if (got < 24) return true;
      const own = frame.compare(head, 16, 24, 8, 16) === 0;
      if (broken) { if (own) return false; continue; }
      if (own && got === frame.length) at = sum(sum(at, frame.subarray(0, 8)), frame.subarray(24));
      broken = !own || got < frame.length || !is(at, frame, 16);
    }
  } finally { closeSync(fd); }
}
