# Desktop releases and updates

## Build validation

The **Desktop validation** workflow runs on pull requests and every push to
`main`. It tests and exports the frontend, runs browser checks including update
notifications and installation guards, then compiles Windows x64, Linux x64,
macOS Apple Silicon, and macOS Intel executables on native runners. Each runner
also runs the Rust tests. These checks require no signing or storage secrets and
never publish installers or update discovery. Outdated validation runs are canceled.

To reproduce the native compilation locally after `bun run build:frontend`, run
`bun run build:ci`. It requires uv and the platform's Tauri prerequisites, verifies
the exported frontend against the current source, and builds a debug executable
using the locked Rust dependencies. It skips bundling and signing. It does not
load `.env` signing credentials; Apple and updater signing variables are removed
from the compiler environment. Use the release commands below to create installers.

## Publish a release

After the workflow is on `main` and repository credentials are configured, open
**Actions → Desktop releases → Run workflow**. Keep branch **main**, mode
**publish**, platforms **all**, and the version tag blank, then click **Run
workflow**. This single action chooses the next patch version after the highest
stable Git tag or package version, runs checks, reserves a tag on this exact
commit, builds all native installers, signs/verifies, uploads to Spaces, mirrors
to GitHub, and refreshes the website downloads and updater feed. The run summary
contains the permanent download links. No local build or manual upload is required.

For a particular version, fill in the optional tag, such as `v0.2.0` or
`v0.2.0-rc.1`. Existing tags cannot be reused. Choose mode **validate** to build
selected platforms without publishing. Publishing requires `main` and all
platforms. The tag is created using `GITHUB_TOKEN`; the current workflow continues
through publication, because that token's tag push does not trigger another
release run ([GitHub's event behavior](https://docs.github.com/en/actions/concepts/security/github_token)).

Tags can also be created locally:

Push a SemVer tag on a commit already on `main` to build Windows x64, Linux x64
(Debian and AppImage), and macOS Apple Silicon and Intel:

```sh
git tag -a v0.1.5 -m "Sourccey desktop 0.1.5"
git push origin v0.1.5
```

Use the next unused version. The workflow stamps all native manifests from the
tag; a separate version-bump commit is unnecessary. Prerelease tags such as
`v0.1.5-rc.1` build and publish downloadable candidates without updating stable
installations or website latest links.

## Required configuration

Configure repository secrets in `vulcan-forge/sourccey-desktop`:

- `TAURI_SIGNING_PRIVATE_KEY`: the existing desktop updater private key.
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: optional for an unencrypted key.
- `APPLE_CERTIFICATE`: base64 Developer ID Application P12.
- `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`.
- `APPLE_ID`, `APPLE_PASSWORD` (app-specific password), `APPLE_TEAM_ID`.
- `SPACES_ACCESS_KEY_ID`, `SPACES_SECRET_ACCESS_KEY`: credentials permitted to
  read/write the desktop prefix in the `sourccey` bucket, region `nyc3`.

`bun run release:check` checks secret names, without retrieving values. No release
secrets were configured in the desktop repository when this pipeline was prepared.
The kiosk repository's secrets are not automatically shared with this repository.
Do not copy the kiosk update signing key: the desktop uses its own trust key.
Keep the updater public key already committed in `src-tauri/tauri.conf.json`.
A new private key cannot update installations that trust the old public key.

Windows uses `windows-2022` hosted runners with Authenticode disabled. This removes
the physical EV token requirement while retaining cryptographic Tauri updater
signatures. Windows may show an unknown-publisher/SmartScreen warning on fresh
installation. To use the existing EV certificate on a local Windows build, set
`WINDOWS_AUTHENTICODE=true` and expose the SafeNet token to that account. The script
then checks its subject, issuer, expiry and private key, and verifies Authenticode
on both app and installer. Enabling this in CI also requires changing the Windows
matrix to the dedicated signing runner. macOS signing and notarization remain
required for normal installation and updates.

## Publication order

The workflow exports and fingerprints the frontend once, transfers it to native
runners, builds each platform, and collects installer files, signatures and SHA-256
reports. All native builds must succeed before publication. Every updater signature
is verified against the committed desktop key using minisign.

`scripts/release/storage.json` defines an isolated DigitalOcean Spaces location:

```text
https://sourccey.nyc3.digitaloceanspaces.com/updater/sourccey-desktop/
  v0.1.5/       immutable installers, signatures, SHA256SUMS, latest.json, downloads.json
  latest/       permanent installer filenames, signatures when available, SHA256SUMS
  downloads.json  website download manifest, referencing immutable installers
  latest.json   stable discovery, promoted last
```

The publisher validates every checksum, all six updater targets (including Linux
package formats), each updater URL, and signatures. It uploads the complete version
folder, reads back and verifies every file, publishes an identical GitHub release
mirror, then promotes stable discovery. The discovery object uses no-cache headers;
versioned assets are immutable. The app uses the Spaces origin rather than a CDN
cache. Only stable tags can advance discovery; an older build finishing later
cannot downgrade it. All publisher jobs share a single queue. Do not run concurrent
manual publishing commands against this storage prefix.

The kiosk prefix and its feed remain untouched. Desktop URLs always point at the
immutable desktop version folder, so a newer discovery file cannot change the
bytes of an update already being downloaded.

## Permanent website links

Use these links in the website's download buttons. All are relative to
`https://sourccey.nyc3.digitaloceanspaces.com/updater/sourccey-desktop/`:

| Download | Permanent path |
| --- | --- |
| Windows x64 | `latest/Sourccey-windows-x64.exe` |
| Mac Apple Silicon | `latest/Sourccey-macos-arm64.dmg` |
| Mac Intel | `latest/Sourccey-macos-x64.dmg` |
| Linux x64 AppImage | `latest/Sourccey-linux-x64.AppImage` |
| Linux x64 Debian | `latest/Sourccey-linux-x64.deb` |
| Download metadata | `downloads.json` |
| Latest installer checksums | `latest/SHA256SUMS` |
| Desktop app updater | `latest.json` |

Stable publication copies each verified installer from its immutable version
folder to the fixed filename using Spaces server-side copy. Latest links use
attachment filenames and no-cache headers. Signatures are copied when the source
installer has one. Every copied file is read back and verified before website
metadata and the updater feed are advanced. Prereleases and older builds never
replace these stable links. Retries repair interrupted copies.

`downloads.json` includes a version plus a `downloads` object keyed by platform.
Each entry has `url` (the immutable installer), `latestUrl` (the permanent link),
and `sha256`. A website that reads this manifest can display the release version
and use the immutable URL for downloads. Configure Spaces CORS for your website's
origin if fetching this JSON from browser JavaScript; ordinary download links do
not require CORS. The manifest switches as one object after all copies verify;
individual fixed filenames switch one at a time during publication. The app's
`latest.json` continues to reference immutable signed files.

If publication fails, rerun **only the failed publish job** using its existing
native artifacts. The manifest date derives from the source commit, so an identical
retry is accepted. Conflicting bytes under an existing tag are rejected; rebuilding
native artifacts under the same version may differ and requires a new tag.
A mirror or upload failure leaves stable discovery unchanged.

To inspect a prepared publish bundle without credentials or uploads:

```sh
uv run scripts/release/publish-spaces.py --bundle .local/publish --tag v0.1.5 --latest --dry-run
```

This requires minisign on PATH to verify signatures. The workflow installs it.

## Installed update behavior

The desktop workspace checks quietly ten seconds after launch, every six hours
while visible, and when network connectivity returns. An available version shows
a **Review update** notice without interrupting the workspace. Failed background
checks stay quiet; manual checks display errors. A background check skips an open
update dialog, an update operation in progress, or a verified download waiting for
installation. Closing and reopening the dialog preserves progress and ready state.
Checks never download, install, or restart automatically.

**Settings → Update → Check for updates** checks the Spaces feed and compares
SemVer with the running app. The dialog displays version and notes, downloads with
progress, and enables **Install and restart** only after Tauri verifies the artifact
signature. Errors allow a retry. Re-checks and failed re-downloads clear stale ready
state. The legacy desktop update UI also uses the same native command, so it cannot
bypass installation guards.

Installation refuses active robot controllers or LeRobot operations and blocks new
operations until installation finishes. Windows uses Tauri's passive installer;
macOS replaces the app and restarts; Linux selects the corresponding Debian or
AppImage target. Debian package updates may request administrator authorization.
App data is outside the bundle.

Existing installations still pointing at GitHub can discover a bridge release from
the GitHub mirror once it is marked latest. Installations pointing at the older
shared `/updater/latest.json` require a manual installer or a separately authorized
bridge release on that old feed. This pipeline never changes the shared legacy feed.

## Verification and rollout

Local automated checks:

```sh
bun run test
python3 -m unittest discover -s tests/release -p 'test_*.py'
bun run test:workspace-ui  # after building the static export
bun run test:rust desktop_environment --offline
```

Publisher tests cover incomplete uploads, resumable retries, immutable collisions,
corrupt packages, rejected signatures, missing targets, foreign URLs, prerelease
isolation and older build completion. Browser tests cover update checks, download
and signature errors, retry, stale ready-state removal and blocked installation.
These tests do not replace an installed-app upgrade test.

Before declaring the release system production-verified:

1. Configure the existing updater key, Apple credentials and Spaces credentials;
   run `bun run release:check`.
2. Push an unused candidate tag and confirm all four native jobs and both download
   locations succeed. Verify stable discovery is unchanged.
3. Install the candidate on Windows, macOS Intel/Apple Silicon, Linux Debian and
   AppImage. Publish the next stable version, then check, download, install and
   confirm the running version after restart on each platform.
4. Check that settings/chat data remain intact where persisted, interrupted
   downloads retry, and robot activity blocks installation until stopped.
5. Test an older installation through its existing feed or document the required
   manual installer migration.

No release tag or live storage publication is created by editing this pipeline.
