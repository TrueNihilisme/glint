/**
 * Glint extension: TorrServer streaming + JacRed / Jackett / Prowlarr search.
 *
 * Searches configured torrent indexers (JacRed/Jackett `/api/v2.0/indexers/all/results`
 * and optional Prowlarr `/api/v1/search`), deduplicates and ranks releases (seeders, UKR audio,
 * quality), marks them with `torrent: true` for Glint's «ТОРЕНТИ» picker, adds the chosen
 * magnet/link to TorrServer (`/torrents`), picks the movie or episode file, and returns `/stream/*`.
 *
 * ES5 on purpose: Glint runs extension files as they are on Chromium 56 (Samsung Tizen 4).
 */
(function () {
    'use strict';

    var VIDEO_RE = /\.(mkv|mp4|avi|ts|m2ts|webm|mov|m4v)$/i;

    function clean(u) {
        return String(u || '').replace(/\/+$/, '');
    }

    function tsHeaders(ctx) {
        var h = { 'Content-Type': 'application/json' };
        var user = String(ctx.get('user') || '');
        var pass = String(ctx.get('pass') || '');
        if (user && typeof btoa === 'function') {
            try { h.Authorization = 'Basic ' + btoa(user + ':' + pass); } catch (e) { /* non-ASCII */ }
        }
        return h;
    }

    function streamAuthUrl(ctx, url) {
        var user = String(ctx.get('user') || '');
        var pass = String(ctx.get('pass') || '');
        if (!user) return url;
        return url.replace(/^(https?:\/\/)/i, '$1' + encodeURIComponent(user) + ':' + encodeURIComponent(pass) + '@');
    }

    function fmtSize(bytes) {
        var n = Number(bytes) || 0;
        if (n <= 0) return '';
        var gb = n / 1073741824;
        if (gb >= 1) return (Math.round(gb * 10) / 10) + ' ГБ';
        return Math.max(1, Math.round(n / 1048576)) + ' МБ';
    }

    function hashOf(link) {
        var m = /urn:btih:([a-zA-Z0-9]{32,40})/i.exec(String(link || ''));
        return m ? m[1].toLowerCase() : '';
    }

    function parseRelease(title) {
        var t = String(title || '');
        var qual = '';
        var qualRank = 0;
        if (/\b(2160p?|4k|uhd)\b/i.test(t)) { qual = '4K'; qualRank = 4; }
        else if (/\b(1080p?|fhd|bdremux|remux)\b/i.test(t)) { qual = '1080p'; qualRank = 3; }
        else if (/\b(720p?|hdrip|hd)\b/i.test(t)) { qual = '720p'; qualRank = 2; }
        else if (/\b(480p?|dvdrip|sd)\b/i.test(t)) { qual = '480p'; qualRank = 1; }
        var hdr = /\b(hdr10\+|hdr10|hdr|dolby.?vision|\bdv\b)\b/i.test(t);
        var hevc = /\b(hevc|h\.?265|x265)\b/i.test(t);
        var ukr = /(?:^|[^a-zа-яіїєґ])(ukr|ua|укр)(?:$|[^a-zа-яіїєґ])|україн/i.test(t);
        return { qual: qual, qualRank: qualRank, hdr: hdr, hevc: hevc, ukr: ukr };
    }

    function buildQueryUrl(base, qText, item, apiKey) {
        var serial = item.tmdb && item.tmdb.type === 'tv' ? 2 : 1;
        var p = [
            'Query=' + encodeURIComponent(qText),
            'title=' + encodeURIComponent(item.title || qText),
            'title_original=' + encodeURIComponent(item.original || ''),
            'year=' + encodeURIComponent(item.year || ''),
            'is_serial=' + serial
        ];
        if (apiKey) p.push('apikey=' + encodeURIComponent(apiKey));
        return base + '/api/v2.0/indexers/all/results?' + p.join('&');
    }

    function queryJacredOnce(ctx, base, qText, item, apiKey) {
        if (!qText) return Promise.resolve([]);
        var url = buildQueryUrl(base, qText, item, apiKey);
        return ctx.getJSON(url, 12000).then(function (d) {
            var arr = (d && (d.Results || d.results)) || (Array.isArray(d) ? d : []);
            return arr.map(function (r) {
                var link = r && (r.MagnetUri || r.Link || r.magnet);
                if (!r || !r.Title || !link) return null;
                return {
                    title: String(r.Title),
                    link: String(link),
                    tracker: String(r.Tracker || ''),
                    size: Number(r.Size) || 0,
                    seeders: Number(r.Seeders) || 0
                };
            }).filter(Boolean);
        }, function () { return []; });
    }

    function queryJacred(ctx, item) {
        var base = clean(ctx.get('indexer'));
        if (!base) return Promise.resolve([]);
        var apiKey = String(ctx.get('indexer_key') || '');
        var orig = String(item.original || '').trim();
        var loc = String(item.title || '').trim();
        var primary = (orig || loc) + (item.year ? (' ' + item.year) : '');
        var jobs = [queryJacredOnce(ctx, base, primary, item, apiKey)];
        if (loc && orig && loc.toLowerCase() !== orig.toLowerCase()) {
            jobs.push(queryJacredOnce(ctx, base, loc, item, apiKey));
        }
        return Promise.all(jobs).then(function (lists) {
            return [].concat.apply([], lists);
        });
    }

    function queryProwlarr(ctx, item) {
        var base = clean(ctx.get('prowlarr'));
        var key = String(ctx.get('prowlarr_key') || '');
        if (!base || !key) return Promise.resolve([]);
        var q = String(item.original || item.title || '').trim();
        if (!q) return Promise.resolve([]);
        var url = base + '/api/v1/search?query=' + encodeURIComponent(q) + '&type=search';
        return ctx.request('GET', url, null, { 'X-Api-Key': key }, 12000).then(function (res) {
            if (res.status < 200 || res.status >= 300) return [];
            var arr;
            try { arr = JSON.parse(res.text); } catch (e) { return []; }
            if (!Array.isArray(arr)) return [];
            return arr.map(function (r) {
                var link = r && (r.magnetUrl || r.downloadUrl || r.guid);
                if (!r || !r.title || !link) return null;
                return {
                    title: String(r.title),
                    link: String(link),
                    tracker: String(r.indexer || ''),
                    size: Number(r.size) || 0,
                    seeders: Number(r.seeders) || 0
                };
            }).filter(Boolean);
        }, function () { return []; });
    }

    function mergeAndSort(raw) {
        var seen = {};
        var list = [];
        raw.forEach(function (r) {
            var h = hashOf(r.link);
            var key = h || (r.title.toLowerCase() + '|' + r.size);
            if (seen[key]) {
                if (r.seeders > seen[key].seeders) seen[key].seeders = r.seeders;
                return;
            }
            var info = parseRelease(r.title);
            var entry = {
                title: r.title,
                link: r.link,
                tracker: r.tracker,
                size: r.size,
                seeders: r.seeders,
                info: info
            };
            seen[key] = entry;
            list.push(entry);
        });
        list.sort(function (a, b) {
            var sa = a.seeders > 0 ? 1 : 0;
            var sb = b.seeders > 0 ? 1 : 0;
            if (sb !== sa) return sb - sa;
            if ((b.info.ukr ? 1 : 0) !== (a.info.ukr ? 1 : 0)) return (b.info.ukr ? 1 : 0) - (a.info.ukr ? 1 : 0);
            if (b.info.qualRank !== a.info.qualRank) return b.info.qualRank - a.info.qualRank;
            return b.seeders - a.seeders;
        });
        return list.slice(0, 30);
    }

    function formatLabel(r) {
        var tags = [];
        if (r.info.qual) tags.push(r.info.qual);
        if (r.info.hdr) tags.push('HDR');
        var sz = fmtSize(r.size);
        if (sz) tags.push(sz);
        tags.push('↑' + r.seeders);
        if (r.info.ukr) tags.push('UKR');
        if (r.tracker) tags.push(r.tracker);
        var t = r.title;
        if (t.length > 78) t = t.slice(0, 77) + '…';
        return (tags.length ? tags.join(' · ') + ' — ' : '') + t;
    }

    function stripNoise(p) {
        return String(p || '')
            .replace(/\b(2160p?|1080p?|720p?|480p?|360p?|x264|x265|h\.?264|h\.?265|10bit|8bit|19\d\d|20\d\d)\b/ig, ' ');
    }

    function pickVideoFile(files, season, episode) {
        var all = (files || []).filter(function (f) { return f && f.path && VIDEO_RE.test(f.path); });
        if (!all.length) return (files && files[0]) || null;
        var noSamples = all.filter(function (f) { return !/\bsample\b/i.test(f.path); });
        var videos = noSamples.length ? noSamples : all;
        if (season > 0 && episode > 0) {
            var sorted = videos.slice().sort(function (a, b) { return a.path < b.path ? -1 : a.path > b.path ? 1 : 0; });
            var seRe = new RegExp('(?:s0?' + season + '\\s*[._-]*\\s*e0?' + episode + '|\\b' + season + 'x0?' + episode + ')(?!\\d)', 'i');
            var exact = sorted.filter(function (f) { return seRe.test(f.path); })[0];
            if (exact) return exact;
            var epRe = new RegExp('(?:^|[^0-9])e?0?' + episode + '(?!\\d)', 'i');
            var byEp = sorted.filter(function (f) { return epRe.test(stripNoise(f.path.split('/').pop())); })[0];
            if (byEp) return byEp;
            return sorted[Math.min(episode - 1, sorted.length - 1)];
        }
        return videos.slice().sort(function (a, b) { return (Number(b.length) || 0) - (Number(a.length) || 0); })[0];
    }

    function delay(ms) {
        return new Promise(function (resolve) { setTimeout(resolve, ms); });
    }

    function pollFiles(ctx, tsUrl, hash, tries) {
        return ctx.request('POST', tsUrl + '/torrents', JSON.stringify({ action: 'get', hash: hash }), tsHeaders(ctx), 10000)
            .then(function (res) {
                var d = null;
                try { d = JSON.parse(res.text); } catch (e) { d = null; }
                if (d && d.file_stats && d.file_stats.length) return d;
                if (tries <= 0) return d || { hash: hash, file_stats: [] };
                return delay(1200).then(function () { return pollFiles(ctx, tsUrl, hash, tries - 1); });
            }, function () {
                if (tries <= 0) return { hash: hash, file_stats: [] };
                return delay(1200).then(function () { return pollFiles(ctx, tsUrl, hash, tries - 1); });
            });
    }

    Glint.register({
        id: 'torrserver',
        name: 'TorrServer + Торенти',
        version: '0.1.0',
        settings: [
            { key: 'server', title: 'Адреса TorrServer', type: 'text', placeholder: 'http://<host>:8090' },
            { key: 'user', title: 'Логін TorrServer (необовʼязково)', type: 'text', placeholder: '' },
            { key: 'pass', title: 'Пароль TorrServer (необовʼязково)', type: 'password', placeholder: '' },
            { key: 'indexer', title: 'Індексатор JacRed / Jackett', type: 'text', placeholder: 'http://<host>:9117' },
            { key: 'indexer_key', title: 'API-ключ Jackett (необовʼязково)', type: 'password', placeholder: '' },
            { key: 'prowlarr', title: 'Prowlarr (необовʼязково)', type: 'text', placeholder: 'http://<host>:9696' },
            { key: 'prowlarr_key', title: 'API-ключ Prowlarr', type: 'password', placeholder: '' }
        ],
        sources: function (item, ctx) {
            var ts = clean(ctx.get('server'));
            var hasIdx = !!(clean(ctx.get('indexer')) || (clean(ctx.get('prowlarr')) && ctx.get('prowlarr_key')));
            if (!ts || !hasIdx) return Promise.resolve([]);
            return Promise.all([queryJacred(ctx, item), queryProwlarr(ctx, item)]).then(function (parts) {
                return mergeAndSort([].concat.apply([], parts)).map(function (r, idx) {
                    return {
                        id: 't' + idx,
                        torrent: true,
                        name: formatLabel(r),
                        url: r.link,
                        note: ''
                    };
                });
            });
        },
        play: function (item, sourceId, opt, ctx) {
            var tsUrl = clean(ctx.get('server'));
            if (!tsUrl) return Promise.reject(new Error('Не задано адресу TorrServer'));
            if (!opt || !opt.sourceUrl) return Promise.reject(new Error('Відсутнє посилання на роздачу'));
            var body = JSON.stringify({
                action: 'add',
                link: opt.sourceUrl,
                title: item.title || '',
                poster: item.card || '',
                save_to_db: false
            });
            return ctx.request('POST', tsUrl + '/torrents', body, tsHeaders(ctx), 15000).then(function (res) {
                if (res.status < 200 || res.status >= 300) throw new Error('TorrServer HTTP ' + res.status);
                var d = null;
                try { d = JSON.parse(res.text); } catch (e) { d = null; }
                var hash = (d && d.hash) || hashOf(opt.sourceUrl);
                if (!hash) throw new Error('TorrServer не повернув hash');
                if (d && d.file_stats && d.file_stats.length) return { hash: hash, files: d.file_stats };
                return pollFiles(ctx, tsUrl, hash, 10).then(function (got) {
                    return { hash: (got && got.hash) || hash, files: (got && got.file_stats) || [] };
                });
            }).then(function (info) {
                var chosen = pickVideoFile(info.files, opt.season || 0, opt.episode || 0);
                if (!chosen) throw new Error('Не знайдено відеофайл у роздачі');
                var idx = chosen.id != null ? chosen.id : 1;
                var fname = chosen.path ? chosen.path.split('/').pop() : 'video.mkv';
                var url = tsUrl + '/stream/' + encodeURIComponent(fname) +
                    '?link=' + encodeURIComponent(info.hash) + '&index=' + encodeURIComponent(idx) + '&play';
                return { url: streamAuthUrl(ctx, url) };
            });
        }
    });
})();
