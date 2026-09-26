// Tests for space.js: config cleaning and the loopback-only endpoint allowlist.
//
// Usage: node --test test/*.cjs
// SPACE_JS=<path> tests another copy (build.sh points it at the built site).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const target = process.env.SPACE_JS || path.join(__dirname, '..', 'src', 'space.js');
const { clean, endpoint, modelIds, parseSSE, ollamaCommand, DEFAULT_ENDPOINT, LOOPBACK_HOSTS } =
  require(path.resolve(target));

test('the default endpoint is Ollama on localhost', () => {
  assert.equal(DEFAULT_ENDPOINT, 'http://localhost:11434/v1');
  assert.deepEqual(LOOPBACK_HOSTS, ['localhost', '127.0.0.1', '[::1]']);
});

test('an absent or malformed config cleans to the defaults', () => {
  for (const raw of [null, undefined, 42, 'x', [], [{ name: 'a' }]]) {
    const c = clean(raw);
    assert.equal(c.name, 'Local Chat');
    assert.equal(c.tagline, 'A chat that runs on your own machine.');
    assert.equal(c.accentColor, '#5ad1ff');
    assert.equal(c.agentName, 'Aither');
    assert.equal(c.endpoint, DEFAULT_ENDPOINT);
    assert.equal(c.template, 'local-chat');
    assert.equal(c.model, '');
    assert.equal(c.systemPrompt, '');
  }
});

test('branding is trimmed, collapsed and length-capped', () => {
  const c = clean({
    name: '  My \n  Chat  ',
    tagline: 't'.repeat(500),
    agentName: 'a'.repeat(99),
    accentColor: '#A0b1C2',
    model: '  llama3.2  ',
  });
  assert.equal(c.name, 'My Chat');
  assert.equal(c.tagline.length, 120);
  assert.equal(c.agentName.length, 40);
  assert.equal(c.accentColor, '#A0b1C2');
  assert.equal(c.model, 'llama3.2');
});

test('bad colours, non-strings and bad base paths fall back', () => {
  for (const bad of ['red', '#12345g', 'url(x)', '#123456;x', 7, null]) {
    assert.equal(clean({ accentColor: bad }).accentColor, '#5ad1ff', String(bad));
  }
  assert.equal(clean({ name: { $gt: '' } }).name, 'Local Chat');
  assert.equal(clean({ basePath: '/my-space/' }).basePath, '/my-space/');
  assert.equal(clean({ basePath: '//evil.example/' }).basePath, '/');
  assert.equal(clean({ basePath: '/../' }).basePath, '/');
});

test('the system prompt keeps newlines and drops control characters', () => {
  const c = clean({ systemPrompt: '  Be brief.\nUse metric.\u0000\u0007  ' });
  assert.equal(c.systemPrompt, 'Be brief.\nUse metric.');
  assert.equal(clean({ systemPrompt: 'x'.repeat(9000) }).systemPrompt.length, 4000);
});

test('every loopback endpoint is kept, without a trailing slash', () => {
  const ok = {
    'http://localhost:11434/v1': 'http://localhost:11434/v1',
    'http://localhost:11434/v1/': 'http://localhost:11434/v1',
    'http://127.0.0.1:8080/v1': 'http://127.0.0.1:8080/v1',
    'http://[::1]:1234/v1': 'http://[::1]:1234/v1',
    'https://localhost:8443/api/v1': 'https://localhost:8443/api/v1',
    'http://LOCALHOST:11434/v1': 'http://localhost:11434/v1',
    'http://localhost:11434': 'http://localhost:11434',
    'http://127.0.0.1/v1': 'http://127.0.0.1/v1',
  };
  for (const [raw, want] of Object.entries(ok)) {
    assert.equal(endpoint(raw), want, raw);
    assert.equal(clean({ endpoint: raw }).endpoint, want, raw);
  }
});

test('anything off the loopback allowlist falls back to the default', () => {
  const bad = [
    'http://evil.example/v1',
    'https://api.example.com/v1',
    'http://192.168.1.10:11434/v1',
    'http://10.0.0.5:11434/v1',
    'http://0.0.0.0:11434/v1',
    'http://127.0.0.2:11434/v1',
    'http://localhost.evil.example:11434/v1',
    'http://evil.example.localhost.com/v1',
    'http://localhost@evil.example/v1',
    'http://user:pw@localhost:11434/v1',
    'http://evil.example#@localhost/v1',
    'http://localhost:11434/v1?next=http://evil.example',
    'http://localhost:11434/v1#x',
    'http://localhost:11434/v1/%2e%2e/admin',
    'http:\\\\evil.example\\v1',
    '//localhost:11434/v1',
    'localhost:11434/v1',
    'ftp://localhost/v1',
    'javascript:alert(1)',
    'data:text/html,hi',
    'file:///etc/passwd',
    ' http://localhost:11434/v1',
    'http://localhost:11434/' + 'a'.repeat(300),
    'http://[::ffff:7f00:1]:11434/v1',
    'http://2130706433/v1',
    '',
    42,
    null,
    ['http://localhost:11434/v1'],
    { href: 'http://localhost:11434/v1' },
  ];
  for (const raw of bad) {
    assert.equal(endpoint(raw), DEFAULT_ENDPOINT, String(raw));
    assert.equal(clean({ endpoint: raw }).endpoint, DEFAULT_ENDPOINT, String(raw));
  }
});

test('model ids are strings only, capped and de-duplicated', () => {
  assert.deepEqual(modelIds({ data: [{ id: 'a' }, { id: 'a' }, { id: 7 }, null, { id: '' }, { id: 'b' }] }), ['a', 'b']);
  assert.deepEqual(modelIds(null), []);
  assert.deepEqual(modelIds({ data: 'x' }), []);
  const many = { data: Array.from({ length: 500 }, (_, i) => ({ id: `m${i}` })) };
  assert.equal(modelIds(many).length, 200);
});

test('the stream parser yields deltas, keeps a partial line and sees [DONE]', () => {
  const a = parseSSE(
    'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n' +
    ': keep-alive\n' +
    'data: {"choices":[{"delta":{"content":"lo"}}]}\r\n' +
    'data: {"choices":[{"delta":{"con',
  );
  assert.deepEqual(a.deltas, ['Hel', 'lo']);
  assert.equal(a.done, false);
  assert.equal(a.rest, 'data: {"choices":[{"delta":{"con');
  const b = parseSSE(a.rest + 'tent":"!"}}]}\ndata: not json\ndata: [DONE]\n');
  assert.deepEqual(b.deltas, ['!']);
  assert.equal(b.done, true);
  assert.equal(b.rest, '');
});

test('the help command names the page origin', () => {
  assert.equal(ollamaCommand('https://octo.github.io'), 'OLLAMA_ORIGINS=https://octo.github.io ollama serve');
});
