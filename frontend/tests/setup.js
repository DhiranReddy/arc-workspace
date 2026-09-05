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
