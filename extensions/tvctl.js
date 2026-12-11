/**
 * Glint extension: remote control and diagnostics via Lampac EX.TvCtl.
 *
 * - Long-polls <Lampac>/tvctl/poll?dev=<dev>, executes commands, posts reports to /tvctl/report.
 * - Commands: {"cmd":"state"}, {"cmd":"debug"}, {"cmd":"key","keys":[...],"delay":120}, {"cmd":"reload"}.
 * - Reports: hello, result, error, xhr (requests to /lite, /lifeevents, /externalids, /timecode, /bookmark).
 *
 * Add in Glint: Settings -> Extensions -> Add -> the address of this file, then set «Адреса Lampac».
 * ES5 on purpose: Glint runs extension files as they are on Chromium 56 (Samsung Tizen 4).
 */
(function () {
    'use strict';

    var started = false;

    function trimText(el) {
        return ((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    }

    function redactUrl(url) {
        return String(url || '').replace(/([?&](?:token|account_email)=)[^&]*/gi, '$1***');
    }

    Glint.register({
        id: 'tvctl',
        name: 'Діагностика TvCtl',
        version: '0.1.0',
        settings: [
            { key: 'server', title: 'Адреса Lampac (з EX.TvCtl)', type: 'text', placeholder: 'http://<host>:9118' },
            { key: 'dev', title: 'Імʼя пристрою', type: 'text', default: 'TIZEN-glint', placeholder: 'TIZEN-glint' }
        ],
        init: function (ctx) {
            if (started) return;
            var base = String(ctx.get('server') || '').replace(/\/+$/, '');
            if (!base) return;
            started = true;

            var dev = String(ctx.get('dev') || 'TIZEN-glint').trim() || 'TIZEN-glint';
            var RealXHR = window.XMLHttpRequest;

            function send(method, path, body, cb) {
                var x = new RealXHR();
                x.__tvctl = true;
                x.open(method, base + path, true);
                x.timeout = 35000;
                if (body != null) {
                    try { x.setRequestHeader('Content-Type', 'text/plain; charset=utf-8'); } catch (e) { /* ignore */ }
                }
                x.onload = function () { if (cb) cb(x.status, x.responseText || ''); };
                x.onerror = x.ontimeout = function () { if (cb) cb(0, ''); };
                x.send(body == null ? null : body);
            }

            function report(obj) {
                try {
                    send('POST', '/tvctl/report?dev=' + encodeURIComponent(dev), JSON.stringify(obj));
                } catch (e) { /* ignore */ }
            }

            function snapState() {
                var st = typeof Glint.state === 'function' ? Glint.state() : {};
                var focusEl = document.querySelector('.focus');
                var titleEl = document.querySelector('#title h1');
                var srcEl = document.querySelector('#title [data-zone="tsrc"] .chip[data-kind="src"]');
                var toastEl = document.querySelector('.toast.on span');
                st.focus = trimText(focusEl);
                st.title = trimText(titleEl);
                st.source = trimText(srcEl);
                st.toast = trimText(toastEl);
                st.debug = typeof Glint.debug === 'function' ? Glint.debug() : null;
                return st;
            }

            // Observe Lampac / Sync XHR traffic without leaking token or email query params
            var origOpen = RealXHR.prototype.open;
            var origSend = RealXHR.prototype.send;
            RealXHR.prototype.open = function (method, url) {
                this.__tvctl_meta = { method: method, url: String(url || '') };
                return origOpen.apply(this, arguments);
            };
            RealXHR.prototype.send = function () {
                var self = this;
                if (!self.__tvctl && self.__tvctl_meta && /\/(lite|lifeevents|externalids|timecode|bookmark)\b/.test(self.__tvctl_meta.url)) {
                    var t0 = Date.now();
                    self.addEventListener('loadend', function () {
                        report({
                            ev: 'xhr',
                            method: self.__tvctl_meta.method,
                            url: redactUrl(self.__tvctl_meta.url),
                            status: self.status,
                            ms: Date.now() - t0
                        });
                    });
                }
                return origSend.apply(this, arguments);
            };

            window.addEventListener('error', function (e) {
                report({ ev: 'error', msg: String((e && e.message) || e) });
            });
            window.addEventListener('unhandledrejection', function (e) {
                var r = e && e.reason;
                report({ ev: 'error', msg: 'promise: ' + String((r && r.message) || r) });
            });

            function pressKeys(keys, delay, done) {
                var i = 0;
                function next() {
                    if (i >= keys.length) { done(); return; }
                    if (typeof Glint.press === 'function') Glint.press(keys[i]);
                    i++;
                    setTimeout(next, delay);
                }
                next();
            }

            function run(c) {
                if (!c || !c.cmd) {
                    report({ ev: 'result', ok: false, err: 'missing cmd' });
                    return;
                }
                if (c.cmd === 'state') {
                    report({ ev: 'result', cmd: 'state', ok: true, state: snapState() });
                } else if (c.cmd === 'debug') {
                    report({ ev: 'result', cmd: 'debug', ok: true, debug: typeof Glint.debug === 'function' ? Glint.debug() : null });
                } else if (c.cmd === 'key') {
                    var keys = Array.isArray(c.keys) ? c.keys : [];
                    pressKeys(keys, Number(c.delay) || 120, function () {
                        report({ ev: 'result', cmd: 'key', ok: true, state: snapState() });
                    });
                } else if (c.cmd === 'reload') {
                    report({ ev: 'result', cmd: 'reload', ok: true });
                    setTimeout(function () { location.reload(); }, 300);
                } else {
                    report({ ev: 'result', cmd: c.cmd, ok: false, err: 'unknown cmd' });
                }
            }

            function poll() {
                send('GET', '/tvctl/poll?dev=' + encodeURIComponent(dev), null, function (st, text) {
                    if (st === 200 && text) {
                        try { run(JSON.parse(text)); } catch (e) { report({ ev: 'error', msg: 'tvctl json: ' + e.message }); }
                        setTimeout(poll, 50);
                    } else if (st === 204) {
                        setTimeout(poll, 100);
                    } else {
                        setTimeout(poll, 4000);
                    }
                });
            }

            report({ ev: 'hello', app: 'glint', version: Glint.version, dev: dev });
            poll();
        }
    });
})();
