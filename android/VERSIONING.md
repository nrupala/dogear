<!--
SPDX-FileCopyrightText: 2026 2351485 ALBERTA INC.

SPDX-License-Identifier: AGPL-3.0-or-later
-->

# Android shell versioning

## The rule

`android/version.properties` `VERSION_NAME` is the single source of the
Android shell's version. It is `MAJOR.MINOR.PATCH` and equals the web
app's `package.json` `"version"` (repo `nrupala/dogear-app`, whose
`docs/VERSIONING.md` holds the house rule).

`app/build.gradle` derives both Play fields from it:

- `versionName = X.Y.Z`
- `versionCode = MAJOR*10000 + MINOR*100 + PATCH` (1.7.0 gives 10700)

MINOR and PATCH must stay within 0-99. The formula only grows as the
version grows, so the code stays monotonic for Play. The jump from the
old hand-set code 16 to 10700 is a one-time step up.

`twa-manifest.json` (Bubblewrap metadata) carries `appVersionName`,
`appVersion` and `appVersionCode`. The Gradle build fails with
`VERSION MISMATCH` if any of them disagrees with `version.properties`,
so drift fails both CI (the unit-test job evaluates the build script)
and the release workflow.

## Bump procedure

1. Bump the web app first (see `nrupala/dogear-app` `docs/VERSIONING.md`).
2. Set `VERSION_NAME` in `android/version.properties` to the same X.Y.Z.
3. Set `twa-manifest.json` `appVersionName` and `appVersion` to X.Y.Z, and
   `appVersionCode` to MAJOR*10000 + MINOR*100 + PATCH.
4. Add a `CHANGELOG.md` entry, open a PR, and tag the release `vX.Y.Z`
   only after it merges.
