/**
 * Glint extension: live anime rows from an anitop bridge (Hikka + AnimeON).
 *
 * Loads curated anime rows (today's/tomorrow's airing schedule, AnimeON top/popular,
 * Ukrainian dubs, ongoing, top rated, classics) for the «Аніме» section.
 * Alternates wide/poster cards with order 10..22 (right after lampac-mcp, before TMDB 30+),
 * marks items with `anime: true`, and caches responses for 5 minutes.
 *
 * Add in Glint: Settings -> Extensions -> Add -> the address of this file, then set «Адреса мосту anitop».
 * ES5 on purpose: Glint runs extension files as they are on Chromium 56 (Samsung Tizen 4).
 */
(function () {
    'use strict';

    var DEFAULT_IMG = 'https://image.tmdb.org/t/p/';
    var CACHE_TTL = 5 * 60 * 1000;

    var ROWS = [
        { key: 'today',      title: 'Вийшло сьогодні',        style: 'wide' },
        { key: 'tomorrow',   title: 'Очікується завтра',      style: 'poster' },
        { key: 'aon',        title: 'У топі — AnimeON',       style: 'wide' },
        { key: 'aonpop',     title: 'Популярні — AnimeON',    style: 'poster' },
        { key: 'ua',         title: 'З українською озвучкою', style: 'wide' },
        { key: 'ongoing',    title: 'Зараз виходить',         style: 'poster' },
        { key: 'prevseason', title: 'Минулий сезон',          style: 'wide' },
        { key: 'top',        title: 'Найкращі за рейтингом',  style: 'poster' },
        { key: 'highscore',  title: 'З високим рейтингом',    style: 'wide' },
        { key: 'new',        title: 'Новинки цього року',     style: 'poster' },
        { key: 'movies',     title: 'Фільми',                 style: 'wide' },
        { key: 'novel',      title: 'За ранобе',              style: 'poster' },
        { key: 'classic',    title: 'Класика',                style: 'wide' }
    ];

    var cache = null;
    var cacheAt = 0;
    var cacheKey = '';

    function cleanBase(u) {
        return String(u || '').replace(/\/+$/, '');
    }

    function imgRoot(ctx) {
        var custom = cleanBase(ctx.get('img_base'));
        return custom ? (custom + '/') : DEFAULT_IMG;
    }

    function mapItem(it, style, root) {
        if (!it || !it.id) return null;
        var hasPoster = !!it.poster_path;
        var hasBack = !!it.backdrop_path;
        if (style === 'poster' ? !hasPoster : (!hasBack && !hasPoster)) return null;
        var type = it.media_type === 'movie' ? 'movie' : 'tv';
        var year = String(it.first_air_date || it.release_date || '').slice(0, 4);
        var card = style === 'poster'
            ? (root + 'w342' + it.poster_path)
            : (hasBack ? (root + 'w300' + it.backdrop_path) : (root + 'w342' + it.poster_path));
        return {
            id: type + it.id,
            title: it.name || it.title || '',
            original: it.original_name || it.original_title || '',
            lang: it.original_language || 'ja',
            year: year,
            genre: 'Аніме',
            rating: it.vote_average || 0,
            desc: it.overview || '',
            anime: true,
            card: card,
            backdrop: hasBack ? (root + 'w1280' + it.backdrop_path) : '',
            tmdb: { id: it.id, type: type }
        };
    }

    Glint.register({
        id: 'anitop',
        name: 'Аніме (Hikka / AnimeON)',
        version: '0.1.0',
        settings: [
            { key: 'url', title: 'Адреса мосту anitop', type: 'text', placeholder: 'https://<host>/anitop' },
            { key: 'img_base', title: 'Проксі картинок TMDB (необовʼязково)', type: 'text', placeholder: 'https://image.tmdb.org/t/p/' }
        ],
        rows: function (section, ctx) {
            if (section !== 'anime') return Promise.resolve([]);
            var base = cleanBase(ctx.get('url'));
            if (!base) return Promise.resolve([]);
            var root = imgRoot(ctx);
            var key = base + '|' + root;
            var now = Date.now();
            if (cache && cacheKey === key && now - cacheAt < CACHE_TTL) return cache;

            cacheKey = key;
            cacheAt = now;
            cache = Promise.all(ROWS.map(function (spec, idx) {
                var sep = base.indexOf('?') < 0 ? '?' : '&';
                var reqUrl = base + sep + 'kind=' + encodeURIComponent(spec.key) + '&strict=1&page=1';
                return ctx.getJSON(reqUrl, 15000).then(function (d) {
                    var items = ((d && d.results) || []).map(function (it) {
                        return mapItem(it, spec.style, root);
                    }).filter(Boolean);
                    if (!items.length) return null;
                    return {
                        title: spec.title,
                        style: spec.style,
                        order: 10 + idx,
                        items: items
                    };
                }, function () { return null; });
            })).then(function (list) {
                var ready = list.filter(Boolean);
                if (!ready.length) { cache = null; cacheAt = 0; }
                return ready;
            }, function (err) {
                cache = null;
                cacheAt = 0;
                throw err;
            });
            return cache;
        }
    });
})();
