import { extensions, contextFor, problem } from '../ext/registry.js';
import { load, save } from '../store.js';
import { loadPictures } from '../../kit/row.js';
import { esc, $, $$, translateY } from '../../kit/util.js';
import { touch, isFav, toggleFav } from '../library.js';
import { picOf } from '../../kit/color.js';

// The title page: framed hero card with logo/title, quality & runtime meta, CTA, inline source/voice,
// watched summary; below it a single filter bar with smoked-glass dropdown popovers; below that 4-wide
// episode cards visible above the fold on 1920x1080.
//
// Extension API used here (all optional):
//   details(item, ctx)          → Promise<{ desc, logo, year, genres[], runtime, rating, cast[], director, original, imdb, kp, lang,
//                                           backdrop, seasons: [{ n, count }] } | null>
//   episodes(item, season, ctx) → Promise<[{ n, name, runtime, still }]>
//   sources(item, ctx, onUpd?)  → Promise<[{ id, name, url?, note? }]>
//   play(item, sourceId, { season, episode, voice, quality, sourceUrl }, ctx)
//                               → Promise<{ url, reserve?, qualities?, quality?, voices?, voice?, subtitles? }>
//   syncProgress(item, prog, ctx) / syncFav(item, on, ctx)
//
// deps: { focus, bg, toast, player, section }

const RANGE = 20;
const EP_STEP = 456;         // 424px wide card + 32px right margin
const POP_STEP = 66;         // 62px popover item + 4px bottom margin
const POP_VISIBLE = 6;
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
  return (list || []).map((s) => ({
    ext: e, id: s.id, name: s.name, url: s.url || '', note: s.note || '', torrent: !!s.torrent,
  }));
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

function qualityBadge(q, sourceName) {
  const match = (s) => {
    const v = String(s || '');
    if (/(?:^|[^a-z0-9])(4k|2160p?|uhd)(?:$|[^a-z0-9])/i.test(v)) return '4K';
    if (/(?:^|[^a-z0-9])(1080p?|fhd|fullhd)(?:$|[^a-z0-9])/i.test(v)) return 'FHD';
    if (/(?:^|[^a-z0-9])(720p?|hd)(?:$|[^a-z0-9])/i.test(v)) return 'HD';
    if (/(?:^|[^a-z0-9])(480p?|360p?|sd)(?:$|[^a-z0-9])/i.test(v)) return 'SD';
    return '';
  };
  return match(q) || match(sourceName);
}

function fmtRuntime(min) {
  const m = parseInt(min, 10);
  if (!m || m <= 0) return '';
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return (h < 10 ? '0' : '') + h + ':' + (mm < 10 ? '0' : '') + mm;
}

function pad2(n) { return (n < 10 ? '0' : '') + n; }

export function createTitle(root, item, deps) {
  const saved = () => load('progress', {})[item.id] || null;   // { s, e, pos, dur }
  let progress = saved();
  let d = null;
  let season = progress && progress.s || 1;
  let range = 0;
  let eps = [];
  let sources = null;         // null — not loaded yet (online balancers)
  let torrents = [];          // torrent releases (TorrServer)
  let lastTorrent = null;
  let src = load('src.' + item.id, 0);
  let voices = [];
  let voice = load('voice.' + item.id, null);
  let qualities = [];
  let quality = load('qual.' + item.id, null);
  let pop = null;             // open dropdown state: { kind, chipIdx, items, scroll }

  const seriesSeasons = () => (d && d.seasons ? d.seasons.filter((s) => s.count > 0) : []);
  const isSeries = () => !!(item.tmdb && item.tmdb.type === 'tv') || seriesSeasons().length > 0;

  function activeSource() {
    if (!sources || !sources.length) return null;
    return sources[src % sources.length];
  }
  function activeBadge() {
    const s = activeSource();
    const qLabel = quality && quality !== 'Авто' ? quality : (qualities[0] && qualities[0].label !== 'Авто' ? qualities[0].label : '');
    return qualityBadge(qLabel, s ? ((s.name || '') + ' ' + (s.note || '')) : '');
  }
  function srcText() {
    if (sources === null) return 'Шукаю…';
    if (!sources.length) return 'Нема джерел';
    const s = activeSource();
    return s.name + (s.note ? ' (' + s.note + ')' : '');
  }
  function srcInfoText() {
    const s = activeSource();
    if (!s) return sources === null ? 'Пошук джерел…' : (torrents.length ? 'Торенти: ' + torrents.length : '');
    const v = voice || (voices[0] || '');
    return s.name + (v ? ' · ' + v : '');
  }
  function torrGroupInner() {
    if (!torrents.length) return '';
    return '<span class="t-lbl">ТОРЕНТИ</span><span class="chip" data-kind="torr">' +
      esc(String(torrents.length)) + '<i class="chip-v">▾</i></span>';
  }
  function watchLabel() {
    if (!isSeries()) return progress && progress.pos > 60000 ? 'Продовжити' : 'Дивитися';
    return progress ? 'Продовжити · S' + progress.s + ' E' + progress.e : 'Дивитися · S1 E1';
  }
  function watchedSummary() {
    const seasons = seriesSeasons();
    if (!seasons.length) return '';
    const curS = seasons.find((s) => s.n === season);
    const total = eps.length || (curS ? curS.count : 0);
    if (!total) return '';
    const doneCount = progress
      ? (season < progress.s ? total : season === progress.s ? Math.min(total, Math.max(0, progress.e - 1)) : 0)
      : 0;
    return 'Переглянуто ' + doneCount + ' з ' + total + ' · залишилось ' + Math.max(0, total - doneCount);
  }
  function ranges() {
    const out = [];
    for (let i = 0; i < eps.length; i += RANGE) out.push(eps.slice(i, i + RANGE));
    return out;
  }
  function srcChipInner() {
    const badge = activeBadge();
    return (badge ? '<b class="chip-b">' + esc(badge) + '</b>' : '') + esc(srcText()) + '<i class="chip-v">▾</i>';
  }
  function metaHtml() {
    const parts = [];
    const badge = activeBadge();
    if (badge) parts.push('<span class="t-qbadge">' + esc(badge) + '</span>');
    if (d && d.rating) parts.push('<span class="t-mitem"><b class="t-star">★</b> ' + esc(String(Math.round(d.rating * 10) / 10)) + '</span>');
    const year = (d && d.year) || item.year;
    if (year) parts.push('<span class="t-mitem">' + esc(year) + '</span>');
    const rt = fmtRuntime(d && d.runtime);
    if (rt) parts.push('<span class="t-mitem">' + esc(rt) + '</span>');
    const gText = (d && d.genres && d.genres.length) ? d.genres.slice(0, 3).join(', ') : (item.genre || '');
    if (gText) parts.push('<span class="t-mitem t-mgenre">' + esc(gText) + '</span>');
    return parts.join('');
  }
  function rangeGroupInner(rs) {
    if (!rs || rs.length <= 1) return '';
    const r = rs[range] || rs[0];
    return '<span class="t-lbl">СЕРІЇ</span><span class="chip" data-kind="range">' +
      esc(r[0].n + '–' + r[r.length - 1].n) + '<i class="chip-v">▾</i></span>';
  }
  function creditsHtml(seasons) {
    if (seasons.length || !d || (!(d.cast && d.cast.length) && !d.director)) return '';
    return '<section class="t-credits">' +
      (d.director ? '<div class="t-cred-item"><span>Режисер</span><b>' + esc(d.director) + '</b></div>' : '') +
      (d.cast && d.cast.length ? '<div class="t-cred-item t-cred-cast"><span>У ролях</span><b>' + esc(d.cast.slice(0, 5).join(', ')) + '</b></div>' : '') +
      '</section>';
  }

  function draw() {
    const seasons = seriesSeasons();
    const rs = ranges();
    const bgUrl = String((d && d.backdrop) || item.backdrop || '').replace('/t/p/original/', '/t/p/w1280/').replace(/["\\]/g, '');
    const titleHtml = (d && d.logo)
      ? '<img class="t-logo" src="' + esc(d.logo) + '" alt="' + esc(item.title) + '"><h1 class="t-sr">' + esc(item.title) + '</h1>'
      : '<h1 class="t-h1' + (item.title.length > 22 ? ' long' : '') + '">' + esc(item.title) + '</h1>';
    const progText = watchedSummary();
    root.innerHTML = '<div class="tscroll">' +
      '<section class="t-hero" data-zone="tbtn">' +
        '<div class="t-hero-bg"' + (bgUrl ? ' style="background-image:url(\'' + esc(bgUrl) + '\')"' : '') + '></div>' +
        '<div class="t-hero-scrim"></div><div class="t-hero-rim"></div>' +
        '<div class="t-body">' +
          titleHtml +
          '<div class="t-meta">' + metaHtml() + '</div>' +
          '<div class="t-desc">' + esc((d && d.desc) || item.desc || (d ? '' : 'Завантаження…')) + '</div>' +
          '<div class="t-actions">' +
            '<span class="btn">' + PLAY_ICON + esc(watchLabel()) + '</span>' +
            '<span class="btn round">' + (isFav(item.id) ? CHECK_ICON : PLUS_ICON) + '</span>' +
            '<span class="t-srcinfo">' + esc(srcInfoText()) + '</span>' +
          '</div>' +
          (seasons.length ? '<div class="t-prog">' + esc(progText) + '</div>' : '') +
        '</div>' +
      '</section>' +
      '<section class="t-bar" data-zone="tsrc">' +
        '<span class="t-grp"><span class="t-lbl">ДЖЕРЕЛО</span><span class="chip" data-kind="src">' + srcChipInner() + '</span></span>' +
        '<span class="t-grp" data-grp="torr"' + (torrents.length ? '' : ' style="display:none"') + '>' + torrGroupInner() + '</span>' +
        (seasons.length ? '<span class="t-grp"><span class="t-lbl">СЕЗОН</span><span class="chip" data-kind="season">Сезон ' + season + '<i class="chip-v">▾</i></span></span>' : '') +
        (voices.length ? '<span class="t-grp"><span class="t-lbl">ПЕРЕКЛАД</span><span class="chip" data-kind="voice">' + esc(voice || voices[0]) + '<i class="chip-v">▾</i></span></span>' : '') +
        '<span class="t-grp" data-grp="range"' + (rs.length > 1 ? '' : ' style="display:none"') + '>' + rangeGroupInner(rs) + '</span>' +
        (qualities.length > 1 ? '<span class="t-grp"><span class="t-lbl">ЯКІСТЬ</span><span class="chip" data-kind="qual">' + esc(quality || qualities[0].label) + '<i class="chip-v">▾</i></span></span>' : '') +
      '</section>' +
      creditsHtml(seasons) +
      (seasons.length ? '<section class="row tsec-eps" data-zone="teps"><div class="track"></div></section>' : '') +
      '</div>';

    const logoImg = $('.t-logo', root);
    if (logoImg) {
      logoImg.onerror = () => {
        if (logoImg.parentNode) logoImg.parentNode.removeChild(logoImg);
        const h1 = $('.t-sr', root);
        if (h1) h1.className = 't-h1' + (item.title.length > 22 ? ' long' : '');
      };
    }

    if (seasons.length) drawEpisodes();
    lastY = null;
    layout();
  }

  const epTrack = { first: 0 };
  function drawEpisodes() {
    const rs = ranges();
    const rangeGrp = $('[data-grp="range"]', root);
    if (rangeGrp) {
      const hasFocusedRange = !!(rangeGrp.querySelector && rangeGrp.querySelector('.chip.focus'));
      if (rs.length > 1) {
        if (!hasFocusedRange) rangeGrp.innerHTML = rangeGroupInner(rs);
        else {
          const ch = $('.chip', rangeGrp);
          const r = rs[range] || rs[0];
          if (ch) ch.innerHTML = esc(r[0].n + '–' + r[r.length - 1].n) + '<i class="chip-v">▾</i>';
        }
        rangeGrp.style.display = '';
      } else {
        rangeGrp.innerHTML = '';
        rangeGrp.style.display = 'none';
      }
    }
    const progEl = $('.t-prog', root);
    if (progEl) progEl.textContent = watchedSummary();

    const track = $('[data-zone="teps"] .track', root);
    if (!track) return;
    const list = rs[range] || [];
    const badge = activeBadge();
    track.innerHTML = list.length ? list.map((e) => {
      const watched = progress && (season < progress.s || (season === progress.s && e.n < progress.e));
      return '<div class="card ep"><div class="thumb"><i class="pic" data-src="' + esc(e.still || '') + '"></i><i class="ep-scrim"></i>' +
        '<span class="ep-num">' + pad2(e.n) + '</span>' +
        (badge ? '<span class="ep-qual' + (watched ? ' shifted' : '') + '">' + esc(badge) + '</span>' : '') +
        (watched ? '<span class="check">✓</span>' : '') + '</div>' +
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
      if (pop) return;
      if (k >= 0) deps.focus.focus('teps', k % RANGE);
      else deps.focus.refresh();
    });
  }
  function fallbackEpisodes(n) {
    const s = seriesSeasons().find((x) => x.n === n);
    const out = [];
    for (let i = 1; i <= (s ? s.count : 0); i++) out.push({ n: i });
    return out;
  }

  // vertical position: the hero & filter bar stay until focus drops below them
  let lastY = null;
  function layout() {
    const zone = deps.focus.zone();
    let y = 0;
    if (zone && zone !== 'tbtn' && zone !== 'tsrc' && zone !== 'tpop') {
      const sec = $('[data-zone="' + zone + '"]', root);
      if (sec) y = Math.min(0, 1044 - (sec.offsetTop + sec.offsetHeight));
    }
    if (y !== lastY) { lastY = y; translateY($('.tscroll', root), y); }
  }

  // ── smoked-glass filter dropdown popover ──
  function removePopEl() {
    const el = $('.t-pop', root);
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }
  function closePop() {
    if (!pop) return false;
    const restoreIdx = pop.chipIdx;
    pop = null;
    removePopEl();
    deps.focus.set(zones, 'tsrc');
    deps.focus.focus('tsrc', restoreIdx);
    return true;
  }
  function scrollPop(i) {
    if (!pop) return;
    if (i < pop.scroll) pop.scroll = i;
    else if (i >= pop.scroll + POP_VISIBLE) pop.scroll = i - POP_VISIBLE + 1;
    const listEl = $('.t-pop-list', root);
    if (listEl) translateY(listEl, -pop.scroll * POP_STEP);
  }
  function pickPop(i) {
    if (!pop) return;
    const picked = pop.items[i];
    const kind = pop.kind;
    const chipIdx = pop.chipIdx;
    pop = null;
    removePopEl();
    if (!picked) {
      deps.focus.set(zones, 'tsrc');
      deps.focus.focus('tsrc', chipIdx);
      return;
    }
    let nextSeason = null;
    let pickTorrent = null;
    if (kind === 'src') {
      src = picked.idx;
      save('src.' + item.id, src);
      voices = []; voice = null;
      qualities = []; quality = null;
    } else if (kind === 'torr') {
      pickTorrent = torrents[picked.idx] || null;
    } else if (kind === 'season') {
      nextSeason = picked.n;
      season = nextSeason;
      range = 0;
      eps = [];
    } else if (kind === 'voice') {
      voice = picked.val;
      save('voice.' + item.id, voice);
    } else if (kind === 'range') {
      range = picked.idx;
    } else if (kind === 'qual') {
      quality = picked.val;
      save('qual.' + item.id, quality);
    }
    draw();
    deps.focus.set(zones, 'tsrc');
    deps.focus.focus('tsrc', chipIdx);
    if (pickTorrent) {
      lastTorrent = pickTorrent;
      const playEp = isSeries() ? (progress && progress.s === season ? progress.e : 1) : 0;
      playSource(pickTorrent, isSeries() ? season : 0, playEp);
    } else if (nextSeason != null) loadSeason(nextSeason);
  }
  function openPop(kind, chipIdx, chipEl) {
    let title = '';
    let items = [];
    if (kind === 'src') {
      if (!sources || sources.length < 2) {
        deps.toast(sources && sources.length === 1 ? 'Доступне лише одне джерело' : 'Джерела ще шукаються…');
        return;
      }
      title = 'ДЖЕРЕЛО';
      items = sources.map((s, idx) => ({
        idx,
        label: s.name + (s.note ? ' (' + s.note + ')' : ''),
        cur: idx === (src % sources.length),
      }));
    } else if (kind === 'torr') {
      if (!torrents.length) { deps.toast('Торентів не знайдено'); return; }
      title = 'ТОРЕНТИ';
      items = torrents.map((t, idx) => ({ idx, label: t.name, cur: t === lastTorrent }));
    } else if (kind === 'season') {
      const seasons = seriesSeasons();
      if (seasons.length < 2) { deps.toast('Лише 1 сезон'); return; }
      title = 'СЕЗОН';
      items = seasons.map((s) => ({
        n: s.n,
        label: 'Сезон ' + s.n + (s.count ? ' · ' + s.count + ' сер.' : ''),
        cur: s.n === season,
      }));
    } else if (kind === 'voice') {
      if (voices.length < 2) { deps.toast('Доступна лише одна озвучка'); return; }
      title = 'ПЕРЕКЛАД';
      const curV = voice || voices[0];
      items = voices.map((v) => ({ val: v, label: v, cur: v === curV }));
    } else if (kind === 'range') {
      const rs = ranges();
      if (rs.length < 2) return;
      title = 'СЕРІЇ';
      items = rs.map((r, idx) => ({ idx, label: r[0].n + '–' + r[r.length - 1].n, cur: idx === range }));
    } else if (kind === 'qual') {
      if (qualities.length < 2) return;
      title = 'ЯКІСТЬ';
      const curQ = quality || qualities[0].label;
      items = qualities.map((q) => ({ val: q.label, label: q.label, cur: q.label === curQ }));
    }
    if (!items.length) return;

    removePopEl();
    const curIdx = Math.max(0, items.findIndex((x) => x.cur));
    const scroll = Math.max(0, Math.min(items.length - POP_VISIBLE, curIdx - Math.floor(POP_VISIBLE / 2)));
    pop = { kind, chipIdx, title, items, scroll: items.length > POP_VISIBLE ? scroll : 0 };

    const el = document.createElement('div');
    el.className = 't-pop' + (kind === 'torr' ? ' t-pop-wide' : '');
    el.innerHTML = '<div class="t-pop-title">' + esc(title) + '</div>' +
      '<div class="t-pop-view"><div class="t-pop-list">' +
      items.map((x) => '<div class="t-pop-item' + (x.cur ? ' cur' : '') + '">' + esc(x.label) + '</div>').join('') +
      '</div></div>';
    root.appendChild(el);

    let x = 0;
    let node = chipEl;
    const tscroll = $('.tscroll', root);
    while (node && node !== root && node !== tscroll) {
      x += node.offsetLeft || 0;
      node = node.offsetParent;
    }
    const w = el.offsetWidth || 380;
    el.style.left = Math.max(64, Math.min(1920 - 64 - w, x)) + 'px';
    if (pop.scroll > 0) translateY($('.t-pop-list', el), -pop.scroll * POP_STEP);

    const popZone = {
      id: 'tpop',
      dir: 'v',
      items: () => $$('.t-pop-item', root),
      onFocus: scrollPop,
      onEnter: pickPop,
    };
    deps.focus.set([popZone], 'tpop');
    deps.focus.focus('tpop', curIdx);
  }

  let curEp = 0;
  function subLine(s, source) {
    return (s ? 'Сезон ' + s + ', серія ' + curEp + ' · ' : '') + source.name + (voice ? ' · ' + voice : '');
  }

  // ── playing ──
  function playSource(source, s, e) {
    if (!source) return;
    curEp = e;
    const shortName = source.torrent ? 'TorrServer' : source.name;
    deps.toast('Відкриваю: ' + shortName + (s ? ' · С' + s + ' Е' + e : ''));
    const useOpts = source.torrent
      ? { season: s, episode: e, sourceUrl: source.url }
      : { season: s, episode: e, voice, quality, sourceUrl: source.url };
    Promise.resolve().then(() => source.ext.play(item, source.id, useOpts, contextFor(source.ext)))
      .then((r) => {
        if (!r || !r.url) { deps.toast(shortName + ': нічого не знайшлось — спробуйте інше джерело'); return; }
        const srcVoices = source.torrent ? [] : (r.voices && r.voices.length ? r.voices : voices);
        const srcQualities = source.torrent ? [] : (r.qualities && r.qualities.length ? r.qualities : qualities);
        let srcVoice = voice;
        let srcQuality = quality;
        if (!source.torrent) {
          if (r.voices && r.voices.length) { voices = r.voices; if (!voice || voices.indexOf(voice) < 0) voice = r.voice || voices[0]; srcVoice = voice; }
          if (r.qualities && r.qualities.length) { qualities = r.qualities; quality = r.quality || qualities[0].label; srcQuality = quality; }
        }
        touch(item, deps.section);
        const start = s ? (progress && progress.s === s && progress.e === e ? progress.pos || 0 : 0) : (progress ? progress.pos || 0 : 0);
        const nx = s ? nextEpisode(s, e) : null;
        return deps.player.play({
          url: r.url,
          reserve: r.reserve || '',
          title: item.title,
          sub: (s ? 'Сезон ' + s + ', серія ' + e + ' · ' : '') + shortName + (!source.torrent && srcVoice ? ' · ' + srcVoice : ''),
          start: start > 60000 ? start - 5000 : 0,
          next: nx ? (nx.s === s ? 'Серія ' + nx.e : 'Сезон ' + nx.s) : null,
          qualities: srcQualities,
          quality: srcQuality,
          voices: srcVoices,
          voice: srcVoice,
          subtitles: r.subtitles || [],
          onQuality: source.torrent ? null : (nextQ) => {
            quality = nextQ;
            save('qual.' + item.id, quality);
          },
          onVoice: source.torrent ? null : (nextVoice) => {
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
          remember(s, e, res.next ? { pos: 1, dur: 1 } : res);
          if (res.next && nx) playSource(source, nx.s, nx.e);
        });
      })
      .catch((err) => { problem(shortName + ' play: ' + (err && err.message || err)); deps.toast(shortName + ': ' + (err && err.message || err)); });
  }
  function play(s, e) {
    if (!sources || !sources.length) {
      if (torrents.length) {
        const chips = $$('[data-zone="tsrc"] .chip', root);
        const torrIdx = chips.findIndex((c) => c.getAttribute('data-kind') === 'torr');
        if (torrIdx >= 0) {
          deps.focus.focus('tsrc', torrIdx);
          openPop('torr', torrIdx, chips[torrIdx]);
          return;
        }
      }
      deps.toast(sources === null ? 'Джерела ще шукаються…' : 'Нема джерел: підключіть розширення з джерелами (Lampac / TorrServer)');
      return;
    }
    playSource(activeSource(), s, e);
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
    deps.focus.set(zones, 'tbtn');
  }

  const zones = [
    {
      id: 'tbtn', dir: 'h',
      items: () => $$('.t-hero .btn', root),
      onFocus: layout,
      onEnter: (i) => {
        if (i !== 0) {
          const fav = toggleFav(item, deps.section);
          syncExts('syncFav', [item, fav]);
          deps.toast(fav ? 'Додано в «Моє»' : 'Прибрано з «Мого»');
          draw();
          deps.focus.set(zones, 'tbtn');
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
      onEnter: (i, el) => {
        const chip = el || $$('[data-zone="tsrc"] .chip', root)[i];
        const kind = chip && chip.getAttribute('data-kind');
        if (kind) openPop(kind, i, chip);
      },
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
          translateX($('.track', sec), -first * EP_STEP);
        }
        loadPictures(sec, first, first + 8);
      },
      onEnter: (i) => { const e = (ranges()[range] || [])[i]; if (e) play(season, e.n); },
    },
  ];

  deps.bg.set(item.backdrop || picOf(item), false);
  draw();
  firstAnswer('details', [item]).then((got) => {
    if (!root.firstChild) return null;
    d = got || { desc: item.desc || '' };
    ['original', 'imdb', 'kp', 'lang'].forEach((k) => { if (d[k]) item[k] = d[k]; });
    if (d.year) item.year = d.year;
    if (d.backdrop) deps.bg.set(d.backdrop, false);
    draw();
    deps.focus.refresh();
    const seasons = seriesSeasons();
    if (seasons.length) {
      const start = seasons.find((s) => s.n === season) ? season : seasons[0].n;
      loadSeason(start, progress && progress.s === start ? progress.e : 1);
    }
    return allSources(item, (partial) => {
      if (!root.firstChild) return;
      const all = partial || [];
      sources = all.filter((s) => !s.torrent);
      torrents = all.filter((s) => !!s.torrent);
      if (src >= sources.length) src = 0;
      if (pop) return;
      const chip = $('[data-zone="tsrc"] .chip[data-kind="src"]', root);
      if (chip) chip.innerHTML = srcChipInner();
      const torrGrp = $('[data-grp="torr"]', root);
      if (torrGrp && !(torrGrp.querySelector && torrGrp.querySelector('.chip.focus'))) {
        if (torrents.length) { torrGrp.innerHTML = torrGroupInner(); torrGrp.style.display = ''; }
        else { torrGrp.innerHTML = ''; torrGrp.style.display = 'none'; }
      }
      const si = $('.t-srcinfo', root);
      if (si) si.textContent = srcInfoText();
    });
  }).then((list) => {
    if (!list || !root.firstChild) return;
    sources = list.filter((s) => !s.torrent);
    torrents = list.filter((s) => !!s.torrent);
    if (src >= sources.length) src = 0;
    if (pop) return;
    const z = deps.focus.zone();
    const i = deps.focus.index(z);
    draw();
    deps.focus.set(zones, z || 'tbtn');
    deps.focus.focus(z || 'tbtn', i);
  });

  return { zones, back: closePop };
}

function translateX(el, x) {
  const v = 'translate3d(' + x + 'px,0,0)';
  el.style.webkitTransform = v;
  el.style.transform = v;
}
