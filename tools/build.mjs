// Glint build: src + kit → dist (index.html, app.js, glint.css, config.xml, icon.png) → build/glint.wgt
//
//   npm run build            dist/, minified
//   npm run dev              dist/, not minified, with source maps (open dist/index.html in Chrome)
//   npm run wgt              + build/glint.wgt (unsigned; apps2samsung-cli signs it on install)
//   GLINT_TV=<tv ip> npm run tv   + sign, install and launch on the TV with apps2samsung-cli
//   GLINT_SELFTEST=<url> …        builds in the self-test (src/selftest.js): drives the remote and POSTs frame times
//   GLINT_PRESET=<file.json | json> — extensions and their settings applied on the first start (local builds only)
import { readFileSync, existsSync } from 'node:fs';
import { buildApp } from '../kit/build.mjs';

const args = new Set(process.argv.slice(2));
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));

function preset() {
  const v = process.env.GLINT_PRESET;
  if (!v) return '';
  const text = existsSync(v) ? readFileSync(v, 'utf8') : v;
  JSON.parse(text);   // fail the build on a broken preset, not the TV
  return text;
}

if (args.has('--install') && !process.env.GLINT_TV) { console.error('GLINT_TV=<TV ip> is required'); process.exit(2); }

await buildApp({
  name: 'glint',
  entry: 'src/main.js',
  html: 'src/index.html',
  css: ['kit/kit.css', 'src/styles.css'],
  icon: 'widget/icon.png',
  config: 'widget/config.xml',
  version: pkg.version,
  dev: args.has('--dev'),
  wgt: args.has('--wgt'),
  install: args.has('--install') ? process.env.GLINT_TV : '',
  define: {
    GLINT_VERSION: JSON.stringify(pkg.version),
    GLINT_SELFTEST: JSON.stringify(process.env.GLINT_SELFTEST || ''),
    GLINT_SELFTEST_MODE: JSON.stringify(process.env.GLINT_SELFTEST_MODE || ''),
    GLINT_PRESET: JSON.stringify(preset()),
  },
});
