// Build the kit example (run from the repository root):
//   node examples/hello/build.mjs            → dist-hello/
//   node examples/hello/build.mjs --wgt      → build/hello.wgt
//   HELLO_TV=<tv ip> node examples/hello/build.mjs --install
//   HELLO_SELFTEST=<report url> …            builds in a short self-test (types a word, plays a stream)
import { buildApp } from '../../kit/build.mjs';

const args = new Set(process.argv.slice(2));
const here = 'examples/hello/';
await buildApp({
  name: 'hello',
  out: 'dist-hello',
  entry: here + 'main.js',
  html: here + 'index.html',
  css: ['kit/kit.css', here + 'app.css'],
  icon: here + 'icon.png',
  config: here + 'config.xml',
  version: '0.0.1',
  dev: args.has('--dev'),
  wgt: args.has('--wgt'),
  install: args.has('--install') ? process.env.HELLO_TV : '',
  define: { HELLO_SELFTEST: JSON.stringify(process.env.HELLO_SELFTEST || '') },
});
