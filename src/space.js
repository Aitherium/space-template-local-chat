/* Local Chat Space template.
 *
 * A chat page that talks ONLY to an OpenAI-compatible model server on the
 * visitor's own machine (Ollama by default). The page is static: no backend, no
 * cookies, no login. Nothing typed here leaves the visitor's machine except to
 * that loopback endpoint.
 *
 * Reads ./aither.config.json (written beside index.html by the Space's deploy
 * workflow) for branding (name, tagline, accentColor, agentName) and for
 * `endpoint`, the base URL of the model server. The endpoint must be a loopback
 * address (localhost, 127.0.0.1 or [::1]); anything else falls back to the
 * default below. A missing or malformed config falls back to the defaults, so
 * the page always renders.
 *
 * Model output is NEVER parsed as HTML: it is split into a few block and inline
 * tokens (fenced code, inline code, bold, paragraphs) and each token becomes a
 * DOM node whose text is set with textContent.
 *
 * Exposes the cleaned config as window.AITHER_SPACE and fires an `aither-space`
 * event on window once it is applied.
 */
(function () {
  'use strict';

  var DEFAULT_ENDPOINT = 'http://localhost:11434/v1';
  // Exact hostnames, as URL.hostname reports them. Never a suffix match.
  var LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

  var DEFAULTS = {
    name: 'Local Chat',
    tagline: 'A chat that runs on your own machine.',
    accentColor: '#5ad1ff',
    agentName: 'Aither'
  };
  var HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
  var PATH = /^\/[A-Za-z0-9._~\/-]*$/;

  function text(v, max, fallback) {
    if (typeof v !== 'string') return fallback;
    v = v.replace(/\s+/g, ' ').trim();
    return v ? v.slice(0, max) : fallback;
  }

  // Multi-line text (the system prompt): control characters out, newlines kept.
  function block(v, max) {
    if (typeof v !== 'string') return '';
    return v.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max);
  }

  /**
   * The model server's base URL, or the default when `v` is not a plain
   * loopback URL: http(s) only, hostname exactly one of LOOPBACK_HOSTS, no
   * credentials, query or fragment, a plain path. Returned without a trailing
   * slash so `endpoint + '/models'` is well formed.
   */
  function endpoint(v) {
    if (typeof v !== 'string' || v.length > 200 || v !== v.trim()) return DEFAULT_ENDPOINT;
    var u;
    try { u = new URL(v); } catch (e) { return DEFAULT_ENDPOINT; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return DEFAULT_ENDPOINT;
    if (LOOPBACK_HOSTS.indexOf(u.hostname) === -1) return DEFAULT_ENDPOINT;
    if (u.username || u.password || u.search || u.hash) return DEFAULT_ENDPOINT;
    // No userinfo, backslashes, percent-escapes, query, fragment or dot segments
    // in what was written.
    if (/[@\\%?#\s]/.test(v) || /\/\.\.?(\/|$)/.test(v.slice(v.indexOf('//') + 2))) return DEFAULT_ENDPOINT;
    // The host must be written literally: no 2130706433 or 127.1 shorthand that
    // the URL parser would quietly turn into 127.0.0.1.
    if (v.toLowerCase().indexOf('//' + u.hostname) !== v.indexOf('//')) return DEFAULT_ENDPOINT;
    if (!PATH.test(u.pathname)) return DEFAULT_ENDPOINT;
    return u.origin + u.pathname.replace(/\/+$/, '');
  }

  // The directory this page is served from, e.g. "/my-space/".
  function pageDir() {
    try { return new URL('.', document.baseURI).pathname; } catch (e) { return '/'; }
  }

  function basePath(v) {
    if (typeof v === 'string' && /^\/(?:(?!\.{1,2}\/)[A-Za-z0-9._-]+\/)*$/.test(v)) return v;
    return typeof document === 'undefined' ? '/' : pageDir();
  }

  function clean(raw) {
    raw = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
      handle: text(raw.handle, 64, ''),
      template: text(raw.template, 32, 'local-chat'),
      templateVersion: text(raw.templateVersion, 32, ''),
      name: text(raw.name, 60, DEFAULTS.name),
      tagline: text(raw.tagline, 120, DEFAULTS.tagline),
      accentColor: HEX.test(raw.accentColor || '') ? raw.accentColor : DEFAULTS.accentColor,
      agentName: text(raw.agentName, 40, DEFAULTS.agentName),
      basePath: basePath(raw.basePath),
      endpoint: endpoint(raw.endpoint),
      model: text(raw.model, 200, ''),
      systemPrompt: block(raw.systemPrompt, 4000)
    };
  }

  /** Model ids from a GET /models answer: strings only, capped, de-duplicated. */
  function modelIds(json) {
    var data = json && Array.isArray(json.data) ? json.data : [];
    var out = [];
    for (var i = 0; i < data.length && out.length < 200; i++) {
      var id = data[i] && data[i].id;
      if (typeof id === 'string' && id && id.length <= 200 && out.indexOf(id) === -1) out.push(id);
    }
    return out;
  }

  /**
   * Split a server-sent-events buffer into the content deltas it completes.
   * Returns { deltas, rest, done }: `rest` is an unfinished trailing line to
   * prepend to the next chunk; `done` is true once `data: [DONE]` was seen.
   */
  function parseSSE(buffer) {
    var lines = buffer.split(/\r?\n/);
    var rest = lines.pop();
    var deltas = [];
    var done = false;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (line.indexOf('data:') !== 0) continue;
      var payload = line.slice(5).trim();
      if (payload === '[DONE]') { done = true; continue; }
      try {
        var j = JSON.parse(payload);
        var c = j && j.choices && j.choices[0];
        var piece = c && c.delta && c.delta.content;
        if (typeof piece === 'string' && piece) deltas.push(piece);
      } catch (e) { /* a keep-alive or malformed line: skip it */ }
    }
    return { deltas: deltas, rest: rest, done: done };
  }

  /** Inline tokens: `code`, **bold**, and plain text. */
  function inline(s) {
    var out = [];
    var rx = /`([^`\n]+)`|\*\*([^*\n]+)\*\*/g;
    var last = 0;
    var m;
    while ((m = rx.exec(s)) !== null) {
      if (m.index > last) out.push({ type: 'text', text: s.slice(last, m.index) });
      if (m[1] !== undefined) out.push({ type: 'code', text: m[1] });
      else out.push({ type: 'strong', text: m[2] });
      last = rx.lastIndex;
    }
    if (last < s.length) out.push({ type: 'text', text: s.slice(last) });
    return out;
  }

  /**
   * Minimal markdown: fenced code blocks and paragraphs, with inline code and
   * bold inside paragraphs. An unclosed fence (mid-stream) runs to the end.
   * Every token carries plain text only; nothing here is ever HTML.
   */
  function parseMarkdown(src) {
    var blocks = [];
    var lines = String(src).split('\n');
    var para = [];
    function flush() {
      var t = para.join('\n').replace(/^\n+|\n+$/g, '');
      if (t) blocks.push({ type: 'p', children: inline(t) });
      para = [];
    }
    for (var i = 0; i < lines.length; i++) {
      var fence = /^\s*```\s*([A-Za-z0-9_+.-]*)\s*$/.exec(lines[i]);
      if (fence) {
        flush();
        var code = [];
        i++;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { code.push(lines[i]); i++; }
        blocks.push({ type: 'pre', lang: fence[1], text: code.join('\n') });
        continue;
      }
      if (/^\s*$/.test(lines[i])) { flush(); continue; }
      para.push(lines[i]);
    }
    flush();
    return blocks;
  }

  /**
   * Render model text into `el` using only createElement and textContent.
   * `doc` is the document to build nodes with (a stand-in under test).
   */
  function renderInto(el, src, doc) {
    while (el.firstChild) el.removeChild(el.firstChild);
    var blocks = parseMarkdown(src);
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (b.type === 'pre') {
        var pre = doc.createElement('pre');
        var code = doc.createElement('code');
        code.textContent = b.text;
        pre.appendChild(code);
        el.appendChild(pre);
        continue;
      }
      var p = doc.createElement('p');
      for (var k = 0; k < b.children.length; k++) {
        var c = b.children[k];
        if (c.type === 'text') {
          p.appendChild(doc.createTextNode(c.text));
        } else {
          var n = doc.createElement(c.type === 'code' ? 'code' : 'strong');
          n.textContent = c.text;
          p.appendChild(n);
        }
      }
      el.appendChild(p);
    }
  }

  // The command that lets this page's origin reach Ollama.
  function ollamaCommand(origin) {
    return 'OLLAMA_ORIGINS=' + origin + ' ollama serve';
  }

  // Under Node (the template's tests) there is no page: expose the pure parts.
  if (typeof document === 'undefined') {
    if (typeof module !== 'undefined' && module.exports) {
      module.exports = {
        clean: clean,
        endpoint: endpoint,
        modelIds: modelIds,
        parseSSE: parseSSE,
        parseMarkdown: parseMarkdown,
        renderInto: renderInto,
        ollamaCommand: ollamaCommand,
        DEFAULT_ENDPOINT: DEFAULT_ENDPOINT,
        LOOPBACK_HOSTS: LOOPBACK_HOSTS.slice()
      };
    }
    return;
  }

  // ── the page ────────────────────────────────────────────────────────────────

  var cfg = clean(null);
  var history = [];
  var busy = null; // the AbortController of the reply in flight

  function $(id) { return document.getElementById(id); }

  // Every request leaves without cookies or a referrer.
  function request(url, init) {
    init = init || {};
    init.credentials = 'omit';
    init.referrerPolicy = 'no-referrer';
    init.cache = 'no-store';
    return fetch(url, init);
  }

  function apply(c) {
    window.AITHER_SPACE = c;
    var root = document.documentElement;
    root.style.setProperty('--space-accent', c.accentColor);
    root.setAttribute('data-space-agent', c.agentName);
    document.title = c.name + ' — ' + c.tagline;
    var meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', c.tagline);
    var nodes = document.querySelectorAll('[data-space]');
    for (var i = 0; i < nodes.length; i++) {
      var key = nodes[i].getAttribute('data-space');
      if (Object.prototype.hasOwnProperty.call(c, key)) nodes[i].textContent = c[key];
    }
    try {
      window.dispatchEvent(new CustomEvent('aither-space', { detail: c }));
    } catch (e) { /* very old browser: the global is still set */ }
  }

  function status(msg) { $('status').textContent = msg; }

  function showHelp(show) {
    $('help').hidden = !show;
    if (!show) return;
    var origin = location.origin;
    $('help-origin').textContent = origin;
    $('help-cmd').textContent = ollamaCommand(origin);
    $('help-win').textContent = 'setx OLLAMA_ORIGINS "' + origin + '"';
    $('help-mac').textContent = 'launchctl setenv OLLAMA_ORIGINS "' + origin + '"';
  }

  function loadModels() {
    status('Looking for a model server at ' + cfg.endpoint + ' …');
    return request(cfg.endpoint + '/models', { method: 'GET' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (json) {
        var ids = modelIds(json);
        var sel = $('model');
        while (sel.firstChild) sel.removeChild(sel.firstChild);
        for (var i = 0; i < ids.length; i++) {
          var o = document.createElement('option');
          o.value = ids[i];
          o.textContent = ids[i];
          sel.appendChild(o);
        }
        if (cfg.model && ids.indexOf(cfg.model) !== -1) sel.value = cfg.model;
        showHelp(false);
        if (!ids.length) {
          status('Connected, but the server lists no models. Pull one first, e.g. `ollama pull llama3.2`.');
          return;
        }
        status('Connected to ' + cfg.endpoint + ' — ' + ids.length + ' model(s).');
        $('send').disabled = false;
      })
      .catch(function (e) {
        $('send').disabled = true;
        status('Cannot reach ' + cfg.endpoint + ' (' + (e && e.message ? e.message : 'network error') + ').');
        showHelp(true);
      });
  }

  function bubble(role) {
    var li = document.createElement('li');
    li.className = 'msg ' + role;
    var who = document.createElement('span');
    who.className = 'who';
    who.textContent = role === 'user' ? 'You' : cfg.agentName;
    var body = document.createElement('div');
    body.className = 'body';
    li.appendChild(who);
    li.appendChild(body);
    $('log').appendChild(li);
    li.scrollIntoView({ block: 'end' });
    return body;
  }

  function send(prompt) {
    var model = $('model').value;
    if (!model || busy) return;
    history.push({ role: 'user', content: prompt });
    bubble('user').textContent = prompt;
    var out = bubble('assistant');
    var reply = '';
    var messages = cfg.systemPrompt
      ? [{ role: 'system', content: cfg.systemPrompt }].concat(history)
      : history.slice();

    busy = new AbortController();
    $('send').hidden = true;
    $('stop').hidden = false;
    status('Thinking…');

    request(cfg.endpoint + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: model, messages: messages, stream: true }),
      signal: busy.signal
    })
      .then(function (r) {
        if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);
        var reader = r.body.getReader();
        var decoder = new TextDecoder();
        var buf = '';
        function pump() {
          return reader.read().then(function (step) {
            if (step.done) return;
            var parsed = parseSSE(buf + decoder.decode(step.value, { stream: true }));
            buf = parsed.rest;
            if (parsed.deltas.length) {
              reply += parsed.deltas.join('');
              renderInto(out, reply, document);
              out.parentNode.scrollIntoView({ block: 'end' });
            }
            if (parsed.done) return reader.cancel();
            return pump();
          });
        }
        return pump();
      })
      .then(function () { status('Ready.'); })
      .catch(function (e) {
        if (e && e.name === 'AbortError') { status('Stopped.'); return; }
        status('The request failed (' + (e && e.message ? e.message : 'network error') + ').');
        if (!reply) showHelp(true);
      })
      .then(function () {
        if (reply) history.push({ role: 'assistant', content: reply });
        else out.textContent = '(no reply)';
        busy = null;
        $('send').hidden = false;
        $('stop').hidden = true;
      });
  }

  function wire() {
    $('composer').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var box = $('prompt');
      var prompt = box.value.trim();
      if (!prompt) return;
      box.value = '';
      send(prompt);
    });
    $('prompt').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        $('composer').requestSubmit();
      }
    });
    $('stop').addEventListener('click', function () { if (busy) busy.abort(); });
    $('retry').addEventListener('click', loadModels);
    $('clear').addEventListener('click', function () {
      history = [];
      var log = $('log');
      while (log.firstChild) log.removeChild(log.firstChild);
    });
  }

  function start() {
    wire();
    $('endpoint').textContent = cfg.endpoint;
    fetch(new URL('aither.config.json', document.baseURI).href, { cache: 'no-cache', credentials: 'omit' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; })
      .then(function (raw) {
        cfg = clean(raw);
        apply(cfg);
        $('endpoint').textContent = cfg.endpoint;
        loadModels();
      });
  }

  // Defaults at once so there is no flash of the original branding.
  apply(cfg);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
