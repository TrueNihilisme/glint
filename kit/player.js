import { $, $$, esc } from './util.js';

// Full-screen player. On the TV: AVPlay (measured: HLS starts in ~1.5 s from the widget's files).
// Elsewhere: <video> (a desktop Chrome plays mp4, not HLS — enough for development).
//
// play({ url, reserve?, title, sub, start, next, qualities?, quality?, voices?, voice?, subtitles?, onVoice? })
//   → Promise<{ pos, dur, next? }> when the player closes (milliseconds)
//   next: a label for the «next episode» button; pressing it closes the player with next: true
// play({ queue: [{ url, title, sub, cover }], index }) — music: tracks one after another, the cover on screen
//
// Controls, as on Apple TV: a panel at the bottom with the title, a progress bar and buttons. Any key shows it,
// it hides after 4 s (stays while paused). With the panel hidden: OK — pause, ← → — 10 s back / forward.
// On the bar ← → scrub, the step grows while the key is pressed again and again (10 s → 30 s → 1 min) and the
// jump happens once the remote rests; ↓ — the buttons (⏪ ⏯ ⏩, audio/voice, quality, subtitles, next episode).
// Remote media keys (play/pause, rewind, fast-forward, stop) work at any time.

const STEP = 10000;
const BAR = 1680;          // progress bar width, px

const ICON = {
  back: '<svg width="44" height="44" viewBox="0 0 44 44" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M10 22a12 12 0 1 0 4-9"/><path d="M14 6v7h7"/><text x="22" y="27" font-size="12" font-weight="700" fill="currentColor" stroke="none" text-anchor="middle" font-family="sans-serif">10</text></svg>',
  fwd: '<svg width="44" height="44" viewBox="0 0 44 44" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M34 22a12 12 0 1 1-4-9"/><path d="M30 6v7h-7"/><text x="22" y="27" font-size="12" font-weight="700" fill="currentColor" stroke="none" text-anchor="middle" font-family="sans-serif">10</text></svg>',
  play: '<svg width="40" height="40" viewBox="0 0 40 40"><path d="M12 7l22 13-22 13z" fill="currentColor"/></svg>',
  pause: '<svg width="40" height="40" viewBox="0 0 40 40"><rect x="9" y="7" width="8" height="26" rx="2" fill="currentColor"/><rect x="23" y="7" width="8" height="26" rx="2" fill="currentColor"/></svg>',
  prev: '<svg width="40" height="40" viewBox="0 0 40 40"><rect x="7" y="8" width="4" height="24" rx="1.5" fill="currentColor"/><path d="M33 8L13 20l20 12z" fill="currentColor"/></svg>',
  next: '<svg width="40" height="40" viewBox="0 0 40 40"><rect x="29" y="8" width="4" height="24" rx="1.5" fill="currentColor"/><path d="M7 8l20 12L7 32z" fill="currentColor"/></svg>',
};

// ISO 639 codes the streams use → names
const LANGS = {
  ukr: 'Українська', uk: 'Українська', rus: 'Російська', ru: 'Російська', eng: 'Англійська', en: 'Англійська',
  jpn: 'Японська', ja: 'Японська', kor: 'Корейська', ko: 'Корейська', fre: 'Французька', fra: 'Французька', fr: 'Французька',
  ger: 'Німецька', deu: 'Німецька', de: 'Німецька', spa: 'Іспанська', es: 'Іспанська', ita: 'Італійська', it: 'Італійська',
  pol: 'Польська', pl: 'Польська', chi: 'Китайська', zho: 'Китайська', zh: 'Китайська',
};

function fmt(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (ss < 10 ? '0' : '') + ss;
}

function trackLabel(info, i, kind) {
  const lang = String(info.language || info.track_lang || info.lang || '').toLowerCase();
  const name = LANGS[lang] || (lang && lang !== 'und' ? lang.toUpperCase() : '');
  const extra = info.channels ? ' · ' + info.channels + ' кан.' : '';
  return (name || (kind === 'TEXT' ? 'Субтитри ' : 'Доріжка ') + (i + 1)) + extra;
}

// Parse WebVTT / SRT timestamps (HH:MM:SS.mmm, HH:MM:SS,mmm, or MM:SS.mmm) into milliseconds
function parseTime(s) {
  const m = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/.exec(String(s || ''));
  if (!m) return -1;
  const h = parseInt(m[1] || '0', 10);
  const min = parseInt(m[2], 10);
  const sec = parseInt(m[3], 10);
  const ms = parseInt((m[4] + '00').slice(0, 3), 10);
  return ((h * 3600) + (min * 60) + sec) * 1000 + ms;
}

function parseSubs(text) {
  const cues = [];
  const blocks = String(text || '').replace(/\r\n?/g, '\n').split(/\n\s*\n/);
  blocks.forEach((b) => {
    const lines = b.split('\n').filter((l) => l.trim() !== '');
    const ti = lines.findIndex((l) => l.indexOf('-->') >= 0);
    if (ti < 0) return;
    const parts = lines[ti].split('-->');
    const start = parseTime(parts[0]);
    const end = parseTime(parts[1]);
    if (start < 0 || end < 0) return;
    const txt = lines.slice(ti + 1).join('\n').replace(/\{\\[^}]*\}/g, '').replace(/<[^>]*>/g, '').trim();
    if (txt) cues.push({ start, end, text: txt });
  });
  return cues;
}

function fetchSubs(url) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('GET', url, true);
    x.timeout = 8000;
    x.onload = () => {
      if (x.status >= 200 && x.status < 300) resolve(parseSubs(x.responseText));
      else reject(new Error('HTTP ' + x.status));
    };
    x.onerror = () => reject(new Error('network'));
    x.ontimeout = () => reject(new Error('timeout'));
    x.send();
  });
}

function resolveUrl(rel, base) {
  try { return new URL(rel, base).href; } catch (e) { /* fallback */ }
  const r = String(rel || '');
  const b = String(base || '');
  if (/^https?:\/\//i.test(r)) return r;
  if (r.indexOf('//') === 0) {
    const proto = /^(https?:)/.exec(b);
    return (proto ? proto[1] : 'https:') + r;
  }
  const m = /^(https?:\/\/[^\/]+)(\/.*)?$/.exec(b);
  if (!m) return r;
  if (r.charAt(0) === '/') return m[1] + r;
  return m[1] + (m[2] || '/').replace(/[^\/]*$/, '') + r;
}

function hlsQualityLabel(width, height, bw) {
  if (width >= 3800 || height >= 2100) return '2160p';
  if (width >= 1800 || height >= 1000) return '1080p';
  if (width >= 1200 || height >= 680) return '720p';
  if (width >= 800 || height >= 440) return '480p';
  if (width >= 600 || height >= 320) return '360p';
  if (height > 0) return height + 'p';
  return bw > 0 ? Math.round(bw / 1000) + 'k' : '';
}

function parseHlsVariants(text, baseUrl) {
  const src = String(text || '');
  if (src.indexOf('#EXT-X-STREAM-INF') < 0) return [];
  const hasExtAudio = /#EXT-X-MEDIA:[^\n]*TYPE=AUDIO/i.test(src);
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const byLabel = {};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.indexOf('#EXT-X-STREAM-INF:') !== 0) continue;
    let uri = '';
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j].trim();
      if (!next) continue;
      if (next.charAt(0) === '#') {
        if (next.indexOf('#EXT-X-STREAM-INF:') === 0) break;
        continue;
      }
      uri = next;
      i = j;
      break;
    }
    if (!uri) continue;
    const bwM = /\bBANDWIDTH=(\d+)/i.exec(line) || /\bAVERAGE-BANDWIDTH=(\d+)/i.exec(line);
    const resM = /\bRESOLUTION=(\d+)x(\d+)/i.exec(line);
    const audioM = /\bAUDIO="([^"]+)"/i.exec(line);
    const width = resM ? parseInt(resM[1], 10) : 0;
    const height = resM ? parseInt(resM[2], 10) : 0;
    const bitrate = bwM ? parseInt(bwM[1], 10) : 0;
    const label = hlsQualityLabel(width, height, bitrate);
    if (!label) continue;
    const item = {
      label,
      height,
      bitrate,
      url: resolveUrl(uri, baseUrl),
      useAdaptive: hasExtAudio || !!audioM,
    };
    if (!byLabel[label] || bitrate > byLabel[label].bitrate) byLabel[label] = item;
  }
  const list = Object.keys(byLabel).map((k) => byLabel[k]);
  if (list.length < 2) return list;
  const asc = list.slice().sort((a, b) => a.bitrate - b.bitrate);
  asc.forEach((v, idx) => {
    if (!v.bitrate) { v.bitrateRange = ''; return; }
    const prev = idx > 0 ? asc[idx - 1].bitrate : 0;
    const next = idx < asc.length - 1 ? asc[idx + 1].bitrate : 0;
    const lo = prev ? Math.floor((prev + v.bitrate) / 2) + 1 : Math.max(1, Math.floor(v.bitrate * 0.5));
    const hi = next ? Math.floor((v.bitrate + next) / 2) : Math.ceil(v.bitrate * 1.5);
    v.bitrateRange = lo + '~' + hi;
  });
  return list.sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));
}

function probeHlsQualities(url) {
  if (!url || !/\.m3u8(\?|$|#)|m3u8/i.test(url)) return Promise.resolve([]);
  return new Promise((resolve) => {
    const x = new XMLHttpRequest();
    x.open('GET', url, true);
    x.timeout = 4000;
    x.onload = () => {
      if (x.status >= 200 && x.status < 300 && String(x.responseText || '').indexOf('#EXTM3U') >= 0) {
        resolve(parseHlsVariants(x.responseText, url));
      } else {
        resolve([]);
      }
    };
    x.onerror = () => resolve([]);
    x.ontimeout = () => resolve([]);
    x.send();
  });
}

export function createPlayer(tv) {
  const box = document.createElement('div');
  box.className = 'player';
  box.innerHTML = '<div class="p-screen"></div><div class="p-cover"></div><div class="p-subs"><span></span></div>' +
    '<div class="p-ui"><div class="p-title"></div><div class="p-sub"></div>' +
    '<div class="p-bar"><i class="p-fill"></i><b class="p-thumb"><span class="p-at"></span></b></div>' +
    '<div class="p-pos"></div><div class="p-left"></div><div class="p-btns"></div><div class="p-list"></div></div>' +
    '<div class="p-msg"></div>';
  tv.appendChild(box);

  let active = null;

  function msg(text) { $('.p-msg', box).textContent = text || ''; }
  function setSubText(text) { $('.p-subs span', box).textContent = text || ''; }

  // ── panel ──
  function shown() { return box.classList.contains('ui'); }
  function show() {
    box.classList.add('ui');
    clearTimeout(active.hideTimer);
    if (!active.paused && !active.list && !active.audio) active.hideTimer = setTimeout(hide, 4000);
  }
  function hide() {
    if (!active || active.paused || active.list || active.audio) return;
    box.classList.remove('ui');
    active.zone = 'bar';
    drawFocus();
  }

  function drawBar() {
    if (!active) return;
    const dur = active.engine ? active.engine.dur() : 0;
    const pos = active.scrub ? active.scrub.target : (active.engine ? active.engine.pos() : 0);
    const f = dur ? Math.max(0, Math.min(1, pos / dur)) : 0;
    $('.p-fill', box).style.transform = 'scaleX(' + f + ')';
    $('.p-thumb', box).style.transform = 'translateX(' + Math.round(f * BAR) + 'px)';
    $('.p-at', box).textContent = active.scrub ? fmt(pos) : '';
    $('.p-pos', box).textContent = fmt(pos);
    $('.p-left', box).textContent = dur ? '−' + fmt(dur - pos) : '';
    box.classList.toggle('scrubbing', !!active.scrub);
  }

  function stopExtSubs() {
    if (!active) return;
    clearInterval(active.subTimer);
    active.subTimer = 0;
    setSubText('');
  }

  function startExtSubs(idx) {
    stopExtSubs();
    const entry = active.extSubs[idx];
    if (!entry) return;
    active.extSubIdx = idx;
    if (active.engine) active.engine.selectText(null);
    const run = (cues) => {
      if (!active || active.extSubIdx !== idx) return;
      entry.cues = cues;
      const tick = () => {
        if (!active || active.extSubIdx !== idx || !active.engine) return;
        const p = active.engine.pos();
        const hit = cues.find((c) => p >= c.start && p <= c.end);
        setSubText(hit ? hit.text : '');
      };
      tick();
      active.subTimer = setInterval(tick, 250);
    };
    if (entry.cues) run(entry.cues);
    else fetchSubs(entry.url).then(run, () => { msg('Не вдалося завантажити субтитри'); });
  }

  // buttons: transport in the middle, tracks / quality / next episode on the right
  function buttons() {
    if (active.audio) return [{ act: 'prev', html: ICON.prev }, { act: 'toggle', html: active.paused ? ICON.play : ICON.pause }, { act: 'nexttrack', html: ICON.next }];
    const t = active.engine ? active.engine.tracks() : { audio: [], text: [] };
    const out = [{ act: 'back', html: ICON.back }, { act: 'toggle', html: active.paused ? ICON.play : ICON.pause }, { act: 'fwd', html: ICON.fwd }];
    if (t.audio.length > 1) out.push({ act: 'audio', html: 'Озвучка', text: true });
    else if (active.voices && active.voices.length > 1 && active.onVoice) out.push({ act: 'voice', html: 'Озвучка', text: true });
    if (active.qualities && active.qualities.length > 1) out.push({ act: 'quality', html: esc(active.quality || 'Якість'), text: true });
    if (t.text.length || (active.extSubs && active.extSubs.length)) out.push({ act: 'subs', html: 'Субтитри', text: true });
    if (active.next) out.push({ act: 'nextep', html: esc(active.next) + ' ›', text: true });
    return out;
  }
  function drawButtons() {
    const list = buttons();
    active.btns = list;
    $('.p-btns', box).innerHTML = list.map((b, i) => '<span class="p-btn' + (b.text ? ' text' : '') + (i >= 3 ? ' right' : '') + '" data-i="' + i + '">' + b.html + '</span>').join('');
    if (active.btn >= list.length) active.btn = 1;
    drawFocus();
  }
  function drawFocus() {
    box.classList.toggle('on-bar', active.zone === 'bar' && !active.list);
    $$('.p-btn', box).forEach((el, i) => el.classList.toggle('focus', active.zone === 'btns' && !active.list && i === active.btn));
  }

  // a list of tracks / qualities / voices over the buttons
  function openList(kind) {
    const t = active.engine ? active.engine.tracks() : { audio: [], text: [] };
    let items = [];
    if (kind === 'audio') items = t.audio;
    else if (kind === 'voice') items = active.voices.map((v) => ({ id: v, label: v, on: v === active.voice }));
    else if (kind === 'quality') items = active.qualities.map((q) => ({
      id: q.label, label: q.label, url: q.url, reserve: q.reserve || '',
      bitrate: q.bitrate || 0, bitrateRange: q.bitrateRange || '', on: q.label === active.quality,
    }));
    else {
      const ext = (active.extSubs || []).map((s, i) => ({ id: 'ext:' + i, label: s.label, extIdx: i, on: active.extSubIdx === i }));
      const off = !t.text.some((x) => x.on) && active.extSubIdx < 0;
      items = [{ id: null, label: 'Вимкнено', on: off }].concat(t.text).concat(ext);
    }
    const cur = Math.max(0, items.findIndex((x) => x.on));
    active.list = { kind, items, idx: cur };
    drawList();
    show();
  }
  function drawList() {
    const l = active.list;
    const el = $('.p-list', box);
    if (!l) { el.className = 'p-list'; el.innerHTML = ''; drawFocus(); return; }
    el.className = 'p-list on';
    const titles = { audio: 'Озвучка', voice: 'Озвучка', quality: 'Якість', subs: 'Субтитри' };
    el.innerHTML = '<div class="p-list-title">' + (titles[l.kind] || '') + '</div>' +
      l.items.map((x, i) => '<div class="p-item' + (i === l.idx ? ' focus' : '') + '">' + (x.on ? '✓ ' : '') + esc(x.label) + '</div>').join('');
    drawFocus();
  }
  function pickFromList() {
    const l = active.list;
    const x = l.items[l.idx];
    active.list = null;
    drawList();
    if (!x) return;
    if (l.kind === 'audio') {
      active.engine.selectAudio(x.id);
    } else if (l.kind === 'quality') {
      if (x.url && x.label !== active.quality) {
        if (active.onQuality && x.label !== 'Авто') active.onQuality(x.label);
        active.reopen({
          url: x.url,
          reserve: x.reserve || '',
          quality: x.label,
          bitrate: x.bitrate || 0,
          bitrateRange: x.bitrateRange || '',
        });
        return;
      }
    } else if (l.kind === 'voice') {
      if (x.id !== active.voice && active.onVoice) {
        msg('Перемикаю озвучку…');
        Promise.resolve(active.onVoice(x.id)).then((r) => {
          if (!active || !r || !r.url) { msg('Не вдалося змінити озвучку'); return; }
          active.reopen({
            url: r.url, reserve: r.reserve || '',
            qualities: r.qualities || active.qualities, quality: r.quality || active.quality,
            voice: r.voice || x.id, subtitles: r.subtitles,
            sub: r.sub,
          });
        }, () => { if (active) msg('Не вдалося змінити озвучку'); });
        return;
      }
    } else {
      if (x.extIdx != null) {
        startExtSubs(x.extIdx);
      } else {
        active.extSubIdx = -1;
        stopExtSubs();
        active.engine.selectText(x.id);
      }
    }
    show();
  }

  // ── seeking ──
  function jump(d) {
    if (active.audio) { active.step(d < 0 ? -1 : 1); return; }
    const dur = active.engine.dur();
    let to = active.engine.pos() + d;
    if (dur) to = Math.min(to, dur - 1000);
    active.engine.seekTo(Math.max(0, to));
    drawBar();
  }
  // ← → on the bar move a target; the jump happens once the remote has rested for 0.8 s
  function scrub(dir) {
    if (active.audio) { active.step(dir); return; }
    const now = Date.now();
    const sc = active.scrub || (active.scrub = { target: active.engine.pos(), n: -1, last: 0, timer: 0 });
    sc.n = now - sc.last < 900 ? sc.n + 1 : 0;
    sc.last = now;
    const step = sc.n < 3 ? STEP : sc.n < 8 ? 30000 : 60000;
    const dur = active.engine.dur();
    sc.target = Math.max(0, sc.target + dir * step);
    if (dur) sc.target = Math.min(sc.target, dur - 1000);
    clearTimeout(sc.timer);
    sc.timer = setTimeout(applyScrub, 800);
    drawBar();
  }
  function applyScrub() {
    const sc = active && active.scrub;
    if (!sc) return;
    clearTimeout(sc.timer);
    active.scrub = null;
    active.engine.seekTo(sc.target);
    drawBar();
  }
  function togglePause() {
    active.paused = !active.paused;
    active.engine.toggle(active.paused);
    drawButtons();
    show();
  }

  function act(a) {
    if (a === 'back') jump(-STEP);
    else if (a === 'fwd') jump(STEP);
    else if (a === 'toggle') togglePause();
    else if (a === 'prev') active.step(-1);
    else if (a === 'nexttrack') active.step(1);
    else if (a === 'audio' || a === 'voice' || a === 'quality' || a === 'subs') openList(a);
    else if (a === 'nextep') active.done(true);
  }

  // ── engines ──
  function avplayEngine(url, start, onReady, onError, adaptive) {
    const av = window.webapis.avplay;
    const obj = document.createElement('object');
    obj.type = 'application/avplayer';
    obj.className = 'p-av';
    $('.p-screen', box).appendChild(obj);
    let subsTimer = 0;
    let textOn = null;          // selected TEXT track index, null = off
    let seeking = false;
    let pending = null;
    av.open(url);
    av.setDisplayRect(0, 0, 1920, 1080);
    if (adaptive && adaptive.bitrateRange && adaptive.bitrate) {
      try {
        av.setStreamingProperty('ADAPTIVE_INFO', 'BITRATES=' + adaptive.bitrateRange + '|STARTBITRATE=' + adaptive.bitrate);
      } catch (e) { /* unsupported */ }
    }
    av.setListener({
      onerror: (e) => onError('Помилка плеєра: ' + e),
      onstreamcompleted: () => onError(null, true),
      // AVPlay hands over subtitle text; the app draws it (Samsung's subtitles guide, a Tizen forum example)
      onsubtitlechange: (duration, text) => {
        if (textOn === null) return;
        setSubText(String(text || '').replace(/<[^>]*>/g, ''));
        clearTimeout(subsTimer);
        subsTimer = setTimeout(() => { if (textOn !== null) setSubText(''); }, Number(duration) || 3000);
      },
    });
    av.prepareAsync(() => {
      if (start > 0) { try { av.seekTo(start); } catch (e) { /* not seekable */ } }
      try { av.setSilentSubtitle(true); } catch (e) { /* no subtitles */ }
      av.play();
      onReady();
    }, (e) => onError('Не вдалося відкрити потік: ' + (e && e.name || e)));
    // seekTo is asynchronous: the next call waits for its callback (AVPlay API reference)
    function seekTo(ms) {
      if (seeking) { pending = ms; return; }
      seeking = true;
      const doneSeek = () => { seeking = false; if (textOn !== null) setSubText(''); if (pending !== null) { const p = pending; pending = null; seekTo(p); } };
      try { av.seekTo(Math.round(ms), doneSeek, doneSeek); } catch (e) { seeking = false; }
    }
    const parse = (t) => { try { return JSON.parse(t.extra_info || '{}'); } catch (e) { return {}; } };
    return {
      pos: () => { try { return av.getCurrentTime(); } catch (e) { return 0; } },
      dur: () => { try { return av.getDuration(); } catch (e) { return 0; } },
      toggle: (pause) => { try { if (pause) av.pause(); else av.play(); } catch (e) { /* ignore */ } },
      seekTo,
      tracks: () => {
        let all = [];
        let cur = [];
        try { all = av.getTotalTrackInfo() || []; } catch (e) { /* not ready */ }
        try { cur = av.getCurrentStreamInfo() || []; } catch (e) { /* not ready */ }
        const curAudio = (cur.find ? cur.find((t) => t.type === 'AUDIO') : null);
        const audio = all.filter((t) => t.type === 'AUDIO');
        const text = all.filter((t) => t.type === 'TEXT');
        return {
          audio: audio.map((t, i) => ({ id: t.index, label: trackLabel(parse(t), i, 'AUDIO'), on: curAudio ? curAudio.index === t.index : i === 0 })),
          text: text.map((t, i) => ({ id: t.index, label: trackLabel(parse(t), i, 'TEXT'), on: textOn === t.index })),
          raw: all.map((t) => ({ index: t.index, type: t.type, extra: t.extra_info })),
        };
      },
      selectAudio: (id) => { try { av.setSelectTrack('AUDIO', id); } catch (e) { msg('Не вдалося змінити озвучку'); } },
      selectText: (id) => {
        textOn = id;
        setSubText('');
        try {
          if (id === null) av.setSilentSubtitle(true);
          else { av.setSelectTrack('TEXT', id); av.setSilentSubtitle(false); }
        } catch (e) { msg('Не вдалося ввімкнути субтитри'); }
      },
      stop: () => { clearTimeout(subsTimer); setSubText(''); try { av.stop(); av.close(); } catch (e) { /* ignore */ } obj.parentNode && obj.parentNode.removeChild(obj); },
    };
  }

  function videoEngine(url, start, onReady, onError) {
    const v = document.createElement('video');
    v.className = 'p-video';
    v.autoplay = true;
    $('.p-screen', box).appendChild(v);
    v.onloadedmetadata = () => { if (start > 0) v.currentTime = start / 1000; onReady(); };
    v.onerror = () => onError('Цей браузер не відтворює такий потік');
    v.onended = () => onError(null, true);
    v.src = url;
    return {
      pos: () => v.currentTime * 1000,
      dur: () => (isFinite(v.duration) ? v.duration * 1000 : 0),
      toggle: (pause) => { if (pause) v.pause(); else v.play(); },
      seekTo: (ms) => { v.currentTime = Math.max(0, ms / 1000); },
      tracks: () => ({ audio: [], text: [], raw: [] }),   // a desktop browser is only for development
      selectAudio: () => {},
      selectText: () => {},
      stop: () => { v.pause(); v.removeAttribute('src'); v.load(); v.parentNode && v.parentNode.removeChild(v); },
    };
  }

  return {
    get open() { return !!active; },
    // for the self-test: what the panel and the stream offer
    state() {
      if (!active) return null;
      return { ui: shown(), zone: active.zone, paused: active.paused, buttons: (active.btns || []).map((b) => b.act),
        pos: Math.round(active.engine.pos() / 1000), dur: Math.round(active.engine.dur() / 1000), tracks: active.engine.tracks(),
        quality: active.quality || '', qualities: (active.qualities || []).map((q) => q.label),
        voice: active.voice || '', extSubs: (active.extSubs || []).length };
    },
    play(opts) {
      return new Promise((resolve) => {
        const audio = !!opts.queue;
        const queue = opts.queue || [{
          url: opts.url, reserve: opts.reserve || '', title: opts.title, sub: opts.sub, start: opts.start,
          qualities: opts.qualities || [], quality: opts.quality || '',
          voices: opts.voices || [], voice: opts.voice || '', subtitles: opts.subtitles || [],
        }];
        let idx = opts.index || 0;
        box.classList.add('on');
        box.classList.toggle('audio', audio);
        document.body.classList.add('playing');
        const useAv = !!(window.webapis && window.webapis.avplay);
        const finish = (next) => {
          if (!active) return;
          const res = { pos: active.engine.pos(), dur: active.engine.dur(), next: next === true };
          clearInterval(active.timer);
          clearTimeout(active.hideTimer);
          stopExtSubs();
          if (active.scrub) clearTimeout(active.scrub.timer);
          active.engine.stop();
          active = null;
          box.classList.remove('on', 'ui', 'audio', 'on-bar', 'scrubbing');
          $('.p-list', box).className = 'p-list';
          document.body.classList.remove('playing');
          resolve(res);
        };
        // the stream's tracks are known only once it plays: the buttons are drawn again then
        const onReady = () => {
          if (!active) return;
          active.readyOnce = true;
          msg('');
          drawButtons();
          show();
          setTimeout(() => { if (active) drawButtons(); }, 1500);
        };
        // end of a track: the next one in a queue, otherwise close; on initial stream error try reserve URL once
        const onError = (text, ended) => {
          if (!active) return;
          if (!ended) {
            if (!active.readyOnce && active.tr && active.tr.reserve && !active.triedReserve) {
              active.triedReserve = true;
              const fallbackUrl = active.tr.reserve;
              clearInterval(active.timer);
              active.engine.stop();
              msg('Пробую резерв…');
              active.engine = (useAv ? avplayEngine : videoEngine)(fallbackUrl, active.tr.start || 0, onReady, onError);
              active.timer = setInterval(drawBar, 1000);
              return;
            }
            msg(text);
            return;
          }
          if (audio && idx + 1 < queue.length) start(idx + 1);
          else finish();
        };
        function start(i, overrideStart) {
          if (active.engine) { clearInterval(active.timer); active.engine.stop(); }
          stopExtSubs();
          idx = i;
          const tr = queue[i];
          active.tr = tr;
          active.zone = 'bar';
          active.btn = 1;
          active.triedReserve = false;
          active.readyOnce = false;
          active.paused = false;
          active.qualities = tr.qualities || [];
          active.quality = tr.quality || '';
          active.voices = tr.voices || [];
          active.voice = tr.voice || '';
          active.extSubs = tr.subtitles || [];
          active.extSubIdx = -1;
          $('.p-title', box).textContent = tr.title || '';
          $('.p-sub', box).textContent = (tr.sub || '') + (audio && queue.length > 1 ? (tr.sub ? ' · ' : '') + (i + 1) + ' з ' + queue.length : '');
          $('.p-cover', box).style.backgroundImage = tr.cover ? 'url("' + String(tr.cover).replace(/["\\]/g, '') + '")' : '';
          msg('Завантаження…');
          const adaptive = { bitrate: tr.bitrate || 0, bitrateRange: tr.bitrateRange || '' };
          const pos = overrideStart != null ? overrideStart : (tr.start || 0);
          active.engine = (useAv ? avplayEngine : videoEngine)(tr.url, pos, onReady, onError, adaptive);
          active.timer = setInterval(drawBar, 1000);
          drawButtons();
          drawBar();
          if (!audio && (!active.qualities || active.qualities.length <= 1) && !tr.hlsProbed) {
            tr.hlsProbed = true;
            const curTrack = tr;
            probeHlsQualities(tr.url).then((variants) => {
              if (!active || active.tr !== curTrack || variants.length < 2) return;
              const list = [{ label: 'Авто', url: curTrack.url, reserve: curTrack.reserve || '', bitrate: 0, bitrateRange: '' }]
                .concat(variants.map((v) => ({
                  label: v.label,
                  url: (useAv && v.useAdaptive) ? curTrack.url : v.url,
                  reserve: curTrack.url,
                  bitrate: (useAv && v.useAdaptive) ? v.bitrate : 0,
                  bitrateRange: (useAv && v.useAdaptive) ? v.bitrateRange : '',
                })));
              active.qualities = list;
              curTrack.qualities = list;
              if (!active.quality) { active.quality = 'Авто'; curTrack.quality = 'Авто'; }
              drawButtons();
            });
          }
        }
        active = {
          paused: false, done: finish, audio, engine: null, zone: 'bar', btn: 1, list: null, scrub: null,
          next: audio ? null : opts.next || null, hideTimer: 0, subTimer: 0, extSubIdx: -1,
          qualities: [], quality: '', voices: [], voice: '', extSubs: [],
          onQuality: audio ? null : opts.onQuality || null,
          onVoice: audio ? null : opts.onVoice || null,
          reopen(nextOpts) {
            const pos = active.engine ? active.engine.pos() : 0;
            const tr = active.tr;
            tr.url = nextOpts.url;
            tr.reserve = nextOpts.reserve || '';
            tr.bitrate = nextOpts.bitrate || 0;
            tr.bitrateRange = nextOpts.bitrateRange || '';
            if (nextOpts.qualities) { tr.qualities = nextOpts.qualities; tr.hlsProbed = false; }
            if (nextOpts.quality != null) tr.quality = nextOpts.quality;
            if (nextOpts.voice != null) tr.voice = nextOpts.voice;
            if (nextOpts.subtitles) tr.subtitles = nextOpts.subtitles;
            if (nextOpts.sub != null) tr.sub = nextOpts.sub;
            start(idx, pos > 2000 ? pos : 0);
          },
          step: (d) => { const j = idx + d; if (j >= 0 && j < queue.length) start(j); },
        };
        start(idx);
      });
    },
    // returns true when the key was used
    key(a) {
      if (!active) return false;
      if (a === 'back') {
        if (active.list) { active.list = null; drawList(); show(); return true; }
        active.done();
        return true;
      }
      if (a === 'playpause') { togglePause(); return true; }
      if (a === 'rew' || a === 'ff') { jump(a === 'rew' ? -STEP : STEP); show(); return true; }
      if (!shown()) {
        // panel hidden: OK pauses, ← → jump 10 s, anything else just brings the panel up
        if (a === 'enter') togglePause();
        else if (a === 'left' || a === 'right') { jump(a === 'left' ? -STEP : STEP); show(); }
        else show();
        return true;
      }
      const l = active.list;
      if (l) {
        if (a === 'up') l.idx = Math.max(0, l.idx - 1);
        else if (a === 'down') l.idx = Math.min(l.items.length - 1, l.idx + 1);
        else if (a === 'enter') { pickFromList(); return true; }
        drawList();
        show();
        return true;
      }
      if (active.zone === 'bar') {
        if (a === 'left' || a === 'right') scrub(a === 'left' ? -1 : 1);
        else if (a === 'enter') { if (active.scrub) applyScrub(); else togglePause(); }
        else if (a === 'down') { active.zone = 'btns'; drawFocus(); }
      } else {
        if (a === 'left') active.btn = Math.max(0, active.btn - 1);
        else if (a === 'right') active.btn = Math.min(active.btns.length - 1, active.btn + 1);
        else if (a === 'up') active.zone = 'bar';
        else if (a === 'enter') { act(active.btns[active.btn].act); if (!active) return true; }   // «next episode» closes
        drawFocus();
      }
      show();
      return true;
    },
  };
}
