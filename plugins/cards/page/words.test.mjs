// Set the words of a message without losing any of them.  node --test page/
import assert from 'node:assert/strict';
import { test } from 'node:test';

// As much of a page as words.js touches.
class El {
  constructor(name) { this.name = name; this.kids = []; this.at = {}; }
  append(...kids) { this.kids.push(...kids); }
  setAttribute(k, v) { this.at[k] = v; }
  get text() { return this.kids.map(k => k.text ?? String(k)).join(''); }
  toString() { return `<${this.name}>${this.kids.join('')}</${this.name}>`; }
}
globalThis.document = { createElement: name => new El(name) };
globalThis.matchMedia = () => ({});
const { typeset } = await import('./words.js');
const set = text => typeset(text).join('');

test('paragraphs, bold, code, emphasis and a kept line break', () => {
  assert.equal(set('One **bold `x`** and *soft*.\nSame thought.\n\nNext, 2 * 3 * 4 and snake_case_name.'),
    '<p>One <b>bold <code>x</code></b> and <em>soft</em>.\nSame thought.</p><p>Next, 2 * 3 * 4 and snake_case_name.</p>');
});
test('lists, numbered, loose, nested and one after the other', () => {
  assert.equal(set('1. **First.** Go.\n2. Second\n   goes on\n   - inner\n\n3. Third\n\n- a\n- b'),
    '<ol><li><b>First.</b> Go.</li><li>Second<p>goes on</p><ul><li>inner</li></ul></li><li>Third</li></ol><ul><li>a</li><li>b</li></ul>');
  assert.equal(typeset('4. fourth')[0].at.style, 'counter-reset: n 3');
});
test('links open outside, a bare address is short, and anything else is only words', () => {
  const [p] = typeset('See [the site](https://a.b/c) or http://10.0.0.1:52/x/. Not [this](javascript:alert) one.');
  assert.deepEqual(p.kids.filter(k => k.name === 'a').map(a => [a.at.href, a.text, a.at.rel]), [['https://a.b/c', 'the site', 'noreferrer'], ['http://10.0.0.1:52/x/', '10.0.0.1:52/x', 'noreferrer']]);
  assert.equal(p.text, 'See the site or 10.0.0.1:52/x. Not this one.');
});
test('headings, quotes, rules, code and tables', () => {
  assert.equal(set('## Head\n> said\n> so\n---\n```js\nlet **a** = `1`\n```\n| a | b |\n|---|:-:|\n| 1 | **2** |\nafter'),
    '<h3>Head</h3><blockquote><p>said\nso</p></blockquote><hr></hr><pre>let **a** = `1`</pre><div><table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td><b>2</b></td></tr></table></div><p>after</p>');
});
test('the code of a diagram is not shown', () => {
  assert.equal(set('Before\n```diagram\ncard a "A"\n```\nafter'), '<p>Before</p><p>There was a diagram here. It isn’t drawn any more.</p><p>after</p>');
});
test('what is not finished or not ours stays as it was written', () => {
  for (const text of ['a <b>tag</b> & more', '**open', '``` ', '- ', '|', '#hash', '1.5 seconds', '* * x']) assert.ok(typeset(text).length <= 1);
  assert.equal(set('a <b>tag</b>'), '<p>a <b>tag</b></p>');
  assert.equal(typeset('a <b>tag</b>')[0].kids.length, 1);
});
