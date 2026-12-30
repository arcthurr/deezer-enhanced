/*
 * Desktop app only: the equalizer menu, opened from a button next to Settings in the top bar.
 *   Equalizer   10 bands, pre-amp and the presets Android phones have
 *   Bass boost  presets, bass, reach, loudness, clipping and output volume
 * Each half has its own switch. The sound itself is made in core/43-audio.js.
 */
BD.feature({
  id: "equalizer",
  label: ["Égaliseur et bass boost", "Equalizer and bass boost"],
  description: ["Un bouton dans la barre du haut, à côté des réglages.", "A button in the top bar, next to Settings."],
  module: true,
  live: true,
  glyph: "M5 4v7M5 15v5M12 4v3M12 11v9M19 4v9M19 17v3M3 13h4M10 9h4M17 15h4",

  // Android's own presets, given at 60 Hz, 230 Hz, 910 Hz, 3.6 kHz and 14 kHz (dB).
  POINTS: [60, 230, 910, 3600, 14000],
  PRESETS: [
    ["flat", "Plat", "Flat", [0, 0, 0, 0, 0]],
    ["classical", "Classique", "Classical", [5, 3, -2, 4, 4]],
    ["dance", "Dance", "Dance", [6, 0, 2, 4, 1]],
    ["folk", "Folk", "Folk", [3, 0, 0, 2, -1]],
    ["metal", "Heavy metal", "Heavy metal", [4, 1, 9, 3, 0]],
    ["hiphop", "Hip-hop", "Hip hop", [5, 3, 0, 1, 3]],
    ["jazz", "Jazz", "Jazz", [4, 2, -2, 2, 5]],
    ["pop", "Pop", "Pop", [-1, 2, 5, 1, -2]],
    ["rock", "Rock", "Rock", [5, 3, -1, 3, 5]]
  ],
  BASS_PRESETS: [
    ["warm", "Chaud", "Warm"],
    ["boosted", "Boosté", "Boosted"],
    ["fried", "Saturé", "Fried"],
    ["earrape", "Earrape", "Earrape"]
  ],
  CLIPS: [
    ["soft", "Doux", "Soft"],
    ["hard", "Dur", "Hard"],
    ["square", "Carré", "Square"]
  ],

  setup() {
    if (!BD.app.available()) {
      this.asleep = true;
      return;
    }
    BD.audio.start();
    if (this.listening) return;
    this.listening = true;
    // Capture: Deezer stops some of these before they bubble up.
    document.addEventListener("pointerdown", (e) => this.pop && !this.pop.contains(e.target) && !this.btn?.contains(e.target) && this.close(), true);
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape" || !this.pop) return;
        e.stopPropagation();
        this.close();
        this.btn?.focus();
      },
      true
    );
    addEventListener("resize", () => this.place());
  },

  update() {
    if (this.asleep) return;
    const actions = BD.q('[data-bd="topbar"] .bd-app-actions');
    if (!actions) return;
    if (!this.btn) {
      const name = BD.t("Égaliseur", "Equalizer");
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", this.glyph);
      svg.append(path);
      this.btn = BD.h(
        "button",
        { type: "button", class: "bd-app-btn", "data-bd-app": "equalizer", "aria-label": name, title: name, "aria-haspopup": "dialog", "aria-expanded": "false", onclick: () => (this.pop ? this.close() : this.open()) },
        svg
      );
    }
    if (this.btn.parentElement !== actions) actions.prepend(this.btn);
    this.paintButton();
  },

  teardown() {
    this.close();
    this.btn?.remove();
    this.btn = null;
    BD.audio.stop();
  },

  /** The button takes the accent color while the sound is being changed. */
  paintButton() {
    if (this.btn) BD.mark(this.btn, String(BD.audio.active()), "data-active");
  },

  // ---------- menu ----------
  open() {
    this.pop = BD.h("div", { class: "bd-sound", role: "dialog", "aria-label": BD.t("Égaliseur", "Equalizer"), tabindex: "-1" }, this.equalizer(), this.bassBoost());
    // Arrows and space move our sliders: keep them from Deezer's shortcuts.
    this.pop.addEventListener("keydown", (e) => e.stopPropagation());
    document.body.append(this.pop);
    this.btn.setAttribute("aria-expanded", "true");
    this.place();
    this.pop.focus({ preventScroll: true });
  },

  close() {
    this.pop?.remove();
    this.pop = null;
    this.btn?.setAttribute("aria-expanded", "false");
  },

  place() {
    if (!this.pop || !this.btn) return;
    const r = this.btn.getBoundingClientRect();
    const width = this.pop.offsetWidth;
    const left = Math.max(12, Math.min(innerWidth - width - 12, r.left + r.width / 2 - width / 2));
    this.pop.style.left = `${Math.round(left)}px`;
    this.pop.style.top = `${Math.round(r.bottom + 12)}px`;
    this.pop.style.maxHeight = `${Math.round(innerHeight - r.bottom - 24)}px`;
  },

  head(title, hint, on, onchange) {
    const input = BD.h("input", { type: "checkbox", role: "switch", class: "bd-switch", "aria-label": title, onchange: () => onchange(input.checked) });
    input.checked = on;
    return BD.h("div", { class: "bd-sound-head" }, BD.h("div", { class: "bd-set-text" }, BD.h("h3", {}, title), BD.h("span", { class: "bd-set-hint" }, hint)), input);
  },

  chips(label, list, current, pick) {
    const group = BD.h("div", { class: "bd-sound-chips", role: "group", "aria-label": label });
    for (const [id, fr, en] of list) group.append(BD.h("button", { type: "button", class: "bd-sound-chip", "data-value": id, onclick: () => pick(id) }, BD.t(fr, en)));
    this.choose(group, current);
    return group;
  },

  choose(group, value) {
    for (const b of group.children) b.setAttribute("aria-pressed", String(b.dataset.value === value));
  },

  /** A slider that shows its value and fills up to it (from the middle for ± values). */
  slider(cls, label, { min, max, step, value, format }, oninput) {
    const out = BD.h("output", { class: "bd-sound-value" });
    const input = BD.h("input", { type: "range", class: "bd-sound-range", min, max, step, "aria-label": label });
    const paint = () => {
      const v = Number(input.value);
      const at = (n) => ((n - min) / (max - min)) * 100;
      const zero = at(Math.max(min, 0));
      input.style.setProperty("--from", `${Math.min(zero, at(v))}%`);
      input.style.setProperty("--to", `${Math.max(zero, at(v))}%`);
      out.textContent = format(v);
      input.setAttribute("aria-valuetext", format(v));
    };
    const set = (v) => {
      input.value = String(v);
      paint();
    };
    input.addEventListener("input", () => {
      paint();
      oninput(Number(input.value));
    });
    set(value);
    return { el: BD.h("label", { class: cls }, BD.h("span", { class: "bd-sound-name" }, label), input, out), set };
  },

  db: (v) => `${v > 0 ? "+" : ""}${v} dB`,

  /** Preset values at our bands: straight lines between Android's five points (log scale). */
  gainsOf(id) {
    const values = this.PRESETS.find(([p]) => p === id)[3];
    const P = this.POINTS;
    return BD.audio.BANDS.map((f) => {
      if (f <= P[0]) return values[0];
      if (f >= P[P.length - 1]) return values[P.length - 1];
      const i = P.findIndex((p) => p > f);
      const t = Math.log(f / P[i - 1]) / Math.log(P[i] / P[i - 1]);
      return Math.round((values[i - 1] + (values[i] - values[i - 1]) * t) * 2) / 2;
    });
  },

  equalizer() {
    const { BANDS, EQ_MAX } = BD.audio;
    const eq = BD.audio.eq();
    const range = { min: -EQ_MAX, max: EQ_MAX, step: 0.5 };
    const bands = BANDS.map((f, i) =>
      this.slider("bd-sound-band", f < 1000 ? String(f) : `${f / 1000}k`, { ...range, value: eq.gains[i], format: (v) => (v > 0 ? `+${v}` : String(v)) }, (v) => {
        const { gains } = BD.audio.eq();
        gains[i] = v;
        BD.audio.setEq({ gains, preset: "custom" });
        this.choose(chips, "custom");
      })
    );
    const preamp = this.slider("bd-sound-row", BD.t("Préampli", "Pre-amp"), { ...range, value: eq.preamp, format: this.db }, (v) => BD.audio.setEq({ preamp: v }));
    const chips = this.chips(BD.t("Préréglages", "Presets"), this.PRESETS, eq.preset, (id) => {
      const gains = this.gainsOf(id);
      BD.audio.setEq({ preset: id, gains });
      bands.forEach((b, i) => b.set(gains[i]));
      this.choose(chips, id);
    });
    const body = BD.h("fieldset", { class: "bd-sound-body", disabled: !eq.on }, chips, BD.h("div", { class: "bd-sound-bands" }, bands.map((b) => b.el)), preamp.el);
    return BD.h(
      "section",
      { class: "bd-sound-section" },
      this.head(BD.t("Égaliseur", "Equalizer"), BD.t("Ajuste chaque bande de fréquences.", "Adjusts each frequency band."), eq.on, (on) => {
        BD.audio.setEq({ on });
        body.disabled = !on;
        this.paintButton();
      }),
      body
    );
  },

  bassBoost() {
    const bass = BD.audio.bass();
    const rows = {};
    const row = (key, label, opts, scale = 1) =>
      (rows[key] = this.slider("bd-sound-row", label, { ...opts, value: Math.round(bass[key] * scale) }, (v) => {
        BD.audio.setBass({ [key]: v / scale, ...(key === "out" ? {} : { preset: "custom" }) });
        if (key !== "out") this.choose(presets, "custom");
      })).el;

    const presets = this.chips(BD.t("Préréglages", "Presets"), this.BASS_PRESETS, bass.preset, (id) => {
      const p = BD.audio.BASS_PRESETS[id];
      BD.audio.setBass({ preset: id, ...p }); // the output volume stays: that one is yours
      for (const key of ["bass", "freq", "loud"]) rows[key].set(p[key]);
      this.choose(clips, p.clip);
      this.choose(presets, id);
    });
    const clips = this.chips(BD.t("Écrêtage", "Clipping"), this.CLIPS, bass.clip, (clip) => {
      BD.audio.setBass({ clip, preset: "custom" });
      this.choose(clips, clip);
      this.choose(presets, "custom");
    });
    const body = BD.h(
      "div",
      { class: "bd-sound-body", hidden: !bass.on },
      presets,
      row("bass", BD.t("Basses", "Bass"), { min: 0, max: 40, step: 1, format: this.db }),
      row("freq", BD.t("Portée", "Reach"), { min: 60, max: 250, step: 5, format: (v) => `${v} Hz` }),
      row("loud", BD.t("Puissance", "Loudness"), { min: 0, max: 40, step: 1, format: this.db }),
      BD.h("div", { class: "bd-sound-row" }, BD.h("span", { class: "bd-sound-name" }, BD.t("Écrêtage", "Clipping")), clips),
      row("out", BD.t("Volume de sortie", "Output volume"), { min: 0, max: 100, step: 1, format: (v) => `${v} %` }, 100),
      BD.h("p", { class: "bd-set-hint" }, BD.t("Les réglages élevés sont très forts : baissez d'abord le volume.", "High settings get very loud: turn the volume down first."))
    );
    return BD.h(
      "section",
      { class: "bd-sound-section" },
      this.head(BD.t("Bass boost", "Bass boost"), BD.t("Plus de basses, plus de puissance.", "More bass, more loudness."), bass.on, (on) => {
        BD.audio.setBass({ on });
        body.hidden = !on;
        this.paintButton();
      }),
      body,
      BD.h("p", { class: "bd-set-hint" }, BD.t("Bass boost repris de ", "Bass boost taken from "), BD.h("a", { href: "https://github.com/sucaline/blowout", target: "_blank", rel: "noopener noreferrer" }, "BLOWOUT"), BD.t(" de sucaline, licence GPL-3.0.", " by sucaline, GPL-3.0 license."))
    );
  }
});
