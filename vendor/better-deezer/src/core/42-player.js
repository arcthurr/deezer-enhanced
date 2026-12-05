/*
 * Adapter over Deezer's player object (window.dzPlayer). The only code that
 * talks to it. Read the playing track and position, play a list of tracks,
 * append tracks to the queue.
 *
 * window.dzPlayer lives in the page's own world. The userscript and the
 * desktop app run there and call it directly; the extension runs in an
 * isolated world and goes through extension/page-bridge.js (window.postMessage,
 * same three commands, same validation). Both paths return the same shapes.
 *
 * How Deezer plays a list (web bundle app-web, 2026-12-04, see
 * docs/reco-implementation.md › Findings):
 *   dzPlayer.play({ type: "track", id: [ids], context, index, radio: false })
 *   With no `data`, the player calls loadTracks(), which asks gw-light.php
 *   song.getListData for the ids (with the user's own session, like any play
 *   button), then plays them. `addQueue: true` + `insertIndex: getNbSongs()`
 *   appends to the end of the queue instead.
 *
 * Nothing here reads tokens or licenses: the song object is reduced to public
 * metadata before it leaves this file (or the bridge).
 */
BD.dz = {
  /** The context Deezer sees for our plays: a plain "track" context, nothing new sent to Deezer. */
  context: (ids) => ({ ID: String(ids[0]), TYPE: "track_page" }),

  validIds(ids) {
    return Array.isArray(ids) && ids.length > 0 && ids.length <= 200 && ids.every((id) => /^\d{1,12}$/.test(String(id)));
  },

  /** Deezer's song object -> public metadata only. */
  song(s) {
    if (!s || !s.SNG_ID) return null;
    return {
      id: String(s.SNG_ID),
      title: String(s.SNG_TITLE || ""),
      version: String(s.VERSION || ""),
      artistId: String(s.ART_ID || ""),
      artist: String(s.ART_NAME || ""),
      albumId: String(s.ALB_ID || ""),
      album: String(s.ALB_TITLE || ""),
      cover: /^[0-9a-f]{32}$/.test(s.ALB_PICTURE || "") ? s.ALB_PICTURE : "",
      duration: Number(s.DURATION) || 0,
      explicit: String(s.EXPLICIT_LYRICS) === "1",
      isrc: String(s.ISRC || ""),
      rank: Number(s.RANK_SNG) || 0
    };
  },

  /** The three commands, run in the page world against `p` (window.dzPlayer). */
  run(p, cmd, args = {}) {
    if (!p) return null;
    if (cmd === "state") {
      const list = typeof p.getTrackList === "function" ? p.getTrackList() : [];
      const index = Number(p.getIndexSong?.()) || 0;
      const ctx = p.getContext?.() || {};
      return {
        song: BD.dz.song(p.getCurrentSong?.()),
        position: Number(p.getPosition?.()) || 0,
        duration: Number(p.getDuration?.()) || 0,
        playing: Boolean(p.isPlaying?.()),
        context: { type: String(ctx.TYPE || ""), id: String(ctx.ID || "") },
        index,
        count: Array.isArray(list) ? list.length : 0,
        upcoming: Array.isArray(list) ? list.slice(index + 1, index + 201).map((t) => String(t?.SNG_ID || "")).filter(Boolean) : []
      };
    }
    if (cmd === "play" || cmd === "queue" || cmd === "next") {
      const ids = (args.ids || []).map(String);
      if (!BD.dz.validIds(ids) || typeof p.play !== "function") return false;
      const opts = { type: "track", id: ids, context: BD.dz.context(ids), radio: false };
      if (cmd === "play") Object.assign(opts, { index: Math.max(0, Math.min(ids.length - 1, Number(args.index) || 0)), autoplay: true });
      else if (cmd === "queue") Object.assign(opts, { addQueue: true, insertIndex: Number(p.getNbSongs?.()) || 0, autoplay: false });
      else Object.assign(opts, { addQueue: true, autoplay: false }); // "next": right after the playing track
      p.play(opts);
      return true;
    }
    return null;
  },

  /** Page world (userscript, desktop) unless the debug flag forces the bridge. */
  direct() {
    try {
      if (localStorage.getItem("bd:dz:bridge") === "1") return null;
    } catch {}
    return typeof window.dzPlayer === "object" && window.dzPlayer ? window.dzPlayer : null;
  },

  call(cmd, args) {
    const p = this.direct();
    if (p) {
      try {
        return Promise.resolve(this.run(p, cmd, args));
      } catch (err) {
        BD.log("dzPlayer", cmd, "failed:", err);
        return Promise.resolve(null);
      }
    }
    return new Promise((resolve) => {
      const id = Math.random().toString(36).slice(2);
      const done = (result) => {
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        resolve(result);
      };
      const onMessage = (e) => e.source === window && e.data?.bd === "dz" && e.data.id === id && done(e.data.result ?? null);
      const timer = setTimeout(() => done(null), 800);
      window.addEventListener("message", onMessage);
      window.postMessage({ bd: "dz?", id, cmd, args: args || {} }, location.origin);
    });
  },

  /** { song, position, duration, playing, context, index, count, upcoming } or null. */
  state() {
    return this.call("state");
  },

  /** The playing track's public metadata, or null. */
  async current() {
    return (await this.state())?.song || null;
  },

  /**
   * Play `ids` from `index`. Resolves true once the player shows the expected
   * track (Deezer fetches the list first), false if it never does within 6 s.
   */
  async play(ids, index = 0) {
    ids = ids.map(String);
    if (!this.validIds(ids)) return false;
    const sent = await this.call("play", { ids, index });
    if (!sent) return false;
    // Our list is in once the player shows our context (its id is the first track's)
    // and one of our tracks (Deezer may drop an unavailable one).
    return this.waitFor((s) => s?.context?.id === ids[0] && ids.includes(s?.song?.id), 6000);
  },

  /** Append `ids` to the end of the queue. Resolves true once the queue grew. */
  async queue(ids) {
    ids = ids.map(String);
    if (!this.validIds(ids)) return false;
    const before = (await this.state())?.count ?? 0;
    const sent = await this.call("queue", { ids });
    if (!sent) return false;
    return this.waitFor((s) => (s?.count || 0) > before, 6000);
  },

  /** Insert `ids` right after the playing track ("play next"). Resolves true once the queue grew. */
  async next(ids) {
    ids = ids.map(String);
    if (!this.validIds(ids)) return false;
    const before = (await this.state())?.count ?? 0;
    if (!(await this.call("next", { ids }))) return false;
    return this.waitFor((s) => (s?.count || 0) > before, 6000);
  },

  async waitFor(test, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (test(await this.state())) return true;
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  }
};
