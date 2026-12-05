/*
 * Listening log, the base of the recommendation engine (docs/recommandation.md § 4.1).
 * Samples Deezer's player once a second (core/42-player.js) and writes one
 * record per played track to IndexedDB (store "log"), on this device only:
 *
 *   { trackId, artistId, artist, title, albumId, duration, listened, endReason,
 *     startedAt, hour, weekday, source, ctx, liked, fav, explicit, rank, isrc, f? }
 *
 *   listened   seconds actually played (wall clock while playing, seeks don't count)
 *   endReason  "complete" (80 % or more heard), "skip" (next track before 80 %),
 *              "stop" (something else started, page closed), "seed-like" (favorites
 *              imported on the first run)
 *   source     "bd-mix:<generator>" when the track came from a Better Deezer mix,
 *              else Deezer's context type ("album_page", "playlist_page"...)
 *   liked      the heart was clicked during the track; fav: it was already liked
 *   f          ranking features, for tracks from our mixes (online learning)
 *
 * At most 50 000 records; the oldest are dropped.
 */
BD.recoLog = {
  CAP: 50000,
  cur: null,
  added: 0,
  memory: [], // fallback when IndexedDB is unavailable (this page load only)

  /** All records, oldest first. */
  async all() {
    try {
      return await BD.idb.getAll("log");
    } catch {
      return this.memory.slice();
    }
  },

  async write(rec) {
    BD.emit("reco:record", rec);
    try {
      await BD.idb.add("log", rec);
      if (++this.added % 200 === 1) {
        const n = await BD.idb.count("log");
        if (n > this.CAP) await BD.idb.dropOldest("log", n - this.CAP);
      }
    } catch {
      this.memory.push(rec);
      if (this.memory.length > 2000) this.memory.shift();
    }
  },

  /** Deezer context type -> a short source family, for the dashboard. */
  family(ctx) {
    const t = String(ctx || "");
    if (t.startsWith("bd-mix")) return "bd-mix";
    if (/flow|user_radio|radio/i.test(t)) return "flow";
    if (/playlist/i.test(t)) return "playlist";
    if (/album/i.test(t)) return "album";
    if (/artist/i.test(t)) return "artist";
    if (/search/i.test(t)) return "search";
    if (/collection|loved|favorite|profile_tracks/i.test(t)) return "favorites";
    return t ? "other" : "unknown";
  },

  likeState() {
    const testid = BD.anchors.likeButton()?.getAttribute("data-testid") || "";
    return testid.endsWith("_on") ? "on" : testid.endsWith("_off") ? "off" : "";
  },

  start(state, now) {
    const s = state.song;
    this.cur = {
      song: s,
      startedAt: now,
      lastTick: now,
      lastPos: state.position,
      maxPos: state.position,
      listened: 0,
      index: state.index,
      count: state.count,
      ctx: state.context?.type || "",
      ctxId: state.context?.id || "",
      likeAtStart: null,
      liked: false
    };
  },

  /** Close the current play: complete, skip or stop. */
  finish(reason) {
    const c = this.cur;
    this.cur = null;
    if (!c || !c.song) return null;
    const duration = c.song.duration || 0;
    const heard = Math.max(c.listened, c.maxPos);
    const complete = duration > 0 && heard >= duration * 0.8;
    const mix = BD.recoMix?.sourceOf?.(c.song.id);
    const d = new Date(c.startedAt);
    const rec = {
      trackId: c.song.id,
      artistId: c.song.artistId,
      artist: c.song.artist,
      title: c.song.title,
      albumId: c.song.albumId,
      duration,
      listened: Math.round(c.listened),
      endReason: complete ? "complete" : reason,
      startedAt: c.startedAt,
      hour: d.getHours(),
      weekday: d.getDay(),
      source: mix ? `bd-mix:${mix.generator}` : c.ctx,
      ctx: c.ctx,
      liked: c.liked,
      fav: c.likeAtStart === "on",
      explicit: Boolean(c.song.explicit),
      rank: c.song.rank || 0,
      isrc: c.song.isrc || ""
    };
    if (mix?.f) rec.f = mix.f;
    this.write(rec);
    return rec;
  },

  /** One sample of the player. */
  async tick() {
    const state = await BD.dz.state();
    const now = Date.now();
    const c = this.cur;
    if (!state || !state.song) return;
    const same = c && c.song.id === state.song.id && state.index === c.index;
    // Same track restarted from the top after (nearly) finishing it: a new play.
    const replay = same && c.maxPos >= (c.song.duration || 1) * 0.8 && state.position < 5 && c.lastPos > state.position + 10;
    if (!c || !same || replay) {
      if (c) {
        // Next track of the same list (or the queue moved on): the user skipped it.
        // Anything else (a new album, our own mix, previous): stopped, no judgement.
        const sameList = state.context?.type === c.ctx && state.context?.id === c.ctxId && state.count >= c.count;
        const advanced = sameList && state.index === c.index + 1;
        this.finish(replay || advanced ? "skip" : "stop");
      }
      this.start(state, now);
      return;
    }
    if (state.playing) c.listened += Math.min(2, (now - c.lastTick) / 1000);
    c.lastTick = now;
    c.lastPos = state.position;
    // Seeking forward does not count as listening: only small steps raise maxPos.
    if (state.position <= c.maxPos + 3) c.maxPos = Math.max(c.maxPos, state.position);
    const like = this.likeState();
    if (like && c.likeAtStart === null && now - c.startedAt > 1500) c.likeAtStart = like;
    else if (like && c.likeAtStart !== null) c.liked = like === "on" && c.likeAtStart === "off";
  },

  // ---------- first run: seed with the user's favorites ----------
  /**
   * gw-light.php is the API Deezer's own page calls, same origin, with the
   * user's session. Read-only, enforced: only the methods below, anything else
   * throws before a request is made.
   *   deezer.getUserData     user id (0 when logged out) and the page's api_token
   *   favorite_song.getList  the favorite tracks (first-run seed)
   *   song.getSearchTrackMix Deezer's "Mix inspired by this track" (a Deezer-side G4)
   *   song.getFavoriteIds    which tracks are favorites (the heart on the mix page)
   * The api_token (checkForm) is kept in memory only, at most 4 minutes like the
   * lyrics token: never stored, never logged, never sent anywhere but Deezer.
   */
  GW_READ_ONLY: new Set(["deezer.getUserData", "favorite_song.getList", "song.getSearchTrackMix", "song.getFavoriteIds"]),

  /**
   * The only writes, separate from the reads and never used automatically: the
   * heart of the mix page, the same calls as Deezer's own heart. gwWrite() takes
   * the click event and refuses anything but a trusted user click.
   */
  GW_WRITE: new Set(["song.addFavorites", "song.removeFavorites"]),

  async gwWrite(method, params, event) {
    if (!this.GW_WRITE.has(method)) throw new Error(`gw-light write not allowed: ${method}`);
    if (!event?.isTrusted || event.type !== "click") throw new Error("gw-light write needs a user click");
    let sess = await this.user();
    if (!sess) {
      this.sess = null; // logged in since the last check: ask again
      sess = await this.user();
    }
    if (!sess) throw Object.assign(new Error("logged out"), { logout: true });
    return this.gw(method, params, sess.token, true);
  },

  async gw(method, params = {}, token = "", write = false) {
    if (!(write ? this.GW_WRITE : this.GW_READ_ONLY).has(method)) throw new Error(`gw-light method not allowed: ${method}`);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const url = `/ajax/gw-light.php?method=${encodeURIComponent(method)}&input=3&api_version=1.0&api_token=${encodeURIComponent(token)}`;
      const res = await fetch(url, { method: "POST", credentials: "include", body: JSON.stringify(params), signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const err = body?.error;
      if (err && (Array.isArray(err) ? err.length : Object.keys(err).length)) throw new Error(`gw ${method}: ${JSON.stringify(err).slice(0, 80)}`);
      return body?.results;
    } finally {
      clearTimeout(timer);
    }
  },

  /** { id, token } of the session (id "0" when logged out), cached in memory for 4 minutes. */
  async session() {
    if (this.sess && Date.now() - this.sess.at < 240000) return this.sess;
    const r = await this.gw("deezer.getUserData").catch(() => null);
    if (!r) return null;
    this.sess = { id: String(r.USER?.USER_ID || "0"), token: String(r.checkForm || ""), at: Date.now() };
    return this.sess;
  },

  /** { id, token } of the logged-in user, or null when logged out. */
  async user() {
    const s = await this.session();
    return s && s.id !== "0" ? s : null;
  },

  /** Any Deezer date (unix seconds, milliseconds, "YYYY-MM-DD hh:mm:ss") -> ms, else now. */
  ts(v) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) return n < 1e11 ? n * 1000 : n;
    const d = Date.parse(String(v || "").replace(" ", "T"));
    return Number.isFinite(d) ? d : Date.now();
  },

  seedRecord(t) {
    const at = Math.min(Date.now(), this.ts(t.at));
    const d = new Date(at);
    return {
      trackId: String(t.id),
      artistId: String(t.artistId),
      artist: String(t.artist || ""),
      title: String(t.title || ""),
      albumId: String(t.albumId || ""),
      duration: Number(t.duration) || 0,
      listened: 0,
      endReason: "seed-like",
      startedAt: at,
      hour: d.getHours(),
      weekday: d.getDay(),
      source: "seed",
      ctx: "seed",
      liked: true,
      fav: true,
      explicit: Boolean(t.explicit),
      rank: Number(t.rank) || 0,
      isrc: ""
    };
  },

  /**
   * The user's favorite tracks: the public API first (works when the profile is
   * public), then the same read-only call Deezer's own Favorites page makes.
   * Returns { tracks, total } (total = what Deezer says the user has, when known).
   */
  async favorites(user) {
    let publicError = "";
    try {
      const pub = await BD.net.json(`https://api.deezer.com/user/${user.id}/tracks?limit=200`, { ttl: BD.net.DAY, fresh: true });
      if (pub?.data?.length)
        return { tracks: pub.data.map((t) => ({ id: t.id, title: t.title, artistId: t.artist?.id, artist: t.artist?.name, albumId: t.album?.id, duration: t.duration, explicit: t.explicit_lyrics, rank: t.rank, at: t.time_add })), total: Number(pub.total) || pub.data.length, via: "public" };
    } catch (err) {
      publicError = err.message;
    }
    const r = await this.gw("favorite_song.getList", { user_id: user.id, start: 0, nb: 200 }, user.token);
    const list = Array.isArray(r) ? r : r?.data || r?.SONGS?.data || [];
    const tracks = list.map((s) => ({ id: s.SNG_ID, title: s.SNG_TITLE, artistId: s.ART_ID, artist: s.ART_NAME, albumId: s.ALB_ID, duration: s.DURATION, explicit: String(s.EXPLICIT_LYRICS) === "1", rank: s.RANK_SNG, at: s.DATE_ADD || s.DATE_FAVORITE }));
    const total = Number(r?.total ?? r?.count);
    return { tracks, total: Number.isFinite(total) ? total : null, via: "gw", publicError };
  },

  /**
   * First-run import of the favorites, as a status the UI can show:
   * { state: "idle" | "running" | "done" | "empty" | "failed" | "logged-out" | "no-storage", count, via, error, at }.
   * Marked done (kv "seeded") only when it worked, or when Deezer says there are
   * no favorites: a failure is retried on the next load. Never holds a token.
   */
  seedState: { state: "idle" },
  seedPromise: null,

  ensureSeed() {
    if (!this.seedPromise) this.seedPromise = this.seed().finally(() => (this.seedPromise = null));
    return this.seedPromise;
  },

  setSeed(state) {
    this.seedState = { ...state, at: Date.now() };
    BD.emit("reco:seed", this.seedState);
    return this.seedState;
  },

  async seed({ force = false } = {}) {
    try {
      const done = await BD.idb.get("kv", "seeded");
      if (done && !force) return this.setSeed({ state: done.erased ? "done" : "done", count: done.count || 0, via: done.via || "" });
    } catch {
      return this.setSeed({ state: "no-storage" });
    }
    this.setSeed({ state: "running" });
    const sess = await this.session();
    if (!sess) return this.setSeed({ state: "failed", error: "deezer.getUserData did not answer" });
    if (sess.id === "0") return this.setSeed({ state: "logged-out" });
    let fav;
    try {
      fav = await this.favorites(sess);
    } catch (err) {
      return this.setSeed({ state: "failed", error: String(err.message || err).slice(0, 160) });
    }
    const tracks = fav.tracks.filter((t) => t.id && t.artistId);
    if (!tracks.length && fav.total !== 0) return this.setSeed({ state: "failed", via: fav.via, error: `no favorites read (${fav.via}${fav.publicError ? `; public API: ${fav.publicError}` : ""})`.slice(0, 160) });
    if (tracks.length) await BD.idb.addMany("log", tracks.map((t) => this.seedRecord(t)));
    await BD.idb.put("kv", { at: Date.now(), count: tracks.length, via: fav.via }, "seeded");
    BD.emit("reco:seeded", tracks.length);
    return this.setSeed({ state: tracks.length ? "done" : "empty", count: tracks.length, via: fav.via });
  }
};

BD.feature({
  id: "reco-log",
  live: true,
  label: ["Journal d'écoute (pour les recommandations)", "Listening log (for recommendations)"],
  description: [
    "Retient ce que vous écoutez, passez ou aimez, sur cet appareil uniquement. Les mix Better Deezer s'en servent.",
    "Remembers what you play, skip or like, on this device only. Better Deezer mixes use it."
  ],

  setup() {
    const log = BD.recoLog;
    this.timer = setInterval(() => log.tick().catch((err) => BD.log("log tick:", err)), 1000);
    this.onHide = () => log.finish("stop");
    addEventListener("pagehide", this.onHide);
    // Soon after load: the home card waits for it before ever asking for artists.
    this.seedTimer = setTimeout(() => log.ensureSeed().catch((err) => BD.log("seed:", err)), 1200);
  },

  teardown() {
    clearInterval(this.timer);
    clearTimeout(this.seedTimer);
    removeEventListener("pagehide", this.onHide);
    BD.recoLog.finish("stop");
  }
});
