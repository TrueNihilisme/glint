import { createStore } from '../kit/store.js';

// Glint's settings live under "glint." (the prefix must not change: it is what is already stored on TVs)
const store = createStore('glint.');
export const load = store.load;
export const save = store.save;
