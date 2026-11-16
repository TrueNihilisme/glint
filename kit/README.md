# Glint kit

The reusable part of Glint: what any app for a 2018 Samsung TV (Tizen 4.0, Chromium 56) needs, already
measured on such a TV. Plain ES modules, bundled by esbuild for `chrome56`; no framework, no dependencies
besides esbuild for the build.

The smallest app made with it: [`examples/hello`](../examples/hello) — a button that asks for text, a row of
video cards, the player.

## Modules

| File | What | API |
|---|---|---|
| `focus.js` | one focus for the screen: zones (rows / columns), remembered positions | `createFocus()` → `set(zones, startId)`, `move(dir)`, `enter()`, `focus(id, i)`, `zone()`, `index(id)`, `refresh()`; a zone is `{ id, dir: 'h'\|'v', items(), onFocus?(i, el), onEnter?(i, el), onEdge?(step) }` |
| `platform.js` | remote keys, Tizen calls, fitting 1920×1080 into a desktop window | `KEY` (keyCode → `left/right/up/down/enter/back/playpause/rew/ff`), `registerMediaKeys()`, `exitApp()`, `fit(root)`, `isTizen` |
| `row.js` | a row of cards (`wide` 400×225, `poster` 248×372, `square`, `channel`), pictures loaded in portions | `rowHTML(id, { title, style, items: [{ title, meta?, card? }] })`, `scrollTrack(section, i, state, style)`, `loadPictures(section, from, to)`, `styleOf(row)`, `visibleCount(style)` |
| `keyboard.js` | a text prompt with an own on-screen keyboard (Ukrainian / English / symbols, Shift, http:// / https://, digits from the remote) | `ask(title, value, placeholder, { secret, layout })` → `Promise<string \| null>`; `askKey(keyEvent)` — call it first in your keydown handler, it returns `true` while the prompt is open |
| `player.js` | full-screen player: AVPlay on the TV, `<video>` elsewhere; a panel with a progress bar and scrubbing, buttons, audio / subtitle tracks, «next», music queues | `createPlayer(root)` → `play({ url, title, sub, start, next })` → `Promise<{ pos, dur, next }>`, `play({ queue, index })`, `key(action)`, `open`, `state()` |
| `color.js` | a calm background colour from a picture (92-px copy, 8×12 canvas) | `pictureColor(url)` → `Promise<[r, g, b] \| null>`, `picOf(item)` |
| `idle.js` | «the remote has been quiet» — for background work | `markKey()` on every key, `whenIdle(fn, quietMs)` |
| `store.js` | localStorage that never throws | `createStore(prefix)` → `{ load(key, def), save(key, value) }` |
| `util.js` | small DOM helpers | `$`, `$$`, `esc`, `cssUrl`, `translateY` |
| `selftest.js` | let the app drive the remote on the TV and report frame times | `measure(ms)`, `run(press, keys, every, ms)`, `reporter(url, ev)`, `addCss(id, css)`, `wait`, `mem` |
| `kit.css` | the TV root (`#tv`), rows and cards with a glass rim, toast, keyboard, player | load it first, your app's CSS after it |
| `build.mjs` | JS → one IIFE for chrome56, CSS joined, `config.xml` filled in, `.wgt`, install with `apps2samsung-cli` | `buildApp({ name, entry, html, css, icon, config, version, define, dev, wgt, install })` |

## An app

```js
import { createFocus } from '<kit>/focus.js';
import { KEY } from '<kit>/platform.js';
import { askKey } from '<kit>/keyboard.js';
import { createPlayer } from '<kit>/player.js';

const player = createPlayer(document.getElementById('tv'));
const focus = createFocus();
focus.set([/* zones */], 'first');

document.addEventListener('keydown', (e) => {
  if (askKey(e)) { e.preventDefault(); return; }    // the on-screen keyboard first
  const a = KEY[e.keyCode];
  if (!a) return;
  e.preventDefault();
  if (player.open) player.key(a);
  else if (a === 'enter') focus.enter();
  else focus.move(a);
});
```

The page needs `<div id="tv">` and, for the TV APIs, `<script src="$WEBAPIS/webapis/webapis.js">` before the bundle.
On the TV the app must ship as a `.wgt` with its own files: a page loaded from a server has no AVPlay and cannot
reach other sites (measured, see [`docs/CHROMIUM56.md`](../docs/CHROMIUM56.md)).

## Rules it follows (all measured on a Tizen 4 TV)

- animate only `transform` and `opacity`; never a `box-shadow`;
- pictures at the size they are shown; layers (`will-change`) only near the focus;
- a full-screen layer at `opacity: 0` still costs — hide it with `visibility: hidden`;
- background work only while the remote is quiet (`whenIdle`).
