# The desktop app

A native Arc app for macOS and Windows. First-time setup asks for an email and
finds the configured Arc workspace automatically. People do not enter server
addresses; administrators configure the organization's workspace once in the
desktop release. Arc remembers the verified workspace and opens it on later
launches.

The browser and the macOS/Windows desktop apps use the same workspace pages
and design system from that server. The `.dmg` and `.exe` are platform-specific
shells, not separate copies of the product UI; design updates reach them when
the team server is updated.

The welcome screen and web sign-in share `frontend/modules/entry.js` and
`frontend/entry.css`. Native builds synchronize that layout, the tokens from
`frontend/portal.css`, the Arc mark and the font as a single set. Run
`npm run check:design` here to detect stale bundled assets. The app verifies the Arc manifest
before opening a configured workspace; an unrelated website is rejected.
Saved-workspace errors offer retry or another email. Sign-in's Change button
returns to email entry.

### Email-first workspace discovery

Personal addresses (Gmail, Outlook and others) use the configured default
workspace. Company addresses use an exact domain mapping in
`desktop/workspaces.json`:

```json
{
  "default": "https://arc.example.com",
  "domains": { "company.com": "https://work.company.com" }
}
```

These are public deployment addresses, not secrets. Tagged releases receive
the default from the repository's `ARC_WORKSPACE_URL` Actions secret and an
optional exact-domain JSON map from `ARC_WORKSPACE_DOMAINS`; the workflow
refuses to package a tag if the default is missing or malformed. Local builds
may set the same environment variables and run `npm run configure:workspace`
before building. Unmapped email domains receive a clear message to contact
their Arc administrator; Arc does not guess a server from an email domain or
contact email providers. Email domains never grant project access, and a
configured company mapping does not fall back to another team when it is
offline.

Web sign-in already knows its server, so it asks for email, then password.
Desktop passes the email once in a URL fragment (not sent to the server) and
the sign-in page immediately removes it, without asking you to retype it.

### When UI changes appear

Workspace and web sign-in changes are served by the backend; reload connected
clients to see them. The native welcome screen is bundled into the installer:
after changing it, rebuild and replace the installed app. The build automatically
synchronizes every shared entry asset. An already installed binary cannot change
its bundled files merely because the repository changed. Connecting to a different
server also means seeing that server's UI, not this checkout's.

What it adds over a browser tab: its own icon and window, notifications from
the system for the bell's news, and opening at login. The Options menu contains
reload, update and launch-at-login controls.

### Installing the Arc replacement on macOS

Use the newly built `Arc_0.1.3_aarch64.dmg` on Apple silicon. Quit the old Arc app
before dragging **Arc.app** onto **Applications**, and choose Replace. Open
**Applications → Arc**, then eject the installer volume; launching from a mounted
old DMG opens that DMG's old copy, not the newly installed one. The DMG is an
installer container, not a second installed app.

The bundle name, display name, executable, menu/window and login entry use **Arc**.
Its identifier remains `com.dhiranreddy.arc`, preserving existing Arc preferences.
Repeated launches of this version focus the existing window. Updater URLs keep
the existing repository for compatibility, but retired installer filenames are
rejected. Signed update verification remains enabled.

Build preparation verifies the identity/version, synchronizes shared design assets
and moves previous generated macOS artifacts into `src-tauri/target/retired-bundles`
instead of deleting them. Retired app folders use `.app.retired` to avoid remaining
launchable duplicate apps. Installed applications, login settings and account data
are never removed by this build step. After building, bundle metadata, its sole Arc
executable, icon and code signature are checked automatically.

Packaging follows the [Tauri DMG workflow](https://v2.tauri.app/distribute/dmg/);
duplicate-launch handling uses its [single-instance plugin](https://v2.tauri.app/plugin/single-instance/),
registered before the other plugins. An already running older binary does not
gain this behavior until it is quit and replaced.

For this checkout's current company features, the desktop build must be
configured with its workspace before release. Previously saved workspaces
continue to open automatically; people are no longer prompted to set a server.

The server's pages may use exactly one thing from the app -- notifications --
granted at run time to the one address you connected to. Any other page that
ended up in the window is refused.

## Building

Needs Node and Rust (`rustup`). From this folder:

```bash
npm install
npm run build:mac        # macOS: Arc.app and a .dmg
npm run build:windows    # Windows: .exe and .msi
```

Local builds do not require signing keys. They produce unsigned installers for
testing; the first launch shows the operating system's normal warning.
On macOS, `npm run build:mac` also applies an ad-hoc signature so the complete
app bundle can be verified locally without a Developer ID certificate.

The release workflow turns on updater artifacts automatically when
`TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` exist in
the repository secrets. Those update files are signed beside the installers.
Tagged releases are stricter than manual test builds: the tag must exactly match
the configured version (`desktop-v0.1.3` for version `0.1.3`), a production
workspace URL must be configured, and updater plus platform signing credentials
must all be present. The workflow verifies the macOS bundle, DMG, notarization
ticket, Windows installer count and Authenticode signatures before upload.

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

Release builds with updater signing configured check for a new version at launch and from Options → Check for
Updates…, reading `latest.json` from the latest release, and installs it when
the person says yes. Updates are signed with the key in `~/.tauri` -- its
public half is in `src-tauri/tauri.conf.json` -- and an update signed with
anything else is refused.

## Serving it over plain http

A server on the internet should be `https://`, which the Docker setup's
`--profile https` provides. `http://localhost` works for trying it on one
machine; macOS refuses plain http to other addresses inside an app.
