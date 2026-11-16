// Self-test helpers: an app drives the remote by itself on the TV, measures frame times and POSTs the numbers.
// Meant for builds made for testing only (put the calls behind a build-time flag so a normal build drops them).
//
//   const send = reporter(url, 'myapp-selftest');   // POSTs text/plain JSON {ev, step, res}
//   send('row ×10', await run(press, Array(10).fill('right'), 250, 3000));

// frame times while `ms` pass: fps, 95th-percentile frame, frames over 34 ms
export function measure(ms) {
  return new Promise((resolve) => {
    const ints = [];
    let last = 0;
    let t0 = 0;
    function f(t) {
      if (!t0) t0 = t;
      if (last) ints.push(t - last);
      last = t;
      if (t - t0 < ms) { requestAnimationFrame(f); return; }
      ints.sort((a, b) => a - b);
      let sum = 0;
      ints.forEach((v) => { sum += v; });
      resolve({
        fps: Math.round(1000 / (sum / ints.length) * 10) / 10,
        p95ms: Math.round(ints[Math.floor(ints.length * 0.95)] || 0),
        jank: ints.filter((v) => v > 34).length,
        frames: ints.length + 1,
      });
    }
    requestAnimationFrame(f);
  });
}

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// JS heap in MB (Chromium only)
export function mem() {
  const m = window.performance && performance.memory;
  return m ? Math.round(m.usedJSHeapSize / 1048576) : null;
}

// press a sequence while measuring the whole time
export async function run(press, keys, every, ms) {
  const pending = measure(ms);
  for (const k of keys) { press(k); await wait(every); }
  return pending;
}

// send(step, res) → POST to the report url; failures are ignored (nothing to report to)
export function reporter(url, ev) {
  return (step, res) => {
    try {
      const x = new XMLHttpRequest();
      x.open('POST', url, true);
      x.setRequestHeader('Content-Type', 'text/plain');
      x.send(JSON.stringify({ ev, step, res }));
    } catch (e) { /* nothing to report to */ }
  };
}

// A/B variants: CSS switched on by a class on the root; injected once
export function addCss(id, css) {
  if (document.getElementById(id)) return;
  const st = document.createElement('style');
  st.id = id;
  st.textContent = css;
  document.head.appendChild(st);
}
