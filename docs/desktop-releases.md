# Desktop builds, signing and updates

Build each platform on that OS after installing Bun, Node (the version range in
package.json), Rust, uv and Tauri's native prerequisites:

| Host | Signed build | Signing preflight only |
| --- | --- | --- |
| Windows x64 | `bun run build:windows` | `bun run build:windows --check` |
| macOS Apple Silicon or Intel | `bun run build:macos` | `bun run build:macos --check` |
| Linux x64 | `bun run build:linux` | `bun run build:linux --check` |

`bun tauri build` selects the same native release flow. Cross compilation and
flags that bypass release bundles are rejected. Use `bun tauri dev` for local
unsigned development. Final installers, updater archives/signatures and their
platform report are copied to `.local/release/<platform>/`. Cargo's `target`
directory and Next's compiler cache are retained; no `cargo clean` is needed.

The frontend is exported once. `bun run build:frontend` reuses it only when source,
public assets, dependency lockfile, Next/TypeScript/PostCSS configuration and public
environment settings match the recorded fingerprint, and all output files pass
the recorded digest. Changes automatically rebuild it. `--force` rebuilds even
when current; `--check` validates without rebuilding. Do not modify source during
a build. CI transfers the verified export to all native runners, eliminating
four repeated Next builds. No signing credentials are stored in the stamp.

## Signing

Supply the existing desktop updater private key as `TAURI_SIGNING_PRIVATE_KEY`
and its password as `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` in the environment or
local ignored `.env`. An empty password is valid for an unencrypted key. Keep the
existing committed updater public key; rotating it requires a migration release.

Windows retains the existing Sectigo EV certificate thumbprint
`41EFFF5C45CBB897FDB8B774AB55C578E6A39CF9`. SafeNet must expose its private key to
the account running the build. The build validates its subject, issuer, expiry
and private-key availability, then verifies Authenticode on both the application
and NSIS installer. The USB token may prompt for its PIN. Native uv is staged
when absent; an existing source copy is backed up and restored after signing.

For local macOS builds use `APPLE_SIGNING_IDENTITY` plus either Apple ID
(`APPLE_ID`, `APPLE_PASSWORD` app-specific password, `APPLE_TEAM_ID`) or App Store
Connect API credentials (`APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_PATH`).
The script verifies the signed application and notarized disk image.

## Tag automation

`.github/workflows/desktop-release.yml` runs on `v*` tags only, or manually for
an individual platform without publishing. Tags must be SemVer and point to a
commit on main. The version is stamped into all application manifests and the
Cargo lockfile. The workflow validates the frontend, builds Linux x64, macOS
Apple Silicon and Intel, and Windows x64, checks every updater signature against
the committed trust key using minisign, and publishes one complete GitHub release
with `latest.json` and `SHA256SUMS`. Linux has distinct signed Debian and
AppImage targets so installed package formats remain consistent. Existing releases are never overwritten;
failed drafts require explicit cleanup. Prereleases do not advance the stable
feed, and stable versions must increase.

Configure these **repository secrets** before tagging:

- `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (optional when empty).
- `APPLE_CERTIFICATE` (base64 Developer ID Application P12), `APPLE_CERTIFICATE_PASSWORD`.
- `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`.

Run `bun run release:check` to inspect secret names and the signing runner's
availability. This never fetches secret values. Native `--check` commands verify
the actual credentials. Missing secrets fail before expensive builds.

For the physical Windows token, register an official GitHub Actions Windows x64
runner from repository **Settings → Actions → Runners**, labeled
`sourccey-signing`. Run `scripts/release/windows-runner.ps1` in its directory to
check prerequisites. Install Visual Studio C++ build tools, WebView2 and Windows
SDK signing tools; expose Git Bash, Node, Bun, Rust and uv on PATH. Run the runner
interactively under the token's Windows account so SafeNet prompts can appear.
Keep this runner dedicated to trusted release workflows, never pull-request jobs.
GitHub-hosted runners cannot use this physical token.

## Update experience

The **Settings → Updates** dialog explicitly checks the desktop GitHub release
feed, shows version/release notes, downloads with progress and verifies the Tauri
signature before enabling **Install and restart**. Installation blocks new robot
operations and refuses active LeRobot or manual controllers. No startup update
or package download is required to open the app. A failed download can be retried.

The desktop feed is separate from the kiosk's DigitalOcean update feed. This
change never updates robot software. Existing older desktop installations still
need a transition release through their previous feed (or a manual installer)
before they can discover this new GitHub feed. Do not change the kiosk feed to
perform that desktop migration.
