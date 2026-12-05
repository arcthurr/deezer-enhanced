/*
 * Tiny promise wrapper over IndexedDB, database "better-deezer-reco" (page origin).
 * Used by the recommendation engine: listening log, API cache, profile and model.
 * Nothing here leaves the browser.
 *
 *   await BD.idb.put("kv", value, "key")   await BD.idb.get("kv", "key")
 *   await BD.idb.add("log", record)        await BD.idb.getAll("log")
 *
 * Stores (bump VERSION and extend `upgrade` to add one):
 *   log    listening records, auto-increment key
 *   cache  API responses { key: url, at, ttl, status, data }
 *   kv     small values (profile, model, bandit, id mappings, mix session)
 *
 * When IndexedDB is unavailable (private mode in some browsers, blocked
 * storage), every call rejects; callers catch and degrade.
 */
BD.idb = {
  NAME: "better-deezer-reco",
  VERSION: 1,
  db: null,

  upgrade(db) {
    if (!db.objectStoreNames.contains("log")) db.createObjectStore("log", { autoIncrement: true });
    if (!db.objectStoreNames.contains("cache")) db.createObjectStore("cache", { keyPath: "key" });
    if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
  },

  open() {
    if (this.db) return this.db;
    this.db = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB unavailable"));
      const req = indexedDB.open(this.NAME, this.VERSION);
      req.onupgradeneeded = () => this.upgrade(req.result);
      req.onsuccess = () => {
        const db = req.result;
        // Another tab upgraded or deleted the database: let it, reopen next time.
        db.onversionchange = () => {
          db.close();
          this.db = null;
        };
        resolve(db);
      };
      req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
      req.onblocked = () => reject(new Error("IndexedDB blocked"));
    });
    this.db.catch(() => (this.db = null));
    return this.db;
  },

  /** Run `fn(store)` in a transaction; resolves with the request's result. */
  async run(name, mode, fn) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(name, mode);
      const req = fn(tx.objectStore(name));
      let result;
      if (req) req.onsuccess = () => (result = req.result);
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || new Error("IndexedDB error"));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB aborted"));
    });
  },

  get: (store, key) => BD.idb.run(store, "readonly", (s) => s.get(key)),
  getAll: (store) => BD.idb.run(store, "readonly", (s) => s.getAll()),
  keys: (store) => BD.idb.run(store, "readonly", (s) => s.getAllKeys()),
  count: (store) => BD.idb.run(store, "readonly", (s) => s.count()),
  put: (store, value, key) => BD.idb.run(store, "readwrite", (s) => (key === undefined ? s.put(value) : s.put(value, key))),
  add: (store, value) => BD.idb.run(store, "readwrite", (s) => s.add(value)),
  delete: (store, key) => BD.idb.run(store, "readwrite", (s) => s.delete(key)),
  clear: (store) => BD.idb.run(store, "readwrite", (s) => s.clear()),

  /** Several records in one transaction. */
  addMany: (store, values) =>
    BD.idb.run(store, "readwrite", (s) => {
      values.forEach((v) => s.add(v));
      return null;
    }),

  /** Delete the `n` oldest records of an auto-increment store. */
  dropOldest: (store, n) =>
    BD.idb.run(store, "readwrite", (s) => {
      let left = n;
      const req = s.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor || left-- <= 0) return;
        cursor.delete();
        cursor.continue();
      };
      return null;
    })
};
