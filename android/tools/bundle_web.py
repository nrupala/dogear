# SPDX-FileCopyrightText: 2026 2351485 ALBERTA INC.
#
# SPDX-License-Identifier: AGPL-3.0-or-later

#!/usr/bin/env python3
"""Stage DogEar's web app into the Android shell's bundled assets.

The bundled app and the web endpoint serve the SAME tree — this tool
is the packaging step that keeps that true mechanically:

  --write-manifest --app-dir <dogear/app tree> [--routes-only]
      Build android/bundle-manifest.json from the app tree: every
      route the worker serves (build.py's tables), the voice pack
      (pack/PACK-PIN.json), and the generated pack manifest, each
      with sha256 + bytes. Cross-checked against the app tree's own
      dist/build-manifest.json — a drift between the two fails the
      run, so the bundle can never quietly diverge from the tree
      that was gated and deployed.

      Bundle variants are FIRST-CLASS, chosen by flag — never by
      hand-editing the output:
        full (default): routes + the whole voice pack bundled
          (the beta.2 shape; models ride inside the APK).
        --routes-only: routes only, ZERO /pack/ entries (the
          beta.3/beta.4 shape; the shell ships alone and models
          are in-app downloads under their own licences).

  --stage --manifest <bundle-manifest.json> --out <assets/web dir>
          (--from-dir <dogear/app tree> | --from-live <base url>)
      Materialize the asset tree, verifying every file's sha256
      and byte count against the manifest. Any mismatch aborts:
      the bundle ships the pinned bytes or it does not ship.

Asset layout mirrors URL paths: "/" -> web/index.html,
"/privacy" -> web/privacy.html, "/app.js" -> web/app.js,
"/pack/v1/<rel>" -> web/pack/v1/<rel>.

One route is not served from its source bytes: /sw.js. build.py
stamps the service worker's shell cache name into the built
worker (the __SHELL_STAMP__ placeholder in src/sw.js becomes the
build's shell stamp), so the bytes the worker serves — and the
bytes dist/build-manifest.json pins — are the STAMPED ones.
Every read of /sw.js below therefore applies the stamp recorded
in the dist build manifest (its shell_cache) to the source
bytes, which reproduces the served bytes exactly. Reading the
unstamped source instead made --write-manifest report a false
/sw.js drift against any post-stamping tree (and made --stage
--from-dir materialize a worker the manifest does not pin).
"""
import argparse
import hashlib
import json
import pathlib
import sys
import urllib.request

# Route -> (source path inside the app tree, content type).
# Mirrors build.py's TEXT_ASSETS / INGEST_ASSETS / BIN_ASSETS plus
# the vendored reader-core pair. The manifest cross-check against
# dist/build-manifest.json keeps this table honest.
ROUTES = {
    "/": ("src/index.html", "text/html; charset=utf-8"),
    "/privacy": ("src/privacy.html", "text/html; charset=utf-8"),
    "/terms": ("src/terms.html", "text/html; charset=utf-8"),
    "/help": ("src/help.html", "text/html; charset=utf-8"),
    "/releases": ("src/releases.html", "text/html; charset=utf-8"),
    "/licences": ("src/licences.html", "text/html; charset=utf-8"),
    "/app.js": ("src/app.js", "text/javascript; charset=utf-8"),
    "/evidence.js": ("src/evidence.js", "text/javascript; charset=utf-8"),
    "/config.js": ("src/config.js", "text/javascript; charset=utf-8"),
    "/meter.js": ("src/meter.js", "text/javascript; charset=utf-8"),
    "/mediasession.js": ("src/mediasession.js", "text/javascript; charset=utf-8"),
    "/billing.js": ("src/billing.js", "text/javascript; charset=utf-8"),
    "/licence.js": ("src/licence.js", "text/javascript; charset=utf-8"),
    "/ingest.js": ("src/ingest.js", "text/javascript; charset=utf-8"),
    "/retrieval.js": ("src/retrieval.js", "text/javascript; charset=utf-8"),
    "/voicepack.js": ("src/voicepack.js", "text/javascript; charset=utf-8"),
    "/voicefx.js": ("src/voicefx.js", "text/javascript; charset=utf-8"),
    "/ttspack.js": ("src/ttspack.js", "text/javascript; charset=utf-8"),
    "/speaker.js": ("src/speaker.js", "text/javascript; charset=utf-8"),
    "/selfmodel.js": ("src/selfmodel.js", "text/javascript; charset=utf-8"),
    "/native-bridge.js": ("src/native-bridge.js", "text/javascript; charset=utf-8"),
    "/app.css": ("src/app.css", "text/css; charset=utf-8"),
    "/sw.js": ("src/sw.js", "text/javascript; charset=utf-8"),
    "/manifest.webmanifest": ("src/manifest.webmanifest", "application/manifest+json; charset=utf-8"),
    "/.well-known/assetlinks.json": ("src/assetlinks.json", "application/json; charset=utf-8"),
    "/reader-core.js": ("VENDOR_READER/reader-core.js", "text/javascript; charset=utf-8"),
    "/reader-core.css": ("VENDOR_READER/reader-core.css", "text/css; charset=utf-8"),
    "/vendor/pdf.min.mjs": ("vendor/ingest/pdf.min.mjs", "text/javascript; charset=utf-8"),
    "/vendor/pdf.worker.min.mjs": ("vendor/ingest/pdf.worker.min.mjs", "text/javascript; charset=utf-8"),
    "/vendor/mammoth.browser.min.js": ("vendor/ingest/mammoth.browser.min.js", "text/javascript; charset=utf-8"),
    "/vendor/jszip.min.js": ("vendor/ingest/jszip.min.js", "text/javascript; charset=utf-8"),
    "/vendor/nacl.min.js": ("vendor/ingest/nacl.min.js", "text/javascript; charset=utf-8"),
    "/icons/icon-192.png": ("src/icons/icon-192.png", "image/png"),
    "/icons/icon-512.png": ("src/icons/icon-512.png", "image/png"),
    "/icons/maskable-512.png": ("src/icons/maskable-512.png", "image/png"),
    "/icons/apple-touch-icon.png": ("src/icons/apple-touch-icon.png", "image/png"),
}

PACK_TYPES = {
    ".json": "application/json",
    ".onnx": "application/octet-stream",
    ".wasm": "application/wasm",
    ".mjs": "text/javascript; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
}


def sha256(b: bytes) -> str:
    """Return the SHA-256 hex digest of the given bytes."""
    return hashlib.sha256(b).hexdigest()


def asset_rel(route: str) -> str:
    """URL route -> path inside the assets/web tree."""
    if route == "/":
        return "index.html"
    if route in ("/privacy", "/releases", "/terms"):
        return route[1:] + ".html"
    return route[1:]


def reader_dir(app: pathlib.Path) -> pathlib.Path:
    """Return the app's single vendored reader-core pin directory, aborting when the tree does not carry exactly one pin."""
    pins = sorted((app / "vendor").glob("reader-core-*"))
    if len(pins) != 1:
        raise SystemExit("expected exactly one vendored reader-core pin")
    return pins[0]


def read_source(app: pathlib.Path, src: str) -> bytes:
    """Read one bundle source as bytes, resolving a VENDOR_READER/ prefix into the pinned reader-core directory and any other path relative to the app tree."""
    if src.startswith("VENDOR_READER/"):
        return (reader_dir(app) / src.split("/", 1)[1]).read_bytes()
    return (app / src).read_bytes()


def stamp_version(raw: bytes, version: str | None) -> bytes:
    """Apply build.py's version stamp: every text asset's
    __APP_VERSION__ placeholder becomes package.json's version."""
    if not version:
        return raw
    return raw.replace(b"__APP_VERSION__", version.encode())


def stamp_sw(raw: bytes, shell_cache: str | None,
             version: str | None = None) -> bytes:
    """Apply build.py's stamps to the /sw.js source bytes.

    build.py first replaces __APP_VERSION__ with the version, then
    replaces the __SHELL_STAMP__ placeholder with the stamp suffix
    of the shell cache name it records in the dist build manifest
    (dogear-app-shell-<version>-<stamp>); doing the same two
    replacements here reproduces the served bytes byte-for-byte.
    Without a recorded stamp (or without the placeholder) the
    source bytes pass through, and the manifest cross-check
    remains the judge."""
    raw = stamp_version(raw, version)
    if not shell_cache:
        return raw
    prefix = "dogear-app-shell-" + (version + "-" if version else "")
    stamp = shell_cache.removeprefix(prefix)
    if not stamp or stamp == shell_cache:
        stamp = shell_cache.removeprefix("dogear-app-shell-")
    if not stamp or stamp == shell_cache:
        return raw
    return raw.replace(b"__SHELL_STAMP__", stamp.encode())


def read_served(app: pathlib.Path, src: str, shell_cache: str | None,
                version: str | None = None) -> bytes:
    """Source bytes as the worker serves them (see stamp_sw)."""
    raw = read_source(app, src)
    if src == "src/sw.js":
        return stamp_sw(raw, shell_cache, version)
    if src == "src/manifest.webmanifest" and version:
        # build.py serves the manifest with a "version" field
        # added, re-dumped sorted and minified; reproduce it.
        man = json.loads(raw.decode("utf-8"))
        man["version"] = version
        return json.dumps(man, ensure_ascii=False,
                          separators=(",", ":"),
                          sort_keys=True).encode("utf-8")
    return stamp_version(raw, version)


def write_manifest(app: pathlib.Path, routes_only: bool = False) -> dict:
    """Build the bundle manifest for an app tree, cross-checked against the deployed dist manifest.

    Every route entry is hashed from the bytes the worker serves and
    any drift against dist aborts the run; the full variant also
    appends the generated pack manifest and every pinned v1 pack
    file, each hash-verified against its pin. Returns the manifest.
    """
    dist = json.loads((app / "dist" / "build-manifest.json").read_text())
    dist_assets = dist["assets"]
    web_version = json.loads((app / "package.json").read_text())["version"]
    entries = []
    for route, (src, ctype) in sorted(ROUTES.items()):
        raw = read_served(app, src, dist.get("shell_cache"), web_version)
        digest = sha256(raw)
        want = dist_assets.get(route)
        if want is not None and want != digest:
            raise SystemExit(f"DRIFT {route}: tree {digest} != deployed manifest {want}")
        entries.append({"route": route, "asset": asset_rel(route),
                        "type": ctype, "bytes": len(raw), "sha256": digest,
                        "source": src})
    if routes_only:
        return {
            "worker": dist["worker"],
            "worker_sha256": dist["worker_sha256"],
            "shell_cache": dist.get("shell_cache"),
            "web_version": json.loads((app / "package.json").read_text())["version"],
            "variant": "routes-only",
            "entries": entries,
            "total_bytes": sum(e["bytes"] for e in entries),
        }
    # The generated pack manifest (byte-identical to the deployed one).
    pm = (app / "dist" / "pack" / "v1" / "pack-manifest.json").read_bytes()
    entries.append({"route": "/pack/v1/pack-manifest.json",
                    "asset": "pack/v1/pack-manifest.json",
                    "type": "application/json", "bytes": len(pm),
                    "sha256": sha256(pm), "source": "dist/pack/v1/pack-manifest.json"})
    pin = json.loads((app / "pack" / "PACK-PIN.json").read_text())
    for f in pin["files"]:
        raw = (app / "pack" / "v1" / f["path"]).read_bytes()
        if len(raw) != f["bytes"] or sha256(raw) != f["sha256"]:
            raise SystemExit(f"PACK PIN MISMATCH {f['path']}")
        ext = pathlib.PurePosixPath(f["path"]).suffix
        entries.append({"route": "/pack/v1/" + f["path"],
                        "asset": "pack/v1/" + f["path"],
                        "type": PACK_TYPES.get(ext, "application/octet-stream"),
                        "bytes": len(raw), "sha256": f["sha256"],
                        "source": "pack/v1/" + f["path"]})
    return {
        "worker": dist["worker"],
        "worker_sha256": dist["worker_sha256"],
        "shell_cache": dist.get("shell_cache"),
        "web_version": json.loads((app / "package.json").read_text())["version"],
        "variant": "full",
        "entries": entries,
        "total_bytes": sum(e["bytes"] for e in entries),
    }


def fetch_live(base: str, route: str) -> bytes:
    """Fetch one route from a live base URL and return the response bytes."""
    req = urllib.request.Request(base.rstrip("/") + route,
                                 headers={"User-Agent": "dogear-bundle/1.0"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def stage(manifest: dict, out: pathlib.Path, app: pathlib.Path | None,
          live: str | None) -> None:
    """Write every manifest entry into the output tree, verified.

    Entry bytes come from the live site when a base URL is given and
    from the app tree otherwise (restamping the service worker when
    its stamped form is what the manifest pins); any entry whose size
    or hash differs from the manifest aborts the run.
    """
    total = 0
    for e in manifest["entries"]:
        if live:
            raw = fetch_live(live, e["route"])
        else:
            raw = read_served(app, e["source"], manifest.get("shell_cache"),
                              manifest.get("web_version")) \
                if not e["source"].startswith("dist/") \
                else (app / e["source"]).read_bytes()
            if e["source"] == "src/sw.js" and sha256(raw) != e["sha256"]:
                # The manifest pins the STAMPED service worker (the
                # bytes the worker serves); the source tree carries
                # the placeholder. Restamp with the shell cache the
                # manifest records — falling back to the app tree's
                # own dist manifest for manifests written before the
                # field existed — and let the verify below judge.
                shell_cache = manifest.get("shell_cache")
                if not shell_cache:
                    try:
                        shell_cache = json.loads(
                            (app / "dist" / "build-manifest.json")
                            .read_text()).get("shell_cache")
                    except Exception:
                        shell_cache = None
                raw = stamp_sw(raw, shell_cache, manifest.get("web_version"))
        if len(raw) != e["bytes"] or sha256(raw) != e["sha256"]:
            raise SystemExit(f"VERIFY FAIL {e['route']}: got {len(raw)} bytes "
                             f"sha {sha256(raw)[:16]}…, want {e['bytes']} sha {e['sha256'][:16]}…")
        dest = out / e["asset"]
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(raw)
        total += len(raw)
    print(f"staged {len(manifest['entries'])} files, {total} bytes -> {out} "
          f"(all sha256 verified against bundle-manifest)")


def main() -> int:
    """Command line entry for the web bundler.

    --write-manifest builds and writes a bundle manifest for an app
    tree; --stage stages a manifest's entries from exactly one of a
    local tree or the live site. Returns the process exit code.
    """
    ap = argparse.ArgumentParser()
    ap.add_argument("--write-manifest", action="store_true")
    ap.add_argument("--routes-only", action="store_true",
                    help="shell-only bundle variant: routes, zero /pack/ entries")
    ap.add_argument("--stage", action="store_true")
    ap.add_argument("--app-dir", type=pathlib.Path)
    ap.add_argument("--manifest", type=pathlib.Path)
    ap.add_argument("--out", type=pathlib.Path)
    ap.add_argument("--from-dir", type=pathlib.Path)
    ap.add_argument("--from-live")
    args = ap.parse_args()

    if args.write_manifest:
        if not args.app_dir or not args.out:
            ap.error("--write-manifest needs --app-dir and --out")
        m = write_manifest(args.app_dir, routes_only=args.routes_only)
        args.out.write_text(json.dumps(m, indent=2) + "\n")
        print(f"manifest: {len(m['entries'])} entries, {m['total_bytes']} bytes, "
              f"variant {m['variant']}, worker_sha256 {m['worker_sha256'][:16]}… -> {args.out}")
        return 0
    if args.stage:
        if not args.manifest or not args.out:
            ap.error("--stage needs --manifest and --out")
        if bool(args.from_dir) == bool(args.from_live):
            ap.error("--stage needs exactly one of --from-dir / --from-live")
        m = json.loads(args.manifest.read_text())
        stage(m, args.out, args.from_dir, args.from_live)
        return 0
    ap.error("one of --write-manifest / --stage is required")
    return 2


if __name__ == "__main__":
    sys.exit(main())
