// Load the recommendation engine in Node (no browser): src/core/00-core.js, the
// network queue and the reco feature files, evaluated together in a vm context
// with in-memory stand-ins for localStorage and IndexedDB.
//   import { loadReco } from "./reco-kit.mjs";
//   const BD = loadReco({ fetch: fixtureFetch(fixtures), settings: { "reco:discovery": 30 } });
// Used by test/reco-unit.mjs, scripts/reco-eval.mjs and test/record-reco-fixtures.mjs.
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FILES = ["src/core/00-core.js", "src/core/41-net.js", "src/features/reco-engine.js", "src/features/reco-sources.js", "src/features/reco-listenbrainz.js", "src/features/reco-mix.js", "src/features/reco-log.js"];

export function loadReco({ fetch = globalThis.fetch, settings = {}, now } = {}) {
  const store = new Map(Object.entries(settings).map(([k, v]) => [`bd:${k}`, JSON.stringify(v)]));
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  const ctx = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
    AbortController,
    TextEncoder,
    fetch,
    localStorage,
    document: { documentElement: { lang: "en" } },
    navigator: { language: "en" },
    location: { href: "https://www.deezer.com/en/", hash: "", origin: "https://www.deezer.com" },
    addEventListener() {},
    removeEventListener() {}
  });
  const source = FILES.map((f) => readFileSync(join(root, f), "utf8")).join("\n");
  const BD = vm.runInContext(`(() => {\n${source}\n;return BD;\n})()`, ctx, { filename: "reco-bundle.js" });
  // IndexedDB stand-in: kv and cache in memory, the log comes from the caller.
  const kv = new Map();
  const cache = new Map();
  BD.idb = {
    get: async (s, k) => (s === "kv" ? kv.get(k) : s === "cache" ? cache.get(k) : undefined),
    put: async (s, v, k) => (s === "kv" ? kv.set(k, v) : cache.set(v.key, v)),
    getAll: async () => [],
    clear: async () => cache.clear(),
    count: async () => 0,
    add: async () => {},
    addMany: async () => {}
  };
  BD.net.fetch = fetch;
  BD.net.sleep = () => Promise.resolve();
  if (now) BD.net.now = () => now;
  return BD;
}

/** A fetch that serves recorded api.deezer.com answers: { url: json }. Unknown URLs get Deezer's "no data" error. */
export function fixtureFetch(fixtures, seen) {
  return async (url) => {
    seen?.push(url);
    const body = url in fixtures ? fixtures[url] : { error: { type: "DataException", message: "no data", code: 800 } };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => JSON.parse(JSON.stringify(body)) };
  };
}

/** Recorded answers: api.deezer.com, plus MusicBrainz / ListenBrainz (metabrainz.json). */
export function readFixtures() {
  const read = (f) => JSON.parse(readFileSync(join(root, "test/fixtures/reco", f), "utf8"));
  return { ...read("deezer.json"), ...read("metabrainz.json") };
}

export function readLog() {
  return JSON.parse(readFileSync(join(root, "test/fixtures/reco/log.json"), "utf8"));
}
