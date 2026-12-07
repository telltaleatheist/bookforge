#!/usr/bin/env node
/**
 * publish-update.js — put a built BookForge where its updater finds it.
 *
 * The updater (@owen/app-updater, electron/update/app-self-update.ts) reads the
 * catalog at https://owenmorgan.com/apps/catalog.json, whose BookForge entry
 * names the public release repo and these file names:
 *
 *   windows    BookForge-Setup-v<version>.exe       (package.json build.nsis.artifactName)
 *   mac-arm64  BookForge-v<version>-mac-arm64.dmg   (build.dmg.artifactName)
 *   linux      BookForge-v<version>-x86_64.AppImage (build.appImage.artifactName)
 *
 * Each machine publishes the platform it built to the same tag, v<version>
 * (version = app-version.js, the one stamped into the build). The first creates
 * the release as a CANDIDATE (a prerelease, which no updater takes); each adds
 * its file and SHA256SUMS line. Promote it once every platform is up and
 * tested, and every BookForge then offers it:
 *
 *   node packaging/publish-update.js --win [--notes notes.md] [--promote]
 *   node packaging/publish-update.js --mac [--notes notes.md] [--promote]
 *   node packaging/publish-update.js --promote-only            # promote v<version>
 *
 * packaging/publish-app.js is a different thing: the stable-named copies a
 * download page links to. Uses the `gh` CLI and its login.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const { computeVersion } = require('./app-version');

const ROOT = path.join(__dirname, '..');
const REPO = process.env.BOOKFORGE_UPDATE_REPO || 'telltaleatheist/bookforge-releases';
const VERSION = computeVersion();
const TAG = `v${VERSION}`;
const RELEASE_DIR = path.join(ROOT, 'release');

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const valueOf = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };

function fail(message) {
  console.error(`[publish-update] ${message}`);
  process.exit(1);
}

const tool = path.join(path.dirname(require.resolve('@owen/app-updater/package.json')), 'bin', 'release-app.mjs');

if (has('--promote-only')) {
  execFileSync(process.execPath, [tool, 'promote', '--repo', REPO, '--tag', TAG], { stdio: 'inherit' });
  process.exit(0);
}

const which = has('--win') ? 'win' : has('--mac') ? 'mac' : has('--linux') ? 'linux' : null;
if (!which) fail('say --win, --mac or --linux (or --promote-only)');

const wanted = {
  win: [`BookForge-Setup-v${VERSION}.exe`],
  mac: [`BookForge-v${VERSION}-mac-arm64.dmg`, `BookForge-v${VERSION}-mac-x64.dmg`],
  linux: [`BookForge-v${VERSION}-x86_64.AppImage`],
}[which];
const files = wanted.map((n) => path.join(RELEASE_DIR, n)).filter((f) => fs.existsSync(f));
if (files.length === 0) {
  fail(`no ${wanted.join(' or ')} in ${RELEASE_DIR}. Build ${VERSION} first (the version is the commit count, so build and publish from the same commit).`);
}

const toolArgs = ['publish', '--repo', REPO, '--tag', TAG];
if (valueOf('--notes')) toolArgs.push('--notes', valueOf('--notes'));
if (has('--promote')) toolArgs.push('--promote');
console.log(`[publish-update] ${files.map((f) => path.basename(f)).join(', ')} -> ${REPO} ${TAG}`);
execFileSync(process.execPath, [tool, ...toolArgs, ...files], { stdio: 'inherit' });
