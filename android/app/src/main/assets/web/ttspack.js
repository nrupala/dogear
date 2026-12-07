// SPDX-FileCopyrightText: 2026 2351485 ALBERTA INC.
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/* DogEar TTS voice pack — the bundled studio voices.
 *
 * What it is: a speechSynthesis-SHAPED transport over the
 * Kokoro-82M text-to-speech pack on the voice shelf (a registry
 * entry of kind "tts", fetched and verified by voicepack.js —
 * free, never unlock-gated; spec item 7). It exists so the
 * reader core (0.4.0's opts.synth seam) and the answer speaker
 * drive the pack voices through the exact contract they already
 * use for platform voices:
 *
 *   - getVoices() presents the pack voices as synthetic
 *     localService voices (voiceURI "pack:kokoro:<voice>"), so
 *     the reader's on-device-only filter and setVoice() accept
 *     them unchanged, and af_heart — listed first, en-US — is
 *     what the reader's default-voice rule resolves when the
 *     pack is installed.
 *   - speak(utterance) synthesizes the utterance's text with the
 *     utterance's voice and rate (the reader's speed setting maps
 *     to Kokoro's native speed input) and plays it through
 *     WebAudio; the utterance's onend fires when playback ends,
 *     which is what advances the reader's chunk loop and its
 *     highlight — the same end-event contract platform voices
 *     honour. No boundary events are fired (none are required).
 *   - cancel() stops playback and discards any synthesis still
 *     in flight; pause()/resume() suspend/resume the audio
 *     context. speaking/paused track the live state.
 *
 * One deviation from the survey, forced by the reader's own
 * protocol: the survey imagined merging tiny stub chunks
 * ("Chapter 2.") into the following synthesis. The reader hands
 * the transport ONE chunk at a time and only advances on that
 * chunk's onend, so there is never a "following chunk" to merge
 * into — stub chunks are synthesized singly. They are short, so
 * the cost is a fraction of a second of synthesis each.
 *
 * The engine (G2P + Kokoro graph + ONNX Runtime) loads lazily
 * from the pack shelf on the first speak(), through the service
 * worker's verified pack cache — fully offline thereafter.
 *
 * Voice effects (quick-win lane, 2026-11-10): this transport
 * owns the app's only WebAudio graph, so it is where the
 * listener's volume BOOST and warmth honestly live. When the
 * app supplies an fxProvider (voicefx.js settings), playback
 * runs source → low-shelf (warmth: up to +6 dB below 220 Hz —
 * the "depth" neither engine exposes as a parameter) →
 * gain (the utterance's own volume scaled by the listener's
 * 0–2 volume setting; above 1 is the boost) → a soft limiter
 * (DynamicsCompressor, engaged only when the staged gain
 * exceeds unity) → destination. At neutral settings (gain 1,
 * warmth 0) the source connects straight to the destination,
 * exactly the shipped path. Kokoro has NO pitch parameter —
 * engine.speak takes speed only — so pitch is never applied
 * or promised here.
 *
 * Background playback (the minimized-browser fix): a mobile OS
 * does not treat WebAudio output as a media stream, so a
 * locked or minimized browser suspends it. When the app
 * supplies a mediaFactory, each rendered chunk ALSO has a
 * media-element path: the samples are encoded to a WAV blob
 * and played through an HTMLAudioElement, which the OS does
 * recognise as media playback — paired with the Media Session
 * registration (mediasession.js), that is what carries the
 * pack voice through a lock screen. Two elements work as a
 * pair: the speech element carries the chunk, and a looping
 * one-second SILENT anchor element — started synchronously
 * inside speak(), which the reader calls inside the user's
 * tap — holds the page's media presence across the synthesis
 * gap between chunks, so the OS never sees the stream stop.
 * The anchor parks itself a grace period after the last chunk
 * ends, and dies at once on cancel().
 *
 * The trade-off, stated plainly: the media element cannot run
 * the WebAudio effects chain. A chunk whose staged effects
 * are non-neutral (warmth on, or a volume boost above 1)
 * keeps the WebAudio path — foreground behaviour exactly as
 * shipped, background survival NOT guaranteed for that chunk.
 * At the neutral settings most listening uses, the chunk
 * takes the media element and survives the background. If the
 * element itself refuses to play, the chunk falls back to
 * WebAudio rather than be lost.
 */
(function () {
  'use strict';

  var VOICES = [
    { id: 'af_heart', label: 'Heart', lang: 'en-US' },
    { id: 'af_bella', label: 'Bella', lang: 'en-US' },
    { id: 'bf_emma', label: 'Emma', lang: 'en-GB' },
    { id: 'am_michael', label: 'Michael', lang: 'en-US' },
  ];
  var DEFAULT_MODEL_ID = 'kokoro-82m-q8';
  var VOICE_URI_PREFIX = 'pack:kokoro:';

  /* The utterance shape both consumers construct:
   * reader-core builds them through its UtteranceCtor seam, the
   * speaker through DogEarSpeaker.create({UtteranceCtor}). The
   * platform's SpeechSynthesisUtterance is NOT constructed here,
   * so a pack utterance can never leak into the platform synth. */
  function Utterance(text) {
    this.text = text == null ? '' : String(text);
    this.voice = null;
    this.lang = '';
    this.rate = 1;
    this.pitch = 1;
    this.volume = 1;
    this.onstart = null;
    this.onend = null;
    this.onerror = null;
    this.onpause = null;
    this.onresume = null;
    this.onboundary = null;
    this.onmark = null;
  }

  function voiceUri(id) { return VOICE_URI_PREFIX + id; }
  function voiceIdFromUri(uri) {
    if (typeof uri !== 'string') return null;
    if (uri.indexOf(VOICE_URI_PREFIX) !== 0) return null;
    var id = uri.slice(VOICE_URI_PREFIX.length);
    for (var i = 0; i < VOICES.length; i++) {
      if (VOICES[i].id === id) return id;
    }
    return null;
  }

  /* create(opts) — opts:
   *   config:          DogEarConfig (default: window's)
   *   voicePack:       a DogEarVoicePack instance (the shelf
   *                    client; default: window.DogEarVoicePack
   *                    is NOT auto-created — the app passes its
   *                    one instance so the shelf is fetched once)
   *   importModule:    (url) -> Promise<module> (tests inject)
   *   AudioContextCtor: (tests inject)
   *   fxProvider:      () -> { volume: 0..2, warmth: 0..1 } | null
   *                    (the listener's voice effects; the app
   *                    passes voicefx.js's live settings)
   *   mediaFactory:    () -> HTMLAudioElement-like (the app
   *                    passes document.createElement('audio');
   *                    absent = the WebAudio path only, which
   *                    is the behaviour every existing test
   *                    pins — the media path is opt-in so no
   *                    host without real elements flips into it)
   *   urlApi:          { createObjectURL, revokeObjectURL }
   *                    (default: window.URL; tests inject)
   *   blobCtor:        Blob constructor (default: window.Blob)
   *   anchorGraceMs:   how long the silent anchor outlives the
   *                    last chunk before parking (default 8000)
   *   origin:          base origin (default: location.origin)   */
  function create(opts) {
    opts = opts || {};
    var cfg = opts.config ||
      (typeof window !== 'undefined' && window.DogEarConfig) || {};
    var modelId = cfg.TTS_PACK_MODEL_ID || DEFAULT_MODEL_ID;
    var base = cfg.VOICE_PACK_BASE || '/pack/v2';
    var origin = opts.origin ||
      (typeof window !== 'undefined' ? window.location.origin : '');
    var importModule = opts.importModule ||
      function (url) { return import(url); };
    var ACCtor = opts.AudioContextCtor ||
      (typeof window !== 'undefined'
        ? (window.AudioContext || window.webkitAudioContext) : null);
    var voicePack = opts.voicePack || null;
    var fxProvider = (typeof opts.fxProvider === 'function')
      ? opts.fxProvider : null;
    var mediaFactory = (typeof opts.mediaFactory === 'function')
      ? opts.mediaFactory : null;
    var urlApi = opts.urlApi ||
      (typeof window !== 'undefined' ? window.URL : null);
    var BlobCtor = opts.blobCtor ||
      (typeof window !== 'undefined' ? window.Blob : null);
    var ANCHOR_GRACE_MS = (typeof opts.anchorGraceMs === 'number' &&
      opts.anchorGraceMs > 0) ? opts.anchorGraceMs : 8000;

    /* The listener's voice effects, read fresh at every
       utterance (a settings change applies to the NEXT
       utterance, never mid-sentence). Null = no effects:
       the shipped neutral behaviour. */
    function fxSettings() {
      if (!fxProvider) return null;
      var s = null;
      try { s = fxProvider(); } catch (e) { return null; }
      if (!s || typeof s !== 'object') return null;
      var vol = Number(s.volume);
      var warm = Number(s.warmth);
      return {
        volume: isFinite(vol) ? Math.min(2, Math.max(0, vol)) : 1,
        warmth: isFinite(warm) ? Math.min(1, Math.max(0, warm)) : 0,
      };
    }

    /* The gain staged for one utterance. An utterance that
       carries dogearVolume (the answer speaker stamps the
       listener's full 0–2 volume there, because the platform
       utterance it mirrors clamps volume to 0–1) already
       holds the setting in its own value — used as-is, never
       applied twice. Otherwise the utterance's own volume
       (platform semantics, clamped 0–1) is scaled by the
       listener's volume setting. */
    function stageGain(u, fx) {
      if (u && typeof u.dogearVolume === 'number' &&
          isFinite(u.dogearVolume)) {
        return Math.min(2, Math.max(0, u.dogearVolume));
      }
      var base = 1;
      if (u && typeof u.volume === 'number' && isFinite(u.volume)) {
        base = Math.min(1, Math.max(0, u.volume));
      }
      return base * (fx ? fx.volume : 1);
    }

    var enginePromise = null;
    var audioCtx = null;
    var epoch = 0;
    var current = null; // {kind:'wa', src, utterance} |
                        // {kind:'media', src:null, utterance, url}
    var isSpeaking = false;
    var isPaused = false;

    function modelDir() { return origin + base + '/models/' + modelId + '/'; }
    function runtimeDir() { return origin + base + '/runtime/'; }

    function loadEngine() {
      if (!enginePromise) {
        enginePromise = importModule(modelDir() + 'tts-engine.js')
          .then(function (mod) {
            return mod.createEngine({
              modelDir: modelDir(),
              runtimeDir: runtimeDir(),
            });
          });
      }
      return enginePromise;
    }

    function ctx() {
      if (!audioCtx) {
        if (!ACCtor) throw new Error('WebAudio is not available here.');
        audioCtx = new ACCtor();
      }
      if (audioCtx.state === 'suspended' && !isPaused) {
        audioCtx.resume();
      }
      return audioCtx;
    }

    function stopCurrent() {
      if (current) {
        if (current.kind === 'media') {
          if (speechEl) {
            try {
              speechEl.onended = null;
              speechEl.onerror = null;
              speechEl.pause();
              speechEl.removeAttribute('src');
              if (speechEl.load) speechEl.load();
            } catch (e) {}
          }
          if (current.url && urlApi) {
            try { urlApi.revokeObjectURL(current.url); } catch (e) {}
          }
        } else if (current.src) {
          try { current.src.onended = null; current.src.stop(); } catch (e) {}
        }
        current = null;
      }
      isSpeaking = false;
      isPaused = false;
    }

    /* ---- the media-element path (background playback) ----
       speechEl carries the chunk; anchorEl is the looping
       silent anchor that holds the page's media presence
       across synthesis gaps. Both are created lazily through
       the injected factory. */

    var speechEl = null;
    var anchorEl = null;
    var anchorUrl = null;
    var anchorTimer = null;

    function encodeWav(samples, sampleRate) {
      var n = samples.length;
      var buf = new ArrayBuffer(44 + n * 2);
      var v = new DataView(buf);
      function wstr(off, s) {
        for (var i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
      }
      wstr(0, 'RIFF');
      v.setUint32(4, 36 + n * 2, true);
      wstr(8, 'WAVE');
      wstr(12, 'fmt ');
      v.setUint32(16, 16, true);
      v.setUint16(20, 1, true);          // PCM
      v.setUint16(22, 1, true);          // mono
      v.setUint32(24, sampleRate, true);
      v.setUint32(28, sampleRate * 2, true);
      v.setUint16(32, 2, true);
      v.setUint16(34, 16, true);
      wstr(36, 'data');
      v.setUint32(40, n * 2, true);
      for (var i = 0; i < n; i++) {
        var s = Math.max(-1, Math.min(1, samples[i]));
        v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
      }
      return buf;
    }

    function ensureMedia() {
      if (!mediaFactory) return false;
      if (!speechEl) {
        try { speechEl = mediaFactory(); } catch (e) { return false; }
      }
      if (!anchorEl) {
        try { anchorEl = mediaFactory(); } catch (e) { anchorEl = null; }
      }
      return !!speechEl;
    }

    function silenceUrl() {
      if (anchorUrl) return anchorUrl;
      if (!BlobCtor || !urlApi) return null;
      try {
        anchorUrl = urlApi.createObjectURL(new BlobCtor(
          [encodeWav(new Float32Array(8000), 8000)], { type: 'audio/wav' }));
      } catch (e) { return null; }
      return anchorUrl;
    }

    function disarmAnchorTimer() {
      if (anchorTimer !== null) {
        try { clearTimeout(anchorTimer); } catch (e) {}
        anchorTimer = null;
      }
    }

    /* Started synchronously at the head of speak() — which the
       reader calls inside the user's tap — so the first play()
       rides the user gesture, and the anchor is already up
       before the first chunk's synthesis begins. */
    function startAnchor() {
      if (!mediaFactory) return;
      disarmAnchorTimer();
      if (!ensureMedia() || !anchorEl) return;
      var url = silenceUrl();
      if (!url) return;
      try {
        anchorEl.loop = true;
        if (anchorEl.src !== url) anchorEl.src = url;
        var p = anchorEl.play();
        if (p && p.catch) p.catch(function () {});
      } catch (e) {}
    }

    function stopAnchor() {
      disarmAnchorTimer();
      if (anchorEl) { try { anchorEl.pause(); } catch (e) {} }
    }

    /* A chunk ended: the next speak() normally lands within
       milliseconds (the reader advances synchronously on
       onend), so the anchor simply keeps looping. If no next
       chunk comes — the book is finished, the session is over
       — the grace timer parks the anchor instead of holding
       the OS media presence forever. */
    function armAnchorTimer() {
      if (!mediaFactory) return;
      disarmAnchorTimer();
      try {
        anchorTimer = setTimeout(function () {
          anchorTimer = null;
          if (!isSpeaking && !isPaused) stopAnchor();
        }, ANCHOR_GRACE_MS);
      } catch (e) { anchorTimer = null; }
    }

    /* THE terminal-error choke point: every path that ends a
       session by reporting an utterance error reports it
       through here, so the report and the anchor's park are
       one act. An error reported any other way can strand
       the silent anchor — on a hidden page the reader stops
       on these very errors WITHOUT a cancel, no chunk ever
       plays or ends, and nothing else parks the anchor: it
       would loop against a dead session, holding the OS
       media presence indefinitely. A speak() that follows
       inside the grace window disarms the timer again via
       startAnchor(). */
    function failUtterance(u, ev) {
      if (u.onerror) u.onerror(ev);
      armAnchorTimer();
    }

    /* The shipped WebAudio playback: buffer source through
       the effects chain (see the header). Used for chunks
       whose staged effects are non-neutral, and as the
       fallback when a media element refuses a chunk. */
    function playViaWebAudio(u, audio, my) {
      var ac = ctx();
      var buffer = ac.createBuffer(1, audio.samples.length, audio.sampleRate);
      buffer.getChannelData(0).set(audio.samples);
      var src = ac.createBufferSource();
      src.buffer = buffer;
      /* Voice-effects chain (see the header): neutral
         settings take the shipped direct path; otherwise
         source → warmth shelf → gain → soft limiter
         (only when the staged gain exceeds unity) →
         destination. Each node is used only when the
         context can build it. */
      var fx = fxSettings();
      var gainVal = stageGain(u, fx);
      var shelfDb = fx ? fx.warmth * 6 : 0;
      if (gainVal === 1 && shelfDb === 0) {
        src.connect(ac.destination);
      } else {
        var last = src;
        if (shelfDb !== 0 && ac.createBiquadFilter) {
          var shelf = ac.createBiquadFilter();
          shelf.type = 'lowshelf';
          shelf.frequency.value = 220;
          shelf.gain.value = shelfDb;
          last.connect(shelf);
          last = shelf;
        }
        if (ac.createGain) {
          var gain = ac.createGain();
          gain.gain.value = gainVal;
          last.connect(gain);
          last = gain;
        }
        if (gainVal > 1 && ac.createDynamicsCompressor) {
          var comp = ac.createDynamicsCompressor();
          comp.threshold.value = -6;
          comp.knee.value = 6;
          comp.ratio.value = 12;
          comp.attack.value = 0.002;
          comp.release.value = 0.2;
          last.connect(comp);
          last = comp;
        }
        last.connect(ac.destination);
      }
      current = { kind: 'wa', src: src, utterance: u };
      src.onended = function () {
        if (my !== epoch) return;
        current = null;
        isSpeaking = false;
        isPaused = false;
        /* Whichever path spoke the last chunk, the anchor's
           park timer arms the same way — a session ending on
           a WebAudio chunk must not leave the silent anchor
           holding the OS media presence forever. */
        armAnchorTimer();
        if (u.onend) u.onend({});
      };
      src.start();
      /* Paused while this chunk was synthesizing: begin
         suspended, as pause() found nothing to suspend. The
         anchor pauses too, mirroring the media path — a
         still-looping anchor would keep the OS session
         "playing" against a paused reader. */
      if (isPaused) {
        try { ac.suspend(); } catch (e) {}
        if (anchorEl) { try { anchorEl.pause(); } catch (e) {} }
      }
    }

    /* One rendered chunk through the speech element. Returns
       false only when the chunk could not be handed to the
       element at all (element or blob/URL construction
       failed) — the caller then speaks it through WebAudio
       instead. A play() refusal arrives asynchronously and
       falls back the same way, so a chunk is never lost to
       the element. */
    function playViaMedia(u, audio, gainVal, my) {
      if (!ensureMedia() || !BlobCtor || !urlApi) return false;
      var url;
      try {
        url = urlApi.createObjectURL(new BlobCtor(
          [encodeWav(audio.samples, audio.sampleRate)],
          { type: 'audio/wav' }));
      } catch (e) { return false; }
      var el = speechEl;
      /* One chunk, one outcome: whichever of the element's
         end / error / play()-refusal settles the chunk first
         wins, and the others stand down. Without the flag, an
         element error reported through onerror could be
         followed by the pending play() rejection speaking the
         same chunk through the fallback — an error AND the
         words, for one chunk. */
      var settled = false;
      function fallback() {
        if (settled) return;
        settled = true;
        stopCurrent();
        isSpeaking = true; // stopCurrent cleared it; the chunk lives on
        try { playViaWebAudio(u, audio, my); } catch (e) {
          isSpeaking = false;
          current = null;
          failUtterance(u, { error: 'playback failed' });
        }
      }
      current = { kind: 'media', src: null, utterance: u, url: url };
      el.onended = function () {
        if (my !== epoch) return;
        if (settled) return;
        settled = true;
        current = null;
        isSpeaking = false;
        isPaused = false;
        try { urlApi.revokeObjectURL(url); } catch (e) {}
        armAnchorTimer();
        if (u.onend) u.onend({});
      };
      el.onerror = function () {
        if (my !== epoch) return;
        if (settled) return;
        settled = true;
        current = null;
        isSpeaking = false;
        isPaused = false;
        try { urlApi.revokeObjectURL(url); } catch (e) {}
        failUtterance(u, { error: 'media playback failed' });
      };
      try { el.volume = Math.min(1, Math.max(0, gainVal)); } catch (e) {}
      el.src = url;
      var p = null;
      var threw = false;
      try { p = el.play(); } catch (e) { threw = true; }
      if (threw) { fallback(); return true; }
      if (p && p.catch) {
        p.catch(function () {
          /* A rejection while paused is our own pause()
             interrupting play() — the element keeps the
             chunk and resume() replays it; not a refusal. */
          if (my !== epoch || isPaused) return;
          /* The element refused this chunk (the user
             activation did not reach it, a browser quirk):
             speak the SAME rendered audio through WebAudio
             rather than lose the words. */
          fallback();
        });
      }
      /* Paused while this chunk was synthesizing: begin
         paused, as pause() found no element to pause. */
      if (isPaused) {
        try { el.pause(); } catch (e) {}
        if (anchorEl) { try { anchorEl.pause(); } catch (e) {} }
      }
      return true;
    }

    var transport = {
      onvoiceschanged: null,

      getVoices: function () {
        return VOICES.map(function (v) {
          return {
            voiceURI: voiceUri(v.id),
            name: 'DogEar ' + v.label,
            lang: v.lang,
            localService: true,
            default: v.id === 'af_heart',
          };
        });
      },

      speak: function (u) {
        if (!u) return;
        var my = ++epoch;
        stopCurrent();
        /* The anchor goes up FIRST, synchronously — the
           reader calls speak() inside the user's tap, so this
           play() rides the gesture, and the media presence is
           established before synthesis of the first chunk even
           begins. */
        startAnchor();
        isSpeaking = true;
        var voiceId = (u.voice && voiceIdFromUri(u.voice.voiceURI)) || 'af_heart';
        var speed = Math.min(2, Math.max(0.5, u.rate || 1));
        if (u.onstart) {
          Promise.resolve().then(function () {
            if (my === epoch && u.onstart) u.onstart({});
          });
        }
        loadEngine()
          .then(function (engine) { return engine.speak(u.text, voiceId, speed); })
          .then(function (audio) {
            if (my !== epoch) return; // cancelled while synthesizing
            /* Path choice per chunk (see the header): the
               media element when the staged effects are
               neutral — warmth off and gain at or below
               unity, which the element's own volume carries —
               WebAudio otherwise, and WebAudio again if the
               element cannot take the chunk. */
            var fx = fxSettings();
            var gainVal = stageGain(u, fx);
            var shelfDb = fx ? fx.warmth * 6 : 0;
            if (mediaFactory && shelfDb === 0 && gainVal <= 1 &&
                playViaMedia(u, audio, gainVal, my)) {
              return;
            }
            playViaWebAudio(u, audio, my);
          })
          .catch(function (err) {
            if (my !== epoch) return;
            isSpeaking = false;
            current = null;
            /* No chunk will play, so no onended will ever arm
               the park timer — yet the anchor is up (it started
               synchronously above). The report therefore goes
               through failUtterance, which arms the timer as
               it reports; a speak() that follows inside the
               grace window disarms it again. */
            var ev = { error: String((err && err.message) || err) };
            // Ladder exhaustion (the Kokoro driver walked its
            // whole recovery ladder — fresh session, then
            // halved splits to the floor — and the chunk still
            // failed) is marked on the error event, so the
            // reader can surface its skipped-part notice for
            // exactly this failure and no other.
            if (err && err.ladderExhausted) ev.ladderExhausted = true;
            failUtterance(u, ev);
          });
      },

      cancel: function () {
        epoch += 1;
        stopCurrent();
        /* A cancel ends the speaking session (the reader's
           stop, a superseding job): the anchor dies with it,
           it does not linger as a silent stream. */
        stopAnchor();
      },

      pause: function () {
        if (!isSpeaking || isPaused) return;
        /* The flag lands even when synthesis is still in
           flight (no current chunk yet): the playback
           starters check it and begin paused, rather than
           speaking into a reader that has already paused. */
        isPaused = true;
        if (current && current.kind === 'media') {
          /* Both elements pause together: a still-looping
             anchor would keep the OS session "playing"
             against a paused reader. */
          if (speechEl) { try { speechEl.pause(); } catch (e) {} }
          if (anchorEl) { try { anchorEl.pause(); } catch (e) {} }
          if (current.utterance.onpause) current.utterance.onpause({});
        } else if (audioCtx) {
          audioCtx.suspend();
          /* The anchor pauses with a WebAudio chunk too —
             same rule as the media branch above. */
          if (anchorEl) { try { anchorEl.pause(); } catch (e) {} }
          if (current && current.utterance.onpause) current.utterance.onpause({});
        }
      },

      resume: function () {
        if (!isPaused) return;
        isPaused = false;
        if (current && current.kind === 'media') {
          startAnchor();
          if (speechEl) {
            try {
              var p = speechEl.play();
              if (p && p.catch) p.catch(function () {});
            } catch (e) {}
          }
          if (current.utterance.onresume) current.utterance.onresume({});
        } else if (audioCtx) {
          startAnchor();
          audioCtx.resume();
          if (current && current.utterance.onresume) current.utterance.onresume({});
        }
      },
    };
    Object.defineProperties(transport, {
      speaking: { get: function () { return isSpeaking; }, enumerable: true },
      paused: { get: function () { return isPaused; }, enumerable: true },
      pending: { get: function () { return false; }, enumerable: true },
    });

    return {
      transport: transport,
      Utterance: Utterance,
      modelId: modelId,
      voices: VOICES.map(function (v) {
        return { id: v.id, label: v.label, lang: v.lang, voiceURI: voiceUri(v.id) };
      }),
      isPackVoiceUri: function (uri) { return voiceIdFromUri(uri) !== null; },
      /* Shelf passthroughs (the app drives install/delete from
       * the voice panel and the picker through these). */
      status: function () {
        if (!voicePack) return Promise.resolve({ state: 'unknown' });
        return voicePack.status(modelId).then(function (s) {
          // voicepack.status falls back to the recommended
          // model for an unknown id; the pack is installed only
          // when the status measured THIS model.
          if (!s || s.modelId !== modelId) return { state: 'unknown' };
          return s;
        });
      },
      download: function (onProgress) {
        if (!voicePack) {
          return Promise.resolve({ ok: false, reason: 'The voice shelf is not available.' });
        }
        return voicePack.download(modelId, onProgress);
      },
      remove: function () {
        if (!voicePack) return Promise.resolve({ ok: false });
        return voicePack.removeModel(modelId);
      },
      /* Warm the engine ahead of the first speak (optional). */
      prepare: function () { return loadEngine().then(function () { return { ok: true }; }); },
    };
  }

  window.DogEarTtsPack = {
    create: create,
    Utterance: Utterance,
    VOICES: VOICES,
    MODEL_ID: DEFAULT_MODEL_ID,
    voiceUri: voiceUri,
    voiceIdFromUri: voiceIdFromUri,
  };
})();
