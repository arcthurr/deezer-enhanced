/*
 * Better Deezer Mix on the home page: one card and one carousel, made to get to
 * music in one click.
 *
 *  - The card leads with a big Play (For you); Discovery and Rediscover are
 *    secondary chips; the Familiar ↔ Discovery dial sits in a small popover.
 *    Its status line says honestly what is going on: importing favorites,
 *    preparing, ready, playing "Daily mix 2 · 14/20" (with Stop after this
 *    batch), or Resume your mix after a reload.
 *  - One carousel, "Your Better Deezer mixes", with filter chips (All, For you,
 *    Daily, Mood, Week): same-size tiles. A click (or Enter) opens the mix page
 *    (reco-page.js); the round button on the cover plays at once (Space too);
 *    the playing one shows an equalizer and its button toggles pause / resume.
 *  - Every mix is computed ahead, in idle time after the home loads, so a click
 *    plays at once (BD.recoMix.prepare). Covers are generated in the app's look
 *    from the theme's tokens (reco-art.js): never an empty square.
 *  - Cold start: tap 3 artists from Deezer's chart (or search), never shown
 *    before the favorites import has finished.
 * The container sits right before Deezer's first section, in its content column.
 */
BD.recoHome = {
  home: null,
  filter: "all",
  prepared: false,

  t: (...a) => BD.t(...a),
  icon: (d) => BD.recoUI.icon(d),

  GLYPHS: {
    play: "M8 6.2v11.6c0 1 1.1 1.6 1.9 1.1l9.2-5.8c.8-.5.8-1.7 0-2.2L9.9 5.1C9.1 4.6 8 5.2 8 6.2z",
    pause: "M7.5 5h2c.8 0 1.5.7 1.5 1.5v11c0 .8-.7 1.5-1.5 1.5h-2C6.7 19 6 18.3 6 17.5v-11C6 5.7 6.7 5 7.5 5zm7 0h2c.8 0 1.5.7 1.5 1.5v11c0 .8-.7 1.5-1.5 1.5h-2c-.8 0-1.5-.7-1.5-1.5v-11c0-.8.7-1.5 1.5-1.5z",
    tune: "M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4",
    prev: "M15 6l-6 6 6 6",
    next: "M9 6l6 6-6 6"
  },

  isHome() {
    return /^\/([a-z]{2}(-[a-z]{2})?)?\/?$/i.test(BD.path());
  },

  want() {
    return {
      card: BD.settings.get("home:mixcard", true) !== false,
      row: ["home:dailymixes", "home:weekly", "home:moods", "home:mixrow"].some((k) => BD.settings.get(k, true) !== false)
    };
  },

  // ---------- container ----------
  inject() {
    const old = BD.q(".bd-mix-home");
    const want = this.want();
    if (!this.isHome() || (!want.card && !want.row)) {
      old?.remove();
      this.home = null;
      return;
    }
    const page = BD.anchors.page();
    const first = BD.anchors.homeSections()[0] || (page && BD.q('[data-testid="section_title"]', page)?.closest("section"));
    if (!first) return;
    const home = old || BD.h("div", { class: "bd-mix-home" });
    if (home.nextElementSibling !== first) first.before(home);
    this.home = home;
    let card = BD.q(".bd-mix-card", home);
    if (want.card && !card) home.prepend((card = this.buildCard()));
    if (!want.card && card) card.remove();
    let row = BD.q(".bd-mix-row", home);
    if (want.row && !row) home.append((row = this.buildRow()));
    if (!want.row && row) row.remove();
    BD.recoUI.card = BD.q(".bd-mix-card", home);
    this.align(home, first);
    this.optIn();
    if (!this.prepared) {
      this.prepared = true;
      this.prepareAll();
    }
  },

  /** Same left edge as the section titles, same right gutter as the sections' header row. */
  align(home, first) {
    const ref = BD.q('[data-testid="section_title"]', first) || BD.q("h2, h1", first);
    if (!ref) return;
    const box = home.getBoundingClientRect();
    if (!box.width) return;
    let row = ref;
    const fw = first.getBoundingClientRect().width;
    while (row.parentElement && row.parentElement !== first && row.getBoundingClientRect().width < fw * 0.5) row = row.parentElement;
    const left = Math.max(0, Math.round(ref.getBoundingClientRect().left - box.left));
    let right = Math.round(box.right - row.getBoundingClientRect().right);
    if (right <= 0 || right > box.width / 3) right = left;
    const value = `0 ${right}px 0 ${left}px`;
    if (home.style.padding !== value) home.style.padding = value;
  },

  // ---------- the card ----------
  buildCard() {
    const chip = (kind) => BD.h("button", { type: "button", class: "bd-mix-chip bd-mix-kind", "data-kind": kind, onclick: () => this.play(kind) }, this.t(...BD.recoUI.kinds[kind]));
    const card = BD.h(
      "section",
      { class: "bd-mix-card", "aria-labelledby": "bd-mix-title", "data-state": "idle" },
      BD.h(
        "div",
        { class: "bd-mix-head" },
        BD.h(
          "button",
          { type: "button", class: "bd-mix-play bd-mix-kind", "data-kind": "foryou", "aria-label": this.t("Lancer le mix Pour toi", "Play the For you mix"), onclick: () => this.play("foryou") },
          BD.h("span", { class: "bd-mix-play-icon" }, this.icon(this.GLYPHS.play)),
          BD.h("span", { class: "bd-eq", "aria-hidden": "true" }, BD.h("i"), BD.h("i"), BD.h("i"))
        ),
        BD.h(
          "div",
          { class: "bd-mix-text" },
          BD.h("h2", { id: "bd-mix-title", class: "bd-mix-title" }, BD.mixMark({ size: 20 }), "Better Deezer Mix"),
          BD.h("p", { class: "bd-mix-status", "aria-live": "polite" }, BD.h("span", { class: "bd-mix-status-text" }), BD.h("button", { type: "button", class: "bd-mix-link", hidden: true }))
        ),
        BD.h(
          "div",
          { class: "bd-mix-actions" },
          chip("discovery"),
          chip("rediscover"),
          BD.h("button", { type: "button", class: "bd-mix-tune", "aria-label": this.t("Familier ou découverte", "Familiar or discovery"), "aria-expanded": "false", onclick: (e) => this.toggleTune(e.currentTarget) }, this.icon(this.GLYPHS.tune))
        )
      ),
      BD.h("div", { class: "bd-mix-picker", hidden: true })
    );
    return card;
  },

  /** Familiar ↔ Discovery, right on the card. Changing it drops the prepared mixes. */
  toggleTune(btn) {
    const card = btn.closest(".bd-mix-card");
    let pop = BD.q(".bd-mix-pop", card);
    if (pop) {
      pop.remove();
      btn.setAttribute("aria-expanded", "false");
      return;
    }
    const slider = BD.h("input", { type: "range", class: "bd-range", min: "0", max: "100", step: "10", "aria-label": this.t("Familier ou découverte", "Familiar or discovery") });
    slider.value = String(BD.settings.get("reco:discovery", 30));
    const value = BD.h("span", { class: "bd-range-value" });
    const show = () => (value.textContent = this.t("{n} % de découvertes", "{n}% discoveries", { n: slider.value }));
    show();
    slider.addEventListener("input", show);
    slider.addEventListener("change", () => {
      BD.settings.set("reco:discovery", Number(slider.value));
      BD.recoMix.invalidate();
      this.prepareAll(true);
    });
    pop = BD.h(
      "div",
      { class: "bd-mix-pop", role: "dialog", "aria-label": this.t("Familier ou découverte", "Familiar or discovery") },
      BD.h("div", { class: "bd-mix-pop-ends" }, BD.h("span", {}, this.t("Familier", "Familiar")), BD.h("span", {}, this.t("Découverte", "Discovery"))),
      slider,
      value
    );
    pop.addEventListener("keydown", (e) => e.key === "Escape" && (pop.remove(), btn.setAttribute("aria-expanded", "false"), btn.focus()));
    btn.after(pop);
    btn.setAttribute("aria-expanded", "true");
    slider.focus();
  },

  /** Play a kind, or pause / resume it when it is the one playing. */
  async play(kind, seed = null, options = {}) {
    const key = BD.recoMix.keyOf(kind, seed);
    const now = this.lastNow;
    if (now?.key === key) {
      BD.anchors.playButton()?.click();
      return;
    }
    await BD.recoUI.start(kind, seed, options);
  },

  /** The card's status and the tiles' states, from the player (every 2 s and on events). */
  async refresh() {
    if (!this.home?.isConnected) return;
    const state = await BD.dz.state().catch(() => null);
    const now = BD.recoMix.nowPlaying(state);
    this.lastNow = now;
    const card = BD.q(".bd-mix-card", this.home);
    if (card) this.refreshCard(card, now);
    this.refreshTiles(now);
  },

  refreshCard(card, now) {
    const text = BD.q(".bd-mix-status-text", card);
    const link = BD.q(".bd-mix-link", card);
    const playBtn = BD.q(".bd-mix-play", card);
    const seed = BD.recoLog.seedState.state;
    let line = "";
    let action = null;
    const forYouPlaying = now?.key === "foryou";
    if (BD.recoMix.busy && card.dataset.state === "building") line = this.t("Préparation du mix…", "Preparing the mix…");
    else if (now) {
      line = this.t("En lecture : {name} · {i}/{n}", "Playing: {name} · {i}/{n}", { name: now.label || this.t(...(BD.recoUI.kinds[now.kind] || BD.recoUI.kinds.foryou)), i: now.position, n: now.total });
      action = now.stopAfter ? [this.t("Continuer sans fin", "Keep it going"), () => BD.recoMix.setStopAfter(false)] : [this.t("Arrêter après ce lot", "Stop after this batch"), () => BD.recoMix.setStopAfter(true)];
    } else if (seed === "running") line = this.t("Importation de vos coups de cœur…", "Importing your favorites…");
    else if (BD.recoMix.resumable) {
      line = this.t("Mix en pause : {name}", "Mix paused: {name}", { name: BD.recoMix.resumable.label || this.t(...(BD.recoUI.kinds[BD.recoMix.resumable.kind] || BD.recoUI.kinds.foryou)) });
      action = [this.t("Reprendre votre mix", "Resume your mix"), () => this.resume()];
    } else if (BD.recoMix.isReady("foryou")) line = this.t("Prêt · {n} titres pour vous", "Ready · {n} tracks for you", { n: BD.recoMix.ready.get("foryou").tracks.length });
    else if (BD.recoMix.preparing.has("foryou")) line = this.t("Préparation de votre mix…", "Preparing your mix…");
    else line = this.t("Composé sur cet appareil, d'après ce que vous écoutez.", "Made on this device, from what you play.");
    if (text.textContent !== line) text.textContent = line;
    card.dataset.ready = String(BD.recoMix.isReady("foryou"));
    if (action) {
      if (link.textContent !== action[0]) link.textContent = action[0];
      const run = action[1];
      link.onclick = async () => {
        await run();
        this.refresh();
      };
      link.hidden = false;
    } else link.hidden = true;
    const playing = forYouPlaying && now.playing;
    card.dataset.playing = String(Boolean(forYouPlaying));
    playBtn.dataset.playing = String(Boolean(playing));
    playBtn.setAttribute("aria-label", playing ? this.t("Pause", "Pause") : forYouPlaying ? this.t("Reprendre", "Resume") : this.t("Lancer le mix Pour toi", "Play the For you mix"));
    const icon = BD.q(".bd-mix-play-icon", playBtn);
    const want = playing ? "pause" : "play";
    if (icon.dataset.icon !== want) {
      icon.dataset.icon = want;
      icon.replaceChildren(this.icon(this.GLYPHS[want]));
    }
  },

  async resume() {
    const label = BD.recoMix.resumable?.label;
    const res = await BD.recoMix.resume();
    if (!res.ok) BD.recoUI.toast(this.t("Ce mix ne peut plus reprendre ; lancez-en un nouveau.", "This mix can't resume; start a new one."));
    else if (label) BD.recoUI.toast(this.t("Reprise de « {name} »", "Resuming “{name}”", { name: label }));
    this.refresh();
  },

  // ---------- the carousel ----------
  FILTERS: [
    ["all", "Tout", "All"],
    ["foryou", "Pour toi", "For you"],
    ["daily", "Du jour", "Daily"],
    ["mood", "Ambiance", "Mood"],
    ["weekly", "Semaine", "Week"]
  ],

  buildRow() {
    const chips = BD.h(
      "div",
      { class: "bd-mix-filters", role: "radiogroup", "aria-label": this.t("Filtrer les mix", "Filter mixes") },
      this.FILTERS.map(([id, fr, en]) =>
        BD.h(
          "button",
          {
            type: "button",
            role: "radio",
            class: "bd-mix-filter",
            "data-filter": id,
            "aria-checked": String(id === this.filter),
            onclick: () => {
              this.filter = id;
              BD.qa(".bd-mix-filter", chips).forEach((b) => b.setAttribute("aria-checked", String(b.dataset.filter === id)));
              this.applyFilter();
            }
          },
          this.t(fr, en)
        )
      )
    );
    const list = BD.h("ul", { class: "bd-tiles bd-carousel" });
    const scroll = (dir) => list.scrollBy({ left: dir * list.clientWidth * 0.8, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    const row = BD.h(
      "section",
      { class: "bd-mix-row", "aria-labelledby": "bd-mixrow-title" },
      BD.h(
        "div",
        { class: "bd-mix-row-head" },
        BD.h("h2", { id: "bd-mixrow-title", class: "bd-mix-row-title" }, this.t("Vos mix Better Deezer", "Your Better Deezer mixes")),
        chips,
        BD.h(
          "div",
          { class: "bd-carousel-nav" },
          BD.h("button", { type: "button", class: "bd-carousel-btn", "aria-label": this.t("Précédents", "Previous"), onclick: () => scroll(-1) }, this.icon(this.GLYPHS.prev)),
          BD.h("button", { type: "button", class: "bd-carousel-btn", "aria-label": this.t("Suivants", "Next"), onclick: () => scroll(1) }, this.icon(this.GLYPHS.next))
        )
      ),
      list
    );
    this.renderTiles(list);
    return row;
  },

  /** Every tile we can offer now; those still preparing say so. */
  tileDefs() {
    const defs = [];
    const show = (k) => BD.settings.get(k, true) !== false;
    const mixEyebrow = "Better Deezer Mix";
    if (show("home:mixrow")) {
      defs.push({ cat: "foryou", kind: "foryou", seed: null, title: this.t("Pour toi", "For you"), eyebrow: mixEyebrow });
      defs.push({ cat: "foryou", kind: "discovery", seed: null, title: this.t("Découverte", "Discovery"), eyebrow: mixEyebrow });
      defs.push({ cat: "foryou", kind: "rediscover", seed: null, title: this.t("Redécouverte", "Rediscover"), eyebrow: mixEyebrow });
    }
    if (show("home:dailymixes"))
      (this.daily || []).forEach((m, i) => {
        const name = this.t("Mix du jour {n}", "Daily mix {n}", { n: i + 1 });
        defs.push({ cat: "daily", kind: "cluster", seed: m, title: BD.recoMix.list(m.names), coverTitle: name, eyebrow: mixEyebrow, sub: name, label: name, avatars: m.artists.slice(0, 3).map((a) => ({ name: a.name, picture: `https://api.deezer.com/artist/${a.id}/image?size=small` })) });
      });
    if (show("home:weekly") && this.weekly) {
      const since = new Date(`${this.weekly.week}T12:00:00`).toLocaleDateString(BD.locale(), { day: "numeric", month: "short" });
      defs.push({ cat: "weekly", kind: "weekly", seed: null, title: this.t("Découvertes de la semaine", "Weekly discoveries"), coverTitle: this.t("Découvertes", "Discoveries"), eyebrow: this.t("Semaine du {date}", "Week of {date}", { date: since }), coverSeed: this.weekly.week, badge: this.weekly.played ? "" : this.t("Nouveau", "New"), tracks: this.weekly.tracks, sub: this.t("30 titres, renouvelés lundi", "30 tracks, new on Monday") });
    }
    if (show("home:moods"))
      for (const mood of this.moods || []) defs.push({ cat: "mood", kind: "mood", seed: { mood }, title: BD.recoUI.moodName(mood), eyebrow: this.t("Ambiance", "Mood"), mood });
    return defs;
  },

  renderTiles(list = this.home && BD.q(".bd-carousel", this.home)) {
    if (!list) return;
    const defs = this.tileDefs();
    const keep = new Map(BD.qa(".bd-tile", list).map((t) => [t.dataset.key, t]));
    const tiles = defs.map((d) => {
      const key = BD.recoMix.keyOf(d.kind, d.seed);
      const old = keep.get(key);
      return old && old.dataset.sig === this.sig(d, key) ? old : this.tile(d, key);
    });
    list.replaceChildren(...tiles);
    this.applyFilter();
    this.refreshTiles(this.lastNow);
  },

  sig(d, key) {
    const ready = d.tracks ? "w" : BD.recoMix.isReady(d.kind, d.seed) ? "r" : "p";
    return `${key}|${ready}|${d.badge || ""}|${d.title}`;
  },

  tile(d, key) {
    const tracks = d.tracks || (BD.recoMix.isReady(d.kind, d.seed) ? BD.recoMix.ready.get(key).tracks : null);
    const ready = Boolean(tracks);
    // Every cover is generated in the app's look, from the theme's tokens: never empty.
    const cover = BD.h("span", { class: "bd-tile-cover" }, BD.mixCover({ kind: d.kind, mood: d.mood, title: d.coverTitle || d.title, eyebrow: d.eyebrow, seed: `${key}|${d.coverSeed || new Date().toISOString().slice(0, 10)}`, avatars: d.avatars || [] }));
    cover.append(BD.h("span", { class: "bd-eq", "aria-hidden": "true" }, BD.h("i"), BD.h("i"), BD.h("i")));
    if (d.badge) cover.append(BD.h("span", { class: "bd-tile-badge" }, d.badge));
    const sub = d.tracks ? d.sub : ready ? `${d.sub ? `${d.sub} · ` : ""}${this.t("Prêt", "Ready")}` : `${d.sub ? `${d.sub} · ` : ""}${this.t("Préparation…", "Preparing…")}`;
    const label = d.label || d.title;
    const seed = d.kind === "weekly" ? null : d.seed;
    const options = { label, ...(d.tracks ? { tracks: d.tracks } : {}) };
    const seen = () => {
      if (d.kind !== "weekly") return;
      BD.recoMix.weeklyPlayed();
      if (this.weekly) this.weekly.played = true;
      BD.q(".bd-tile-badge", cover)?.remove();
    };
    const play = () => (seen(), this.play(d.kind, seed, options));
    const open = BD.h(
      "button",
      { type: "button", class: "bd-tile-btn", "aria-label": this.t("Ouvrir {name}", "Open {name}", { name: label }), onclick: () => (seen(), BD.recoPage.open({ kind: d.kind, seed, label, tracks: d.tracks || null })) },
      cover,
      BD.h("span", { class: "bd-tile-title" }, d.title),
      BD.h("span", { class: "bd-tile-sub" }, sub)
    );
    // Space plays, Enter opens (the button's own Enter).
    open.addEventListener("keydown", (e) => {
      if (e.key !== " ") return;
      e.preventDefault();
      play();
    });
    open.addEventListener("keyup", (e) => e.key === " " && e.preventDefault());
    const playBtn = BD.h("button", { type: "button", class: "bd-tile-play", tabindex: "-1", "aria-label": this.t("Écouter {name}", "Play {name}", { name: label }), onclick: play }, this.icon(this.GLYPHS.play));
    return BD.h("li", { class: "bd-tile", "data-key": key, "data-cat": d.cat, "data-ready": String(ready), "data-sig": this.sig(d, key) }, open, BD.h("span", { class: "bd-tile-playbox" }, playBtn));
  },

  applyFilter() {
    const list = this.home && BD.q(".bd-carousel", this.home);
    if (!list) return;
    for (const t of BD.qa(".bd-tile", list)) t.hidden = this.filter !== "all" && t.dataset.cat !== this.filter;
    const empty = !BD.qa(".bd-tile:not([hidden])", list).length;
    let note = BD.q(".bd-mix-empty", list.parentElement);
    if (empty && !note) list.after((note = BD.h("p", { class: "bd-mix-empty" }, this.t("Ces mix arrivent dans un instant.", "These mixes are on their way."))));
    if (!empty) note?.remove();
  },

  /** The playing tile: equalizer, and a click toggles pause / resume. */
  refreshTiles(now) {
    const list = this.home && BD.q(".bd-carousel", this.home);
    if (!list) return;
    for (const t of BD.qa(".bd-tile", list)) {
      const on = now?.key === t.dataset.key;
      const val = on ? (now.playing ? "playing" : "paused") : "";
      if ((t.dataset.now || "") !== val) {
        if (val) t.dataset.now = val;
        else delete t.dataset.now;
      }
    }
  },

  // ---------- computed ahead, in idle time ----------
  idle(fn) {
    return new Promise((resolve) => {
      const run = () => Promise.resolve().then(fn).catch(() => null).then(resolve);
      if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 1500 });
      else setTimeout(run, 50);
    });
  },

  /**
   * After the home loads: wait for the favorites import, then prepare For you,
   * the weekly list, the daily mixes, Discovery, Rediscover and the moods, one
   * per idle slot. Each one updates its tile (Preparing… → Ready, real covers).
   */
  async prepareAll(force = false) {
    if (this.preparingAll && !force) return;
    this.preparingAll = true;
    try {
      await BD.recoLog.ensureSeed().catch(() => null);
      const M = BD.recoMix;
      await this.idle(() => M.prepare("foryou"));
      this.renderTiles();
      await this.idle(async () => (this.weekly = await M.weekly().catch(() => null)));
      this.renderTiles();
      await this.idle(async () => (this.daily = await M.dailyMixes().catch(() => [])));
      this.renderTiles();
      this.moods = [];
      for (const mood of Object.keys(BD.recoSources.MOODS)) if ((await BD.recoSources.moodRadios(mood, 1).catch(() => [])).length) this.moods.push(mood);
      this.renderTiles();
      const jobs = [...(this.daily || []).slice(0, 3).map((m) => ["cluster", m]), ["discovery", null], ["rediscover", null], ...this.moods.map((mood) => ["mood", { mood }]), ...(this.daily || []).slice(3).map((m) => ["cluster", m])];
      for (const [kind, seed] of jobs) {
        await this.idle(() => M.prepare(kind, seed));
        this.renderTiles();
      }
    } finally {
      this.preparingAll = false;
    }
  },

  /** A mix was played: prepare a fresh one for next time, when the page is idle. */
  replenish(key) {
    clearTimeout(this.replenishTimer);
    this.replenishTimer = setTimeout(() => this.prepareAll(true), 5000);
    void key;
  },

  // ---------- cold start: tap 3 artists ----------
  async picker() {
    const card = this.home && BD.q(".bd-mix-card", this.home);
    const box = card && BD.q(".bd-mix-picker", card);
    if (!box) {
      BD.recoUI.toast(this.t("Ouvrez l'accueil pour choisir quelques artistes.", "Open the home page to pick a few artists."));
      return;
    }
    const picked = new Map(BD.settings.get("reco:coldArtists", []).map((a) => [a.id, a]));
    const grid = BD.h("ul", { class: "bd-avatars", "aria-label": this.t("Artistes", "Artists") });
    const counter = BD.h("span", { class: "bd-picker-count", "aria-live": "polite" });
    const go = BD.h("button", { type: "button", class: "bd-mix-chip bd-picker-go", disabled: true }, this.t("Lancer mon mix", "Start my mix"));
    const input = BD.h("input", { type: "search", class: "bd-picker-search", placeholder: this.t("Chercher un artiste", "Search for an artist"), "aria-label": this.t("Chercher un artiste", "Search for an artist") });
    const avatar = (a) =>
      BD.h(
        "li",
        {},
        BD.h(
          "button",
          {
            type: "button",
            class: "bd-avatar",
            "data-artist": a.id,
            "aria-pressed": String(picked.has(a.id)),
            onclick: (e) => {
              if (picked.has(a.id)) picked.delete(a.id);
              else if (picked.size < 3) picked.set(a.id, { id: a.id, name: a.name });
              e.currentTarget.setAttribute("aria-pressed", String(picked.has(a.id)));
              draw();
            }
          },
          a.picture ? BD.h("img", { src: a.picture, alt: "", loading: "lazy" }) : BD.h("span", { class: "bd-avatar-initial" }, (a.name || "?").slice(0, 1)),
          BD.h("span", { class: "bd-avatar-name" }, a.name)
        )
      );
    const draw = () => {
      counter.textContent = this.t("{n}/3 choisis", "{n}/3 picked", { n: picked.size });
      go.disabled = picked.size < 3;
      BD.qa(".bd-avatar", grid).forEach((b) => b.setAttribute("aria-pressed", String(picked.has(b.dataset.artist))));
    };
    const fill = (list) => {
      const known = [...picked.values()].filter((p) => !list.some((a) => a.id === p.id));
      grid.replaceChildren(...known.map((a) => avatar(a)), ...list.slice(0, 12).map(avatar));
      draw();
    };
    let timer = 0;
    input.addEventListener("input", () => {
      clearTimeout(timer);
      const q = input.value.trim();
      timer = setTimeout(async () => fill(q.length >= 2 ? await BD.recoSources.deezer.searchArtist(q, 6).catch(() => []) : this.chart || []), 300);
    });
    go.addEventListener("click", () => {
      const artists = [...picked.values()];
      BD.settings.set("reco:coldArtists", artists);
      box.hidden = true;
      BD.recoMix.invalidate();
      BD.recoUI.start("foryou", null, { artists, label: this.t("Pour toi", "For you") });
    });
    const failed = BD.recoLog.seedState.state === "failed";
    box.replaceChildren(
      BD.h(
        "div",
        { class: "bd-picker-head" },
        BD.h("p", { class: "bd-picker-title" }, this.t("Choisissez 3 artistes pour commencer", "Pick 3 artists to start")),
        counter,
        failed ? BD.h("button", { type: "button", class: "bd-mix-link", onclick: async () => { const r = await BD.recoLog.seed({ force: true }); BD.recoUI.toast(BD.recoUI.seedText(r)); if (r.state === "done" && r.count) { box.hidden = true; BD.recoUI.start("foryou"); } } }, this.t("Réessayer l'import des coups de cœur", "Retry importing favorites")) : null
      ),
      grid,
      BD.h("div", { class: "bd-picker-foot" }, input, go)
    );
    box.hidden = false;
    this.chart ||= await this.chartArtists();
    fill(this.chart);
  },

  /** Popular artists where the user is (Deezer's chart), for the cold start. */
  async chartArtists() {
    const r = await BD.net.json("https://api.deezer.com/chart/0/artists?limit=12", { ttl: BD.net.DAY }).catch(() => null);
    return (r?.data || []).map((a) => ({ id: String(a.id), name: String(a.name || ""), picture: String(a.picture_medium || "") }));
  },

  // ---------- ListenBrainz, once 3 mixes have played ----------
  optIn() {
    BD.recoUI.optIn();
  },

  /** Settings rows that show or hide each home block (Home and Recommendations tabs). */
  homeRows(ui) {
    return [
      ui.row(this.t("Carte Better Deezer Mix", "Better Deezer Mix card"), this.t("Lecture en un clic, Découverte, Redécouverte.", "One-click play, Discovery, Rediscover."), ui.toggle("home:mixcard", true)),
      ui.row(this.t("Pour toi, Découverte, Redécouverte", "For you, Discovery, Rediscover"), this.t("Dans le carrousel des mix.", "In the mixes carousel."), ui.toggle("home:mixrow", true)),
      ui.row(this.t("Mix du jour sur l'accueil", "Daily mixes on the home page"), this.t("Un mix par famille de vos artistes, refait chaque jour.", "One mix per family of your artists, remade every day."), ui.toggle("home:dailymixes", true)),
      ui.row(this.t("Découvertes de la semaine", "Weekly discoveries"), this.t("30 nouveautés pour vous, les mêmes toute la semaine, renouvelées le lundi.", "30 discoveries for you, the same all week, renewed on Monday."), ui.toggle("home:weekly", true)),
      ui.row(this.t("Selon l'ambiance", "By mood"), this.t("Chill, Concentration, Énergie, Fête, Nuit.", "Chill, Focus, Energy, Party, Night."), ui.toggle("home:moods", true))
    ];
  }
};
