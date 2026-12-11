/**
 * Glint extension: Lampac NextGen client (online balancers, RCH, quality/voices/subtitles, native Sync).
 *
 * - /externalids: resolves IMDb / KinoPoisk IDs before querying balancers.
 * - /lite/events?life=true + /lifeevents: streams available balancers as soon as each responds.
 * - play(): walks similar -> season -> episode / movie, splits " or " reserve streams, returns all
 *   qualities, voices and external subtitles (inline or via subtitles_call).
 * - RCH (/nws + /rch/result): passes rchtype=cors, uid, token, account_email; supports RchResult
 *   fallback. Never evaluates JavaScript ("eval"/"evalrun") sent by a server.
 * - Native Sync: /timecode/dump, /timecode/set, /bookmark/dump, /bookmark/sync (when enabled).
 *
 * Add in Glint: Settings -> Extensions -> Add -> the address of this file, then set «Адреса Lampac».
 * ES5 on purpose: Glint runs extension files as they are on Chromium 56 (Samsung Tizen 4).
 */
(function () {
    'use strict';

    var lampacOrigin = '';   // the origin Lampac writes into its own links, learned from /lite/events
    var extIdsCache = {};    // item.id -> { imdb_id, kinopoisk_id }

    function server(ctx) { return String(ctx.get('server') || '').replace(/\/+$/, ''); }

    function uid8() {
        var s = '';
        while (s.length < 8) s += Math.random().toString(36).slice(2);
        return s.slice(0, 8).toLowerCase();
    }

    function uid32() {
        var s = '';
        while (s.length < 32) s += Math.random().toString(36).slice(2);
        return s.slice(0, 32);
    }

    function ensureUid(ctx) {
        var id = ctx.get('uid');
        if (!id) { id = uid8(); ctx.set('uid', id); }
        return id;
    }

    function addParam(url, k, v) {
        if (v == null || v === '' || url.indexOf(k + '=') >= 0) return url;
        return url + (url.indexOf('?') < 0 ? '?' : '&') + k + '=' + encodeURIComponent(v);
    }

    function authUrl(ctx, url, withRch) {
        url = String(url || '');
        url = addParam(url, 'uid', ensureUid(ctx));
        var token = ctx.get('token');
        if (token) url = addParam(url, 'token', token);
        var email = ctx.get('account_email');
        if (email) url = addParam(url, 'account_email', email);
        var nwsId = ctx.get('nws_id');
        if (nwsId) url = addParam(url, 'nws_id', nwsId);
        if (withRch) url = addParam(url, 'rchtype', 'cors');
        return url;
    }

    function query(item) {
        var serial = item.tmdb && item.tmdb.type === 'tv' ? 1 : 0;
        var tmdbId = item.tmdb ? item.tmdb.id : '';
        var p = {
            id: tmdbId, tmdb_id: tmdbId, imdb_id: item.imdb || '', kinopoisk_id: item.kp || '',
            title: item.title || '', original_title: item.original || '', original_language: item.lang || '',
            year: item.year || '', source: 'tmdb', serial: serial, rjson: 'true'
        };
        return Object.keys(p).map(function (k) { return k + '=' + encodeURIComponent(p[k]); }).join('&');
    }

    // Lampac's own links -> the address set in Glint
    function local(ctx, url) {
        url = String(url || '');
        var s = server(ctx);
        if (lampacOrigin && url.indexOf(lampacOrigin) === 0) return s + url.slice(lampacOrigin.length);
        if (url.charAt(0) === '/') return s + url;
        return url;
    }

    function withJson(url) { return /[?&]rjson=/.test(url) ? url : url + (url.indexOf('?') < 0 ? '?' : '&') + 'rjson=true'; }

    function originOf(url) { var m = /^(https?:\/\/[^\/]+)/.exec(url || ''); return m ? m[1] : ''; }

    function splitReserve(ctx, raw) {
        var s = String(raw || '').trim();
        if (!s) return { url: '', reserve: '' };
        var parts = s.split(' or ');
        return {
            url: local(ctx, parts[0].trim()),
            reserve: parts[1] ? local(ctx, parts[1].trim()) : ''
        };
    }

    function parseQualities(ctx, m) {
        var q = (m && m.quality) || {};
        var keys = Object.keys(q).sort(function (a, b) {
            return (parseInt(b, 10) || 0) - (parseInt(a, 10) || 0);
        });
        var list = [];
        keys.forEach(function (k) {
            var sp = splitReserve(ctx, q[k]);
            if (sp.url) list.push({ label: k, url: sp.url, reserve: sp.reserve });
        });
        return list;
    }

    function pickStream(ctx, m, wantQuality) {
        var qualities = parseQualities(ctx, m);
        var chosen = null;
        if (wantQuality && qualities.length) {
            chosen = qualities.filter(function (q) { return q.label === wantQuality; })[0] || null;
        }
        if (!chosen && qualities.length) chosen = qualities[0];
        var fallback = splitReserve(ctx, m && m.url);
        var url = (chosen && chosen.url) || fallback.url;
        var reserve = (chosen && chosen.reserve) || fallback.reserve;
        return {
            url: url,
            reserve: reserve,
            qualities: qualities,
            quality: chosen ? chosen.label : ''
        };
    }

    function normalizeSubs(ctx, arr) {
        if (!arr || !arr.length) return [];
        var out = [];
        arr.forEach(function (s, i) {
            var u = typeof s === 'string' ? s : (s && (s.url || s.file || s.src));
            if (!u) return;
            out.push({
                label: (s && (s.label || s.name || s.title || s.lang)) || ('Субтитри ' + (i + 1)),
                url: local(ctx, u)
            });
        });
        return out;
    }

    function loadExtraSubs(ctx, subCallUrl, existing) {
        var list = existing.slice();
        if (!subCallUrl) return Promise.resolve(list);
        return ctx.getJSON(authUrl(ctx, local(ctx, subCallUrl), false), 6000).then(function (subs) {
            return list.concat(normalizeSubs(ctx, Array.isArray(subs) ? subs : (subs && subs.subtitles) || []));
        }, function () {
            return list;
        });
    }

    function choose(list, item) {
        var year = String(item.year || '');
        return list.filter(function (x) { return year && String(x.year || '') === year; })[0] || list[0] || null;
    }

    function enrichExternalIds(ctx, item) {
        var s = server(ctx);
        if (!s || !item || !item.tmdb || !item.tmdb.id) return Promise.resolve();
        if (item.imdb && item.kp) return Promise.resolve();
        if (extIdsCache[item.id]) {
            var cached = extIdsCache[item.id];
            if (!item.imdb && cached.imdb_id) item.imdb = cached.imdb_id;
            if (!item.kp && cached.kinopoisk_id) item.kp = cached.kinopoisk_id;
            return Promise.resolve();
        }
        var serial = item.tmdb.type === 'tv' ? 1 : 0;
        var url = authUrl(ctx, s + '/externalids?id=' + encodeURIComponent(item.tmdb.id) + '&serial=' + serial, false);
        return ctx.getJSON(url, 5000).then(function (d) {
            if (d && typeof d === 'object') {
                extIdsCache[item.id] = d;
                if (!item.imdb && d.imdb_id) item.imdb = d.imdb_id;
                if (!item.kp && d.kinopoisk_id) item.kp = d.kinopoisk_id;
            }
        }, function () { /* optional endpoint */ });
    }

    function mapSources(list) {
        var out = [];
        var seen = {};
        (list || []).forEach(function (x) {
            if (!x || x.show === false) return;
            if (!lampacOrigin && x.url) lampacOrigin = originOf(x.url);
            var id = String(x.balanser || (x.name ? x.name.split(' ')[0] : '') || '').toLowerCase();
            if (!id || seen[id + '|' + x.name]) return;
            seen[id + '|' + x.name] = 1;
            out.push({ id: id, name: x.name || id, url: x.url || '', note: '' });
        });
        return out;
    }

    // ── RCH (matches Core/plugins/invc-rch_nws.js protocol, without eval) ──
    var rch = { ready: null, ws: null, ping: 0 };

    function form(data) {
        if (typeof data === 'string') return data;
        return Object.keys(data).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(data[k]); }).join('&');
    }

    function rchRequest(ctx, args) {
        var rchId = args[0], url = args[1], data = args[2], headers = args[3] || {};
        function answer(text) {
            var resUrl = authUrl(ctx, server(ctx) + '/rch/result?id=' + encodeURIComponent(rchId), false);
            ctx.request('POST', resUrl, text || '', { 'Content-Type': 'text/plain' }, 15000)
                .catch(function () {
                    try {
                        if (rch.ws) rch.ws.send(JSON.stringify({ method: 'RchResult', args: [rchId, ''] }));
                    } catch (e) { /* closed */ }
                });
        }
        if (url === 'ping') { answer('pong'); return; }
        if (url === 'eval' || url === 'evalrun') { answer(''); return; }   // never run code sent by a server
        var body = data == null || data === '' ? null : form(data);
        var h = {};
        Object.keys(headers).forEach(function (k) { h[k] = headers[k]; });
        if (body && !h['Content-Type'] && !h['content-type']) h['Content-Type'] = 'application/x-www-form-urlencoded';
        ctx.request(body ? 'POST' : 'GET', url, body, h, 8000).then(function (r) { answer(r.text); }, function () { answer(''); });
    }

    function rchConnect(ctx) {
        if (rch.ready) return rch.ready;
        var id = ctx.get('nws_id');
        if (!id) { id = uid32(); ctx.set('nws_id', id); }
        var url = server(ctx).replace(/^http/, 'ws') + '/nws?id=' + encodeURIComponent(id) + '&ver=1';
        rch.ready = new Promise(function (resolve, reject) {
            var ws;
            var settled = false;
            var timer = setTimeout(function () { reset(); if (!settled) { settled = true; reject(new Error('RCH: Lampac не відповів')); } }, 10000);
            function reset() {
                rch.ready = null;
                clearInterval(rch.ping);
                try { if (ws) ws.close(); } catch (e) { /* closed */ }
            }
            try { ws = new WebSocket(url); } catch (e) { clearTimeout(timer); rch.ready = null; reject(e); return; }
            rch.ws = ws;
            ws.onmessage = function (ev) {
                if (ev.data === 'pong') return;
                var m;
                try { m = JSON.parse(ev.data); } catch (e) { return; }
                if (!m || !m.method) return;
                if (m.method === 'Connected') {
                    var host = (typeof location !== 'undefined' && location.host) ? location.host : '';
                    ws.send(JSON.stringify({ method: 'RchRegistry', args: [{ host: host, rchtype: 'cors', apkVersion: 0, player: 'inner' }] }));
                } else if (m.method === 'RchRegistry') {
                    clearTimeout(timer);
                    if (!settled) { settled = true; resolve(); }
                } else if (m.method === 'RchClient') {
                    rchRequest(ctx, m.args || []);
                }
            };
            ws.onerror = function () { clearTimeout(timer); rch.ready = null; clearInterval(rch.ping); };
            ws.onclose = function () { clearTimeout(timer); rch.ready = null; clearInterval(rch.ping); };
            rch.ping = setInterval(function () { try { ws.send('ping'); } catch (e) { /* closed */ } }, 50000);
        });
        return rch.ready;
    }

    function walk(ctx, item, url, opt, depth) {
        if (depth > 6) return Promise.reject(new Error('забагато переходів'));
        var reqUrl = authUrl(ctx, local(ctx, url), true);
        // some sources answer plain text ("exact match not found…") instead of JSON — that means nothing found
        return ctx.request('GET', reqUrl, null, null, 30000).then(function (r) {
            if (r.status < 200 || r.status >= 300) throw new Error('HTTP ' + r.status);
            var page;
            try { page = JSON.parse(r.text); } catch (e) { return null; }
            return page;
        }).then(function (page) {
            if (!page) return null;
            if (page.accsdb) throw new Error(page.msg || 'Потрібна авторизація Lampac');
            if (page.rch) {
                if (opt.rchTries >= 2) throw new Error('джерело через RCH не відповіло');
                opt.rchTries = (opt.rchTries || 0) + 1;
                return rchConnect(ctx).then(function () { return walk(ctx, item, url, opt, depth + 1); });
            }
            var data = page.data || [];
            var voiceList = page.voice || [];
            var voices = voiceList.map(function (v) { return v.name; });

            if (page.type === 'similar') {
                var pick = choose(data, item);
                return pick ? walk(ctx, item, withJson(pick.url), opt, depth + 1) : null;
            }
            if (page.type === 'season') {
                var s = data.filter(function (x) { return +x.id === opt.season || +x.name === opt.season; })[0] || (data.length === 1 ? data[0] : null);
                if (!s) throw new Error('нема сезону ' + opt.season);
                return walk(ctx, item, withJson(s.url), opt, depth + 1);
            }
            if (page.type === 'episode') {
                if (opt.voice && !opt.voiceTried) {
                    var v = voiceList.filter(function (x) { return x.name === opt.voice; })[0];
                    if (v && !v.active && v.url) { opt.voiceTried = true; return walk(ctx, item, withJson(v.url), opt, depth + 1); }
                }
                var ep = data.filter(function (x) { return +x.e === opt.episode; })[0];
                if (!ep) throw new Error('нема серії ' + opt.episode);
                var active = voiceList.filter(function (x) { return x.active; })[0];
                var pickedEp = pickStream(ctx, ep, opt.quality);
                var epSubs = normalizeSubs(ctx, ep.subtitles || page.subtitles || []);
                return loadExtraSubs(ctx, ep.subtitles_call || page.subtitles_call, epSubs).then(function (subs) {
                    return {
                        url: pickedEp.url,
                        reserve: pickedEp.reserve,
                        qualities: pickedEp.qualities,
                        quality: pickedEp.quality,
                        voices: voices,
                        voice: active ? active.name : (opt.voice || voices[0] || ''),
                        subtitles: subs
                    };
                });
            }
            if (page.type === 'movie') {
                var plays = data.filter(function (x) { return x.method === 'play' || x.method === 'call'; });
                var names = plays.map(function (x) { return x.translate || x.title || ''; });
                var m = (opt.voice && plays.filter(function (x) { return (x.translate || x.title) === opt.voice; })[0]) || plays[0];
                if (!m) return null;
                var mVoice = m.translate || m.title || '';
                if (m.method === 'call') {
                    return ctx.getJSON(authUrl(ctx, local(ctx, m.url), true), 20000).then(function (r) {
                        var merged = {
                            url: (r && r.url) || m.url,
                            quality: (r && r.quality) || m.quality
                        };
                        var pickedCall = pickStream(ctx, merged, opt.quality);
                        var callSubs = normalizeSubs(ctx, (r && r.subtitles) || m.subtitles || []);
                        return loadExtraSubs(ctx, (r && r.subtitles_call) || m.subtitles_call, callSubs).then(function (subs) {
                            return {
                                url: pickedCall.url,
                                reserve: pickedCall.reserve,
                                qualities: pickedCall.qualities,
                                quality: pickedCall.quality,
                                voices: names,
                                voice: mVoice,
                                subtitles: subs
                            };
                        });
                    });
                }
                var pickedMov = pickStream(ctx, m, opt.quality);
                var movSubs = normalizeSubs(ctx, m.subtitles || []);
                return loadExtraSubs(ctx, m.subtitles_call, movSubs).then(function (subs) {
                    return {
                        url: pickedMov.url,
                        reserve: pickedMov.reserve,
                        qualities: pickedMov.qualities,
                        quality: pickedMov.quality,
                        voices: names,
                        voice: mVoice,
                        subtitles: subs
                    };
                });
            }
            return null;
        });
    }

    // ── Native Sync (/timecode/* and /bookmark/*) ──
    var ID_RE = /^(movie|tv)-(\d+)(?:-s(\d+)e(\d+))?$/i;

    function syncEnabled(ctx) {
        return !!(server(ctx) && ctx.get('sync') !== false);
    }

    function parseDumpTimecodes(d) {
        var out = {};
        var bestStamp = {};
        var rows = (d && d.rows) || [];
        rows.forEach(function (r) {
            if (!r || r.deleted || !r.id) return;
            var m = ID_RE.exec(String(r.id));
            if (!m) return;
            var type = m[1].toLowerCase();
            var tmdbId = m[2];
            var key = type + tmdbId;
            var stamp = Number(r.watched_at || r.updated_at || 0);
            if (bestStamp[key] && stamp < bestStamp[key]) return;
            bestStamp[key] = stamp;
            var dur = Math.round((Number(r.duration) || 0) * 1000);
            var pos = Math.round((Number(r.position) || 0) * 1000);
            var pct = Number(r.percent) || (dur > 0 ? (pos / dur) * 100 : 0);
            var entry = { pos: pos, dur: dur, updated: stamp };
            if (type === 'tv' && m[3] && m[4]) {
                entry.s = parseInt(m[3], 10);
                entry.e = parseInt(m[4], 10);
            } else if (pct >= 92) {
                entry.pos = 0;
                entry.done = true;
            }
            out[key] = entry;
        });
        return out;
    }

    function parseDumpBookmarks(d) {
        var fav = [];
        var items = {};
        var rows = (d && d.rows) || [];
        rows.forEach(function (r) {
            if (!r || !r.categories) return;
            var c = r.categories;
            if (!c.book && !c.like && !c.wath && !c.watch) return;
            var card = r.card || {};
            var tmdbId = card.id || r.id;
            if (!tmdbId) return;
            var isTv = !!(card.name || card.first_air_date || card.original_name);
            var type = isTv ? 'tv' : 'movie';
            var key = type + String(tmdbId);
            if (fav.indexOf(key) < 0) fav.push(key);
            var backdrop = card.backdrop_path ? 'https://image.tmdb.org/t/p/w1280' + card.backdrop_path : '';
            var poster = card.poster_path ? 'https://image.tmdb.org/t/p/w342' + card.poster_path : '';
            var date = card.release_date || card.first_air_date || '';
            items[key] = {
                id: key,
                title: card.title || card.name || ('TMDB ' + tmdbId),
                year: String(date).slice(0, 4),
                genre: '',
                desc: card.overview || '',
                backdrop: backdrop,
                card: (backdrop ? backdrop.replace('/w1280/', '/w300/') : poster),
                tmdb: { id: Number(tmdbId) || tmdbId, type: type },
                section: isTv ? 'series' : 'movies'
            };
        });
        return { fav: fav, items: items };
    }

    Glint.register({
        id: 'lampac',
        name: 'Lampac',
        version: '0.2.0',
        settings: [
            { key: 'server', title: 'Адреса Lampac', type: 'text', placeholder: 'http://<host>:9118' },
            { key: 'token', title: 'Токен (якщо є accsdb)', type: 'password', placeholder: 'необовʼязково' },
            { key: 'account_email', title: 'Акаунт / email (Sync і провайдери)', type: 'text', placeholder: 'необовʼязково' },
            { key: 'sync', title: 'Синхронізація переглядів і «Мого»', type: 'toggle', default: true }
        ],
        sources: function (item, ctx, onUpdate) {
            var s = server(ctx);
            if (!s) return Promise.resolve([]);
            return enrichExternalIds(ctx, item).then(function () {
                var q = query(item);
                var eventsUrl = authUrl(ctx, s + '/lite/events?' + q + '&life=true', true);
                return ctx.getJSON(eventsUrl, 30000).then(function (resp) {
                    if (!resp) return [];
                    if (Array.isArray(resp)) return mapSources(resp);
                    if (resp.accsdb) { ctx.toast(resp.msg || 'Потрібна авторизація Lampac'); return []; }
                    if (!resp.life || !resp.memkey) return mapSources(resp.online || []);

                    var memkey = resp.memkey;
                    var started = Date.now();
                    var seen = 0;
                    var lastList = [];

                    function poll() {
                        var lifeUrl = authUrl(ctx, s + '/lifeevents?memkey=' + encodeURIComponent(memkey) + '&seen=' + seen + '&' + q, true);
                        var reqAt = Date.now();
                        return ctx.getJSON(lifeUrl, 3500).then(function (j) {
                            if (!j) return lastList;
                            if (j.accsdb) { ctx.toast(j.msg || 'Потрібна авторизація Lampac'); return lastList; }
                            var online = j.online || [];
                            var news = online.length > seen;
                            seen = online.length;
                            var mapped = mapSources(online);
                            if (mapped.length !== lastList.length) {
                                lastList = mapped;
                                if (typeof onUpdate === 'function') onUpdate(lastList);
                            }
                            if (j.ready || Date.now() - started >= 12000) return lastList;
                            var delay = (news || Date.now() - reqAt >= 1000) ? 500 : 900;
                            return new Promise(function (resolve) { setTimeout(resolve, delay); }).then(poll);
                        }, function () {
                            if (Date.now() - started >= 12000) return lastList;
                            return new Promise(function (resolve) { setTimeout(resolve, 1000); }).then(poll);
                        });
                    }

                    return poll();
                });
            });
        },
        play: function (item, sourceId, opt, ctx) {
            var s = server(ctx);
            if (!s) return Promise.reject(new Error('не задано адресу Lampac'));
            var q = query(item);
            var startUrl = opt.sourceUrl
                ? (local(ctx, opt.sourceUrl) + (opt.sourceUrl.indexOf('?') < 0 ? '?' : '&') + q)
                : (s + '/lite/' + encodeURIComponent(sourceId) + '?' + q);
            var o = { season: opt.season, episode: opt.episode, voice: opt.voice, quality: opt.quality };
            return walk(ctx, item, startUrl, o, 0);
        },
        syncLoad: function (ctx) {
            if (!syncEnabled(ctx)) return Promise.resolve(null);
            var s = server(ctx);
            var p1 = ctx.getJSON(authUrl(ctx, s + '/timecode/dump', false), 8000).catch(function () { return null; });
            var p2 = ctx.getJSON(authUrl(ctx, s + '/bookmark/dump', false), 8000).catch(function () { return null; });
            return Promise.all([p1, p2]).then(function (r) {
                var tc = parseDumpTimecodes(r[0]);
                var bm = parseDumpBookmarks(r[1]);
                return { progress: tc, fav: bm.fav, items: bm.items };
            });
        },
        syncProgress: function (item, prog, ctx) {
            if (!syncEnabled(ctx) || !item || !item.tmdb || !item.tmdb.id) return Promise.resolve();
            var s = server(ctx);
            var id = prog && prog.s
                ? ('tv-' + item.tmdb.id + '-s' + prog.s + 'e' + prog.e)
                : ('movie-' + item.tmdb.id);
            var posSec = Math.round(((prog && prog.pos) || 0) / 1000);
            var durSec = Math.round(((prog && prog.dur) || 0) / 1000);
            var pct = durSec > 0 ? Math.min(100, Math.round((posSec / durSec) * 100)) : (prog && prog.done ? 100 : 0);
            var now = Date.now();
            var body = JSON.stringify({
                rows: [{
                    id: id, position: posSec, duration: durSec, percent: pct,
                    watched_at: now, changed_at: now
                }]
            });
            return ctx.request('POST', authUrl(ctx, s + '/timecode/set', false), body, { 'Content-Type': 'application/json' }, 8000)
                .catch(function () { /* optional */ });
        },
        syncFav: function (item, on, ctx) {
            if (!syncEnabled(ctx) || !item || !item.tmdb || !item.tmdb.id) return Promise.resolve();
            var s = server(ctx);
            var isTv = item.tmdb.type === 'tv';
            var now = Date.now();
            var card = {
                id: item.tmdb.id,
                overview: item.desc || ''
            };
            if (isTv) {
                card.name = item.title || '';
                card.first_air_date = item.year ? item.year + '-01-01' : '';
            } else {
                card.title = item.title || '';
                card.release_date = item.year ? item.year + '-01-01' : '';
            }
            var body = JSON.stringify({
                rows: [{
                    id: String(item.tmdb.id),
                    card: card,
                    categories: on ? { book: now } : {},
                    changed_at: now
                }]
            });
            return ctx.request('POST', authUrl(ctx, s + '/bookmark/sync', false), body, { 'Content-Type': 'application/json' }, 8000)
                .catch(function () { /* optional */ });
        }
    });
})();
