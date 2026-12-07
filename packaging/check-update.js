#!/usr/bin/env node
/**
 * check-update.js — see a release the way an installed BookForge will.
 *
 * Reads the live catalog (app-updater.json's addresses) with @owen/app-updater
 * itself, posing as the version before the newest release, once per platform
 * that is released: does the updater find the release, and the right file,
 * with a SHA256SUMS line? With --download it also downloads each file and
 * checks it against that line (about 350 MB).
 *
 *   node packaging/check-update.js              # after --promote-only
 *   node packaging/check-update.js --download
 *
 * A candidate (not yet promoted) is invisible to the updater, which is the
 * point of a candidate; this reports it as "not offered" and says so.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const PLATFORMS = [
  { platform: 'win32', arch: 'x64', label: 'Windows' },
  { platform: 'darwin', arch: 'arm64', label: 'Mac (Apple silicon)' },
];

async function main() {
  const { AppUpdater, loadCatalog, appEntry, findLatest } = await import('@owen/app-updater');
  const settings = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'app-updater.json'), 'utf8'));
  const download = process.argv.includes('--download');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-check-update-'));
  let bad = 0;
  try {
    const loaded = await loadCatalog(settings.catalogs, path.join(dir, 'catalog.json'));
    const app = appEntry(loaded.catalog, settings.app, loaded.from);
    console.log(`catalog: ${loaded.from} (revision ${loaded.catalog.revision}) -> ${app.repo}`);
    for (const f of loaded.failures) console.log(`  (an address failed first: ${f})`);

    const newest = await findLatest(loaded.catalog.homes, app, { platform: 'win32', arch: 'x64' });
    if (!newest.release) {
      console.log('No promoted release with a Windows installer and SHA256SUMS. Promote one with: node packaging/publish-update.js --promote-only');
      process.exit(1);
    }
    const v = newest.release.version;
    const before = `${v.major}.${v.minor}.${Math.max(0, v.patch - 1)}`;
    console.log(`newest promoted release: ${newest.release.tag} (checking as ${before})`);

    for (const p of PLATFORMS) {
      const u = new AppUpdater({
        settings, currentVersion: before, dir: path.join(dir, p.platform), platform: p.platform, arch: p.arch,
        target: { kind: 'unsupported', reason: 'a check, not an install' }, quit: () => {},
      });
      const c = await u.check();
      if (!c.release) {
        bad++;
        console.log(`  ${p.label}: NOT offered${c.skipped ? ` (${c.skipped.tag}: ${c.skipped.reason})` : ''}`);
        continue;
      }
      let line = `  ${p.label}: offered ${c.release.tag}, ${c.release.file.name}`;
      if (download) {
        await u.download(c.release);
        line += ', downloaded and matches SHA256SUMS';
      }
      console.log(line);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (bad) process.exit(1);
}

main().catch((err) => {
  console.error(`check-update: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
