#!/usr/bin/env node
/**
 * BookForge's version, counted from its commits by @owen/app-updater's
 * app-version (the same counter every app of Owen's uses):
 *
 *   version = <major>.<features>.<fixes>
 *
 * - major is package.json's "version" ("N.0.0"), changed only when Owen says
 *   to iterate; the commit that sets it is N.0.0.
 * - After it, a commit whose subject starts "feat:" or "feat(<area>):" raises
 *   the middle number and zeroes the last; any other commit raises the last.
 *
 * Owen, 2026-12-07: "i dont change the numbers by hand. they should be updated
 * automatically based on whether its a feature or a bug fix. the first number,
 * the app version, can be changed when i tell you we should iterate".
 *
 * A build from a copy with no git (deploy/bookshelf-server/deploy-nas.sh's
 * archive stage) is handed its version in BOOKFORGE_VERSION by the script that
 * cut the copy. Otherwise there is no fallback: no git, a shallow clone, or a
 * "version" that is not N.0.0 stops the build by name.
 *
 * Stamped into electron-builder via extraMetadata.version (build-dmg.js,
 * run-builder.js, package-win.js); app.getVersion() returns it at run time.
 */
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TOOL = path.join(ROOT, 'node_modules', '@owen', 'app-updater', 'bin', 'app-version.mjs');

function computeVersion() {
  const given = process.env.BOOKFORGE_VERSION?.trim();
  if (given) {
    if (!/^\d+\.\d+\.\d+$/.test(given)) throw new Error(`BOOKFORGE_VERSION is "${given}", not X.Y.Z`);
    return given;
  }
  try {
    return execFileSync(process.execPath, [TOOL, ROOT], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (err) {
    throw new Error(String(err.stderr || err.message).trim());
  }
}

module.exports = { computeVersion };

// CLI: `node packaging/app-version.js` prints the version.
if (require.main === module) {
  try {
    process.stdout.write(computeVersion() + '\n');
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  }
}
