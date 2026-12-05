/*
 * The mix page: a Better Deezer mix shown like a Deezer playlist page, inside
 * Deezer's own shell (rail, top bar, player stay; the page scrolls with the
 * window like Deezer's pages).
 *
 *  - Header card: the generated cover, "Better Deezer Mix", the mix name,
 *    "With A, B and C", "50 tracks • 3 h 12 min"; then Play, Shuffle, Refresh,
 *    the "Hide explicit tracks" chip (the same setting as album pages) and a
 *    "Search within tracks" field.
 *  - Track table like Deezer's: # / play, cover, title (+ E), heart, artist,
 *    album, duration, popularity. Double-click or the row's play button plays
 *    the mix from that row; the playing row is highlighted; artist and album
 *    open Deezer's own pages. Per row "⋯": More / Less like this, Remove from
 *    the mix, Why this track?, Go to album / artist.
 *  - Footer: "Why this mix?" in plain words (where the tracks come from).
 *
 * Navigation: opening pushes a history entry with the same URL and Deezer's own
 * state fields plus { bdMix }, so Deezer's router (path routing on the website,
 * hash routing in the Windows app) never navigates. Back closes the page,
 * Forward reopens it, Escape closes it; a route change (a native link) closes it.
 * Deezer's content node is hidden by an attribute, never moved.
 *
 * Heart: shows the real favorite state (song.getFavoriteIds, read-only). Toggling
 * it is the only write Better Deezer makes, and only from a trusted user click
 * (song.addFavorites / song.removeFavorites, the calls of Deezer's own heart).
 */
BD.recoPage = {
  state: null, // { key, kind, seed, label, tracks, path, scroll }
  favs: null, // Set of favorite track ids (this page load)

  t: (...a) => BD.t(...a),

  GLYPHS: {
    play: "M8 6.2v11.6c0 1 1.1 1.6 1.9 1.1l9.2-5.8c.8-.5.8-1.7 0-2.2L9.9 5.1C9.1 4.6 8 5.2 8 6.2z",
    shuffle: "M4 7h3.5c2 0 3.2 1 4.3 2.8l1.4 2.4C14.3 14 15.5 15 17.5 15H20M17 12l3 3-3 3M4 15h3.5c1.2 0 2-.3 2.7-.9M14 7.9c.7-.6 1.5-.9 2.6-.9H20M17 4l3 3-3 3",
    refresh: "M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4",
    more: "M6 12h.01M12 12h.01M18 12h.01",
    heart: "M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z",
    clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2",
    search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4"
  },

  icon(d, fill) {
    const svg = BD.recoUI.icon(d);
    if (fill) svg.setAttribute("data-fill", "true");
    return svg;
  },

  isOpen() {
    return Boolean(this.state && document.getElementById("bd-mixpage"));
  },

  // ---------- open / close, with history ----------
  /**
   * Open the page of a mix. `push` adds a history entry (false when Forward
   * brings it back). The tracks are the prepared ones, else computed now.
   */
  async open({ kind, seed = null, label = "", tracks = null, push = true } = {}) {
    const key = BD.recoMix.keyOf(kind, seed);
    let list = tracks || (BD.recoMix.isReady(kind, seed) ? BD.recoMix.ready.get(key).tracks : null);
    if (!list) {
      BD.recoUI.toast(this.t("Préparation du mix…", "Preparing the mix…"), { ms: 0 });
      const res = await BD.recoMix.prepare(kind, seed);
      BD.q(".bd-reco-toast")?.remove();
      list = res?.tracks || null;
    }
    if (!list?.length) {
      if (BD.recoLog.seedState.state === "running") BD.recoUI.toast(this.t("Importation de vos coups de cœur…", "Importing your favorites…"));
      else BD.recoHome.picker();
      return false;
    }
    const scroll = this.isOpen() ? this.state.scroll : scrollY;
    this.state = { key, kind, seed, label: label || this.t(...(BD.recoUI.kinds[kind] || BD.recoUI.kinds.foryou)), tracks: list.slice(), path: BD.path(), scroll, filter: "" };
    if (push) history.pushState({ ...(history.state || {}), bdMix: { kind, seed, label: this.state.label } }, "", location.href);
    this.render();
    BD.recoMix.remember(list); // so "Why this track?" works for every row
    this.loadFavorites();
    return true;
  },

  /** Close the page; `back` also leaves our history entry (Escape, the close button). */
  close({ back = false } = {}) {
    if (!this.state) return;
    const scroll = this.state.scroll;
    this.state = null;
    document.getElementById("bd-mixpage")?.remove();
    BD.qa("[data-bd-mixpage-hidden]").forEach((el) => el.removeAttribute("data-bd-mixpage-hidden"));
    if (back && history.state?.bdMix) history.back();
    scrollTo(0, scroll || 0);
  },

  /** Back / Forward: our entry opens the page, any other closes it. */
  onPop(e) {
    const mix = e.state?.bdMix;
    if (mix && !this.isOpen()) this.open({ ...mix, push: false });
    else if (!mix && this.isOpen()) this.close();
  },

  /** Called on every DOM update: a route change (a native link) closes the page. */
  update() {
    if (this.state && BD.path() !== this.state.path) this.close();
    if (!this.state) return;
    if (!document.getElementById("bd-mixpage")) this.render(); // Deezer re-rendered
    else {
      const page = BD.anchors.page();
      if (page && !page.hasAttribute("data-bd-mixpage-hidden")) page.setAttribute("data-bd-mixpage-hidden", "");
    }
  },

  /** "/fr" (Deezer's language prefix of the current route), or "". */
  lang() {
    const m = BD.path().match(/^\/([a-z]{2}(?:-[a-z]{2})?)(?=\/|$)/i);
    return m ? `/${m[1]}` : "";
  },

  /** In-app navigation to a Deezer page (works with path routing and hash routing). */
  go(route) {
    const path = `${this.lang()}${route}`;
    this.close();
    if (BD.routePrefix() === "#") location.hash = path;
    else {
      history.pushState({}, "", path);
      dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    }
  },

  link(route, text) {
    const a = BD.h("a", { href: `${BD.routePrefix()}${this.lang()}${route}`, class: "bd-mp-link" }, text);
    a.addEventListener("click", (e) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      this.go(route);
    });
    return a;
  },

  // ---------- data ----------
  fmt(sec) {
    sec = Math.max(0, Math.round(sec || 0));
    return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
  },

  total(tracks) {
    const sec = tracks.reduce((s, t) => s + (t.duration || 0), 0);
    const h = Math.floor(sec / 3600);
    const m = Math.round((sec % 3600) / 60);
    return h ? this.t("{h} h {m} minutes", "{h} h {m} minutes", { h, m }) : this.t("{m} minutes", "{m} minutes", { m });
  },

  visible() {
    const s = this.state;
    const q = BD.recoMix.norm(s.filter);
    const hide = BD.settings.get("pages:hideExplicit", false) === true;
    return s.tracks.map((t, i) => ({ t, i })).filter(({ t }) => (!hide || !t.explicit) && (!q || BD.recoMix.norm(`${t.title} ${t.artist} ${t.album}`).includes(q)));
  },

  /** Favorite ids: Deezer's read-only list when logged in, else what the log knows. */
  async loadFavorites() {
    if (!this.favs) {
      this.favs = new Set();
      try {
        const sess = await BD.recoLog.user();
        if (sess) {
          const r = await BD.recoLog.gw("song.getFavoriteIds", { start: 0, nb: 10000 }, sess.token);
          for (const x of r?.data || []) this.favs.add(String(x.SNG_ID ?? x));
        } else {
          for (const t of (await BD.recoUI.profile()).tracks.values()) if (t.liked) this.favs.add(t.id);
        }
      } catch {
        for (const t of (await BD.recoUI.profile()).tracks.values()) if (t.liked) this.favs.add(t.id);
      }
    }
    BD.qa("#bd-mixpage .bd-mp-heart").forEach((b) => b.setAttribute("aria-pressed", String(this.favs.has(b.dataset.id))));
  },

  /** The heart: a write, only from a trusted click, with Deezer's own calls. */
  async toggleFavorite(id, btn, event) {
    const on = btn.getAttribute("aria-pressed") !== "true";
    btn.setAttribute("aria-pressed", String(on));
    try {
      await BD.recoLog.gwWrite(on ? "song.addFavorites" : "song.removeFavorites", { IDS: [String(id)], CTXT: { id: String(id), t: "track_page" } }, event);
      if (on) this.favs?.add(String(id));
      else this.favs?.delete(String(id));
    } catch (err) {
      btn.setAttribute("aria-pressed", String(!on));
      BD.recoUI.toast(err.logout ? this.t("Connectez-vous à Deezer pour ajouter des coups de cœur.", "Log in to Deezer to add favorites.") : this.t("Coup de cœur non enregistré, réessayez.", "Favorite not saved, try again."));
    }
  },

  // ---------- playback ----------
  async playFrom(index, shuffle = false) {
    const s = this.state;
    let tracks = s.tracks.slice();
    if (shuffle) {
      for (let i = tracks.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [tracks[i], tracks[j]] = [tracks[j], tracks[i]];
      }
      index = 0;
    }
    const res = await BD.recoMix.start(s.kind, s.seed, { tracks, label: s.label, index, all: true });
    if (!res.ok && res.reason === "player") BD.recoUI.showList(tracks, s.label);
    this.highlight();
  },

  async refresh() {
    const s = this.state;
    BD.recoMix.ready.delete(s.key);
    BD.recoUI.toast(this.t("Nouveau mix en préparation…", "Making a fresh mix…"), { ms: 0 });
    const res = await BD.recoMix.prepare(s.kind, s.seed);
    BD.q(".bd-reco-toast")?.remove();
    if (res?.tracks?.length && this.state === s) {
      s.tracks = res.tracks.slice();
      BD.recoMix.remember(s.tracks);
      this.render();
      this.loadFavorites();
    }
  },

  /** Highlight the playing row (every 2 s, and after a play). */
  async highlight() {
    if (!this.isOpen()) return;
    const song = await BD.dz.current().catch(() => null);
    BD.qa("#bd-mixpage .bd-mp-row").forEach((r) => {
      const on = r.dataset.id === song?.id;
      if (on) r.dataset.playing = "true";
      else if (r.dataset.playing) delete r.dataset.playing;
    });
  },

  // ---------- render ----------
  render() {
    const s = this.state;
    if (!s) return;
    const anchor = BD.anchors.page();
    if (!anchor) return;
    document.getElementById("bd-mixpage")?.remove();
    const artists = [...new Map(s.tracks.map((t) => [t.artistId, t.artist])).values()].filter(Boolean);
    const cover = BD.mixCover({ kind: s.kind, mood: s.seed?.mood || "", title: s.label, eyebrow: "Better Deezer Mix", seed: `${s.key}|${new Date().toISOString().slice(0, 10)}`, avatars: s.kind === "cluster" ? (s.seed?.artists || []).slice(0, 3).map((a) => ({ name: a.name, picture: `https://api.deezer.com/artist/${a.id}/image?size=small` })) : [] });
    const search = BD.h("input", { type: "search", class: "bd-mp-search", placeholder: this.t("Rechercher parmi les titres", "Search within tracks"), "aria-label": this.t("Rechercher parmi les titres", "Search within tracks") });
    search.value = s.filter;
    search.addEventListener("input", () => {
      s.filter = search.value;
      this.renderRows();
    });
    const explicit = BD.h("button", { type: "button", class: "bd-mix-chip bd-mp-explicit", "aria-pressed": String(BD.settings.get("pages:hideExplicit", false) === true) }, this.t("Masquer les titres explicites", "Hide explicit tracks"));
    explicit.addEventListener("click", () => {
      const on = explicit.getAttribute("aria-pressed") !== "true";
      BD.settings.set("pages:hideExplicit", on);
      explicit.setAttribute("aria-pressed", String(on));
      this.renderRows();
    });
    const page = BD.h(
      "section",
      { id: "bd-mixpage", class: "bd-mixpage", "aria-labelledby": "bd-mp-title" },
      BD.h(
        "header",
        { class: "bd-mp-head" },
        BD.h("div", { class: "bd-mp-cover" }, cover),
        BD.h(
          "div",
          { class: "bd-mp-meta" },
          BD.h("p", { class: "bd-mp-eyebrow" }, BD.mixMark({ size: 16 }), "Better Deezer Mix"),
          BD.h("h1", { id: "bd-mp-title", class: "bd-mp-title" }, s.label),
          BD.h("p", { class: "bd-mp-with" }, this.t("Avec {names}", "With {names}", { names: BD.recoMix.list(artists.slice(0, 3)) })),
          BD.h("p", { class: "bd-mp-count" }, `${this.t("{n} titres", "{n} tracks", { n: s.tracks.length })} • ${this.total(s.tracks)}`)
        ),
        BD.h("button", { type: "button", class: "bd-mp-close", "aria-label": this.t("Fermer (Échap)", "Close (Esc)"), onclick: () => this.close({ back: true }) }, BD.recoUI.icon("M6 6l12 12M18 6L6 18"))
      ),
      BD.h(
        "div",
        { class: "bd-mp-toolbar" },
        BD.h("button", { type: "button", class: "bd-mp-play", "aria-label": this.t("Lecture", "Play"), onclick: () => this.playFrom(0) }, this.icon(this.GLYPHS.play, true)),
        BD.h("button", { type: "button", class: "bd-mp-tool", "aria-label": this.t("Lecture aléatoire", "Shuffle"), title: this.t("Lecture aléatoire", "Shuffle"), onclick: () => this.playFrom(0, true) }, this.icon(this.GLYPHS.shuffle)),
        BD.h("button", { type: "button", class: "bd-mp-tool", "aria-label": this.t("Renouveler le mix", "Refresh mix"), title: this.t("Renouveler le mix", "Refresh mix"), onclick: () => this.refresh() }, this.icon(this.GLYPHS.refresh)),
        explicit,
        BD.h("label", { class: "bd-mp-searchbox" }, this.icon(this.GLYPHS.search), search)
      ),
      BD.h(
        "div",
        { class: "bd-mp-table", role: "grid", "aria-label": s.label },
        BD.h(
          "div",
          { class: "bd-mp-row bd-mp-headrow", role: "row" },
          BD.h("span", { class: "bd-mp-c-title", role: "columnheader" }, this.t("Titre", "Track")),
          BD.h("span", { class: "bd-mp-c-heart", role: "columnheader", "aria-label": this.t("Coup de cœur", "Favorite") }),
          BD.h("span", { class: "bd-mp-c-artist", role: "columnheader" }, this.t("Artiste", "Artist")),
          BD.h("span", { class: "bd-mp-c-album", role: "columnheader" }, this.t("Album", "Album")),
          BD.h("span", { class: "bd-mp-c-dur", role: "columnheader", "aria-label": this.t("Durée", "Duration") }, this.icon(this.GLYPHS.clock)),
          BD.h("span", { class: "bd-mp-c-pop", role: "columnheader" }, this.t("Pop.", "Pop."))
        ),
        BD.h("div", { class: "bd-mp-rows", role: "rowgroup" })
      ),
      BD.h("footer", { class: "bd-mp-foot" }, BD.h("h2", {}, this.t("Pourquoi ce mix ?", "Why this mix?")), BD.h("p", { class: "bd-mp-why" }, this.whyMix()))
    );
    // Same place as Deezer's content column (its margins clear the rail and the top bar).
    const cs = getComputedStyle(anchor);
    page.style.marginInlineStart = cs.marginLeft;
    page.style.marginInlineEnd = cs.marginRight;
    page.style.paddingTop = cs.paddingTop;
    anchor.after(page);
    anchor.setAttribute("data-bd-mixpage-hidden", ""); // Deezer's content stays in place, only hidden
    scrollTo(0, 0);
    this.renderRows();
    this.highlight();
    BD.recoUI.profile().then((p) => {
      const why = BD.q("#bd-mixpage .bd-mp-why");
      if (why && this.state === s) why.textContent = this.whyMix(p);
    }).catch(() => {});
  },

  renderRows() {
    const box = BD.q("#bd-mixpage .bd-mp-rows");
    if (!box) return;
    const rows = this.visible();
    box.replaceChildren(...rows.map(({ t, i }, n) => this.row(t, i, n)));
    if (!rows.length) box.append(BD.h("p", { class: "bd-mp-empty" }, this.t("Aucun titre ne correspond.", "No track matches.")));
    if (this.favs) this.loadFavorites();
    this.highlight();
  },

  row(t, index, n) {
    const md5 = /^[0-9a-f]{32}$/.test(t.cover || "") ? t.cover : "";
    const thumb = md5 ? BD.h("img", { src: `https://cdn-images.dzcdn.net/images/cover/${md5}/56x56-000000-80-0-0.jpg`, alt: "", loading: "lazy", decoding: "async" }) : BD.h("span", { class: "bd-mp-thumb-gen" }, BD.mixMark({ size: 16 }));
    const heart = BD.h("button", { type: "button", class: "bd-mp-heart", "data-id": t.id, "aria-pressed": String(Boolean(this.favs?.has(t.id))), "aria-label": this.t("Coup de cœur", "Favorite") }, this.icon(this.GLYPHS.heart));
    heart.addEventListener("click", (e) => this.toggleFavorite(t.id, heart, e));
    // Deezer's rank runs from about 10 000 (niche) to 1 000 000 (hits): log scale over that range.
    const pop = Math.max(0.05, Math.min(1, (Math.log10(Math.max(1, t.rank || 0)) - 4) / 2));
    const row = BD.h(
      "div",
      { class: "bd-mp-row", role: "row", "data-id": t.id, "data-index": String(index), tabindex: "0", "aria-rowindex": String(n + 1) },
      BD.h(
        "span",
        { class: "bd-mp-c-title" },
        BD.h("span", { class: "bd-mp-num" }, String(n + 1)),
        BD.h("button", { type: "button", class: "bd-mp-rowplay", "aria-label": this.t("Écouter {name}", "Play {name}", { name: t.title }), onclick: () => this.playFrom(index) }, this.icon(this.GLYPHS.play, true)),
        BD.h("span", { class: "bd-mp-thumb" }, thumb),
        BD.h("span", { class: "bd-mp-name" }, t.title, t.explicit ? BD.h("span", { class: "bd-mp-explicit-badge", title: this.t("Explicite", "Explicit") }, "E") : null)
      ),
      BD.h("span", { class: "bd-mp-c-heart" }, heart),
      BD.h("span", { class: "bd-mp-c-artist" }, t.artistId ? this.link(`/artist/${t.artistId}`, t.artist) : t.artist),
      BD.h("span", { class: "bd-mp-c-album" }, t.albumId && t.album ? this.link(`/album/${t.albumId}`, t.album) : t.album || ""),
      BD.h("span", { class: "bd-mp-c-dur" }, this.fmt(t.duration)),
      BD.h("span", { class: "bd-mp-c-pop" }, BD.h("span", { class: "bd-mp-pop", style: `--pop: ${Math.round(pop * 100)}%` }), BD.h("button", { type: "button", class: "bd-mp-more", "aria-label": this.t("Plus d'options", "More options"), onclick: (e) => this.menu(e.currentTarget, t) }, this.icon(this.GLYPHS.more)))
    );
    row.addEventListener("dblclick", (e) => !e.target.closest("a, button") && this.playFrom(index));
    row.addEventListener("keydown", (e) => e.key === "Enter" && e.target === row && this.playFrom(index));
    return row;
  },

  /** The row's own small menu. */
  menu(btn, t) {
    document.getElementById("bd-mp-menu")?.remove();
    const close = () => pop.remove();
    const item = (fr, en, fn) => BD.h("li", {}, BD.h("button", { type: "button", class: "bd-mix-menu-btn", onclick: () => (close(), fn()) }, BD.h("span", { class: "bd-mix-menu-label" }, this.t(fr, en))));
    const song = { id: t.id, title: t.title, artistId: t.artistId, artist: t.artist };
    const pop = BD.h(
      "div",
      { id: "bd-mp-menu", class: "bd-mp-menu", role: "menu" },
      BD.h(
        "ul",
        {},
        item("Plus comme ça", "More like this", async () => {
          const added = await BD.recoMix.moreLikeThis(song);
          BD.recoUI.toast(added.length ? this.t("{n} titres proches arrivent juste après.", "{n} close tracks coming right up.", { n: added.length }) : this.t("Rien de proche à ajouter pour l'instant.", "Nothing close to add right now."));
        }),
        item("Moins comme ça", "Less like this", () => {
          const now = Date.now();
          BD.settings.set("reco:less", { ...BD.settings.get("reco:less", {}), [t.artistId]: now + 30 * 86400000 });
          this.state.tracks = this.state.tracks.filter((x) => x.artistId !== t.artistId);
          this.renderRows();
          BD.recoUI.toast(this.t("Moins de {name} : plus dans vos mix pendant 30 jours.", "Less {name}: out of your mixes for 30 days.", { name: t.artist }));
        }),
        item("Retirer du mix", "Remove from the mix", () => {
          this.state.tracks = this.state.tracks.filter((x) => x.id !== t.id);
          this.renderRows();
        }),
        item("Pourquoi ce titre ?", "Why this track?", async () => BD.recoUI.toast(BD.recoMix.explain(t.id, await BD.recoUI.profile()) || this.t("Choisi pour ce mix.", "Picked for this mix."), { ms: 6000 })),
        t.albumId ? item("Aller à l'album", "Go to album", () => this.go(`/album/${t.albumId}`)) : null,
        t.artistId ? item("Aller à l'artiste", "Go to artist", () => this.go(`/artist/${t.artistId}`)) : null
      )
    );
    const r = btn.getBoundingClientRect();
    pop.style.top = `${Math.round(r.bottom + 4)}px`;
    pop.style.left = `${Math.round(Math.max(8, r.right - 240))}px`;
    document.body.append(pop);
    setTimeout(() => document.addEventListener("click", function off(e) {
      if (!pop.contains(e.target)) {
        pop.remove();
        document.removeEventListener("click", off, true);
      }
    }, true));
    BD.q("button", pop)?.focus();
  },

  /** Where the tracks come from, in plain words. */
  whyMix(known = null) {
    const s = this.state;
    const by = {};
    for (const t of s.tracks) by[t.generator] = (by[t.generator] || 0) + 1;
    const words = {
      g1: ["{n} titres d'artistes proches de ceux que vous aimez", "{n} tracks by artists close to the ones you love"],
      g2: ["{n} d'un cercle plus large, pour découvrir", "{n} from a wider circle, to discover"],
      g3: ["{n} des radios d'artistes de Deezer", "{n} from Deezer's artist radios"],
      g4: ["{n} des mix de Deezer inspirés de vos titres récents", "{n} from Deezer's mixes inspired by your recent tracks"],
      g5: ["{n} de vos styles du moment", "{n} from your styles of the moment"],
      g6: ["{n} titres aimés que vous n'écoutiez plus", "{n} loved tracks you stopped playing"],
      g7: ["{n} nouveautés de vos artistes", "{n} new releases by your artists"],
      fav: ["{n} de vos favoris", "{n} of your favorites"],
      flow: ["{n} de votre Flow", "{n} from your Flow"],
      pl: ["{n} de vos playlists", "{n} from your playlists"],
      mood: ["{n} des radios d'ambiance de Deezer, triés selon vos goûts", "{n} from Deezer's mood radios, sorted to your taste"],
      seed: ["{n} de l'artiste de départ", "{n} by the artist it started from"]
    };
    const parts = Object.entries(by)
      .sort((a, b) => b[1] - a[1])
      .map(([g, n]) => (words[g] ? this.t(words[g][0], words[g][1], { n }) : null))
      .filter(Boolean);
    const fresh = known ? s.tracks.filter((t) => !BD.recoEngine.isKnown(known, t.artistId)).length : null;
    let text = parts.length ? this.t("Ce mix réunit {list}.", "This mix brings together {list}.", { list: BD.recoMix.list(parts) }) : "";
    if (fresh !== null) text += ` ${this.t("{n} titres viennent d'artistes que vous n'avez jamais écoutés.", "{n} tracks are by artists you have never played.", { n: fresh })}`;
    return `${text} ${this.t("Tout est calculé sur cet appareil, d'après ce que vous écoutez, passez et aimez.", "Everything is worked out on this device, from what you play, skip and like.")}`.trim();
  }
};
