/*
 * Better Deezer page bridge (extension only, runs in the page's own world).
 * The extension's main script runs in an isolated world and cannot see Deezer's
 * player object. This bridge answers four commands for src/core/42-player.js
 * (the userscript and the desktop app run in the page world and call the same
 * code directly):
 *
 *   state   which track is playing (public metadata only: id, title, artist,
 *           album, duration...), position, play state, context, the next ids
 *   play    play a list of Deezer track ids, from an index
 *   queue   append a list of Deezer track ids to the queue
 *   next    insert a list of Deezer track ids right after the playing track
 *
 * It reads no token, cookie or license, and accepts at most 200 numeric ids.
 * Messages are only taken from this window and this origin.
 */
(() => {
  "use strict";
  const validIds = (ids) => Array.isArray(ids) && ids.length > 0 && ids.length <= 200 && ids.every((id) => /^\d{1,12}$/.test(String(id)));
  const song = (s) =>
    s && s.SNG_ID
      ? {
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
        }
      : null;

  const run = (p, cmd, args) => {
    if (!p) return null;
    if (cmd === "state") {
      const list = typeof p.getTrackList === "function" ? p.getTrackList() : [];
      const index = Number(p.getIndexSong?.()) || 0;
      const ctx = p.getContext?.() || {};
      return {
        song: song(p.getCurrentSong?.()),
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
      const ids = (args?.ids || []).map(String);
      if (!validIds(ids) || typeof p.play !== "function") return false;
      const opts = { type: "track", id: ids, context: { ID: ids[0], TYPE: "track_page" }, radio: false };
      if (cmd === "play") Object.assign(opts, { index: Math.max(0, Math.min(ids.length - 1, Number(args.index) || 0)), autoplay: true });
      else if (cmd === "queue") Object.assign(opts, { addQueue: true, insertIndex: Number(p.getNbSongs?.()) || 0, autoplay: false });
      else Object.assign(opts, { addQueue: true, autoplay: false });
      p.play(opts);
      return true;
    }
    return null;
  };

  window.addEventListener("message", (e) => {
    if (e.source !== window || e.origin !== location.origin || e.data?.bd !== "dz?") return;
    let result = null;
    try {
      result = run(window.dzPlayer, String(e.data.cmd), e.data.args);
    } catch {
      result = null;
    }
    window.postMessage({ bd: "dz", id: e.data.id, result }, location.origin);
  });
})();
