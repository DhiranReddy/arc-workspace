# The desktop app

A native window onto your team's AI Auto Scrum server, for macOS and Windows.
It holds no data and runs no server of its own: it asks once for the address
your team uses in a browser, remembers it, and opens the workspace there. A
team tool kept on one computer would cut its owner off from the team.

What it adds over a browser tab: its own icon and window, notifications from
the system for the bell's news, and opening at login. The Server menu changes
the server, reloads, and turns opening at login on or off.

The server's pages may use exactly one thing from the app -- notifications --
granted at run time to the one address you connected to. Any other page that
ended up in the window is refused.

## Building

Needs Node and Rust (`rustup`). From this folder:

```bash
npm install
export TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/ai-auto-scrum.key)"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$(cat ~/.tauri/ai-auto-scrum.key.password)"
npm run build            # the .app and .dmg on a Mac; .exe and .msi on Windows
```

The key signs the update files built beside the installers; without it the
build stops. A machine without the key can build with
`npm run build -- --config '{"bundle":{"createUpdaterArtifacts":false}}'`,
for an app that updates itself only once reinstalled from a release.

On a Mac whose Command Line Tools SDK is incomplete -- the notification library
fails on a missing CoreData header -- build against Xcode's instead:

```bash
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer npm run build
```

Windows installers are built on Windows, so they come from GitHub Actions:
**Actions → Desktop app → Run workflow**, or push a `desktop-v*` tag for a draft
release. See `.github/workflows/desktop.yml`.

The icon is `icon.png`, the design's logo on a rounded tile; `npm run icons`
regenerates every size from it. The connect page carries the same logo and
the product's font, Plus Jakarta Sans (SIL Open Font License), beside it.

## Signing

Unsigned builds work, with a warning the first time they open: on a Mac,
right-click the app and choose Open; on Windows, SmartScreen's "More info" and
"Run anyway". To ship to people who should not see that:

- **macOS**: a Developer ID Application certificate, from the Apple Developer
  Program ($99 a year), plus notarization. An "Apple Development" certificate
  only runs apps on your own devices.
- **Windows**: a code-signing certificate, or Azure Trusted Signing.

Both are settings of the build rather than code: the Desktop app workflow
reads the certificates from repository secrets when they are there, and builds
unsigned when they are not. The secrets' names are at the top of
`.github/workflows/desktop.yml`.

## Updates

The app checks for a new version at launch and from Server → Check for
Updates…, reading `latest.json` from the latest release, and installs it when
the person says yes. Updates are signed with the key in `~/.tauri` -- its
public half is in `src-tauri/tauri.conf.json` -- and an update signed with
anything else is refused.

## Serving it over plain http

A server on the internet should be `https://`, which the Docker setup's
`--profile https` provides. `http://localhost` works for trying it on one
machine; macOS refuses plain http to other addresses inside an app.
