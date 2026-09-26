// Tests that model output can never become markup: the markdown tokens carry
// plain text only, the renderer builds nodes with textContent (a stand-in DOM
// throws if anything touches innerHTML), and the page source has no HTML sink
// and no call to any hosted backend.
//
// Usage: node --test test/*.cjs
// SPACE_JS=<path> tests another copy (build.sh points it at the built site).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const target = path.resolve(process.env.SPACE_JS || path.join(__dirname, '..', 'src', 'space.js'));
const { parseMarkdown, renderInto } = require(target);
const siteDir = path.dirname(target);

// A minimal DOM stand-in. innerHTML/outerHTML/insertAdjacentHTML throw, so a
// renderer that reaches for them fails the test instead of passing silently.
function fakeDoc() {
  function node(tag) {
    const n = {
      tag,
      children: [],
      _text: '',
      get firstChild() { return this.children[0] || null; },
      appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
      removeChild(c) { this.children.splice(this.children.indexOf(c), 1); return c; },
      set textContent(v) { this.children = []; this._text = String(v); },
      get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); },
    };
    for (const sink of ['innerHTML', 'outerHTML']) {
      Object.defineProperty(n, sink, {
        get() { throw new Error(`${sink} read`); },
        set() { throw new Error(`${sink} written`); },
      });
    }
    n.insertAdjacentHTML = () => { throw new Error('insertAdjacentHTML called'); };
    return n;
  }
  return {
    createElement: (tag) => node(tag),
    createTextNode: (t) => ({ tag: '#text', textContent: String(t) }),
  };
}

const HOSTILE = [
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '**<b onclick="x()">bold</b>**',
  '`<svg onload=alert(1)>`',
  '[click](javascript:alert(1))',
  '```html\n<iframe src="https://evil.example"></iframe>\n```',
  '&lt;already escaped&gt; & <raw>',
].join('\n\n');

test('markdown tokens are fenced code, paragraphs, inline code and bold only', () => {
  const blocks = parseMarkdown('Hi **there**, run `ls`.\n\n```sh\necho <b>\n```\nafter');
  assert.deepEqual(blocks, [
    { type: 'p', children: [
      { type: 'text', text: 'Hi ' },
      { type: 'strong', text: 'there' },
      { type: 'text', text: ', run ' },
      { type: 'code', text: 'ls' },
      { type: 'text', text: '.' },
    ] },
    { type: 'pre', lang: 'sh', text: 'echo <b>' },
    { type: 'p', children: [{ type: 'text', text: 'after' }] },
  ]);
});

test('an unclosed fence mid-stream runs to the end as code', () => {
  assert.deepEqual(parseMarkdown('x\n```js\nlet a = "<p>";'), [
    { type: 'p', children: [{ type: 'text', text: 'x' }] },
    { type: 'pre', lang: 'js', text: 'let a = "<p>";' },
  ]);
});

test('hostile output renders as literal text through textContent only', () => {
  const doc = fakeDoc();
  const el = doc.createElement('div');
  renderInto(el, HOSTILE, doc);
  const tags = new Set();
  (function walk(n) { tags.add(n.tag); (n.children || []).forEach(walk); })(el);
  for (const t of tags) assert.ok(['div', 'p', 'pre', 'code', 'strong', '#text'].includes(t), `unexpected <${t}>`);
  const shown = el.textContent;
  for (const s of ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<svg onload=alert(1)>',
    '<iframe src="https://evil.example"></iframe>', '[click](javascript:alert(1))', '&lt;already escaped&gt; & <raw>']) {
    assert.ok(shown.includes(s), `text lost or altered: ${s}`);
  }
});

test('re-rendering replaces the previous content', () => {
  const doc = fakeDoc();
  const el = doc.createElement('div');
  renderInto(el, 'first', doc);
  renderInto(el, 'second', doc);
  assert.equal(el.textContent, 'second');
});

test('the shipped page has no HTML sink and no hosted backend', () => {
  const files = fs.readdirSync(siteDir).filter((f) => /\.(js|html|css)$/.test(f));
  assert.ok(files.includes('space.js') && files.includes('index.html'), `scanned ${files}`);
  for (const f of files) {
    const src = fs.readFileSync(path.join(siteDir, f), 'utf8');
    for (const sink of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function']) {
      assert.ok(!src.includes(sink), `${f} uses ${sink}`);
    }
    assert.ok(!/aitherium/i.test(src), `${f} names the hosted platform`);
    assert.ok(!/document\.cookie|localStorage|sessionStorage/.test(src), `${f} stores state`);
  }
});
