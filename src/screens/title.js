import { extensions, contextFor, problem } from '../ext/registry.js';
import { load, save } from '../store.js';
import { loadPictures } from '../../kit/row.js';
import { esc, $, $$, translateY } from '../../kit/util.js';
import { touch, isFav, toggleFav } from '../library.js';
import { picOf } from '../../kit/color.js';

// The title page: what the row card knew at once, then details from the first extension that has them.
// For series: seasons, ranges of 20 when a season is longer, episodes; it opens on the next unwatched one.
// «Source», «Voice» and «Quality» chips choose where to play from; Play and Enter on an episode open the player.
//
// Extension API used here (all optional):
//   details(item, ctx)          → Promise<{ desc, year, genres[], runtime, rating, cast[], director, original, imdb, kp, lang,
//                                           backdrop, seasons: [{ n, count }] } | null>
//   episodes(item, season, ctx) → Promise<[{ n, name, runtime, still }]>
//   sources(item, ctx, onUpd?)  → Promise<[{ id, name, url?, note? }]>
//   play(item, sourceId, { season, episode, voice, quality, sourceUrl }, ctx)
//                               → Promise<{ url, reserve?, qualities?, quality?, voices?, voice?, subtitles? }>
//   syncProgress(item, prog, ctx) / syncFav(item, on, ctx)
//
// deps: { focus, bg, toast, player, section }

const RANGE = 20;
const PLAY_ICON = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5l13 7.5-13 7.5z"/></svg>';
const PLUS_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
const CHECK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l5 5 9-10"/></svg>';

function firstAnswer(method, args) {
  const exts = extensions().filter((e) => typeof e[method] === 'function');
  let p = Promise.resolve(null);
  exts.forEach((e) => {
    p = p.then((got) => got || Promise.resolve().then(() => e[method].apply(e, args.concat([contextFor(e)])))
      .catch((err) => { problem((e.name || e.id) + ' ' + method + ': ' + (err && err.message || err)); return null; }));
  });
  return p;
}

function mapSourceList(e, list) {
  return (list || []).map((s) => ({ ext: e, id: s.id, name: s.name, url: s.url || '', note: s.note || '' }));
}

function allSources(item, onUpdate) {
  const exts = extensions().filter((e) => typeof e.sources === 'function');
  const byExt = exts.map(() => []);
  return Promise.all(exts.map((e, idx) => Promise.resolve().then(() => e.sources(item, contextFor(e), (partial) => {
    byExt[idx] = mapSourceList(e, partial);
    if (onUpdate) onUpdate([].concat.apply([], byExt));
  }))
    .then((list) => {
      byExt[idx] = mapSourceList(e, list);
      return byExt[idx];
    })
    .catch((err) => { problem((e.name || e.id) + ' sources: ' + (err && err.message || err)); return []; })))
    .then((lists) => [].concat.apply([], lists));
}

function syncExts(method, args) {
  extensions().forEach((e) => {
    if (typeof e[method] === 'function') {
      Promise.resolve().then(() => e[method].apply(e, args.concat([contextFor(e)]))).catch((err) => {
        problem((e.name || e.id) + ' ' + method + ': ' + (err && err.message || err));
      });
    }
  });
}

function metaLine(it, d) {
  const parts = [];
  if (d && d.genres && d.genres.length) parts.push(d.genres.slice(0, 3).join(', '));
  else if (it.genre) parts.push(it.genre);
  const year = (d && d.year) || it.year;
  if (year) parts.push(year);
  if (d && d.runtime) parts.push(Math.floor(d.runtime / 60) ? Math.floor(d.runtime / 60) + ' год ' + (d.runtime % 60) + ' хв' : d.runtime + ' хв');
  if (d && d.rating) parts.push('★ ' + String(Math.round(d.rating * 10) / 10).replace('.', ','));
  return parts.join(' · ');
}

export function createTitle(root, item, deps) {
  const saved = () => load('progress', {})[item.id] || null;   // { s, e, pos, dur }
  let progress = saved();
  let d = null;
  let season = progress && progress.s || 1;
  let range = 0;
  let eps = [];
  let sources = null;         // null — not loaded yet
  let src = load('src.' + item.id, 0);
  let voices = [];
  let voice = load('voice.' + item.id, null);
  let qualities = [];
  let quality = load('qual.' + item.id, null);

  const seriesSeasons = () => (d && d.seasons ? d.seasons.filter((s) => s.count > 0) : []);
  const isSeries = () => !!(item.tmdb && item.tmdb.type === 'tv') || seriesSeasons().length > 0;

  function watchLabel() {
    if (!isSeries()) return progress && progress.pos > 60000 ? 'Продовжити' : 'Дивитися';
    return progress ? 'Продовжити С' + progress.s + ' Е' + progress.e : 'Дивитися С1 Е1';
  }
  function srcLabel() {
    if (sources === null) return 'Джерела: шукаю…';
    if (!sources.length) return 'Джерел нема';
    const s = sources[src % sources.length];
    return 'Джерело: ' + s.name + (s.note ? ' (' + s.note + ')' : '');
  }

  function draw() {
    const seasons = seriesSeasons();
    root.innerHTML = '<div class="tscroll">' +
      '<section class="thead" data-zone="tbtn"><div class="t-body">' +
        '<h1' + (item.title.length > 22 ? ' class="long"' : '') + '>' + esc(item.title) + '</h1>' +
        '<div class="meta">' + esc(metaLine(item, d)) + '</div>' +
        '<div class="desc">' + esc((d && d.desc) || item.desc || (d ? '' : 'Завантаження…')) + '</div>' +
        '<div class="btns"><span class="btn">' + PLAY_ICON + esc(watchLabel()) + '</span><span class="btn round">' + (isFav(item.id) ? CHECK_ICON : PLUS_ICON) + '</span></div>' +
      '</div>' +
      (d && ((d.cast && d.cast.length) || d.director) ? '<div class="t-side">' +
        (d.cast && d.cast.length ? '<p><span>У ролях</span><br>' + esc(d.cast.slice(0, 4).join(', ')) + '</p>' : '') +
        (d.director ? '<p><span>' + (isSeries() ? 'Автори' : 'Режисер') + '</span><br>' + esc(d.director) + '</p>' : '') + '</div>' : '') +
      '</section>' +
      '<section class="tsec" data-zone="tsrc"><span class="chip" data-kind="src">' + esc(srcLabel()) + ' ▾</span>' +
        (voices.length ? '<span class="chip" data-kind="voice">Озвучка: ' + esc(voice || voices[0]) + ' ▾</span>' : '') +
        (qualities.length > 1 ? '<span class="chip" data-kind="qual">Якість: ' + esc(quality || qualities[0].label) + ' ▾</span>' : '') + '</section>' +
      (seasons.length ? '<section class="tsec" data-zone="tseason">' + seasons.map((s) =>
        '<span class="chip' + (s.n === season ? ' cur' : '') + '">Сезон ' + s.n + '</span>').join('') + '</section>' +
        '<section class="tsec" data-zone="trange"></section>' +
        '<section class="row tsec-eps" data-zone="teps"><div class="track"></div></section>' : '') +
      '</div>';
    if (seasons.length) drawEpisodes();
    lastY = null;
    layout();
  }

  function ranges() {
    const out = [];
    for (let i = 0; i < eps.length; i += RANGE) out.push(eps.slice(i, i + RANGE));
    return out;
  }

  const epTrack = { first: 0 };
  function drawEpisodes() {
    const rs = ranges();
    const rangeEl = $('[data-zone="trange"]', root);
    if (rangeEl) {
      rangeEl.innerHTML = rs.length > 1 ? rs.map((r, i) =>
        '<span class="chip' + (i === range ? ' cur' : '') + '">' + r[0].n + '–' + r[r.length - 1].n + '</span>').join('') : '';
      rangeEl.style.display = rs.length > 1 ? '' : 'none';
    }
    const track = $('[data-zone="teps"] .track', root);
    if (!track) return;
    const list = rs[range] || [];
    track.innerHTML = list.length ? list.map((e) => {
      const watched = progress && (season < progress.s || (season === progress.s && e.n < progress.e));
      return '<div class="card ep"><div class="thumb"><i class="pic" data-src="' + esc(e.still || '') + '"></i><i class="ep-scrim"></i>' +
        (watched ? '<span class="check">✓</span>' : '') + '<span class="epnum">' + e.n + '</span></div>' +
        '<div class="cap"><b>' + esc(e.name || 'Серія ' + e.n) + '</b><span>' + esc(e.runtime ? e.runtime + ' хв' : '') + '</span></div></div>';
    }).join('') : '<div class="t-empty">' + (eps.length ? '' : 'Серії завантажуються…') + '</div>';
    loadPictures($('[data-zone="teps"]', root), 0, 6);
    epTrack.first = 0; epTrack.applied = false;
    translateX(track, 0);
  }

  function loadSeason(n, focusEp) {
    season = n;
    range = 0;
    eps = [];
    drawEpisodes();
    return firstAnswer('episodes', [item, n]).then((list) => {
      if (season !== n) return;
      eps = list && list.length ? list : fallbackEpisodes(n);
      let k = -1;
      if (focusEp) k = eps.findIndex((e) => e.n === focusEp);
      if (k >= 0) range = Math.floor(k / RANGE);
      drawEpisodes();
      if (k >= 0) deps.focus.focus('teps', k % RANGE);
      else deps.focus.refresh();
    });
  }
  // without an extension that knows episodes: numbers only, as many as the season has
  function fallbackEpisodes(n) {
    const s = seriesSeasons().find((x) => x.n === n);
    const out = [];
    for (let i = 1; i <= (s ? s.count : 0); i++) out.push({ n: i });
    return out;
  }

  // vertical position: the header stays until the focus goes below it
  let lastY = null;
  function layout() {
    const zone = deps.focus.zone();
    let y = 0;
    if (zone && zone !== 'tbtn' && zone !== 'tsrc') {
      const sec = $('[data-zone="' + zone + '"]', root);
      if (sec) y = Math.min(0, 1030 - (sec.offsetTop + sec.offsetHeight));
    }
    if (y !== lastY) { lastY = y; translateY($('.tscroll', root), y); }
  }

  function subLine(s, source) {
    return (s ? 'Сезон ' + s + ', серія ' + eNum(s) + ' · ' : '') + source.name + (voice ? ' · ' + voice : '');
  }
  let curEp = 0;
  function eNum() { return curEp; }

  // ── playing ──
  function play(s, e) {
    if (!sources || !sources.length) {
      deps.toast(sources === null ? 'Джерела ще шукаються…' : 'Нема джерел: підключіть розширення з джерелами (Lampac)');
      return;
    }
    curEp = e;
    const source = sources[src % sources.length];
    deps.toast('Відкриваю: ' + source.name + (s ? ' · С' + s + ' Е' + e : ''));
    Promise.resolve().then(() => source.ext.play(item, source.id, { season: s, episode: e, voice, quality, sourceUrl: source.url }, contextFor(source.ext)))
      .then((r) => {
        if (!r || !r.url) { deps.toast(source.name + ': нічого не знайшлось — спробуйте інше джерело'); return; }
        if (r.voices && r.voices.length) { voices = r.voices; if (!voice || voices.indexOf(voice) < 0) voice = r.voice || voices[0]; }
        if (r.qualities && r.qualities.length) { qualities = r.qualities; quality = r.quality || qualities[0].label; }
        touch(item, deps.section);   // → «Продовжити перегляд» in its section
        const start = s ? (progress && progress.s === s && progress.e === e ? progress.pos || 0 : 0) : (progress ? progress.pos || 0 : 0);
        const nx = s ? nextEpisode(s, e) : null;
        return deps.player.play({
          url: r.url,
          reserve: r.reserve || '',
          title: item.title,
          sub: (s ? 'Сезон ' + s + ', серія ' + e + ' · ' : '') + source.name + (voice ? ' · ' + voice : ''),
          start: start > 60000 ? start - 5000 : 0,
          next: nx ? (nx.s === s ? 'Серія ' + nx.e : 'Сезон ' + nx.s) : null,
          qualities: qualities,
          quality: quality,
          voices: voices,
          voice: voice,
          subtitles: r.subtitles || [],
          onVoice: (nextVoice) => {
            voice = nextVoice;
            save('voice.' + item.id, voice);
            return source.ext.play(item, source.id, { season: s, episode: e, voice: nextVoice, quality, sourceUrl: source.url }, contextFor(source.ext))
              .then((nr) => {
                if (!nr || !nr.url) return null;
                if (nr.qualities && nr.qualities.length) { qualities = nr.qualities; quality = nr.quality || quality; }
                return Object.assign({}, nr, { sub: subLine(s, source) });
              });
          },
        }).then((res) => {
          // «next episode» in the player: this one counts as watched and the next one starts
          remember(s, e, res.next ? { pos: 1, dur: 1 } : res);
          if (res.next && nx) play(nx.s, nx.e);
        });
      })
      .catch((err) => { problem(source.name + ' play: ' + (err && err.message || err)); deps.toast(source.name + ': ' + (err && err.message || err)); });
  }
  function nextEpisode(s, e) {
    const seasons = seriesSeasons();
    const cur = seasons.find((x) => x.n === s);
    const count = cur ? cur.count : (eps.length && season === s ? eps[eps.length - 1].n : 0);
    if (e < count) return { s, e: e + 1 };
    const later = seasons.filter((x) => x.n > s).sort((a, b) => a.n - b.n)[0];
    return later ? { s: later.n, e: 1 } : null;
  }
  function remember(s, e, res) {
    const all = load('progress', {});
    const done = res.dur > 0 && res.pos / res.dur > 0.92;
    if (s) {
      const eCount = (eps.length && season === s) ? eps[eps.length - 1].n : e;
      all[item.id] = done ? (e < eCount ? { s, e: e + 1, pos: 0, dur: 0, updated: Date.now() } : { s: s + 1, e: 1, pos: 0, dur: 0, updated: Date.now() })
        : { s, e, pos: res.pos, dur: res.dur, updated: Date.now() };
    } else {
      all[item.id] = done ? { pos: 0, dur: res.dur, done: true, updated: Date.now() } : { pos: res.pos, dur: res.dur, updated: Date.now() };
    }
    save('progress', all);
    progress = all[item.id];
    syncExts('syncProgress', [item, progress]);
    draw();
    deps.focus.refresh();
  }

  const zones = [
    {
      id: 'tbtn', dir: 'h',
      items: () => $$('.thead .btn', root),
      onFocus: layout,
      onEnter: (i) => {
        if (i !== 0) {
          const fav = toggleFav(item, deps.section);
          syncExts('syncFav', [item, fav]);
          deps.toast(fav ? 'Додано в «Моє»' : 'Прибрано з «Мого»');
          draw();
          deps.focus.focus('tbtn', 1);
          return;
        }
        if (isSeries()) play(progress ? progress.s : 1, progress ? progress.e : 1);
        else play(0, 0);
      },
    },
    {
      id: 'tsrc', dir: 'h',
      items: () => $$('[data-zone="tsrc"] .chip', root),
      onFocus: layout,
      onEnter: (i) => {
        const chip = $$('[data-zone="tsrc"] .chip', root)[i];
        const kind = chip && chip.getAttribute('data-kind');
        if (kind === 'src' && sources && sources.length > 1) {
          src = (src + 1) % sources.length;
          save('src.' + item.id, src);
          voices = []; voice = null;
          qualities = []; quality = null;
        } else if (kind === 'voice' && voices.length > 1) {
          voice = voices[(voices.indexOf(voice) + 1) % voices.length];
          save('voice.' + item.id, voice);
        } else if (kind === 'qual' && qualities.length > 1) {
          const k = qualities.findIndex((q) => q.label === quality);
          quality = qualities[(k + 1) % qualities.length].label;
          save('qual.' + item.id, quality);
        }
        draw();
        deps.focus.focus('tsrc', i);
      },
    },
    {
      id: 'tseason', dir: 'h',
      items: () => $$('[data-zone="tseason"] .chip', root),
      onFocus: (i) => {
        layout();
        const s = seriesSeasons()[i];
        if (s && s.n !== season) {
          $$('[data-zone="tseason"] .chip', root).forEach((c, k) => c.classList.toggle('cur', k === i));
          loadSeason(s.n);
        }
      },
    },
    {
      id: 'trange', dir: 'h',
      items: () => $$('[data-zone="trange"] .chip', root),
      onFocus: (i) => { layout(); if (i !== range) { range = i; drawEpisodes(); } },
    },
    {
      id: 'teps', dir: 'h',
      items: () => $$('[data-zone="teps"] .card', root),
      onFocus: (i) => {
        layout();
        const sec = $('[data-zone="teps"]', root);
        const first = Math.max(0, i - 3);
        if (first !== epTrack.first || !epTrack.applied) {
          epTrack.first = first; epTrack.applied = true;
          translateX($('.track', sec), -first * 364);
        }
        loadPictures(sec, first, first + 8);
      },
      onEnter: (i) => { const e = (ranges()[range] || [])[i]; if (e) play(season, e.n); },
    },
  ];

  deps.bg.set(item.backdrop || picOf(item), true);
  draw();
  firstAnswer('details', [item]).then((got) => {
    if (!root.firstChild) return null;
    d = got || { desc: item.desc || '' };
    // what sources need to find the title: original name, year, IMDb id, KinoPoisk id, language
    ['original', 'imdb', 'kp', 'lang'].forEach((k) => { if (d[k]) item[k] = d[k]; });
    if (d.year) item.year = d.year;
    if (d.backdrop) deps.bg.set(d.backdrop, true);
    draw();
    const seasons = seriesSeasons();
    if (seasons.length) {
      const start = seasons.find((s) => s.n === season) ? season : seasons[0].n;
      loadSeason(start, progress && progress.s === start ? progress.e : 1);
    }
    deps.focus.refresh();
    return allSources(item, (partial) => {
      if (!root.firstChild) return;
      sources = partial || [];
      if (src >= sources.length) src = 0;
      const chip = $('[data-zone="tsrc"] .chip[data-kind="src"]', root);
      if (chip) chip.textContent = srcLabel() + ' ▾';
    });
  }).then((list) => {
    if (!list || !root.firstChild) return;
    sources = list;
    if (src >= sources.length) src = 0;
    const z = deps.focus.zone();
    const i = deps.focus.index(z);
    draw();
    deps.focus.focus(z, i);
  });

  return { zones };
}

function translateX(el, x) {
  const v = 'translate3d(' + x + 'px,0,0)';
  el.style.webkitTransform = v;
  el.style.transform = v;
}
