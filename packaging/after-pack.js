/**
 * electron-builder afterPack: removes another platform's native binaries from the
 * packed app.
 *
 * A Windows installer built on the Mac (docs/RELEASING.md) has sharp's Mac binary
 * in node_modules beside the Windows one package-win.js adds, and both would ship.
 * It is removed here, after packing, rather than with a `win.files` exclusion
 * list: electron-builder reads a pattern list made only of exclusions as
 * "everything but these", and a Windows build made that way packed the whole
 * checkout (tools/, src/, the Angular cache) into app.asar.
 */
const fs = require('fs');
const path = require('path');

/** sharp's per-platform packages that belong to no target but `platform`. */
const FOREIGN = {
  win32: /^sharp-(libvips-)?(darwin|linux|linuxmusl)-/,
  darwin: /^sharp-(libvips-)?(win32|linux|linuxmusl)-/,
  linux: /^sharp-(libvips-)?(win32|darwin)-/,
};

exports.default = async function afterPack(context) {
  const platform = context.electronPlatformName;
  const foreign = FOREIGN[platform];
  if (!foreign) return;
  const resources = platform === 'darwin'
    ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
    : path.join(context.appOutDir, 'resources');
  const img = path.join(resources, 'app.asar.unpacked', 'node_modules', '@img');
  if (!fs.existsSync(img)) return;
  for (const name of fs.readdirSync(img)) {
    if (foreign.test(name)) {
      fs.rmSync(path.join(img, name), { recursive: true, force: true });
      console.log(`  • after-pack: removed @img/${name} (not a ${platform} binary)`);
    }
  }
};
