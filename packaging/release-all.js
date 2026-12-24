#!/usr/bin/env node
/**
 * release-all.js — build and publish BookForge for Mac AND Windows, from the Mac.
 *
 *   node packaging/release-all.js [--notes notes.md] [--promote] [--mac-only | --win-only] [--signed]
 *
 * Runs in the Mac's RELEASE checkout (/Volumes/Callisto/Projects/BookForgeRelease),
 * never in the everyday one: building for Windows swaps better-sqlite3's binary in
 * node_modules for the Windows one, which would break the next `electron:dev` there.
 * Works over SSH from the PC once packaging/setup-build-keychain.sh has been run at
 * the Mac. docs/RELEASING.md has the whole procedure.
 *
 * 1. The checkout must be clean and at origin/main: the version is counted from the commits,
 *    and both installers must be built from the same, pushed commit.
 * 2. npm ci.
 * 3. The Mac DMG, UNSIGNED by default (package:mac). Owen, 2026-12-09: "lets not sign/notarize
 *    the app right now. when im ready to fully release to the world, then we'll sign." Notarization
 *    is most of a release's time, and the installed app updates itself without it (the updater
 *    checks SHA256SUMS, not the signature). --signed builds the signed, notarized DMG
 *    (package:mac:signed) for the release to the world.
 * 4. The Windows installer (package-win.js, which runs off Windows too).
 * 5. Both uploaded to v<version> on bookforge-releases as a candidate.
 * 6. With --promote, promoted, and checked the way an installed BookForge sees it.
 *    Without it, promote later with: node packaging/publish-update.js --promote-only
 */
const { execSync } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const valueOf = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };

function fail(message) {
  console.error(`\n[release-all] ${message}\n`);
  process.exit(1);
}

function run(cmd, env = {}) {
  console.log(`\n[release-all] $ ${cmd}`);
  try {
    execSync(cmd, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } });
  } catch {
    fail(`failed: ${cmd}`);
  }
}

function out(cmd) {
  return execSync(cmd, { cwd: ROOT, encoding: 'utf8' }).trim();
}

if (process.platform !== 'darwin') fail('run this on the Mac: only a Mac builds the Mac app.');
const doMac = !has('--win-only');
const doWin = !has('--mac-only');
const signed = has('--signed');

run('git fetch --quiet origin');
const dirty = out('git status --porcelain --untracked-files=no');
if (dirty) fail(`the checkout has changes; a release is built from a pushed commit only:\n${dirty}`);
const head = out('git rev-parse HEAD');
const remote = out('git rev-parse origin/main');
if (head !== remote) {
  run('git merge --ff-only origin/main');
  if (out('git rev-parse HEAD') !== remote) fail('could not fast-forward to origin/main');
}
// npm ci first: the version is counted by the vendored @owen/app-updater, and the
// one installed may be older than the commit being released.
run('npm ci --no-audit --no-fund');
// And the book window's own copy: its main-process half compiles against foundry-app/node_modules, and the
// one there may hold an older foundry-core than the commit being released (2.12.0 stopped on it).
run('npm ci --no-audit --no-fund --prefix foundry-app');
const version = out('node packaging/app-version.js');
console.log(`\n[release-all] BookForge ${version} from ${out('git rev-parse --short HEAD')}`);

if (doMac) run(signed ? 'npm run package:mac:signed' : 'npm run package:mac');
if (doWin) run('node packaging/package-win.js');

const notes = valueOf('--notes') ? ` --notes "${path.resolve(valueOf('--notes'))}"` : '';
if (doMac) run(`node packaging/publish-update.js --mac${notes}`);
if (doWin) run(`node packaging/publish-update.js --win${notes}`);

if (has('--promote')) {
  run('node packaging/publish-update.js --promote-only');
  run('node packaging/check-update.js');
  console.log(`\n[release-all] ${version} is released. Installed copies show Update on their next start, or at once from the title bar's Check for updates.`);
} else {
  console.log(`\n[release-all] ${version} is a candidate: nobody is offered it yet. Try it, then: node packaging/publish-update.js --promote-only`);
}
