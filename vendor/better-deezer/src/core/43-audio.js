/*
 * Audio engine: bass boost and equalizer for whatever Deezer is playing.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The bass boost chain (low shelf > drive > clipper > output volume), its clip curves,
 * its presets and the way Deezer's media elements are routed through Web Audio come from
 * BLOWOUT, https://github.com/sucaline/blowout (extension/page.js, commit 39c6b28),
 * Copyright (C) 2026 sucaline and the BLOWOUT contributors.
 * Modified in December 2026 for Deezer Enhanced: reduced to the bass boost, equalizer
 * stage added in front of it, settings stored by Better Deezer.
 *
 * Unlike the rest of Better Deezer (MIT), THIS FILE is free software: you can redistribute
 * it and/or modify it under the terms of the GNU General Public License as published by the
 * Free Software Foundation, either version 3 of the License, or (at your option) any later
 * version. It comes WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. Full text: LICENSES/GPL-3.0.txt.
 *
 *   media > pre-amp > 10 EQ bands > low shelf (bass) > drive > clipper > output > speakers
 *
 * Until the equalizer or the bass boost is first switched on, the page's audio is left
 * completely alone. Switched off again, every stage is neutral.
 */
BD.audio = (() => {
  const BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const EQ_MAX = 12;

  const EQ_NEUTRAL = { on: false, preset: "flat", preamp: 0, gains: BANDS.map(() => 0) };

  const BASS_NEUTRAL = { on: false, preset: "warm", bass: 8, freq: 100, loud: 3, clip: "soft", out: 0.8 };
  const BASS_PRESETS = {
    warm: { bass: 8, freq: 100, loud: 3, clip: "soft" },
    boosted: { bass: 16, freq: 120, loud: 9, clip: "soft" },
    fried: { bass: 26, freq: 140, loud: 20, clip: "hard" },
    earrape: { bass: 40, freq: 180, loud: 40, clip: "square" }
  };

  function makeCurve(fn) {
    const n = 4097; // odd, so silence maps to exactly 0
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) curve[i] = fn((i / (n - 1)) * 2 - 1);
    return curve;
  }
  // A WaveShaper clamps anything past the ends of its curve, so a straight line is a hard clip.
  const CURVES = {
    hard: new Float32Array([-1, 1]),
    // Unity gain up to the knee (so quiet parts match Hard), then a smooth roll-off to the ceiling.
    soft: makeCurve((x) => {
      const a = Math.abs(x);
      const y = a <= 0.5 ? a : 0.5 + 0.4 * Math.tanh((a - 0.5) / 0.4);
      return Math.sign(x) * y;
    }),
    square: makeCurve((x) => Math.tanh(40 * x))
  };

  // Stored values may be old or hand-edited: keep every one of them in range.
  const num = (value, min, max, fallback) => {
    const n = value === null || value === "" ? NaN : Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const cleanEq = (v) => ({
    on: v?.on === true,
    preset: String(v?.preset || "flat"),
    preamp: num(v?.preamp, -EQ_MAX, EQ_MAX, 0),
    gains: BANDS.map((_, i) => num(v?.gains?.[i], -EQ_MAX, EQ_MAX, 0))
  });
  const cleanBass = (v) => ({
    on: v?.on === true,
    preset: String(v?.preset || "warm"),
    bass: num(v?.bass, 0, 40, BASS_NEUTRAL.bass),
    freq: num(v?.freq, 60, 250, BASS_NEUTRAL.freq),
    loud: num(v?.loud, 0, 40, BASS_NEUTRAL.loud),
    clip: v?.clip in CURVES ? v.clip : BASS_NEUTRAL.clip,
    out: num(v?.out, 0, 1, BASS_NEUTRAL.out)
  });

  let running = false;
  let eq = cleanEq(EQ_NEUTRAL);
  let bass = cleanBass(BASS_NEUTRAL);
  let ctx = null;
  let input, bands, shelf, drive, shaper, master, appliedCurve;
  const known = new Set(); // every media element the page has shown or played
  const hooked = new WeakSet(); // the ones already routed through the chain

  const active = () => running && (eq.on || bass.on);

  function build() {
    ctx = new AudioContext();
    input = ctx.createGain(); // also the equalizer's pre-amp
    bands = BANDS.map((freq, i) => {
      const f = ctx.createBiquadFilter();
      f.type = i === 0 ? "lowshelf" : i === BANDS.length - 1 ? "highshelf" : "peaking";
      f.frequency.value = freq;
      f.Q.value = 1.41; // one octave wide, the distance between two bands
      return f;
    });
    shelf = ctx.createBiquadFilter();
    shelf.type = "lowshelf";
    drive = ctx.createGain();
    shaper = ctx.createWaveShaper();
    master = ctx.createGain();
    [input, ...bands, shelf, drive, shaper, master, ctx.destination].reduce((from, to) => from.connect(to));
    apply(true);
  }

  function apply(instant) {
    if (!ctx) return;
    const eqOn = running && eq.on;
    const bassOn = running && bass.on;
    const set = (param, value) => {
      if (instant) param.value = value;
      else param.setTargetAtTime(value, ctx.currentTime, 0.02);
    };
    set(input.gain, eqOn ? 10 ** (eq.preamp / 20) : 1);
    bands.forEach((f, i) => set(f.gain, eqOn ? eq.gains[i] : 0));
    set(shelf.frequency, bass.freq);
    set(shelf.gain, bassOn ? bass.bass : 0);
    set(drive.gain, bassOn ? 10 ** (bass.loud / 20) : 1);
    set(master.gain, bassOn ? bass.out : 1);
    const curve = bassOn ? CURVES[bass.clip] : null;
    if (curve !== appliedCurve) {
      shaper.curve = curve;
      appliedCurve = curve;
    }
  }

  function hook(el) {
    if (hooked.has(el)) return;
    hooked.add(el);
    try {
      if (!ctx) build();
      ctx.createMediaElementSource(el).connect(input);
    } catch (err) {
      BD.warn("this player's audio cannot be processed:", err);
      return; // something else already owns this element's audio
    }
    const wake = () => ctx.state !== "running" && ctx.resume().catch(() => {});
    el.addEventListener("play", wake);
    el.addEventListener("playing", wake);
    wake();
  }

  function notice(el) {
    known.add(el);
    if (active()) hook(el);
  }

  function refresh() {
    if (active()) known.forEach(hook);
    apply(false);
  }

  return {
    BANDS,
    EQ_MAX,
    BASS_PRESETS,
    eq: () => ({ ...eq, gains: [...eq.gains] }),
    bass: () => ({ ...bass }),
    active,

    setEq(changes) {
      eq = cleanEq({ ...eq, ...changes });
      BD.settings.set("audio:eq", eq);
      refresh();
    },

    setBass(changes) {
      bass = cleanBass({ ...bass, ...changes });
      BD.settings.set("audio:bass", bass);
      refresh();
    },

    start() {
      eq = cleanEq(BD.settings.get("audio:eq", EQ_NEUTRAL));
      bass = cleanBass(BD.settings.get("audio:bass", BASS_NEUTRAL));
      running = true;
      if (!this.following) {
        this.following = true;
        // The app follows every media element from birth (src/view/media_tap.ts), because
        // Deezer's never enter the page and are created before this script runs.
        const tap = window.__deezerEnhancedMedia;
        if (tap) {
          tap.elements.forEach(notice);
          tap.onMedia = notice;
        }
        document.querySelectorAll("video, audio").forEach(notice);
      }
      refresh();
    },

    stop() {
      running = false;
      apply(false);
    }
  };
})();
