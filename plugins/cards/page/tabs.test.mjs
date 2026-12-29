import assert from 'node:assert/strict';
import test from 'node:test';
import { add, address, called, front, keep, none, own, restore, shut, told, turn, web } from './tabs.mjs';

const home = 'http://127.0.0.1:5070';
const search = q => { const u = new URL('https://www.google.com/search'); u.searchParams.set('q', q); return u.href; };

test('what looks like an address is one', () => {
  for (const [typed, url] of [
    ['example.com', 'https://example.com/'], ['  Example.COM/a?b=c#d ', 'https://example.com/a?b=c#d'], ['http://example.com', 'http://example.com/'],
    ['HTTPS://example.com/x', 'https://example.com/x'], ['example.com:8080/x', 'https://example.com:8080/x'], ['localhost:3000', 'http://localhost:3000/'],
    ['localhost', 'http://localhost/'], ['192.168.1.1', 'http://192.168.1.1/'], ['8.8.8.8', 'https://8.8.8.8/'], ['[::1]:9000/a', 'http://[::1]:9000/a'],
    ['münchen.de', 'https://xn--mnchen-3ya.de/'], ['news.ycombinator.com?p=2', 'https://news.ycombinator.com/?p=2'], ['10.example.com', 'https://10.example.com/'],
  ]) assert.deepEqual(address(typed, home), { url }, typed);
});
test('and everything else is searched for, letter by letter', () => {
  for (const typed of ['weather', 'how tall is a giraffe?', 'example.com or example.org', 'a & b = c #1', '3.14', '1.2.3', 'me@example.com', 'define:word', 'site:example.com cats', 'C:\\notes', '/etc/passwd', 'ünï © 😀', '\ud800 broken', 'what is javascript: for', '...'])
    assert.deepEqual(address(typed, home), { url: search(typed) }, typed);
});
test('nothing typed is nothing', () => { for (const typed of ['', '   ', '\n\t', null, undefined]) assert.equal(address(typed, home), null); });
test('dangerous addresses are refused, however they are written', () => {
  for (const typed of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', '  javascript:alert(1)', 'java\nscript:alert(1)', '\u0001javascript:alert(1)', 'javascript://example.com/%0aalert(1)',
    'file:///etc/passwd', 'file:/etc/passwd', 'FILE:C:/x', 'data:text/html,<script>1</script>', 'blob:https://example.com/x', 'about:blank', 'view-source:https://example.com', 'chrome://settings', 'chrome-extension://abc/x', 'devtools://devtools',
    'intent://x#Intent;end', 'content://x', 'vbscript:x', 'ftp://example.com', 'ws://example.com', 'blank://pair?link=x', 'whatever://x', 'http://', 'https:///', 'http:javascript:alert(1)'])
    assert.ok(address(typed, home).refused, typed);
});
test('whatever is typed, only the web comes out', () => {
  const bits = ['javascript', 'file', 'http', 'https', ':', '//', '/', '@', '.', 'a', 'com', ' ', '%', '\t', '#', '?', '[', ']', '1', '\u200b', '\\'];
  let n = 7; const next = () => (n = n * 48271 % 2147483647);
  for (let i = 0; i < 20000; i++) {
    const typed = Array.from({ length: 1 + next() % 7 }, () => bits[next() % bits.length]).join(''), it = address(typed, home);
    if (it?.url) assert.match(it.url, /^https?:\/\/[^/]/, JSON.stringify(typed)); else assert.ok(it === null || it.refused, JSON.stringify(typed));
  }
});
test('blank is not opened inside itself', () => {
  for (const typed of ['127.0.0.1:5070', 'http://localhost:5070/x', 'http://[::1]:5070', 'http://127.1:5070', 'http://2130706433:5070/', '0.0.0.0:5070', 'http://x@127.0.0.1:5070/']) assert.ok(address(typed, home).refused, typed);
  assert.ok(address('blank.example.ts.net', 'https://blank.example.ts.net').refused);
  assert.ok(address('localhost:3000', home).url);
  assert.equal(own('nonsense', home), false);
});
test('an address is called by its place, and one without encryption says so', () => {
  assert.equal(called('https://www.example.com/a/b'), 'example.com');
  assert.equal(called('http://example.com/a'), 'http://example.com');
  assert.equal(called('https://google.com@evil.example/'), 'evil.example');
  assert.equal(called('javascript:1'), '');
  assert.equal(web('file:///x'), null);
});
test('tabs open in front, and closing one brings its neighbour', () => {
  let s = add(add(add(none, 'https://a.example/', 'a'), 'https://b.example/', 'b'), 'https://c.example/', 'c');
  assert.equal(s.on, 'c');
  assert.equal(turn(s, 'nobody'), s);
  s = turn(s, 'b');
  assert.equal(shut(s, 'a').on, 'b');
  assert.equal(shut(s, 'b').on, 'c');
  assert.equal(shut(turn(s, 'c'), 'c').on, 'b');
  assert.deepEqual(shut(shut(shut(s, 'a'), 'b'), 'c'), none);
  assert.equal(shut(s, 'nobody'), s);
  assert.equal(front(s).url, 'https://b.example/');
  assert.notEqual(add(none).on, add(none).on);
});
test('a page tells where it is and what it is called, and is not believed about anything else', () => {
  const s = add(none, 'https://a.example/', 'a');
  assert.deepEqual(front(told(s, 'a', { url: 'https://a.example/2', title: ' Two ' })), { id: 'a', url: 'https://a.example/2', title: 'Two' });
  for (const url of ['file:///etc/passwd', 'javascript:1', 'about:blank', '', undefined, 5]) assert.equal(front(told(s, 'a', { url })).url, 'https://a.example/');
  assert.equal(front(told(told(s, 'a', { title: 'Old' }), 'a', { url: 'https://b.example/' })).title, '', 'the old name does not stand on a new page');
  assert.equal(front(told(s, 'a', { title: 'x'.repeat(5000) })).title.length, 200);
});
test('tabs are kept, and only what is right comes back', () => {
  const s = turn(add(add(add(none, 'https://me:secret@a.example/', 'a'), 'https://b.example/', 'b'), '', 'c'), 'b');
  assert.ok(!keep(s).includes('secret'));
  assert.deepEqual(restore(keep(s), home), { tabs: [{ id: 'a', url: 'https://a.example/', title: '' }, { id: 'b', url: 'https://b.example/', title: '' }], on: 'b' });
  for (const bad of [null, '', '{', 'null', '5', '{"tabs":5}', '{"tabs":[null,5,{}]}']) assert.deepEqual(restore(bad, home), none);
  const t = (id, url) => ({ id, url, title: 4 });
  assert.deepEqual(restore(JSON.stringify({ tabs: [t('a', 'javascript:1'), t('b', 'file:///x'), t('c', `${home}/x`), t('D"', 'https://d.example/'), t('e', 'https://e.example/'), t('e', 'https://f.example/')], on: 'a' }), home),
    { tabs: [{ id: 'e', url: 'https://e.example/', title: '' }], on: 'e' });
});
