/*
 * Recommendations, client side only (nothing is written to the Deezer account).
 *
 *  - "Don't recommend": cards and track rows whose text matches an entry of
 *    bd:reco:blocklist (artist, genre or mood) are hidden everywhere, and the
 *    Better Deezer Mix never picks them.
 *  - Better Deezer Mix (module "reco-mix"): a card at the top of the home page
 *    (For you, Discovery, Rediscover), "Better Deezer Mix" entries in track menus
 *    and on artist pages, "Why this track?" in the Now playing view, and the
 *    Settings › Recommendations sections (slider, sources, data, dashboard).
 *    Engine: reco-engine.js, reco-sources.js, reco-mix.js, reco-log.js.
 */
BD.feature({
  id: "reco",
  label: ["Liste « Ne plus me recommander »", "“Don't recommend” list"],

  norm: (s) => s.toLocaleLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, ""),

  update() {
    const list = BD.settings.get("reco:blocklist", []).map(this.norm).filter(Boolean);
    const page = BD.anchors.page();
    if (!page) return;
    const items = BD.qa('[data-bd-role="card"], [data-bd-role="track-row"]', page);
    for (const el of items) {
      const text = this.norm(el.textContent || "");
      const blocked = list.length > 0 && list.some((term) => text.includes(term));
      if (blocked) BD.mark(el, "true", "data-bd-blocked");
      else if (el.hasAttribute("data-bd-blocked")) el.removeAttribute("data-bd-blocked");
    }
  }
});

/** UI pieces of the Better Deezer Mix. */
BD.recoUI = {
  /** Path fallback of the Mix mark (lists that only draw a path); BD.mixMark() is the real one. */
  GLYPH: "M5 3.2v15.6M12.9 7.7A7.4 7.4 0 0 1 17.3 19.8M11.6 10.4a4.6 4.6 0 1 0 0 9.2 4.6 4.6 0 0 0 0-9.2z",

  icon(d) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
    return svg;
  },

  kinds: {
    foryou: ["Pour toi", "For you"],
    discovery: ["Découverte", "Discovery"],
    rediscover: ["Redécouverte", "Rediscover"],
    artist: ["Artiste", "Artist"],
    track: ["Titre", "Track"],
    cluster: ["Mix du jour", "Daily mix"],
    mood: ["Ambiance", "Mood"],
    weekly: ["Découvertes de la semaine", "Weekly discoveries"]
  },

  /** A short message above the player bar. */
  toast(text, { action, onAction, ms = 4000 } = {}) {
    BD.q(".bd-reco-toast")?.remove();
    const el = BD.h(
      "div",
      { class: "bd-reco-toast", role: "status", "aria-live": "polite" },
      BD.h("span", {}, text),
      action ? BD.h("button", { type: "button", class: "bd-reco-toast-btn", onclick: () => (el.remove(), onAction?.()) }, action) : null
    );
    document.body.append(el);
    clearTimeout(this.toastTimer);
    if (ms) this.toastTimer = setTimeout(() => el.remove(), ms);
    return el;
  },

  /** Start a mix and report what happens. */
  async start(kind, seed = null, options = {}) {
    const name = options.label || seed?.name || seed?.title || BD.t(...this.kinds[kind]);
    // Ready mixes play at once: no "building" message for them.
    const ready = options.tracks || BD.recoMix.isReady(kind, seed);
    if (!ready && !BD.recoHome.home?.isConnected) this.toast(BD.t("Préparation du mix « {name} »…", "Building the “{name}” mix…", { name }), { ms: 0 });
    this.setCardState(ready ? "starting" : "building");
    BD.recoHome.refresh();
    const res = await BD.recoMix.start(kind, seed, { label: name, ...options });
    this.setCardState(res.reason || "playing");
    BD.recoHome.refresh();
    // On the home page, the card says it inline ("Playing: … · 1/20"); elsewhere, a toast.
    if (res.ok && BD.recoHome.home?.isConnected && BD.q(".bd-mix-card", BD.recoHome.home)) BD.q(".bd-reco-toast")?.remove();
    else if (res.ok) this.toast(BD.t("Mix « {name} » lancé · {n} titres, la suite arrive au fil de l'écoute", "“{name}” mix playing · {n} tracks, more come as you listen", { name, n: Math.min(BD.recoMix.BATCH, res.tracks.length) }));
    else if (res.reason === "cold") {
      // Logged in with favorites still being imported: wait for them, never ask for artists first.
      const st = BD.recoLog.seedState.state;
      if ((st === "idle" || st === "running") && !options.afterSeed) {
        this.toast(BD.t("Importation de vos coups de cœur…", "Importing your favorites…"), { ms: 0 });
        this.setCardState("importing");
        const done = await BD.recoLog.ensureSeed().catch(() => null);
        if (done?.state === "done" && done.count > 0) return this.start(kind, seed, { ...options, afterSeed: true });
      }
      BD.q(".bd-reco-toast")?.remove();
      this.setCardState("cold");
      BD.recoHome.picker();
    } else if (res.reason === "player") {
      BD.q(".bd-reco-toast")?.remove();
      this.showList(res.tracks, name);
    } else if (res.reason === "busy") this.toast(BD.t("Un mix est déjà en préparation.", "A mix is already being built."));
    else this.toast(BD.t("Impossible de préparer ce mix pour l'instant (Deezer ne répond pas).", "Can't build this mix right now (Deezer isn't answering)."));
    return res;
  },

  // ---------- home card ----------
  card: null,

  setCardState(state) {
    if (this.card) this.card.dataset.state = state;
  },

  listNames: (names) => BD.recoMix.list(names),

  MOOD_NAMES: { chill: ["Chill", "Chill"], focus: ["Concentration", "Focus"], energy: ["Énergie", "Energy"], party: ["Fête", "Party"], night: ["Nuit", "Night"] },
  moodName(mood) {
    const n = this.MOOD_NAMES[mood];
    return n ? BD.t(...n) : mood;
  },

  /** Settings rows that show or hide each home block (Home and Recommendations tabs). */
  homeRows: (ui) => BD.recoHome.homeRows(ui),

  /**
   * One-time question, once a first mix has played: add ListenBrainz? Either
   * answer is final (the toggle stays in Settings › Recommendations › Sources).
   */
  optIn() {
    const box = this.card && BD.q(".bd-mix-optin", this.card);
    // Only once 3 mixes have been played, never on a first visit; either answer is final.
    const ask = !BD.settings.get("reco:listenbrainz", false) && !BD.settings.get("reco:lbAsked", false) && (Number(BD.settings.get("reco:mixesStarted", 0)) || 0) >= 3;
    if (!ask) return box?.remove();
    if (box || !this.card) return;
    const answer = (on) => {
      BD.settings.set("reco:lbAsked", true);
      if (on) BD.settings.set("reco:listenbrainz", true);
      BD.q(".bd-mix-optin", this.card)?.remove();
      BD.recoMix.invalidate();
      if (on) this.toast(BD.t("ListenBrainz activé : vos prochains mix en profitent.", "ListenBrainz is on: your next mixes use it."));
    };
    const details = BD.t(
      "Données libres de MetaBrainz. Envoie des noms d'artistes et de titres, des ISRC et des identifiants MusicBrainz à musicbrainz.org et listenbrainz.org, rien sur vous.",
      "MetaBrainz open data. Sends artist and track names, ISRCs and MusicBrainz ids to musicbrainz.org and listenbrainz.org, nothing about you."
    );
    this.card.append(
      BD.h(
        "div",
        { class: "bd-mix-optin", role: "group", "aria-label": "ListenBrainz" },
        BD.h("span", { class: "bd-mix-optin-text", "data-bd-tip": details, title: details }, BD.t("Des mix plus variés avec ListenBrainz ?", "More varied mixes with ListenBrainz?")),
        BD.h("button", { type: "button", class: "bd-mix-optin-btn", "data-primary": "true", onclick: () => answer(true) }, BD.t("Activer", "Turn on")),
        BD.h("button", { type: "button", class: "bd-mix-optin-btn", onclick: () => answer(false) }, BD.t("Non merci", "No thanks")),
        BD.h("a", { class: "bd-mix-optin-link", href: `https://github.com/Gabizoc/Better-Deezer/blob/main/docs/${BD.lang() === "fr" ? "confidentialite.md#les-seules-requêtes-réseau-de-better-deezer" : "privacy.md#network-requests"}`, target: "_blank", rel: "noopener" }, BD.t("En savoir plus", "Learn more")),
        BD.h("button", { type: "button", class: "bd-mix-optin-close", "aria-label": BD.t("Fermer", "Close"), onclick: () => answer(false) }, this.icon("M6 6l12 12M18 6L6 18"))
      )
    );
  },

  // ---------- fallback: the list, when Deezer's player doesn't take it ----------
  showList(tracks, name) {
    document.getElementById("bd-mix-list")?.remove();
    const close = () => root.remove();
    const root = BD.h(
      "div",
      { id: "bd-mix-list", class: "bd-mix-list", role: "dialog", "aria-modal": "true", "aria-labelledby": "bd-mix-list-title" },
      BD.h("div", { class: "bd-settings-scrim", onclick: close }),
      BD.h(
        "section",
        { class: "bd-mix-list-panel" },
        BD.h(
          "header",
          { class: "bd-mix-list-head" },
          BD.h("h2", { id: "bd-mix-list-title" }, BD.t("Mix « {name} »", "“{name}” mix", { name })),
          BD.h("button", { type: "button", class: "bd-icon-btn", "aria-label": BD.t("Fermer", "Close"), onclick: close }, this.icon("M6 6l12 12M18 6L6 18"))
        ),
        BD.h("p", { class: "bd-set-hint" }, BD.t("Le lecteur de Deezer n'a pas accepté la liste. Lancez les titres d'ici :", "Deezer's player didn't take the list. Play the tracks from here:")),
        BD.h(
          "ol",
          { class: "bd-mix-tracks" },
          tracks.map((t) =>
            BD.h(
              "li",
              {},
              BD.h("a", { href: `${BD.routePrefix()}/track/${t.id}`, onclick: close }, BD.h("span", { class: "bd-mix-t" }, t.title), BD.h("span", { class: "bd-mix-a" }, t.artist)),
              BD.h("span", { class: "bd-mix-why" }, BD.recoMix.explain(t.id))
            )
          )
        )
      )
    );
    root.addEventListener("keydown", (e) => e.key === "Escape" && close());
    document.body.append(root);
    BD.q(".bd-icon-btn", root).focus();
  },

  // ---------- artist pages ----------
  artistFromPath() {
    const m = BD.path().match(/\/artist\/(\d+)/);
    return m ? m[1] : null;
  },

  /** An artist's name: the page title on its page, else Deezer's API (cached a month). */
  async artistName(id) {
    const onPage = this.artistFromPath() === String(id) ? BD.anchors.page() && BD.q('[data-testid="masthead"] h1, [data-testid="masthead"] h2', BD.anchors.page())?.textContent.trim() : "";
    if (onPage) return onPage;
    return (await BD.recoSources.deezer.artist(id).catch(() => null))?.name || "";
  },

  injectArtistButton() {
    const id = this.artistFromPath();
    const group = id && BD.anchors.artistActions();
    const old = BD.q(".bd-mix-artist");
    if (!group) return old?.remove();
    if (old && old.dataset.artist === id && group.contains(old)) return;
    old?.remove();
    const li = BD.h(
      "li",
      { class: "bd-mix-artist", "data-artist": id },
      BD.h(
        "button",
        { type: "button", class: "bd-mix-artist-btn", "aria-label": BD.t("Better Deezer Mix à partir de cet artiste", "Better Deezer Mix from this artist"), "data-bd-tip": BD.t("Mix Better Deezer depuis cet artiste", "Better Deezer Mix from this artist"), onclick: async () => this.start("artist", { id, name: await this.artistName(id) }) },
        BD.mixMark({ size: 20 })
      )
    );
    group.append(li);
  },

  // ---------- track context menus ----------
  /** What a menu is about: its track row, or the playing track for the player bar's menu. */
  async menuTarget(menu) {
    const row = BD.anchors.contextMenuRow(menu);
    if (!row) return null;
    const title = BD.anchors.rowTitle(row).replace(/^\d+\.\s+/, "");
    const link = BD.anchors.rowArtists(row)[0];
    const artistId = link?.getAttribute("href")?.match(/\/artist\/(\d+)/)?.[1] || this.artistFromPath();
    if (!title || !artistId) return null;
    const artist = link?.textContent.trim() || (await this.artistName(artistId));
    return { title, artistId, artist };
  },

  /** Track id of a row: Deezer's search by artist and title, same artist and closest title. */
  async resolveTrack(target) {
    const q = `artist:"${target.artist}" track:"${target.title.replace(/"/g, "")}"`;
    const r = await BD.net.json(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=5`, { ttl: BD.net.TTL.search }).catch(() => null);
    const norm = BD.recoMix.norm;
    const hit = (r?.data || []).find((t) => String(t.artist?.id) === target.artistId && norm(t.title).startsWith(norm(target.title).slice(0, 12))) || (r?.data || []).find((t) => String(t.artist?.id) === target.artistId);
    return hit ? { id: String(hit.id), title: hit.title, artistId: target.artistId, artist: hit.artist?.name || target.artist } : null;
  },

  injectMenuEntries() {
    for (const menu of BD.anchors.openContextMenus()) {
      const list = BD.anchors.contextMenuList(menu);
      if (!list || BD.q(".bd-mix-menu", list)) continue;
      const item = (fr, en, onclick) => this.menuItem(BD.t(fr, en), onclick);
      if (!BD.anchors.contextMenuRow(menu)) {
        this.cardMenuEntry(menu, list);
        continue;
      }
      const closeMenu = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      const fromTrack = item("Mix depuis ce titre", "Mix from this track", async () => {
        const target = await this.menuTarget(menu);
        closeMenu();
        if (!target) return this.toast(BD.t("Titre introuvable.", "Track not found."));
        const track = await this.resolveTrack(target);
        if (track) this.start("track", track);
        else this.start("artist", { id: target.artistId, name: target.artist });
      });
      const fromArtist = item("Mix depuis l'artiste", "Mix from the artist", async () => {
        const target = await this.menuTarget(menu);
        closeMenu();
        if (target) this.start("artist", { id: target.artistId, name: target.artist });
      });
      list.prepend(fromTrack, fromArtist, this.menuSeparator());
    }
  },

  /** A card's menu (album, playlist, artist): one "Better Deezer Mix from this …" entry. */
  cardMenuEntry(menu, list) {
    const target = BD.anchors.contextMenuItem(menu);
    if (!target) return false;
    const text = {
      album: ["Mix depuis l'album", "Mix from the album"],
      playlist: ["Mix depuis la playlist", "Mix from the playlist"],
      artist: ["Mix depuis l'artiste", "Mix from the artist"]
    }[target.type];
    const li = this.menuItem(BD.t(...text), async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      const s = await BD.recoMix.seedFrom(target.type, target.id).catch(() => null);
      if (!s) return this.toast(BD.t("Impossible de préparer ce mix pour l'instant (Deezer ne répond pas).", "Can't build this mix right now (Deezer isn't answering)."));
      this.start(s.kind, s.seed, { label: s.label });
    });
    li.dataset.target = `${target.type}:${target.id}`;
    list.prepend(li, this.menuSeparator());
    return true;
  },

  /** One of our menu entries: the Mix mark says it is ours; one line, always. */
  menuItem(text, onclick) {
    return BD.h("li", { class: "bd-mix-menu" }, BD.h("button", { type: "button", role: "button", class: "bd-mix-menu-btn", title: `Better Deezer · ${text}`, onclick }, BD.mixMark({ size: 20 }), BD.h("span", { class: "bd-mix-menu-label" }, text)));
  },

  menuSeparator() {
    return BD.h("li", { class: "bd-mix-menu bd-mix-menu-sep", role: "separator", "aria-hidden": "true" });
  },

  // ---------- Now playing: "Why this track?" ----------
  async updateWhy() {
    const np = document.getElementById("bd-np");
    if (!np) return;
    const meta = BD.q(".bd-np-meta", np);
    if (!meta) return;
    const song = await BD.dz.current();
    let box = BD.q(".bd-np-reco", meta);
    if (!song) return box?.remove();
    if (!box) {
      const act = (cls, fr, en, tip, fn) =>
        BD.h("button", { type: "button", class: `bd-np-reco-btn ${cls}`, "data-bd-tip": tip, onclick: () => fn(box.dataset.song) }, BD.t(fr, en));
      box = BD.h(
        "div",
        { class: "bd-np-reco" },
        BD.h("p", { class: "bd-np-why", hidden: true }, BD.h("span", { class: "bd-np-why-label" }, BD.mixMark({ size: 14 }), BD.t("Pourquoi ce titre ?", "Why this track?")), BD.h("span", { class: "bd-np-why-text" })),
        BD.h(
          "div",
          { class: "bd-np-reco-actions" },
          act("bd-np-less", "Moins comme ça", "Less like this", BD.t("Passe ce titre ; cet artiste sort des mix pour 30 jours", "Skips this track; this artist leaves your mixes for 30 days"), () => this.less()),
          act("bd-np-more", "Plus comme ça", "More like this", BD.t("5 titres proches juste après celui-ci", "5 close tracks right after this one"), () => this.more())
        )
      );
      meta.append(box);
    }
    box.dataset.song = song.id;
    const text = BD.recoMix.explain(song.id, await this.profile());
    const why = BD.q(".bd-np-why", box);
    why.hidden = !text;
    const out = BD.q(".bd-np-why-text", box);
    if (out.textContent !== text) out.textContent = text;
  },

  async less() {
    const song = await BD.dz.current();
    if (await BD.recoMix.lessLikeThis(song)) this.toast(BD.t("Moins de {name} : plus dans vos mix pendant 30 jours.", "Less {name}: out of your mixes for 30 days.", { name: song.artist }));
  },

  async more() {
    const song = await BD.dz.current();
    const added = await BD.recoMix.moreLikeThis(song);
    this.toast(added.length ? BD.t("{n} titres proches arrivent juste après.", "{n} close tracks coming right up.", { n: added.length }) : BD.t("Rien de proche à ajouter pour l'instant.", "Nothing close to add right now."));
  },

  /** The profile, cached for a minute (explanations, dashboard). */
  async profile() {
    if (this.cachedProfile && Date.now() - this.cachedProfile.at < 60000) return this.cachedProfile.p;
    const p = BD.recoEngine.profile(await BD.recoLog.all());
    this.cachedProfile = { at: Date.now(), p };
    return p;
  },

  // ---------- data: export, import, erase ----------
  async exportData() {
    const get = (k) => BD.idb.get("kv", k).catch(() => null);
    return {
      app: "better-deezer",
      kind: "recommendations",
      version: 1,
      exported: new Date().toISOString(),
      settings: Object.fromEntries(["reco:discovery", "pages:hideExplicit", "reco:listenbrainz", "reco:coldArtists", "reco:blocklist"].map((k) => [k, BD.settings.get(k, null)])),
      log: await BD.recoLog.all(),
      model: await get("model"),
      bandit: await get("bandit"),
      mixTracks: await get("mixTracks")
    };
  },

  download(data) {
    const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
    const a = BD.h("a", { href: URL.createObjectURL(blob), download: `better-deezer-reco-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },

  /** Merge an export into this device: log records (no duplicates), model, bandit, settings. */
  async importData(data) {
    if (data?.app !== "better-deezer" || data.kind !== "recommendations" || !Array.isArray(data.log)) throw new Error("not a Better Deezer recommendations export");
    const clean = data.log.filter((r) => r && /^\d+$/.test(String(r.trackId)) && Number.isFinite(r.startedAt)).map((r) => ({ ...r, trackId: String(r.trackId), artistId: String(r.artistId || "") }));
    const have = new Set((await BD.recoLog.all()).map((r) => `${r.trackId}|${r.startedAt}`));
    const fresh = clean.filter((r) => !have.has(`${r.trackId}|${r.startedAt}`));
    if (fresh.length) await BD.idb.addMany("log", fresh);
    if (data.model?.w) await BD.idb.put("kv", data.model, "model");
    if (data.bandit && typeof data.bandit === "object") await BD.idb.put("kv", data.bandit, "bandit");
    const allowed = ["reco:discovery", "pages:hideExplicit", "reco:listenbrainz", "reco:coldArtists", "reco:blocklist"];
    for (const [k, v] of Object.entries(data.settings || {})) if (allowed.includes(k) && v !== null) BD.settings.set(k, v);
    this.cachedProfile = null;
    BD.recoMix.invalidate();
    BD.recoHome.prepareAll(true);
    return fresh.length;
  },

  async eraseAll() {
    await Promise.all([BD.idb.clear("log"), BD.idb.clear("kv"), BD.net.clear()].map((p) => p.catch(() => {})));
    // Erased on purpose: don't import the favorites again behind the user's back.
    await BD.idb.put("kv", { at: Date.now(), erased: true }, "seeded").catch(() => {});
    BD.recoMix.entries.clear();
    BD.recoMix.session = null;
    BD.recoLog.memory = [];
    BD.settings.set("reco:coldArtists", []);
    this.cachedProfile = null;
    BD.recoMix.invalidate();
    BD.recoMix.resumable = null;
  }
};

/** The favorites import, in words (Settings, toasts). No token, only the step that failed. */
BD.recoUI.seedText = function (st) {
  switch (st?.state) {
    case "running":
      return BD.t("Importation de vos coups de cœur…", "Importing your favorites…");
    case "done":
      return BD.t("Coups de cœur Deezer importés : {n}.", "Deezer favorites imported: {n}.", { n: st.count || 0 });
    case "empty":
      return BD.t("Aucun coup de cœur à importer sur ce compte.", "No favorites to import on this account.");
    case "logged-out":
      return BD.t("Connectez-vous à Deezer pour importer vos coups de cœur.", "Log in to Deezer to import your favorites.");
    case "failed":
      return BD.t("L'import des coups de cœur a échoué ({error}). Nouvel essai au prochain chargement.", "Importing your favorites failed ({error}). It will try again on the next load.", { error: st.error || "?" });
    case "no-storage":
      return BD.t("Stockage indisponible (navigation privée ?).", "Storage unavailable (private browsing?).");
    default:
      return BD.t("Vos coups de cœur Deezer seront importés au premier lancement.", "Your Deezer favorites are imported on the first run.");
  }
};

/**
 * Dashboard numbers from the log (last 30 days): skip rate per source family
 * (our mixes vs Flow, playlists, albums...), likes, discoveries that stuck,
 * top artists now, and the learning state. Pure: testable from the console.
 */
BD.recoUI.stats = function (records, { now = Date.now(), days = 30, model = null, bandit = null } = {}) {
  const E = BD.recoEngine;
  const since = now - days * E.DAY;
  const sorted = records.slice().sort((a, b) => a.startedAt - b.startedAt);
  const seenArtist = new Set();
  const fam = {};
  let likedDiscoveries = 0;
  let mixDiscoveries = 0;
  for (const r of sorted) {
    const isNew = r.endReason !== "seed-like" && !seenArtist.has(r.artistId);
    if (r.startedAt >= since && r.endReason !== "seed-like") {
      const f = BD.recoLog.family(r.source);
      const e = (fam[f] ||= { plays: 0, judged: 0, skips: 0, likes: 0, completes: 0 });
      e.plays++;
      if (r.endReason === "complete" || r.endReason === "skip") e.judged++;
      if (r.endReason === "skip" && r.listened < 30) e.skips++;
      if (r.endReason === "complete") e.completes++;
      if (r.liked) e.likes++;
      if (f === "bd-mix" && isNew) {
        mixDiscoveries++;
        if (r.liked || r.endReason === "complete") likedDiscoveries++;
      }
    }
    if (E.signal(r) > 0) seenArtist.add(r.artistId);
  }
  const families = Object.entries(fam)
    .map(([family, e]) => ({ family, ...e, skipRate: e.judged ? e.skips / e.judged : null, likesPer100: e.plays ? (100 * e.likes) / e.plays : 0 }))
    .sort((a, b) => b.plays - a.plays);
  const profile = E.profile(records, now);
  const top = [...profile.artists.values()].filter((a) => a.short > 0).sort((a, b) => b.short - a.short).slice(0, 5).map((a) => a.name);
  const generators = Object.entries(bandit || {}).map(([g, ctx]) => {
    const [s, f] = Object.values(ctx).reduce(([x, y], [a, b]) => [x + a, y + b], [0, 0]);
    return { generator: g, tries: s + f, rate: s + f ? s / (s + f) : null };
  });
  return { families, likedDiscoveries, mixDiscoveries, top, learned: model?.n || 0, active: (model?.n || 0) >= (model?.minEvents ?? 20), generators };
};

BD.recoUI.familyName = (f) =>
  ({
    "bd-mix": "Better Deezer Mix",
    flow: "Flow",
    playlist: BD.t("Playlists", "Playlists"),
    album: BD.t("Albums", "Albums"),
    artist: BD.t("Artistes", "Artists"),
    search: BD.t("Recherche", "Search"),
    favorites: BD.t("Coups de cœur", "Favorites"),
    other: BD.t("Autres", "Other"),
    unknown: BD.t("Autres", "Other")
  })[f] || f;

BD.recoUI.generatorName = (g) =>
  ({
    g1: BD.t("Artistes proches", "Close artists"),
    g2: BD.t("Deuxième cercle", "Second circle"),
    g3: BD.t("Radios d'artistes", "Artist radios"),
    g4: BD.t("Radios ListenBrainz", "ListenBrainz radios"),
    g5: BD.t("Tags", "Tags"),
    g6: BD.t("Redécouverte", "Rediscovery"),
    g7: BD.t("Nouveautés", "New releases"),
    fav: BD.t("Vos favoris", "Your favorites")
  })[g] || g;

/** Settings › Recommendations › Dashboard. Filled asynchronously from the log. */
BD.recoUI.dashboard = function (ui) {
  const body = BD.h("div", { class: "bd-reco-dash-body" }, BD.h("p", { class: "bd-set-hint" }, "…"));
  (async () => {
    const records = await BD.recoLog.all();
    const get = (k) => BD.idb.get("kv", k).catch(() => null);
    const st = BD.recoUI.stats(records, { model: await get("model"), bandit: await get("bandit") });
    const pct = (x) => (x === null ? "—" : `${Math.round(x * 100)} %`.replace(" %", BD.lang() === "en" ? "%" : " %"));
    const ours = st.families.find((f) => f.family === "bd-mix");
    const flow = st.families.find((f) => f.family === "flow");
    const tile = (value, label) => BD.h("div", { class: "bd-reco-tile" }, BD.h("span", { class: "bd-reco-tile-value" }, value), BD.h("span", { class: "bd-reco-tile-label" }, label));
    if (!st.families.length) {
      body.replaceChildren(BD.h("p", { class: "bd-set-empty" }, BD.t("Écoutez un peu de musique : les chiffres apparaîtront ici.", "Play some music: the numbers will show up here.")));
      return;
    }
    const maxRate = Math.max(0.01, ...st.families.map((f) => f.skipRate || 0));
    body.replaceChildren(
      BD.h(
        "div",
        { class: "bd-reco-dash" },
        tile(pct(ours?.skipRate ?? null), BD.t("passés en moins de 30 s dans vos mix", "skipped within 30 s in your mixes")),
        tile(pct(flow?.skipRate ?? null), BD.t("passés en moins de 30 s dans le Flow", "skipped within 30 s in Flow")),
        tile(String(st.likedDiscoveries), BD.t("découvertes écoutées en entier ou aimées", "discoveries played through or liked")),
        tile(ours ? (Math.round(ours.likesPer100 * 10) / 10).toLocaleString(BD.locale()) : "—", BD.t("coups de cœur pour 100 titres de mix", "likes per 100 mix tracks"))
      ),
      BD.h("p", { class: "bd-set-hint" }, BD.t("Titres passés en moins de 30 s, par source, sur 30 jours :", "Tracks skipped within 30 s, by source, over 30 days:")),
      BD.h(
        "ul",
        { class: "bd-reco-bars" },
        st.families.slice(0, 6).map((f) =>
          BD.h(
            "li",
            { class: "bd-reco-bar", "data-ours": String(f.family === "bd-mix") },
            BD.h("span", {}, BD.recoUI.familyName(f.family)),
            BD.h("span", { class: "bd-reco-bar-track" }, BD.h("span", { class: "bd-reco-bar-fill", style: `width: ${Math.round(((f.skipRate || 0) / maxRate) * 100)}%` })),
            BD.h("span", { class: "bd-reco-bar-value" }, pct(f.skipRate))
          )
        )
      ),
      st.top.length ? BD.h("p", { class: "bd-set-hint" }, BD.t("En ce moment : {names}", "Right now: {names}", { names: st.top.join(", ") })) : null,
      BD.h(
        "p",
        { class: "bd-set-hint" },
        st.active
          ? BD.t("Le classement apprend de vos réactions ({n} titres de mix jugés).", "The ranking learns from your reactions ({n} mix tracks judged).", { n: st.learned })
          : BD.t("L'apprentissage démarre après 20 titres de mix écoutés ou passés ({n} pour l'instant).", "Learning starts after 20 mix tracks played or skipped ({n} so far).", { n: st.learned })
      ),
      st.generators.some((g) => g.tries >= 3)
        ? BD.h(
            "p",
            { class: "bd-set-hint" },
            BD.t("Ce qui vous plaît le plus : {list}", "What you like most: {list}", {
              list: st.generators
                .filter((g) => g.tries >= 3)
                .sort((a, b) => b.rate - a.rate)
                .slice(0, 3)
                .map((g) => `${BD.recoUI.generatorName(g.generator)} (${pct(g.rate)})`)
                .join(", ")
            })
          )
        : null
    );
  })().catch(() => body.replaceChildren(BD.h("p", { class: "bd-set-empty" }, BD.t("Stockage indisponible (navigation privée ?).", "Storage unavailable (private browsing?)."))));
  return ui.section(BD.t("Tableau de bord", "Dashboard"), body);
};

/** Settings › Recommendations: the Mix sections, above "Home order" and "Don't recommend". */
BD.recoUI.settingsSections = function (ui) {
  const slider = BD.h("input", { type: "range", class: "bd-range", min: "0", max: "100", step: "10", "aria-label": BD.t("Familier ou découverte", "Familiar or discovery") });
  slider.value = String(BD.settings.get("reco:discovery", 30));
  const value = BD.h("span", { class: "bd-range-value" });
  const show = () => (value.textContent = BD.t("{n} % de découvertes", "{n}% discoveries", { n: slider.value }));
  show();
  slider.addEventListener("input", show);
  slider.addEventListener("change", () => {
    BD.settings.set("reco:discovery", Number(slider.value));
    BD.recoMix.invalidate();
  });

  const lbHint = BD.t(
    "Ajoute les artistes similaires et les radios de ListenBrainz (données libres de MetaBrainz). Envoie des noms d'artistes, des identifiants MusicBrainz et des ISRC à musicbrainz.org et listenbrainz.org, jamais rien sur vous.",
    "Adds ListenBrainz's similar artists and radios (MetaBrainz open data). Sends artist names, MusicBrainz ids and ISRCs to musicbrainz.org and listenbrainz.org, never anything about you."
  );
  const stats = BD.h("p", { class: "bd-set-hint bd-reco-stats" }, "…");
  (async () => {
    const n = (await BD.recoLog.all()).length;
    const mixed = BD.recoMix.entries.size;
    stats.textContent = BD.t("{n} écoutes retenues sur cet appareil · {m} titres de mix", "{n} plays remembered on this device · {m} mix tracks", { n: n.toLocaleString(BD.locale()), m: mixed.toLocaleString(BD.locale()) });
  })().catch(() => (stats.textContent = BD.t("Stockage indisponible (navigation privée ?).", "Storage unavailable (private browsing?).")));

  const file = BD.h("input", { type: "file", accept: "application/json,.json", hidden: true });
  file.addEventListener("change", async () => {
    const f = file.files?.[0];
    if (!f) return;
    try {
      const n = await BD.recoUI.importData(JSON.parse(await f.text()));
      BD.recoUI.toast(BD.t("{n} écoutes importées.", "{n} plays imported.", { n }));
      ui.refresh();
    } catch (err) {
      BD.recoUI.toast(BD.t("Fichier non reconnu : {msg}", "File not recognized: {msg}", { msg: err.message }));
    }
  });

  const seedLine = BD.h("p", { class: "bd-set-hint bd-reco-seed" }, BD.recoUI.seedText(BD.recoLog.seedState));
  return [
    ui.section(
      BD.h("span", { class: "bd-set-mixtitle" }, BD.mixMark({ size: 16 }), "Better Deezer Mix"),
      ui.featureToggle("reco-mix"),
      ui.row(BD.t("Familier ↔ Découverte", "Familiar ↔ Discovery"), BD.t("Part des titres d'artistes que vous n'avez jamais écoutés.", "Share of tracks by artists you have never played."), BD.h("div", { class: "bd-range-box" }, slider, value)),
      ui.row(BD.t("Masquer les titres explicites", "Hide explicit tracks"), BD.t("Le même filtre que sur les pages d'album et de playlist.", "The same filter as on album and playlist pages."), ui.toggle("pages:hideExplicit", false)),
      ...BD.recoUI.homeRows(ui),
      ui.featureToggle("reco-log")
    ),
    ui.section(
      BD.t("Sources", "Sources"),
      ui.row("Deezer", BD.t("Artistes similaires, radios, titres phares et nouveautés (API publique, sans compte).", "Similar artists, radios, top tracks and new releases (public API, no account)."), ui.toggle("reco:deezer", true, null, true)),
      ui.row("ListenBrainz", lbHint, ui.toggle("reco:listenbrainz", false))
    ),
    BD.recoUI.dashboard?.(ui),
    ui.section(
      BD.t("Vos données", "Your data"),
      stats,
      seedLine,
      BD.h(
        "div",
        { class: "bd-actions" },
        BD.h("button", { type: "button", class: "bd-btn bd-btn-ghost", onclick: async () => BD.recoUI.download(await BD.recoUI.exportData()) }, BD.t("Exporter (JSON)", "Export (JSON)")),
        BD.h("button", { type: "button", class: "bd-btn bd-btn-ghost", onclick: () => file.click() }, BD.t("Importer", "Import")),
        BD.h(
          "button",
          {
            type: "button",
            class: "bd-btn bd-btn-ghost",
            onclick: async () => {
              const r = await BD.recoLog.seed({ force: true });
              BD.recoUI.toast(BD.recoUI.seedText(r));
              BD.recoMix.invalidate();
              ui.refresh();
            }
          },
          BD.t("Importer mes coups de cœur", "Import my favorites")
        ),
        BD.h(
          "button",
          {
            type: "button",
            class: "bd-btn bd-btn-danger",
            onclick: async () => {
              if (!confirm(BD.t("Effacer le journal d'écoute, l'apprentissage et le cache des recommandations sur cet appareil ?", "Erase the listening log, the learning and the recommendation cache on this device?"))) return;
              await BD.recoUI.eraseAll();
              ui.refresh();
            }
          },
          BD.t("Tout effacer", "Erase all")
        ),
        file
      )
    )
  ];
};

// Local patch (deezer-enhanced): off by default, its home banner and mix cards
// do not fit the desktop layout yet. Turn it on in Settings › Modules.
BD.defaultOff.add("reco-mix");

BD.feature({
  id: "reco-mix",
  module: true,
  live: true,
  glyph: BD.recoUI.GLYPH,
  glyphElement: () => BD.mixMark({ size: 0 }),
  label: ["Better Deezer Mix", "Better Deezer Mix"],
  description: [
    "Des mix composés sur cet appareil d'après vos écoutes : carte sur l'accueil, menus des titres et pages d'artistes. Les sources sont l'API publique de Deezer (et ListenBrainz si vous l'activez).",
    "Mixes made on this device from what you play: a card on the home page, track menus and artist pages. Sources: Deezer's public API (and ListenBrainz if you turn it on)."
  ],

  setup() {
    BD.recoMix.load();
    BD.recoMix.loadSession();
    this.onReady = () => {
      clearTimeout(this.readyTimer);
      this.readyTimer = setTimeout(() => (BD.recoHome.renderTiles(), BD.recoHome.refresh()), 50);
    };
    this.onMix = (e) => {
      if (e?.state === "playing") BD.recoHome.replenish();
      BD.recoHome.refresh();
    };
    BD.on("reco:ready", this.onReady);
    BD.on("reco:seed", this.onReady);
    BD.on("reco:mix", this.onMix);
    this.onKey = (e) => BD.recoDock.onKey(e);
    document.addEventListener("keydown", this.onKey, true);
    this.onRecord = (rec) => {
      BD.recoMix.feedback(rec);
      BD.recoUI.cachedProfile = null;
    };
    BD.on("reco:record", this.onRecord);
    this.onPop = (e) => BD.recoPage.onPop(e);
    addEventListener("popstate", this.onPop);
    this.onEsc = (e) => {
      if (e.key !== "Escape" || !BD.recoPage.isOpen() || e.defaultPrevented) return;
      if (document.getElementById("bd-mp-menu")) return document.getElementById("bd-mp-menu").remove();
      if (e.target.closest?.("input, textarea") && e.target.value) return;
      e.preventDefault();
      BD.recoPage.close({ back: true });
    };
    document.addEventListener("keydown", this.onEsc);
    this.timer = setInterval(() => {
      BD.recoPage.highlight().catch(() => {});
      BD.recoMix.watch().catch(() => {});
      BD.recoUI.updateWhy().catch(() => {});
      BD.recoHome.refresh().catch(() => {});
      BD.recoDock.refresh().catch(() => {});
    }, 2000);
  },

  teardown() {
    clearInterval(this.timer);
    for (const [type, fn] of [["reco:record", this.onRecord], ["reco:ready", this.onReady], ["reco:seed", this.onReady], ["reco:mix", this.onMix]]) {
      const list = BD.listeners[type] || [];
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
    document.removeEventListener("keydown", this.onKey, true);
    document.removeEventListener("keydown", this.onEsc);
    removeEventListener("popstate", this.onPop);
    BD.recoPage.close();
    BD.qa("#bd-mp-menu, .bd-mix-home, .bd-mix-artist, .bd-mix-menu, .bd-np-reco, .bd-reco-toast, #bd-mix-list, .bd-dock-reco").forEach((el) => el.remove());
    BD.recoUI.card = null;
  },

  update() {
    BD.recoPage.update();
    BD.recoHome.inject();
    BD.recoUI.injectArtistButton();
    BD.recoUI.injectMenuEntries();
  }
});

/** Console API: __betterDeezer.reco (debugging, and the "Done when" checks of docs/reco-implementation.md). */
BD.recoApi = {
  /** The last `n` log records (all with n = 0), printed as a table. */
  async log(n = 20) {
    const all = await BD.recoLog.all();
    const rows = n ? all.slice(-n) : all;
    console.table(rows.map(({ f, ...r }) => ({ ...r, startedAt: new Date(r.startedAt).toLocaleString() })));
    return rows;
  },
  /** Network counters since the last reset, and the last mix (time, requests, candidates). */
  stats: () => JSON.parse(JSON.stringify({ net: BD.net.stats, lastMix: BD.recoMix.lastMix, seed: BD.recoLog.seedState })),
  resetStats: () => BD.net.resetStats(),
  player: () => BD.dz.state(),
  play: (ids, index) => BD.dz.play(ids, index),
  queue: (ids) => BD.dz.queue(ids),
  next: (ids) => BD.dz.next(ids),
  seed: (force = false) => BD.recoLog.seed({ force }),
  /** Build a mix without playing it: __betterDeezer.reco.mix("foryou"). */
  async mix(kind = "foryou", seed = null) {
    const res = await BD.recoMix.compute({ kind, seed });
    console.table(res.tracks.map((t) => ({ title: t.title, artist: t.artist, generator: t.generator, score: t.score?.toFixed(2) })));
    return res;
  },
  start: (kind = "foryou", seed = null) => BD.recoUI.start(kind, seed),
  /** Compute a mix ahead (what the home does in idle time). */
  prepare: (kind = "foryou", seed = null) => BD.recoMix.prepare(kind, seed).then((r) => Boolean(r)),
  why: (id) => BD.recoMix.explain(id),
  profile: async () => {
    const p = await BD.recoUI.profile();
    return BD.recoEngine.topArtists(p, 20).map((a) => ({ name: a.name, affinity: +a.aff.toFixed(2), plays: a.plays }));
  },
  /** Dashboard numbers (skip rates by source, discoveries, learning). */
  dashboard: async () => BD.recoUI.stats(await BD.recoLog.all(), { model: await BD.idb.get("kv", "model").catch(() => null), bandit: await BD.idb.get("kv", "bandit").catch(() => null) }),
  /** The learned weights and the bandit's counts. */
  learning: async () => ({ model: await BD.idb.get("kv", "model").catch(() => null), bandit: await BD.idb.get("kv", "bandit").catch(() => null) }),
  /** gw-light through its read-only allowlist (anything else throws). */
  gw: (method, params) => BD.recoLog.gw(method, params),
  /** The heart's write: refused unless `event` is a trusted user click (so never from here). */
  gwWrite: (method, params, event) => BD.recoLog.gwWrite(method, params, event),
  remember: (tracks) => BD.recoMix.remember(tracks),
  export: () => BD.recoUI.exportData(),
  import: (data) => BD.recoUI.importData(data),
  erase: () => BD.recoUI.eraseAll()
};
