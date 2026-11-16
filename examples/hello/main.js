// Glint kit — the smallest app: a button that asks for text (own on-screen keyboard), a row of cards that
// open the player, focus moved by the remote. Everything here comes from ../../kit.
/* global HELLO_SELFTEST */
import { createFocus } from '../../kit/focus.js';
import { KEY, registerMediaKeys, exitApp, fit } from '../../kit/platform.js';
import { rowHTML, scrollTrack, styleOf } from '../../kit/row.js';
import { ask, askKey } from '../../kit/keyboard.js';
import { createPlayer } from '../../kit/player.js';
import { createStore } from '../../kit/store.js';
import { $, $$, esc } from '../../kit/util.js';
import { markKey } from '../../kit/idle.js';
import { reporter, wait } from '../../kit/selftest.js';

const store = createStore('hello.');
const tv = $('#tv');

// public test streams (HLS)
const row = {
  title: 'Тестові відео',
  style: 'wide',
  items: [
    { id: 'bbb', title: 'Big Buck Bunny', meta: 'HLS · test-streams.mux.dev', url: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8' },
    { id: 'bipbop', title: 'BipBop', meta: 'HLS · Apple', url: 'https://devstreaming-cdn.apple.com/videos/streaming/examples/bipbop_16x9/bipbop_16x9_variant.m3u8' },
  ],
};

tv.innerHTML = '<div class="hello"><h1>Glint kit</h1>' +
  '<p class="said">' + esc(store.load('text', '') ? 'Ви ввели: ' + store.load('text', '') : 'Тут з’явиться введений текст') + '</p>' +
  '<div class="btns" data-zone="btns"><span class="btn">Ввести текст</span></div>' +
  rowHTML('videos', row) + '</div><div class="toast"><span></span></div>';

const player = createPlayer(tv);
const focus = createFocus();
const track = {};

function toast(text) {
  const el = $('.toast', tv);
  $('span', el).textContent = text;
  el.classList.add('on');
  setTimeout(() => el.classList.remove('on'), 2500);
}

function askText() {
  return ask('Напишіть щось', store.load('text', ''), 'наприклад, https://…').then((t) => {
    focus.refresh();
    if (t == null) return null;
    store.save('text', t);
    $('.said', tv).textContent = 'Ви ввели: ' + t;
    toast('Збережено');
    return t;
  });
}

focus.set([
  { id: 'btns', dir: 'h', items: () => $$('.btns .btn', tv), onEnter: askText },
  {
    id: 'videos', dir: 'h',
    items: () => $$('[data-zone="videos"] .card', tv),
    onFocus: (i) => scrollTrack($('[data-zone="videos"]', tv), i, track, styleOf(row)),
    onEnter: (i) => player.play({ url: row.items[i].url, title: row.items[i].title, sub: row.items[i].meta }),
  },
], 'btns');

function press(a) {
  markKey();
  if (player.open) { player.key(a); return; }
  if (a === 'enter') focus.enter();
  else if (a === 'back') exitApp();
  else if (a === 'rew' || a === 'ff') focus.move(a === 'rew' ? 'left' : 'right');
  else if (a !== 'playpause') focus.move(a);
}
document.addEventListener('keydown', (e) => {
  if (askKey(e)) { e.preventDefault(); markKey(); return; }   // the keyboard takes every key while it is open
  const a = KEY[e.keyCode];
  if (!a) return;
  e.preventDefault();
  press(a);
});

registerMediaKeys();
fit(tv);
window.addEventListener('resize', () => fit(tv));

// self-test build only (HELLO_SELFTEST=<report url>): type a word, play a stream for a few seconds, report
if (HELLO_SELFTEST) {
  setTimeout(async () => {
    const send = reporter(HELLO_SELFTEST, 'hello-selftest');
    send('start', { avplay: !!(window.webapis && window.webapis.avplay), cards: $$('.card', tv).length });
    press('enter');                                  // «Ввести текст»
    await wait(600);
    askKey({ keyCode: 13 });                         // the first letter key («й» / «q»)
    askKey({ keyCode: 49, key: '1' });               // a digit as from the remote
    const typed = ($('.kb-text') || {}).textContent;
    for (let i = 0; i < 7; i++) askKey({ keyCode: 40 });
    for (let i = 0; i < 6; i++) askKey({ keyCode: 39 });
    askKey({ keyCode: 13 });                         // «Готово»
    await wait(500);
    send('keyboard', { typed, closed: !$('.ask'), said: $('.said', tv).textContent });
    press('down');                                   // to the row
    press('enter');                                  // play the first stream
    for (let i = 0; i < 15 && !(player.state() && player.state().pos > 2); i++) await wait(1000);
    send('player', player.state());
    press('back');
    await wait(800);
    send('done', { playerOpen: player.open });
  }, 3000);
}
