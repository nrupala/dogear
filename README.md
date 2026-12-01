<!--
SPDX-FileCopyrightText: 2026 2351485 ALBERTA INC.

SPDX-License-Identifier: AGPL-3.0-or-later
-->

# dogear

[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/16396/badge)](https://www.bestpractices.dev/en/projects/16396)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/nrupala/dogear/badge)](https://scorecard.dev/viewer/?uri=github.com/nrupala/dogear)
[![REUSE status](https://api.reuse.software/badge/github.com/nrupala/dogear)](https://api.reuse.software/info/github.com/nrupala/dogear)

**Document in, place kept, resume anywhere.**

A read-aloud reader that remembers where you stopped. It ships in three forms from this
one repository: an embeddable reader for web pages, browser extensions (Chrome/Edge and
Firefox), and an Android app.

Owned by [Nrupal Akolkar](https://nrupalakolkar.com) · Built with [Muse by Meta](https://muse.ai/join) · https://getdogear.app.

## Get started

- **On your own site:** embed the reader — one script tag, see "The embed" below.
- **In your browser:** load the extension from `extension/` (Chrome/Edge use
  `extension/manifest.json`; Firefox uses `extension/manifest.firefox.json`). One click,
  the right-click menu, or `Alt+Shift+R` reads the page aloud in your device's own voice,
  and your place is kept per page.
- **On Android:** install the latest release from this repo's
  [Releases](https://github.com/nrupala/dogear/releases) page.

## License

AGPL-3.0 — see [LICENSE](LICENSE).

## Security

To report a vulnerability privately, see [SECURITY.md](SECURITY.md)
(GitHub Private Vulnerability Reporting).

## Install

This repo carries three surfaces; each installs from this tree.

**Browser extension** (Chrome/Edge/Firefox): the store packages are
built in CI from `extension/` (`.github/workflows/extension.yml`) — one
run produces all three zips and verifies them before upload. For a
local build: `python3 extension/tools/build.py`, then load the unpacked
`extension/` directory from your browser's extensions page.

**Android app**: packages are built in CI from `android/`
(`.github/workflows/android-release.yml`) — never hand-assembled. For a
local build you need JDK 17 and the Android SDK (platform 36):

```sh
cd android && ./gradlew assembleRelease
```

**Site embed**: no install — see "The embed" below; the reader is one
self-contained file your page includes.

## Usage

- **Listen**: open a page carrying the embed (or the app), press the
  `▶ dogear` button. Reading is chunked, the spoken sentence is
  highlighted, and leaving the tab never kills speech.
- **Resume**: your place is kept per article in `localStorage`; return
  and the button reads `▶ Resume · 42%`.
- **Move**: in the app and extension, start from any paragraph, drag
  the progress bar, skip paragraph by paragraph, or read only a chosen
  range.
- **Talk**: where the voice pack is present, ask the document a
  question by voice and hear the answer; the conversation can be saved
  from inside the app.

## The embed

`reader/dogear.js` is the canonical, self-contained reader every article on our sites carries —
the sites promote dogear just by being read.

- **Branded surface**: dark terminal pill, phosphor-green accents, `▶ dogear` button, the
  product tagline, and a link to getdogear.app. Identical on every site.
- **Place kept**: per-article reading position in `localStorage`; the button becomes
  `▶ Resume · 42%` when you return mid-article.
- **Background-safe**: screen wake lock while speaking; leaving the tab never kills speech
  (the OS still may, which the reader reconciles on return).
- **Proven engine**: chunked utterances with sentence highlighting, progress bar, speed
  selector, and the Android keep-alive nudge.
- No libraries, no autoplay, no tracking.

### Use it

```html
<div data-dogear></div>
<script src="reader/dogear.js"></script>
```

Optional mount attributes: `data-dogear-scope` (default `article`), `data-dogear-select`
(default `h1,h2,p,li`), `data-dogear-exclude`.

### For worker-built sites

`tools/build-worker-block.py` generates the `dogearBlock()` function that returns the mount
div + inline script as an HTML string, safe to embed in a Cloudflare Worker. The generated
code is never hand-edited — change `reader/dogear.js` and regenerate.

### Test

`node smoke.js` — stub-DOM harness covering chunking, labels, place-keeping, and the
no-cancel-on-hide behavior.

## Roadmap

- v1: embed on all sites (this repo) ✅
- Browser extensions: Chrome/Edge, Firefox — Phase 1 shipped (in `extension/`) ✅
- Web app: document in, cross-device resume

## Permissions and network surface (Gate 49 inventory, 2026-12-01)

The complete declared surface, inventoried from the artifacts
themselves (source manifests, the build-15 AAB's merged manifest
dumped with bundletool, the worker code, and the client code) —
anything not listed here is not part of the app.

**Android app — permissions declared in `android/app/src/main/AndroidManifest.xml`:**
`INTERNET` (the WebView shell fetches the web endpoint),
`POST_NOTIFICATIONS`, `RECORD_AUDIO` (Talk: on-device Whisper
transcription; nothing is recorded to storage or uploaded),
`MODIFY_AUDIO_SETTINGS` (Chromium's WebView capture path refuses
to open an audio device without it), `com.android.vending.BILLING`
(Play Billing for the unlock and tips), `FOREGROUND_SERVICE`,
`FOREGROUND_SERVICE_MEDIA_PLAYBACK`, and `WAKE_LOCK` (screen-off
reading). The app also declares a `<queries>` visibility block for
`android.intent.action.TTS_SERVICE` (the voice picker enumerates
the phone's speech engines) and sets `allowBackup="false"`.

**Android app — extra entries in the BUILT artifact's merged
manifest (build 15, `dogear.aab`) that come from library merges,
not from the source manifest above:** `ACCESS_NETWORK_STATE` and
the signature-level custom permission
`app.getdogear.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` (both
contributed by the AndroidX / Play Billing libraries the build
merges), plus library components (AndroidX startup provider,
Play Billing proxy activities, `ShortcutTrampolineActivity`).
No other permission appears in the built artifact.

**Android app — native surface:** `SpeechService`, a foreground
service of type `mediaPlayback` (`stopWithTask="false"`), owns the
device's own TextToSpeech engine for background and screen-off
reading; `MainActivity` requests `RECORD_AUDIO` and
`POST_NOTIFICATIONS` at runtime; the WebView bridge
(`DogEarJsBridge`, 23 `@JavascriptInterface` methods) is the only
JS-to-native door.

**Browser extension — permissions (both manifests):** `activeTab`,
`scripting`, `contextMenus`, `storage`. No host permissions and no
network calls anywhere in the extension shell (see
`extension/README.md`).

**Web app — network surface:** the client calls exactly three
first-party endpoints — `POST /api/import` (link fetch),
`POST /api/verify-purchase` (stateless purchase-verification seam;
validates the claim's shape, stores nothing, answers
`verified:false` until a Play Developer API credential exists),
and `POST /api/improvement-request` (the About form; the one route
that stores user-typed words, in the REQUESTS KV namespace) — plus
same-origin `GET`/`HEAD /pack/v1/*` and `/pack/v2/*` voice-pack
downloads from the PACK R2 bucket, and service-worker same-origin
app-shell fetches. The worker (the web app's server side) holds
exactly two bindings: REQUESTS (KV) and PACK (R2). Reading aloud
uses the platform `speechSynthesis`; Talk uses `getUserMedia` +
MediaRecorder feeding the on-device Whisper pack. No analytics,
beacon, WebSocket, or third-party calls exist in the client.
