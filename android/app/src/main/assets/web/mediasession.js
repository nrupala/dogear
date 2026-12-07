// SPDX-FileCopyrightText: 2026 2351485 ALBERTA INC.
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/* DogEar media session — the web player's registration with
 * the operating system's media controls (lock screen, headphone
 * buttons, the browser's media hub).
 *
 * Why it exists: a web page that only runs scripts is not a
 * media source to a mobile OS, so a minimized or locked browser
 * suspends it. The platform fix has two halves — a real media
 * element carrying the audio (the voice-pack transport does
 * that part; see ttspack.js) and this registration, which tells
 * the OS what is playing and routes its controls back into the
 * reader. This module is the registration half only.
 *
 * What it deliberately does NOT do:
 *   - No seekto / position state. The reader's position is a
 *     chunk index, not a number of seconds: later chunks are
 *     not rendered yet, so no honest total duration exists.
 *     Registering a time-based seek against a position we
 *     cannot express would be a control that lies.
 *   - No claim about the system voices. Registration makes the
 *     OS controls WORK for both voice paths; whether speech
 *     itself survives the background is the transport's
 *     business, and for window.speechSynthesis the OS decides
 *     against it on mobile. The pack voice is the
 *     background-capable one, and the user guide says exactly
 *     that — nothing here upgrades the claim.
 *
 * Factory-shaped like the other modules: tests inject a fake
 * navigator and exercise the exact code the app runs. Every
 * call degrades to a no-op where the Media Session API is
 * absent (older browsers), so callers never branch on support.
 */
(function () {
  'use strict';

  var ACTIONS = ['play', 'pause', 'previoustrack', 'nexttrack'];

  /* create(opts) — opts:
   *   nav:               navigator (default: window.navigator)
   *   MediaMetadataCtor: (default: window.MediaMetadata)      */
  function create(opts) {
    opts = opts || {};
    var nav = opts.nav ||
      (typeof window !== 'undefined' ? window.navigator : null);
    var MMCtor = opts.MediaMetadataCtor ||
      (typeof window !== 'undefined' ? window.MediaMetadata : null);

    function session() {
      if (!nav) return null;
      try { return nav.mediaSession || null; } catch (e) { return null; }
    }

    return {
      supported: function () { return !!session(); },

      /* What is playing. title is the document's own title;
         artist/album name the app, never the document's
         contents beyond its title. */
      setTrack: function (track) {
        var ms = session();
        if (!ms || !MMCtor || !track) return;
        try {
          ms.metadata = new MMCtor({
            title: String(track.title || 'DogEar'),
            artist: String(track.artist || 'DogEar'),
            album: String(track.album || 'DogEar'),
          });
        } catch (e) {}
      },

      /* Route the OS controls into the reader. handlers:
         { play, pause, previoustrack, nexttrack } — any may be
         omitted; an omitted action is left unregistered. A
         browser that rejects an action name keeps the rest. */
      setHandlers: function (handlers) {
        var ms = session();
        if (!ms || !handlers) return;
        ACTIONS.forEach(function (action) {
          if (typeof handlers[action] !== 'function') return;
          try { ms.setActionHandler(action, handlers[action]); }
          catch (e) {}
        });
      },

      /* 'playing' | 'paused' | 'none' — mirrors the reader's
         own state; anything else is ignored. */
      setState: function (state) {
        var ms = session();
        if (!ms) return;
        if (state !== 'playing' && state !== 'paused' &&
            state !== 'none') return;
        try { ms.playbackState = state; } catch (e) {}
      },

      /* The session is over (the reader closed): drop the
         metadata, the state and the handlers, so the OS stops
         offering controls for a book that is no longer open. */
      clear: function () {
        var ms = session();
        if (!ms) return;
        try { ms.metadata = null; } catch (e) {}
        try { ms.playbackState = 'none'; } catch (e) {}
        ACTIONS.forEach(function (action) {
          try { ms.setActionHandler(action, null); } catch (e) {}
        });
      },
    };
  }

  var shared = null;
  function defaultSession() {
    if (!shared) shared = create({});
    return shared;
  }

  window.DogEarMediaSession = {
    create: create,
    default: defaultSession,
  };
})();
