// Settings on the TV: localStorage under a prefix. Every access is guarded — storage can be full or blocked,
// and the app must still start.
//   const { load, save } = createStore('myapp.');

export function createStore(prefix) {
  const P = prefix || '';
  return {
    load(key, def) {
      try {
        const v = localStorage.getItem(P + key);
        return v == null ? def : JSON.parse(v);
      } catch (e) {
        return def;
      }
    },
    save(key, value) {
      try { localStorage.setItem(P + key, JSON.stringify(value)); } catch (e) { /* nothing to do */ }
    },
  };
}
