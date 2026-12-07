// SPDX-FileCopyrightText: 2026 2351485 ALBERTA INC.
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/* DogEar ship-evidence (Build 16, the Director's Ship-Evidence
   Standard, 2026-11-30): the app's own operational record.

   What this module is: a bounded, on-device log of OPERATIONAL
   facts (app start, microphone state transitions, capture and
   playback outcomes, capability states), a crash record the app
   writes itself when something fails, and the one-action
   diagnostics bundle a user can export and send to the developer.

   What it is NOT: user-data collection. No document text, no
   document titles, no names, no addresses, no email addresses are
   ever written here — detail values are coerced to short plain
   facts and truncated. Nothing in this module sends anything
   anywhere: there is no fetch, no beacon, no network call. The
   bundle leaves the device only when the user fires the share
   sheet or the pre-addressed email themselves. */
(function () {
  'use strict';

  var LOG_KEY = 'dogearapp:evidence:log:v1';
  var CRASH_KEY = 'dogearapp:evidence:crashes:v1';
  var LOG_MAX = 300;
  var CRASH_MAX = 10;
  var DETAIL_MAX = 200;
  var STACK_MAX = 1500;
  var DEV_EMAIL = 'info@aimlds.org';

  function store() {
    try { return window.localStorage; } catch (e) { return null; }
  }
  function read(key, fallback) {
    var s = store();
    if (!s) return fallback;
    try {
      var raw = s.getItem(key);
      if (!raw) return fallback;
      var v = JSON.parse(raw);
      return v == null ? fallback : v;
    } catch (e) { return fallback; }
  }
  function write(key, value) {
    var s = store();
    if (!s) return false;
    try { s.setItem(key, JSON.stringify(value)); return true; }
    catch (e) { return false; }
  }
  /* Detail values are operational facts only: strings, numbers,
     booleans, null. Anything else is dropped; strings are cut to
     DETAIL_MAX so a stray long value can never bloat the record. */
  function cleanDetail(detail) {
    var out = {};
    if (!detail || typeof detail !== 'object') return out;
    Object.keys(detail).slice(0, 12).forEach(function (k) {
      var v = detail[k];
      if (typeof v === 'string') out[k] = v.slice(0, DETAIL_MAX);
      else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
      else if (v === null) out[k] = null;
    });
    return out;
  }
  function nowIso() {
    try { return new Date().toISOString(); } catch (e) { return ''; }
  }

  function log(kind, detail) {
    var entries = read(LOG_KEY, []);
    if (!Array.isArray(entries)) entries = [];
    entries.push({ t: nowIso(), kind: String(kind || 'event').slice(0, 40),
                   detail: cleanDetail(detail) });
    while (entries.length > LOG_MAX) entries.shift();
    write(LOG_KEY, entries);
    return entries.length;
  }
  function getLog() {
    var entries = read(LOG_KEY, []);
    return Array.isArray(entries) ? entries : [];
  }

  function recordCrash(rec) {
    var crashes = read(CRASH_KEY, []);
    if (!Array.isArray(crashes)) crashes = [];
    var entry = {
      t: nowIso(),
      type: String((rec && rec.type) || 'error').slice(0, 40),
      message: String((rec && rec.message) || '').slice(0, DETAIL_MAX),
      source: String((rec && rec.source) || '').slice(0, DETAIL_MAX),
      stack: String((rec && rec.stack) || '').slice(0, STACK_MAX)
    };
    crashes.push(entry);
    while (crashes.length > CRASH_MAX) crashes.shift();
    write(CRASH_KEY, crashes);
    log('crash', { type: entry.type, message: entry.message });
    return entry;
  }
  function getCrashes() {
    var crashes = read(CRASH_KEY, []);
    return Array.isArray(crashes) ? crashes : [];
  }

  /* Crash capture: the app writes its own failure record before
     it dies. Both handlers persist synchronously (localStorage),
     so the record survives the failure that caused it. */
  window.addEventListener('error', function (ev) {
    try {
      recordCrash({
        type: 'error',
        message: (ev && ev.message) || 'unknown error',
        source: (ev && ev.filename) || '',
        stack: (ev && ev.error && ev.error.stack) || ''
      });
    } catch (e) {}
  });
  window.addEventListener('unhandledrejection', function (ev) {
    try {
      var reason = ev && ev.reason;
      recordCrash({
        type: 'unhandledrejection',
        message: (reason && reason.message) || String(reason || 'rejected promise'),
        source: '',
        stack: (reason && reason.stack) || ''
      });
    } catch (e) {}
  });

  /* A native (Android) crash record, written by the shell before
     the process died, is taken in on the next launch: merged into
     the crash list, then cleared at the source so it is taken
     exactly once. */
  function takeNativeCrash() {
    var n = window.DogEarNative;
    if (!n || typeof n.getCrashRecord !== 'function') return null;
    var raw = '';
    try { raw = n.getCrashRecord() || ''; } catch (e) { return null; }
    if (!raw) return null;
    var entry = recordCrash({ type: 'native', message: 'native crash',
                              source: 'android', stack: String(raw) });
    try { if (typeof n.clearCrashRecord === 'function') n.clearCrashRecord(); }
    catch (e) {}
    return entry;
  }

  function snapshot() {
    var nav = window.navigator || {};
    var caps = {
      speechSynthesis: 'speechSynthesis' in window,
      mediaRecorder: typeof window.MediaRecorder !== 'undefined',
      serviceWorker: 'serviceWorker' in nav,
      nativeShell: !!window.DogEarNative
    };
    var mic = null;
    try {
      if (typeof window.DogEarMicState === 'function') mic = window.DogEarMicState();
    } catch (e) {}
    return {
      at: nowIso(),
      userAgent: String(nav.userAgent || '').slice(0, DETAIL_MAX),
      platform: String(nav.platform || '').slice(0, 80),
      language: String(nav.language || '').slice(0, 40),
      online: !!nav.onLine,
      capabilities: caps,
      micState: mic,
      logEntries: getLog().length,
      crashRecords: getCrashes().length
    };
  }

  function bundleText() {
    var bundle = {
      kind: 'dogear-diagnostics',
      v: 1,
      madeAt: nowIso(),
      note: 'Operational facts about the DogEar app only — no document content, no personal data.',
      snapshot: snapshot(),
      log: getLog(),
      crashes: getCrashes()
    };
    return JSON.stringify(bundle, null, 2);
  }
  function bundleFileName() {
    return 'dogear-diagnostics-' + nowIso().replace(/[:.]/g, '-').slice(0, 19) + '.json';
  }
  function downloadBundle() {
    var blob = new Blob([bundleText()], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = bundleFileName();
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
    log('bundle-export', { via: 'download' });
    return true;
  }
  /* Send to developer: the USER fires it. Where the platform can
     share a file, the share sheet carries the bundle itself.
     Otherwise the bundle is downloaded and a pre-addressed email
     to the developer is opened for the user to attach it to. The
     app itself never sends anything — the share/email app does. */
  function sendBundle() {
    var text = bundleText();
    var file = null;
    try {
      file = new File([text], bundleFileName(), { type: 'application/json' });
    } catch (e) { file = null; }
    if (file && window.navigator && typeof navigator.canShare === 'function' &&
        navigator.canShare({ files: [file] }) &&
        typeof navigator.share === 'function') {
      log('bundle-export', { via: 'share' });
      return navigator.share({ files: [file], title: 'DogEar diagnostics' })
        .then(function () { return 'shared'; })
        .catch(function () { return 'share-dismissed'; });
    }
    downloadBundle();
    var subject = encodeURIComponent('DogEar diagnostics');
    var body = encodeURIComponent(
      'DogEar diagnostics bundle is attached (the file dogear-diagnostics-*.json ' +
      'that DogEar just downloaded — please attach it to this email).\n');
    window.location.href = 'mailto:' + DEV_EMAIL + '?subject=' + subject + '&body=' + body;
    log('bundle-export', { via: 'email' });
    return Promise.resolve('email');
  }

  window.DogEarEvidence = {
    log: log,
    getLog: getLog,
    recordCrash: recordCrash,
    getCrashes: getCrashes,
    takeNativeCrash: takeNativeCrash,
    snapshot: snapshot,
    bundleText: bundleText,
    downloadBundle: downloadBundle,
    sendBundle: sendBundle,
    LOG_KEY: LOG_KEY,
    CRASH_KEY: CRASH_KEY,
    LOG_MAX: LOG_MAX,
    CRASH_MAX: CRASH_MAX
  };

  log('app-start', { nativeShell: !!window.DogEarNative });
})();
