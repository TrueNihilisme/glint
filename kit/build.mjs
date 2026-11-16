// Build a Samsung Tizen 4 TV app (Chromium 56): JS → one IIFE bundle for chrome56, CSS files joined,
// page / icon / config.xml copied, optionally zipped into a .wgt and installed with apps2samsung-cli.
//
//   import { buildApp } from '<kit>/build.mjs';
//   await buildApp({ name: 'myapp', entry: 'src/main.js', html: 'src/index.html', css: ['<kit>/kit.css', 'src/app.css'],
//                    icon: 'widget/icon.png', config: 'widget/config.xml', version: '1.0.0',
//                    define: { MY_FLAG: '""' }, dev: false, wgt: true, install: '<tv ip>' });
//
// dist/ gets index.html, app.js, <name>.css, icon.png, config.xml ({{version}} filled in); build/<name>.wgt.
// The .wgt is unsigned — apps2samsung-cli signs it on install.
// The target is chrome56: esbuild lowers newer syntax (object spread, optional chaining, …) and refuses what it
// cannot lower — that is the point.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, copyFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';

export async function buildApp(o) {
  const out = o.out || 'dist';
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  await build({
    entryPoints: [o.entry],
    bundle: true,
    format: 'iife',
    target: ['chrome56'],
    minify: !o.dev,
    sourcemap: o.dev ? 'inline' : false,
    outfile: out + '/app.js',
    define: o.define || {},
    logLevel: 'info',
  });

  copyFileSync(o.html, out + '/index.html');
  writeFileSync(out + '/' + o.name + '.css', (o.css || []).map((f) => readFileSync(f, 'utf8')).join('\n'));
  if (o.icon) copyFileSync(o.icon, out + '/icon.png');
  writeFileSync(out + '/config.xml', readFileSync(o.config, 'utf8').replace('{{version}}', o.version || '0.0.1'));

  const wgt = 'build/' + o.name + '.wgt';
  if (o.wgt || o.install) {
    mkdirSync('build', { recursive: true });
    rmSync(wgt, { force: true });
    execFileSync('zip', ['-q', '-r', '-X', '../' + wgt, '.'], { cwd: out, stdio: 'inherit' });
    console.log(wgt);
  }
  if (o.install) {
    // --json -q and no stdin: run from a script, the CLI must never sit waiting for an answer in the terminal
    // (2026-11-09: without them the install hung for 5 minutes with no output).
    execFileSync('apps2samsung-cli', ['install', wgt, '--tv', o.install, '--launch', '--json', '-q'],
      { stdio: ['ignore', 'inherit', 'inherit'], timeout: 180000 });
  }
  return { out, wgt };
}
