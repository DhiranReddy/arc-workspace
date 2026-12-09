import { afterEach, beforeEach, vi } from 'vitest';

/**
 * Node 26 defines a globalThis.localStorage that is disabled without
 * --localstorage-file, and under vitest it shadows jsdom's, leaving
 * window.localStorage undefined. The app stores its workspace cache there, so
 * tests need a working one: this is the whole Storage API, in a Map.
 */
class MemoryStorage {
  #entries = new Map();

  get length() {
    return this.#entries.size;
  }

  key(index) {
    return [...this.#entries.keys()][index] ?? null;
  }

  getItem(key) {
    return this.#entries.has(String(key)) ? this.#entries.get(String(key)) : null;
  }

  setItem(key, value) {
    this.#entries.set(String(key), String(value));
  }

  removeItem(key) {
    this.#entries.delete(String(key));
  }

  clear() {
    this.#entries.clear();
  }
}

const storage = new MemoryStorage();
for (const target of [globalThis, window]) {
  Object.defineProperty(target, 'localStorage', { value: storage, configurable: true });
}

// resetModules reimports the app, but does not undo its document/window listeners
// or polling intervals. Isolate each mount: otherwise previous app instances
// respond to later sync events and minute polls, repainting the same test DOM.
const listeners = [];
const intervals = [];
const interval = globalThis.setInterval;
const clearInterval = globalThis.clearInterval;
beforeEach(() => {
  for (const target of [document, window]) {
    const add = target.addEventListener;
    vi.spyOn(target, 'addEventListener').mockImplementation(function (...args) {
      listeners.push([target, ...args]);
      return Reflect.apply(add, this, args);
    });
  }
  vi.spyOn(globalThis, 'setInterval').mockImplementation((...args) => {
    const id = interval(...args);
    intervals.push(id);
    return id;
  });
});
afterEach(() => {
  for (const [target, type, listener, options] of listeners.splice(0)) {
    target.removeEventListener(type, listener, options);
  }
  for (const id of intervals.splice(0)) clearInterval(id);
});

// The app keeps its page in the address (/app#work). One test's page must not
// become the next test's starting page.
afterEach(() => {
  if (location.hash || location.pathname === '/app') history.replaceState(null, '', '/');
});
