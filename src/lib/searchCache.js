// Lightweight per-tab cache for public lookups. Repeated or back-and-forth
// queries (type "nguyen" -> delete -> retype) are served instantly without
// hitting the API. This complements the server-side cache in server.mjs: the
// server cache is shared across all users (and can later be backed by Redis),
// while this one only avoids re-fetching within the current browser tab.
//
// Short TTL keeps results reasonably fresh after academic-office edits; the
// authoritative, always-fresh data still comes from the server on a cache miss.

const TTL_MS = 60_000;
const MAX_ENTRIES = 200;
const store = new Map(); // key -> { value, expires }

function makeKey(categoryId, query) {
  return `${categoryId}::${query.trim().toLowerCase()}`;
}

export function getCachedSearch(categoryId, query) {
  const key = makeKey(categoryId, query);
  const hit = store.get(key);
  if (!hit) return undefined;
  if (hit.expires < Date.now()) {
    store.delete(key);
    return undefined;
  }
  store.delete(key);
  store.set(key, hit); // move to MRU position
  return hit.value;
}

export function setCachedSearch(categoryId, query, value) {
  const key = makeKey(categoryId, query);
  if (store.size >= MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    if (oldest !== undefined) store.delete(oldest);
  }
  store.set(key, { value, expires: Date.now() + TTL_MS });
}

export function clearSearchCache() {
  store.clear();
}
