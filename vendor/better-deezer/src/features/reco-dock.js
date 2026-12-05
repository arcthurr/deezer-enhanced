/*
 * Mix feedback from the player bar, without opening Now playing:
 *  - while a track of a Better Deezer Mix plays, two small buttons next to the
 *    heart: "Less like this" (skip; the artist leaves mixes for 30 days) and
 *    "More like this" (5 close tracks right after this one);
 *  - "Why this track?" as the tooltip of the dock's title;
 *  - shortcuts Shift + − and Shift + + (the physical keys right of 0, numpad too),
 *    for any playing track. Deezer binds Space, arrows, Shift + arrows, M, L, S,
 *    R, H and 0–9; Better Deezer Ctrl K, Ctrl ",", F and Q: no clash.
 * Feature "reco-mix" (reco.js) calls refresh() every 2 s and binds the keys.
 */
BD.recoDock = {
  GLYPHS: {
    less: "M6 12h12",
    more: "M12 6v12M6 12h12"
  },

  async refresh() {
    const like = BD.anchors.likeButton();
    const song = await BD.dz.current().catch(() => null);
    const entry = song && BD.recoMix.entries.get(song.id);
    let box = BD.q(".bd-dock-reco");
    const title = BD.q('[data-bd="dock"] [data-testid="item_title"]') || BD.q('#page_player [data-testid="item_title"]');
    if (!entry || !like) {
      box?.remove();
      if (title?.hasAttribute("data-bd-why")) {
        title.removeAttribute("data-bd-why");
        title.removeAttribute("title");
      }
      return;
    }
    if (!box || box.previousElementSibling !== like) {
      box?.remove();
      box = this.build();
      like.after(box);
    }
    box.dataset.song = song.id;
    if (title) {
      const why = BD.recoMix.explain(song.id, await BD.recoUI.profile());
      const text = why ? `${BD.t("Pourquoi ce titre ?", "Why this track?")} ${why}` : "";
      if (text && title.getAttribute("title") !== text) {
        BD.mark(title, text, "title");
        BD.mark(title, "true", "data-bd-why");
      }
    }
  },

  build() {
    const btn = (kind, label, tip, fn) =>
      BD.h("button", { type: "button", class: "bd-dock-reco-btn", "data-reco": kind, "aria-label": label, title: tip, "data-bd-tip": tip, onclick: fn }, BD.recoUI.icon(this.GLYPHS[kind]));
    return BD.h(
      "span",
      { class: "bd-dock-reco", role: "group", "aria-label": "Better Deezer Mix" },
      btn("less", BD.t("Moins comme ça", "Less like this"), BD.t("Moins comme ça · Maj + −", "Less like this · Shift + −"), () => BD.recoUI.less()),
      btn("more", BD.t("Plus comme ça", "More like this"), BD.t("Plus comme ça · Maj + +", "More like this · Shift + +"), () => BD.recoUI.more())
    );
  },

  /** Shift + − / Shift + + by physical key (layout independent), never while typing. */
  onKey(e) {
    if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName))) return;
    const less = e.code === "Minus" || e.code === "NumpadSubtract";
    const more = e.code === "Equal" || e.code === "NumpadAdd";
    if (!less && !more) return;
    e.preventDefault();
    e.stopPropagation();
    if (less) BD.recoUI.less();
    else BD.recoUI.more();
  }
};
