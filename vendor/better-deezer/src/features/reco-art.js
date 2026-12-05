/*
 * The Better Deezer Mix identity, drawn in code (no bitmap, no network):
 *
 *  BD.mixMark({ size })  the Mix mark, "the b in orbit": the logo's b, an orbit arc
 *                        and a satellite. currentColor, so it follows the theme.
 *  BD.mixCover({ kind, mood, title, eyebrow, seed, avatars })
 *                        a mix cover in the app's look (store/social-preview.png):
 *                        a surface, 2–4 thin concentric arcs placed from a seed (so
 *                        each cover differs but stays calm), the mark small in a
 *                        corner, the mix name large in the display font, and for
 *                        daily mixes a row of 3 artist avatars.
 *
 * Colors only come from the live theme tokens (CSS classes in 70-reco.css read
 * --bd-surface-*, --bd-line-strong, --bd-text, --bd-text-2, --bd-accent): covers
 * change at once with the theme, light / dark, a custom theme or the accent.
 * One accent element per cover (an arc or the moon), never a gradient.
 */
BD.mixArt = {
  uid: 0,
  SVG: "http://www.w3.org/2000/svg",

  el(tag, attrs = {}) {
    const node = document.createElementNS(this.SVG, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    return node;
  },

  /** Small seeded random (mulberry32 over a string hash): same seed, same cover. */
  rng(seed) {
    let h = 2166136261;
    for (const ch of String(seed)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    let a = h >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  },

  /**
   * Arcs of a cover, in a 100×100 box: [{ cx, cy, r }] plus which one is the
   * accent, and an optional dot. Moods have their own composition.
   */
  arcs(kind, mood, seed) {
    const r = this.rng(`${kind}|${mood || ""}|${seed}`);
    const jitter = (v, d) => v + (r() - 0.5) * d;
    const ring = (cx, cy, radii) => radii.map((rad) => ({ cx, cy, r: rad }));
    let list;
    let dot = null;
    switch (mood) {
      case "chill": // wide, soft
        list = ring(jitter(55, 20), jitter(120, 10), [44, 62, 80]);
        break;
      case "focus": // tight, centered rings
        list = ring(jitter(74, 6), jitter(28, 6), [9, 18, 27]);
        break;
      case "energy": // many close arcs
        list = ring(jitter(84, 6), jitter(18, 6), [10, 16, 22, 28]);
        break;
      case "party": // two small groups
        list = [...ring(jitter(18, 6), jitter(14, 6), [10, 18]), ...ring(jitter(88, 6), jitter(64, 8), [12, 20])];
        break;
      case "night": // arcs and a small moon
        list = ring(jitter(80, 6), jitter(24, 6), [17, 29]);
        dot = { cx: list[0].cx, cy: list[0].cy, r: 3.4 };
        break;
      default: {
        // like the social preview: rings from beyond the top right corner
        const cx = jitter(92, 22);
        const cy = jitter(10, 18);
        const r1 = 24 + r() * 12;
        const step = 11 + r() * 7;
        const n = 2 + Math.floor(r() * 2);
        // Rings stay clear of the text's safe area (bottom left: eyebrow, title, avatars).
        const room = this.distToRect(cx, cy, this.SAFE) - 3;
        list = ring(cx, cy, Array.from({ length: n }, (_, i) => r1 + i * step).filter((rad) => rad <= room));
        if (!list.length) list = ring(cx, cy, [Math.max(8, room)]);
      }
    }
    const accent = dot ? -1 : Math.floor(r() * list.length);
    return { list, accent, dot };
  },

  /** Text safe area of a cover, in its 100×100 box: [x0, y0, x1, y1]. */
  SAFE: [6, 44, 86, 96],

  distToRect(x, y, [x0, y0, x1, y1]) {
    const dx = Math.max(x0 - x, 0, x - x1);
    const dy = Math.max(y0 - y, 0, y - y1);
    return Math.hypot(dx, dy);
  },

  /** The Mix mark. Mask ids are unique per render; the arc is bolder at 16 px and below. */
  mark({ size = 24, className = "bd-mixmark" } = {}) {
    const id = `bd-mixmark-${++this.uid}`;
    const svg = this.el("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.75", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: className, "data-bd-mixmark": "" });
    if (size) {
      svg.setAttribute("width", String(size));
      svg.setAttribute("height", String(size));
    }
    const mask = this.el("mask", { id });
    mask.append(this.el("rect", { width: 24, height: 24, fill: "#fff" }), this.el("path", { d: "M11 13.1 14.5 15 11 16.9z", fill: "#000", stroke: "#000", "stroke-width": ".8", "stroke-linejoin": "round" }));
    const g = this.el("g", { mask: `url(#${id})`, stroke: "none", fill: "currentColor" });
    g.append(this.el("rect", { x: 3.4, y: 3.2, width: 3.1, height: 15.6, rx: 1.55 }), this.el("circle", { cx: 11.6, cy: 15, r: 4.6 }));
    const arc = this.el("path", { d: "M12.9 7.7A7.4 7.4 0 0 1 17.3 19.8" });
    if (size && size <= 16) arc.setAttribute("stroke-width", "2");
    svg.append(mask, g, arc, this.el("circle", { cx: 9.6, cy: 7.9, r: 1.25, fill: "currentColor", stroke: "none" }));
    return svg;
  },

  /**
   * Largest title size (in % of the cover's width) whose greedy wrap fits in two
   * lines of the safe area. Display fonts average about 0.56 em per character.
   */
  titleSize(title, width = 80) {
    const words = String(title || "").split(/\s+/).filter(Boolean);
    for (const size of [17, 15, 13, 11.5, 10, 8.5, 7.5]) {
      const perLine = Math.floor(width / (size * 0.58));
      let lines = 1;
      let len = 0;
      let ok = true;
      for (const w of words) {
        if (w.length > perLine) {
          ok = false;
          break;
        }
        if (len && len + 1 + w.length > perLine) {
          lines++;
          len = w.length;
        } else len += (len ? 1 : 0) + w.length;
      }
      if (ok && lines <= 2) return size;
    }
    return 7;
  },

  cover({ kind = "foryou", mood = "", title = "", eyebrow = "", seed = "", avatars = [] } = {}) {
    const { list, accent, dot } = this.arcs(kind, mood, seed || title);
    const svg = this.el("svg", { viewBox: "0 0 100 100", preserveAspectRatio: "xMidYMid slice", class: "bd-cover-art", "aria-hidden": "true" });
    svg.append(this.el("rect", { width: 100, height: 100, class: "bd-cover-bg" }));
    list.forEach((c, i) => svg.append(this.el("circle", { cx: c.cx.toFixed(1), cy: c.cy.toFixed(1), r: c.r.toFixed(1), class: i === accent ? "bd-cover-arc bd-cover-accent" : "bd-cover-arc" })));
    if (dot) svg.append(this.el("circle", { cx: dot.cx.toFixed(1), cy: dot.cy.toFixed(1), r: dot.r, class: "bd-cover-dot bd-cover-accent" }));
    // With avatars below, a smaller title keeps the mark and the eyebrow clear.
    const size = Math.min(this.titleSize(title), avatars.length ? 11.5 : 17);
    const face = BD.h(
      "span",
      { class: "bd-cover-face" },
      BD.h("span", { class: "bd-cover-mark" }, this.mark({ size: 0 })),
      BD.h(
        "span",
        { class: "bd-cover-text" },
        eyebrow ? BD.h("span", { class: "bd-cover-eyebrow" }, eyebrow) : null,
        BD.h("span", { class: "bd-cover-title", style: `--bd-cover-title: ${size}cqw` }, title),
        avatars.length
          ? BD.h(
              "span",
              { class: "bd-cover-avatars" },
              avatars.slice(0, 3).map((a) => {
                const initial = BD.h("span", { class: "bd-cover-initial" }, (a.name || "?").trim().slice(0, 1).toUpperCase());
                if (!a.picture) return initial;
                const img = BD.h("img", { src: a.picture, alt: "", loading: "lazy", decoding: "async", class: "bd-cover-avatar" });
                img.addEventListener("error", () => img.replaceWith(initial));
                return img;
              })
            )
          : null
      )
    );
    return BD.h("span", { class: "bd-cover", "data-kind": kind, "data-mood": mood || null }, svg, face);
  }
};

BD.mixMark = (opts) => BD.mixArt.mark(opts);
BD.mixCover = (opts) => BD.mixArt.cover(opts);
