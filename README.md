# space-template-local-chat

A chat page, branded as yours, that talks only to a language model running on
your own computer. Served from GitHub Pages; the model never leaves your machine.

## What this is, plainly

The page is static. It has no backend, sets no cookies, stores nothing and has
no login. When you open it, your browser calls an OpenAI-compatible server on
your own computer (Ollama by default, at `http://localhost:11434/v1`):

- `GET <endpoint>/models` fills the model picker;
- `POST <endpoint>/chat/completions` with `"stream": true` streams the reply.

The conversation lives in the open tab and is gone when you close it. The
endpoint must be a loopback address (`localhost`, `127.0.0.1` or `[::1]`); any
other value in the config is ignored and the default is used, so a Space can
never be pointed at somebody else's server.

Replies are shown as text. A small markdown subset (code blocks, inline code,
bold) is recognised, and every piece is written with `textContent`, so a reply
containing HTML shows the HTML as text and never runs it.

## Letting the page reach your model

Your browser only lets this page talk to Ollama if Ollama allows the page's
origin. Start Ollama with `OLLAMA_ORIGINS` set to your GitHub Pages origin (the
scheme and host only, no path):

```bash
OLLAMA_ORIGINS=https://<your-login>.github.io ollama serve
```

If Ollama runs as a background app, set the variable for the app and restart it:

| system | command |
|---|---|
| Windows | `setx OLLAMA_ORIGINS "https://<your-login>.github.io"`, then quit and reopen Ollama |
| macOS | `launchctl setenv OLLAMA_ORIGINS "https://<your-login>.github.io"`, then quit and reopen Ollama |
| Linux (systemd) | `systemctl edit ollama`, add `Environment="OLLAMA_ORIGINS=https://<your-login>.github.io"`, then `systemctl restart ollama` |

Pull a model if you have none (`ollama pull llama3.2`). When the page cannot
reach the server it shows these steps, with your page's origin filled in.

Chrome and Edge may ask whether the site may reach devices on your local
network: allow it. Safari refuses calls from a secure page to a local server;
use another browser. Other servers work too (llama.cpp's `llama-server`, LM
Studio, vLLM) as long as they speak the OpenAI API and send CORS headers for
your origin. Some browsers ignore the `[::1]` entry of the page's content
security policy; use `localhost` or `127.0.0.1` if `[::1]` does not connect.

## Using it

A Space built from this template is a small repository in your own GitHub
account. It holds one file you edit, `aither.config.json`:

```json
{
  "handle": "yourname",
  "template": "local-chat",
  "templateVersion": "latest",
  "basePath": "/my-space/",
  "name": "Local Chat",
  "tagline": "A chat that runs on your own machine.",
  "accentColor": "#5ad1ff",
  "agentName": "Aither",
  "endpoint": "http://localhost:11434/v1",
  "model": "llama3.2",
  "systemPrompt": "You are a helpful assistant."
}
```

Edit it and push. The Space's Pages workflow downloads the latest release of
this template, puts your `aither.config.json` beside `index.html`, and
redeploys.

| field | effect |
|---|---|
| `name` | shown in the bar and the page title |
| `tagline` | shown in the bar and used as the page description |
| `accentColor` | the bar's border, marker and buttons (`#rgb` or `#rrggbb`) |
| `agentName` | the name on the model's replies |
| `endpoint` | base URL of the model server; loopback only (see above) |
| `model` | the model picked first, when the server lists it |
| `systemPrompt` | sent as the first, system message of every request |
| `basePath` | the path the site is served under, exposed as `window.AITHER_SPACE.basePath`; the site itself uses relative URLs and works under any path |

A missing or malformed config falls back to the defaults shown above (with no
`model` and no `systemPrompt`). Other fields, such as `apiBase`, are ignored:
this page calls no hosted service.

## Where it is served

GitHub Pages serves the Space from your repository's project path,
`https://<your-login>.github.io/<repo>/`. To use your own domain instead, add it
under **Settings > Pages > Custom domain** and set `OLLAMA_ORIGINS` to that
domain's origin.

## Building

```bash
./build.sh
```

The output is `dist/site.tar.gz`, built from `src/` and packed flat. The build
fails if `index.html` references a local file that is not in `src/`, if the
tests in `test/` fail against the built `space.js`, or if the tarball holds
anything other than the four site files. It needs `node` for the tests; run them
alone with `node --test test/*.cjs`.

## Releasing

`.github/workflows/release.yml` builds the tarball on every `v*` tag and attaches
it to a new release for that tag; it never replaces an existing release. Spaces
always deploy the latest release.
