// SPDX-FileCopyrightText: 2026 2351485 ALBERTA INC.
//
// SPDX-License-Identifier: AGPL-3.0-or-later

/* DogEar extension — popup logic.
 * Buttons ask the background worker to run a command on the active tab;
 * the meter is read from the extension's own storage; the voice list is
 * the operating system's own list (Web Speech), shown for what it is:
 * DogEar reads with an on-device voice — nothing is uploaded.
 */
'use strict';

var FREE_MINUTES = 60;

/**
 * Send a command to the background worker and resolve with its reply.
 *
 * Builds the fromPopup message, copying the fraction and voiceURI
 * extras when present. A transport error or an empty reply resolves
 * to an { ok: false, error } object instead of rejecting.
 */
function send(cmd, extra) {
  return new Promise(function (resolve) {
    try {
      var msg = { fromPopup: true, cmd: cmd };
      if (extra) {
        if (extra.fraction !== undefined) msg.fraction = extra.fraction;
        if (extra.voiceURI !== undefined) msg.voiceURI = extra.voiceURI;
      }
      chrome.runtime.sendMessage(msg, function (r) {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          resolve(r || { ok: false, error: 'No response.' });
        }
      });
    } catch (e) {
      resolve({ ok: false, error: String(e) });
    }
  });
}

/** Show a message in the popup's status line. */
function setStatus(text) {
  document.getElementById('status').textContent = text;
}

/**
 * Turn a reader state reply into the popup's status sentence.
 *
 * Reports the error for a failed or missing reply, names the
 * playing, paused or idle state, and appends the paragraph
 * position when the reply carries one.
 */
function stateText(r) {
  if (!r) return 'No response from the page.';
  if (r.ok === false && r.error) {
    return 'DogEar can\u2019t run on this page (' + r.error + ')';
  }
  var base;
  switch (r.state) {
    case 'playing':
      base = 'Reading aloud\u2026';
      break;
    case 'paused':
      base = 'Paused \u2014 your place is kept.';
      break;
    case 'idle':
      base = 'Stopped \u2014 your place is kept.';
      break;
    default:
      base = 'Ready. Pick \u201CRead this page\u201D to start.';
  }
  if (r.position && r.position.paragraphs) {
    base +=
      ' Paragraph ' +
      (r.position.paragraph + 1) +
      ' of ' +
      r.position.paragraphs +
      '.';
  }
  return base;
}

/**
 * Reflect a reader reply in the popup UI.
 *
 * Updates the status line and the position label, and moves the
 * seek slider to the reported progress unless the user is
 * currently holding it.
 */
function reflect(r) {
  setStatus(stateText(r));
  var pos = document.getElementById('position');
  if (pos) {
    pos.textContent =
      r && r.position && r.position.paragraphs
        ? 'Paragraph ' +
          (r.position.paragraph + 1) +
          ' of ' +
          r.position.paragraphs
        : '';
  }
  var seek = document.getElementById('seek');
  if (seek && r && typeof r.progress === 'number' &&
      document.activeElement !== seek) {
    seek.value = String(Math.round(r.progress * 1000));
  }
}

/**
 * Wire a popup button to a reader command.
 *
 * Clicking the element with the given id sends the command to the
 * background worker and reflects the reply in the popup.
 */
function wire(id, cmd) {
  document.getElementById(id).addEventListener('click', function () {
    send(cmd).then(reflect);
  });
}

/** Return today's date as a YYYY-MM-DD key — the meter's per-day bucket name in extension storage. */
function dayKey() {
  var d = new Date();
  return (
    d.getFullYear() +
    '-' +
    String(d.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(d.getDate()).padStart(2, '0')
  );
}

/**
 * Render the free-listening meter from extension storage.
 *
 * Shows the unlocked state when the unlock flag is set; otherwise
 * fills the bar by today's used time against FREE_MINUTES and
 * labels it with the whole minutes used.
 */
function renderMeter() {
  chrome.storage.local.get(['dogearMeter', 'dogearUnlocked'], function (o) {
    o = o || {};
    var used = ((o.dogearMeter || {})[dayKey()] || 0) / 60;
    var fill = document.getElementById('meter-fill');
    var text = document.getElementById('meter-text');
    if (o.dogearUnlocked) {
      fill.style.width = '100%';
      text.textContent = 'Unlocked — listening is unlimited.';
    } else {
      fill.style.width = Math.min(100, (used / FREE_MINUTES) * 100) + '%';
      text.textContent =
        Math.floor(used) + ' of ' + FREE_MINUTES + ' free minutes used';
    }
  });
}

/** The voice picker (1.1.0): DogEar's own voice leads, then the
   system default, then every on-device voice this browser
   reports — the same list the page's reader resolves against.
   The choice persists in the extension's storage (the content
   script reads it when a reader starts, and applies it live to
   a running reader); switching never moves the place. */
function renderVoicePicker() {
  var sel = document.getElementById('voice-pick');
  if (!sel) return;
  function fill() {
    var voices = [];
    try {
      voices = window.speechSynthesis.getVoices() || [];
    } catch (e) {}
    chrome.storage.local.get(['dogearVoiceUri'], function (o) {
      var pref = (o && o.dogearVoiceUri) || 'dogear:default';
      sel.innerHTML = '';
      function group(label) {
        var g = document.createElement('optgroup');
        g.label = label;
        sel.appendChild(g);
        return g;
      }
      function opt(parent, value, label) {
        var el = document.createElement('option');
        el.value = value;
        el.textContent = label;
        parent.appendChild(el);
      }
      opt(group('DogEar'), 'dogear:default', 'DogEar voice');
      var dev = group('This device');
      opt(dev, 'system:default', 'System default voice');
      var seen = {};
      voices.forEach(function (v) {
        if (!v || !v.localService || !v.voiceURI || seen[v.voiceURI]) {
          return;
        }
        seen[v.voiceURI] = true;
        opt(dev, v.voiceURI, v.name + ' (' + v.lang + ')');
      });
      sel.value = pref;
      if (sel.value !== pref) sel.value = 'dogear:default';
    });
  }
  fill();
  try {
    window.speechSynthesis.onvoiceschanged = fill;
  } catch (e) {}
  sel.addEventListener('change', function () {
    chrome.storage.local.set({ dogearVoiceUri: sel.value });
    send('set-voice', { voiceURI: sel.value }).then(reflect);
  });
}

document.addEventListener('DOMContentLoaded', function () {
  wire('btn-read-page', 'read-page');
  wire('btn-read-selection', 'read-selection');
  wire('btn-toggle', 'toggle');
  wire('btn-stop', 'stop');
  wire('btn-prev-para', 'prev-paragraph');
  wire('btn-next-para', 'next-paragraph');
  var seek = document.getElementById('seek');
  if (seek) {
    seek.addEventListener('change', function () {
      send('seek-fraction', {
        fraction: (parseInt(seek.value, 10) || 0) / 1000,
      }).then(reflect);
    });
  }
  renderMeter();
  renderVoicePicker();
  send('state').then(reflect);
});
