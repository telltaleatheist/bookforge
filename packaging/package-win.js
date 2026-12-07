#!/usr/bin/env node
/**
 * One-command Windows packaging → NSIS installer.
 *
 * Wraps the whole win build so `npm run package:win-x64` just works. Produces the
 * NSIS installer in release/ (BookForge-Setup-v<ver>.exe) using the
 * `build.win.target: nsis` config in package.json.
 *
 * ── PHASE 6: IT NO LONGER RESOLVES AN ebook2audiobook CHECKOUT ──────────────
 *
 * It used to do two things before running the pipeline, and both were about a
 * payload that is gone (see packaging/stage-resources.js):
 *
 *   EBOOK2AUDIOBOOK_PATH   found a checkout by looking for `app.py` + `lib`, and
 *                          HARD-FAILED the build when it could not. Nothing is
 *                          staged from a checkout any more, so this made every
 *                          Windows build depend on a directory the installer
 *                          never carried.
 *   BOOKFORGE_SEED_PYTHON  derived `<e2a>/python_env/python.exe` to seed the
 *                          default XTTS voice. XTTS left on 2026-09-05 and the
 *                          seeding step went with it.
 *
 * The tools Python environment a packaged BookForge runs is downloaded from a
 * GitHub release on first run and unpacked into `<userData>/runtime/tools-env`
 * (electron/tools-env-bootstrap.ts). The installer ships no Python at all.
 */

const { execSync } = require('child_process');
const path = require('path');
const { guardPackageJson } = require('./pkg-guard');
const { buildVendoredFoundry } = require('./foundry-guard');

const repoRoot = path.resolve(__dirname, '..');

// electron-builder (the last pipeline step) can rewrite the source package.json
// in place (see pkg-guard.js).
buildVendoredFoundry('package-win');
guardPackageJson('package-win');

function fail(msg) {
  console.error(`\n[package-win] ${msg}\n`);
  process.exit(1);
}

/*
 * OFF WINDOWS (the Mac, docs/RELEASING.md), the app's own native code must be
 * the Windows build while the build TOOLS stay the Mac's. `npm ci --os=win32`
 * would swap both (esbuild then refuses to run), so the checkout is installed
 * normally and only sharp's Windows binary, a separate npm package, is added
 * here at the version sharp asks for. better-sqlite3 needs nothing: electron-
 * builder fetches its prebuilt Windows binary for the target Electron.
 */
function addWindowsNativeBinaries() {
  if (process.platform === 'win32') return;
  const fs = require('fs');
  const sharpPkg = require(path.join(repoRoot, 'node_modules', 'sharp', 'package.json'));
  const want = (sharpPkg.optionalDependencies || {})['@img/sharp-win32-x64'];
  if (!want) fail(`sharp ${sharpPkg.version} names no @img/sharp-win32-x64 version`);
  const dest = path.join(repoRoot, 'node_modules', '@img', 'sharp-win32-x64');
  const have = fs.existsSync(path.join(dest, 'package.json')) ? require(path.join(dest, 'package.json')).version : null;
  if (have === want) return;
  console.log(`\n[package-win] adding @img/sharp-win32-x64@${want} (Windows build of sharp)`);
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'sharp-win-'));
  try {
    const tgz = execSync(`npm pack @img/sharp-win32-x64@${want} --silent`, { cwd: tmp, encoding: 'utf8' }).trim().split('\n').pop();
    fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(dest, { recursive: true });
    execSync(`tar -xzf "${path.join(tmp, tgz)}" -C "${dest}" --strip-components=1`, { stdio: 'inherit' });
  } catch (err) {
    fail(`could not add @img/sharp-win32-x64@${want}: ${err.message}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
addWindowsNativeBinaries();

// ── Pipeline ─────────────────────────────────────────────────────────────────
// The final step builds the NSIS installer directly (build.win.target = nsis),
// replacing the former --dir + Inno Setup steps.
//
// It runs on the Mac too (docs/RELEASING.md): mutool.exe is asked for by name,
// and electron-builder fetches the Windows builds of the native modules.
const steps = [
  'node scripts/download-mupdf.js --platform win32',
  'npm run stage:packaging:seed',
  'npm run build:electron',
  'npm run build:prod',
  // Auto-version (git commit count) via extraMetadata — no manual package.json bump.
  `npx electron-builder --win --x64 -c.extraMetadata.version=${require('./app-version').computeVersion()}`,
];

/*
 * HOW LONG EACH STEP TOOK, printed at the end (Owen, 2026-11-11: the Windows
 * package took about ten minutes against much less on the Mac). The same day
 * the renderer-only packages left `dependencies`, which took the installer from
 * 18,600 loose files to roughly a third of that; this table is how the next slow step is
 * found by reading rather than guessing.
 */
const took = [];
const clock = (ms) => `${Math.floor(ms / 60000)}m ${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')}s`;
for (const cmd of steps) {
  console.log(`\n[package-win] $ ${cmd}`);
  const started = Date.now();
  try {
    execSync(cmd, { cwd: repoRoot, stdio: 'inherit', env: process.env });
  } catch (err) {
    fail(`Step failed after ${clock(Date.now() - started)}: ${cmd}\n${err.message}`);
  }
  took.push({ cmd, ms: Date.now() - started });
}

console.log('\n[package-win] Step times:');
for (const { cmd, ms } of took) {
  // The builder's command carries the version flag; its first three words name it.
  console.log(`  ${clock(ms).padStart(7)}  ${cmd.split(' ').slice(0, 3).join(' ')}`);
}
console.log(`  ${clock(took.reduce((sum, step) => sum + step.ms, 0)).padStart(7)}  total`);
console.log(`\n[package-win] Done — NSIS installer in release/ (BookForge-Setup-v${require('./app-version').computeVersion()}.exe).`);
