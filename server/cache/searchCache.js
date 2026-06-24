import { config } from '../config.js';

// In-memory cache seam for public search results. The interface is async on
// purpose: a shared Redis backend can be dropped in later by replacing get/set
// with Redis GET/SETEX (and clear with a namespaced FLUSH) without touching the
// route or the store. Keys embed the store `generation`, which is bumped on
// every data change, so any mutation instantly invalidates stale entries; TTL +
// LRU bound memory. Only public (non-admin) lookups are cached.
export const searchCache = {
  store: new Map(),
  async get(key) {
    const hit = this.store.get(key);
    if (!hit) return undefined;
    if (hit.expires < Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    this.store.delete(key);
    this.store.set(key, hit); // move to MRU position
    return hit.value;
  },
  async set(key, value) {
    if (this.store.size >= config.searchCacheMaxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
    this.store.set(key, { value, expires: Date.now() + config.searchCacheTtlMs });
  },
  clear() {
    this.store.clear();
  }
};
