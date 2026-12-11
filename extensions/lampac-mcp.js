/**
 * Glint extension: AI-curated rows from lampac-mcp.
 *
 * Takes the rows lampac-mcp keeps for the main screen (GET <lampac-mcp>/api/collection) and gives them to
 * Glint's sections by their `kind`: movies -> Фільми, series -> Серіали, cartoons -> Мультфільми, anime -> Аніме.
 * Preserves cabinet row order (order 0..N, before TMDB 30+), passes full metadata (year, rating, genre, desc)
 * with a lightweight 24h fallback lookup via <lampac-mcp>/api/tmdb/* for hero cards, and refreshes the feed every 60s.
 *
 * Add in Glint: Settings -> Extensions -> Add -> the address of this file, then set «Адреса lampac-mcp».
 * ES5 on purpose: Glint runs extension files as they are on Chromium 56 (Samsung Tizen 4).
 */
(function () {
    'use strict';

    var IMG = 'https://image.tmdb.org/t/p/';
    var KIND = { movies: 'movies', series: 'series', cartoons: 'cartoons', anime: 'anime' };
    var CACHE_TTL = 60000;
    var META_TTL = 24 * 60 * 60 * 1000;
    var META_KEY = 'glint.mcp.meta';

    var cache = null;
    var cacheAt = 0;
    var cacheServer = '';

    function serverUrl(ctx) {
        return String(ctx.get('server') || '').replace(/\/+$/, '');
    }

    function imgBase(ctx) {
        var s = serverUrl(ctx);
        return (s && ctx.get('proxy_img')) ? (s + '/api/tmdb-img/') : IMG;
    }

    function capFirst(s) {
        s = String(s || '').trim();
        return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
    }

    function genreText(genres) {
        if (!genres || !genres.length) return '';
        return genres.slice(0, 2).map(function (g) {
            return capFirst(typeof g === 'string' ? g : (g && g.name));
        }).filter(Boolean).join(', ');
    }

    function collection(ctx) {
        var server = serverUrl(ctx);
        if (!server) return Promise.resolve(null);
        var now = Date.now();
        if (!cache || cacheServer !== server || now - cacheAt > CACHE_TTL) {
            cacheServer = server;
            cacheAt = now;
            cache = ctx.getJSON(server + '/api/collection').catch(function (e) {
                cache = null;
                cacheAt = 0;
                throw e;
            });
        }
        return cache;
    }

    function readMetaCache() {
        try { return JSON.parse(localStorage.getItem(META_KEY) || '{}') || {}; }
        catch (e) { return {}; }
    }

    function writeMetaCache(m) {
        var keys = Object.keys(m);
        if (keys.length > 120) {
            keys.sort(function (a, b) { return (m[a].t || 0) - (m[b].t || 0); });
            keys.slice(0, keys.length - 120).forEach(function (k) { delete m[k]; });
        }
        try { localStorage.setItem(META_KEY, JSON.stringify(m)); } catch (e) {}
    }

    function applyMeta(target, d) {
        if (!d) return;
        if (!target.desc && d.overview) target.desc = d.overview;
        var y = String(d.release_date || d.first_air_date || '').slice(0, 4);
        if (!target.year && y) target.year = y;
        if (!target.rating && d.vote_average) target.rating = d.vote_average;
        if (!target.genre && d.genres && d.genres.length) target.genre = genreText(d.genres);
        var orig = d.original_title || d.original_name || '';
        if (!target.original && orig) target.original = orig;
    }

    function enrichHeroItems(ctx, rows) {
        var server = serverUrl(ctx);
        if (!server || !rows.length) return Promise.resolve(rows);
        var store = readMetaCache();
        var now = Date.now();
        var todo = [];
        var seen = {};
        rows.forEach(function (r) {
            (r.items || []).forEach(function (it) {
                if (!it || !it.backdrop || !it.tmdb || seen[it.id]) return;
                seen[it.id] = 1;
                var hit = store[it.id];
                if (hit && now - hit.t < META_TTL) { applyMeta(it, hit.d); return; }
                if ((!it.desc || !it.year || !it.rating) && todo.length < 3) todo.push(it);
            });
        });
        if (!todo.length) return Promise.resolve(rows);
        return Promise.all(todo.map(function (it) {
            var type = it.tmdb.type === 'tv' ? 'tv' : 'movie';
            return ctx.getJSON(server + '/api/tmdb/' + type + '/' + it.tmdb.id + '?language=uk-UA', 2500)
                .then(function (d) {
                    if (d && d.id) {
                        var slim = {
                            overview: d.overview || '',
                            release_date: d.release_date || '',
                            first_air_date: d.first_air_date || '',
                            vote_average: d.vote_average || 0,
                            genres: (d.genres || []).slice(0, 3).map(function (g) { return g.name; }),
                            original_title: d.original_title || d.original_name || ''
                        };
                        store[it.id] = { t: Date.now(), d: slim };
                        applyMeta(it, slim);
                    }
                }, function () { /* optional fallback */ });
        })).then(function () {
            writeMetaCache(store);
            return rows;
        });
    }

    function item(it, style, root) {
        var type = it.media_type === 'tv' ? 'tv' : 'movie';
        var year = String(it.release_date || it.first_air_date || '').slice(0, 4);
        return {
            id: type + it.id,
            title: it.title || it.name || '',
            original: it.original_title || it.original_name || '',
            year: year,
            genre: genreText(it.genres),
            rating: it.vote_average || 0,
            desc: it.overview || '',
            card: style === 'poster'
                ? (it.poster_path ? root + 'w342' + it.poster_path : '')
                : (it.backdrop_path ? root + 'w300' + it.backdrop_path : ''),
            backdrop: it.backdrop_path ? root + 'w1280' + it.backdrop_path : '',
            tmdb: { id: it.id, type: type }
        };
    }

    Glint.register({
        id: 'lampac-mcp',
        name: 'Ряди lampac-mcp',
        version: '0.2.0',
        settings: [
            { key: 'server', title: 'Адреса lampac-mcp', type: 'text', placeholder: 'http://<host>:8787' },
            { key: 'proxy_img', title: 'Картинки через lampac-mcp', type: 'toggle', default: false }
        ],
        rows: function (section, ctx) {
            var kind = KIND[section];
            if (!kind) return Promise.resolve([]);
            var root = imgBase(ctx);
            return collection(ctx).then(function (d) {
                if (!d) return [];
                var matched = (d.rows || []).filter(function (r) { return r.kind === kind; }).map(function (r, idx) {
                    var style = r.style === 'poster' ? 'poster' : 'wide';
                    return {
                        title: r.title,
                        ai: true,
                        style: style,
                        order: idx,
                        items: (r.items || []).map(function (it) { return item(it, style, root); })
                    };
                });
                return enrichHeroItems(ctx, matched);
            });
        }
    });
})();
