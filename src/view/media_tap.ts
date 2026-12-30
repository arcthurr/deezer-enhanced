/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Follows every media element from birth, so the equalizer and the bass boost
 * (vendor/better-deezer/src/core/43-audio.js) can reach the ones Deezer plays.
 *
 * Adapted from BLOWOUT, https://github.com/sucaline/blowout (extension/page.js,
 * commit 39c6b28), Copyright (C) 2026 sucaline and the BLOWOUT contributors.
 * Modified in December 2026 for Deezer Enhanced: only collects the elements.
 *
 * Unlike the rest of this repository (MIT), THIS FILE is free software: you can
 * redistribute it and/or modify it under the terms of the GNU General Public
 * License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. It comes WITHOUT ANY WARRANTY.
 * Full text: vendor/better-deezer/LICENSES/GPL-3.0.txt.
 */

interface MediaTap {
  elements: Set<HTMLMediaElement>;
  onMedia: ((el: HTMLMediaElement) => void) | null;
}

/**
 * Runs in the page's own world, before any of its scripts. It is sent there as
 * source code, so it must not use anything from outside its own body.
 */
export const installMediaTap = () => {
  const page = window as typeof window & { __deezerEnhancedMedia?: MediaTap };
  // eslint-disable-next-line no-underscore-dangle
  if (page.__deezerEnhancedMedia) return;

  const tap: MediaTap = { elements: new Set(), onMedia: null };
  // eslint-disable-next-line no-underscore-dangle
  page.__deezerEnhancedMedia = tap;

  const notice = (el: HTMLMediaElement) => {
    tap.elements.add(el);
    tap.onMedia?.(el);
  };

  // Deezer keeps its players out of the page, so catch play() itself.
  const nativePlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function play() {
    notice(this);
    return nativePlay.call(this);
  };

  // They can also start without a call to play().
  const follow = <T extends HTMLMediaElement>(el: T): T => {
    // Without CORS, Web Audio only gets silence for files from Deezer's CDN
    // (previews). src/main.ts makes sure the CDN's answers allow it.
    el.setAttribute('crossorigin', 'anonymous');
    el.addEventListener('play', () => notice(el));
    return el;
  };

  window.Audio = new Proxy(window.Audio, {
    construct: (Target, args) => {
      const el = follow(new Target());
      if (args.length) [el.src] = args;
      return el;
    },
  });

  const nativeCreate = Document.prototype.createElement;
  Document.prototype.createElement = function createElement(
    this: Document,
    ...args: Parameters<typeof nativeCreate>
  ) {
    const el = nativeCreate.apply(this, args);
    return el instanceof HTMLMediaElement ? follow(el) : el;
  } as typeof nativeCreate;
};
