# Releasing BookForge

How a build of BookForge gets to the **Update** button in an installed copy, for Mac and Windows. This was first done
for 0.1.3597 on 2026-12-07.

## How an update reaches an installed BookForge

```
app-updater.json (shipped in the app)
  -> catalog: https://owenmorgan.com/apps/catalog.json   (fallback: crucible repo, catalog/apps.json)
     -> "bookforge": repo bookforge-releases, tag prefix v, file names per OS, its homes
        -> a home (today GitHub: github.com/telltaleatheist/bookforge-releases): the newest PROMOTED release
           -> this machine's file + SHA256SUMS
```

- **The updater** is `@owen/app-updater`, the library every Electron app of Owen's shares (github.com/telltaleatheist/app-updater, vendored as
  `vendor/owen-app-updater-<v>.tgz`). BookForge wires it in `electron/update/app-self-update.ts`. The title-bar
  button is `src/app/components/app-update-chip`.
- **The catalog** is owned by crucible pc 1 (source: `catalog/apps.json` in the crucible repo). It only changes when
  BookForge's release repo, file names or homes change; a release does not touch it.
- **Where releases live is the catalog's, not this repo's** (Owen, 2026-12-07: "i want this to be a configuration,
  not hardcoded"). `publish-update.js` hands release-app the catalog address and `bookforge`, and it publishes to
  every home the catalog gives BookForge. Moving off GitHub (Forgejo at git.owenmorgan.com, or a static
  `releases.json` on owenmorgan.com) is a catalog edit; installed copies follow at their next check. A static home's
  upload target is local config, never the catalog: see the app-updater README, §Homes.
- **The release repo** is public (`bookforge-releases`) because the source repo is private. It holds installers only.
- **A release is offered only once it is promoted.** Each release is first published as a *candidate*, which is a
  GitHub prerelease and invisible to the updater. Promoting clears the prerelease flag. Every installed BookForge
  older than it then shows the pulsing **Update** button the next time it starts (every start checks; there is no timer) or
  immediately from **Settings > Check for updates…**.
- **Every file is checked.** The release's `SHA256SUMS` lists each installer. The app refuses a download that does not
  match it.
- **Pressing Update** shows the notes, downloads, closes BookForge, installs, and reopens it. On Windows the new
  Setup runs silently behind a small "Updating BookForge … it will reopen by itself" window; on the Mac the new
  `.app` replaces the old one (the old one is put back if that fails) with a notification. A failed install starts
  the old copy again. The next start says how it went. The helper that runs is the *installed* copy's, so a change
  to it shows from the release after the one that ships it.

## The version

`version = <major>.<features>.<fixes>`, counted from the commits by `packaging/app-version.js` (@owen/app-updater's
`app-version`) and stamped into the build. Nobody edits it by hand (Owen, 2026-12-07: "they should be updated
automatically based on whether its a feature or a bug fix. the first number, the app version, can be changed when i
tell you we should iterate"):

- package.json's `"version"` is `"<major>.0.0"`; it changes only when Owen says to iterate, and that commit is N.0.0.
  BookForge became 2.0.0 on 2026-12-07, with Content Studio and Briefcase.
- After it, a commit whose subject starts `feat:` or `feat(<area>):` raises the middle number and zeroes the last;
  any other commit raises the last.

So:

- **Build every platform of one release from the same pushed commit.** A different commit is a different version.
- **Push before building.** `release-all.js` refuses a checkout that is not at `origin/main`.
- To check the version a checkout will build: `node packaging/app-version.js`.

## The normal release: one command on the Mac

The Mac builds **both** installers: the Mac DMG and the Windows Setup.

**Releases are unsigned for now** (Owen, 2026-12-09: "lets not sign/notarize the app right now. when im ready to
fully release to the world, then we'll sign. right now its just an app for me."). Apple's notarization wait was most
of a release's time. An installed BookForge updates itself without it, because the updater checks each file against
`SHA256SUMS` and never checks the signature, and a file it downloads carries no quarantine flag. A DMG downloaded
in a browser is blocked by macOS until it is opened with right-click > Open; that is accepted. When BookForge goes
to the world, add `--signed` and the release is signed and notarized as described under **Signing the Mac app**.

1. **On the PC:** commit and `git push`.
2. **Write release notes** (optional, Markdown). They are shown in the app's Update dialog.
3. **On the Mac,** in the release checkout:

   ```
   cd /Volumes/Callisto/Projects/BookForgeRelease
   node packaging/release-all.js --notes ~/notes.md           # publishes a candidate
   ```

   To run it from the PC instead (after the one-time build keychain setup below):

   ```
   ssh mac 'cd /Volumes/Callisto/Projects/BookForgeRelease && bash -lc "node packaging/release-all.js --notes ~/notes.md"'
   ```

   It fast-forwards to `origin/main` and runs `npm ci`. Then it builds the Mac DMG and the Windows Setup, and uploads
   both to `v<version>` as a candidate. With `--signed`, the Mac build also signs and notarizes, which adds Apple's
   wait (2-3 minutes usually, sometimes 10 or more).
4. **Try the candidate.** Install it from the release page, or keep it for the update test below.
5. **Promote it:**

   ```
   node packaging/publish-update.js --promote-only
   node packaging/check-update.js           # what an installed BookForge will see
   ```

   `check-update.js` reads the live catalog the way the app does and reports, for Windows and for the Mac, whether
   the release is offered and with which file. Add `--download` to also download both installers and check them
   against `SHA256SUMS`.

`release-all.js --promote` does steps 3 and 5 in one go. `--mac-only` and `--win-only` build only one platform.
`--signed` signs and notarizes the Mac app.

### Why a separate release checkout

Building for Windows replaces better-sqlite3's binary in that checkout's `node_modules` with the Windows build. In
`/Volumes/Callisto/Projects/BookForgeApp`, the checkout `electron:dev` runs from, that would break the next dev
launch. So releases are built in `/Volumes/Callisto/Projects/BookForgeRelease`, which is used for nothing else. Each
electron-builder run rebuilds the native modules for its own target, so Mac and Windows builds can follow each other
in any order there.

Making it, once:

```
git clone git@github-bookforge:telltaleatheist/bookforge.git /Volumes/Callisto/Projects/BookForgeRelease
cd /Volumes/Callisto/Projects/BookForgeRelease && npm ci
```

## Building on the PC instead

The PC can still build the Windows installer itself:

```
npm run package:win-x64                       # release/BookForge-Setup-v<version>.exe
node packaging/publish-update.js --win [--notes notes.md]
```

The Mac DMG must come from the Mac, because only a Mac can sign and notarize it: `npm run package:mac:signed`, then
`node packaging/publish-update.js --mac`. Both add to the same `v<version>` release, as long as both machines built the
same commit. Then promote as above.

## Signing the Mac app

Only `release-all.js --signed` (or `npm run package:mac:signed`) signs; normal releases are unsigned (above).

A DMG for download must be **signed** with the Developer ID Application certificate (team N7V7AT6CZ9) and
**notarized** by Apple. Without that, macOS blocks it when opened from a browser download. `npm run package:mac:signed`
(`BOOKFORGE_RELEASE=1`, `packaging/build-dmg.js`) does both, and refuses to build when it cannot notarize.

What it needs:

| what | where it lives |
|---|---|
| Developer ID Application identity (certificate + private key) | the Mac's login keychain, and a copy in the build keychain |
| `BOOKFORGE_NOTARIZE_ASP`: an app-specific password for the Apple ID | the same two keychains |

### At the Mac vs. over SSH

- **At the Mac** (Terminal, or a Claude session running in Owen's login session such as bookforge mac 1), the login
  keychain is unlocked. Signing and notarization read it directly.
- **Over SSH** (from the PC), the login keychain is **locked**. codesign fails with `errSecInternalComponent`, and the
  notarization password cannot be read (`RELEASE requires notarization, but its credentials are unavailable`).
  macOS does this on purpose for SSH sessions.

**The build keychain** makes SSH work: a separate keychain holding copies of the identity and the password, whose own
password is a file only Owen's account can read (`~/.config/bookforge/build-keychain.pass`). `build-dmg.js` unlocks it
and signs from it whenever it exists. Set it up **once, at the Mac, in Terminal** (macOS asks you to allow the
export of each private key):

```
cd /Volumes/Callisto/Projects/BookForgeRelease
bash packaging/setup-build-keychain.sh
```

Then any release build, over SSH or not, signs from `~/Library/Keychains/bookforge-build.keychain-db`. That
keychain locks itself again after two idle hours and on sleep, and the build unlocks it each time.

### When notarization fails with 401

`HTTP status code: 401. Invalid credentials` means Apple no longer accepts the app-specific password. It is revoked
whenever the Apple ID password changes, which is what happened on 2026-12-07.

1. Make a new one at appleid.apple.com > Sign-In and Security > App-Specific Passwords.
2. At the Mac, store it in the login keychain:
   `security add-generic-password -a <apple-id> -s BOOKFORGE_NOTARIZE_ASP -U -w <new password>`
3. If the build keychain exists, run `bash packaging/setup-build-keychain.sh` again to copy it there too.

The same re-run is needed when the Developer ID certificate is renewed.

## The Windows installer

- **It is not code-signed,** so Windows SmartScreen may warn on the first run of a downloaded Setup. An update
  installed by the app is not affected: the helper runs the Setup itself.
- **Built on either machine.** `packaging/package-win.js` fetches the Windows `mutool.exe` by name
  (`download-mupdf.js --platform win32`) and places the Visual C++ runtime beside it (`vendor/vc-runtime-x64`,
  README there). Off Windows, it also adds sharp's Windows binary. electron-builder fetches better-sqlite3's prebuilt
  Windows binary itself.
- The installer ships `bin/mutool.exe` and exactly the three runtime DLLs. Before 2026-12-07 it shipped every DLL
  lying in the PC's untracked `resources/bin`, including December 2025's llama and ggml files.

## Testing an update

The Update button can only be tested from a version that has it (0.1.3597 or later):

1. Install release N (the current one) and run it.
2. Commit anything, push, and release N+1 as a candidate.
3. Promote N+1.
4. In the running N: **Settings > Check for updates…**, then the pulsing **Update** button in the title bar. BookForge
   should close and reopen on N+1, with a notice saying it was updated.

Where to look when it does not:

| what | where |
|---|---|
| the updater's log, the helper's lines included | `<userData>/updates/update.log` (Windows `%APPDATA%\BookForge\updates`, Mac `~/Library/Application Support/BookForge/updates`) |
| what the helper reported | `<userData>/updates/result.json` (removed once the next start has read it) |
| the app's own log | lines starting `[app-update]` |

Copies that cannot update themselves say why instead of installing. A development run is one. So is a Mac copy
opened from its disk image or from a translocated path: move it to Applications and open it from there.

## Taking a release back

Mark it a prerelease again (`gh release edit v<version> --repo telltaleatheist/bookforge-releases --prerelease`).
The updater then stops offering it. The previous promoted release becomes the newest again, but copies that already
updated stay where they are: the updater only ever moves forward. To fix a bad release, release a newer one.

## Files

| file | does |
|---|---|
| `app-updater.json` | the app's catalog key and the catalog addresses, shipped in resources |
| `packaging/release-all.js` | both platforms from the Mac's release checkout |
| `packaging/publish-update.js` | upload one platform's installer to `v<version>`; `--promote-only` |
| `packaging/check-update.js` | the live release as an installed BookForge sees it |
| `packaging/setup-build-keychain.sh` | the one-time keychain that lets SSH builds sign |
| `packaging/build-dmg.js` | the Mac build: signing, notarization, the build keychain |
| `packaging/package-win.js` | the Windows build, on either machine |
| `packaging/publish-app.js` | a different thing: stable-named copies in the private repo for a download page |
