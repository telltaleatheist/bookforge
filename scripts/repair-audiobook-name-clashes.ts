/**
 * REPAIR: a render that shares its filename with another audiobook of the same
 * book is renamed after its voice, the way a render filed today is named.
 *
 * The Bookshelf app knows an audiobook by `<projectId>/<filename>`, blind to
 * the folder, so a render in output/ named like the professional recording in
 * archive/ is that recording to the phone. Until 2026-12-15 every door checked
 * only its own folder, and six Deathstalker books were filed that way. New
 * renders can no longer be (manifest-service.audiobookFileNames); this fixes the
 * ones already on disk, and any an older app finishes.
 *
 * Only the RENDER moves (outputs.audiobook, professionallyRead false, under
 * output/); a recording keeps its name, its id and its listening position.
 * Nothing is deleted. The files sharing the m4b's name (.vtt, .cover.jpg,
 * .sidecars.json) move with it, the manifest is updated under the cross-machine
 * lock, and the sidecar binding is rewritten for the new path.
 *
 *   npx esbuild scripts/repair-audiobook-name-clashes.ts --bundle --platform=node \
 *     --format=cjs --outfile=<scratch>/repair.cjs
 *   node <scratch>/repair.cjs <library root>            # dry run: lists what it would do
 *   node <scratch>/repair.cjs <library root> --apply
 */
import * as fs from 'fs';
import * as path from 'path';

import * as ms from '../electron/manifest-service';
import { renderBesideRecordingFilename, renderLabel } from '../electron/audiobook-variant-filing';
import { renameWithRetry } from '../electron/fs-retry';
import { regenerateBoundSidecars } from '../electron/sidecar-migration';

const [libraryRoot, flag] = process.argv.slice(2);
if (!libraryRoot) {
  console.error('usage: repair.cjs <library root> [--apply]');
  process.exit(2);
}
const apply = flag === '--apply';
ms.setLibraryBasePath(libraryRoot);

/** The engine and voice the book's newest narration session records, if it predates the render. */
function sessionVoice(projectDir: string, renderMtime: number): { engine?: string; voice?: string } {
  const root = path.join(projectDir, 'stages', '03-tts', 'sessions');
  let best: { at: number; engine?: string; voice?: string } | null = null;
  const walk = (dir: string, depth: number): void => {
    if (depth > 4) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name === 'session-state.json') {
        try {
          const at = fs.statSync(p).mtimeMs;
          if (at > renderMtime) continue; // written after the render: not its session
          const s = JSON.parse(fs.readFileSync(p, 'utf8'));
          const voice = (typeof s.higgs_voice === 'string' && s.higgs_voice) || s.fine_tuned || undefined;
          if (!best || at > best.at) best = { at, engine: s.tts_engine, voice };
        } catch { /* an unreadable session names nothing */ }
      }
    }
  };
  walk(root, 0);
  return best ?? {};
}

async function main(): Promise<void> {
  const projectsDir = ms.getProjectsPath();
  let found = 0;
  for (const projectId of fs.readdirSync(projectsDir).sort()) {
    const got = await ms.getManifest(projectId);
    if (!got.success || !got.manifest) continue;
    const mf = got.manifest;
    const ab = mf.outputs?.audiobook;
    if (!ab?.path || ab.professionallyRead === true || !ab.path.startsWith('output/')) continue;
    const name = ab.path.split('/').pop()!;
    if (!ms.audiobookFileNames(mf, ab.path).has(name.toLowerCase())) continue;
    found++;

    const projectDir = ms.getProjectPath(projectId);
    const oldAbs = path.join(projectDir, ...ab.path.split('/'));
    if (!fs.existsSync(oldAbs)) {
      console.log(`${projectId}: ${ab.path} is recorded but not on disk; left alone.`);
      continue;
    }
    const { engine, voice: sessVoice } = sessionVoice(projectDir, fs.statSync(oldAbs).mtimeMs);
    const voice = sessVoice || mf.metadata?.audiobook?.narrator || 'AI reading';
    const label = ab.label || renderLabel(engine, sessVoice) || voice;
    const newName = renderBesideRecordingFilename(name, voice);
    const outDir = path.dirname(oldAbs);
    if (ms.audiobookFileNames(mf).has(newName.toLowerCase()) || fs.existsSync(path.join(outDir, newName))) {
      console.log(`${projectId}: ${newName} is taken too; left alone, rename it by hand.`);
      continue;
    }
    const moves = fs.readdirSync(outDir)
      .filter((f) => f === name || f.startsWith(`${name}.`))
      .map((f) => [f, newName + f.slice(name.length)] as const);
    console.log(`${projectId}: ${name} -> ${newName}  [${label}]`);
    for (const [from, to] of moves) if (from !== name) console.log(`    ${from} -> ${to}`);
    if (!apply) continue;

    for (const [from, to] of moves) await renameWithRetry(path.join(outDir, from), path.join(outDir, to));
    const newRel = `output/${newName}`;
    const saved = await ms.modifyManifest(projectId, (m) => {
      const listed = ms.getVariants(m).variants;
      m.variants = listed.map((v) => (v.kind === 'audiobook' && v.path === ab.path
        ? { ...v, path: newRel, descriptor: v.descriptor || label }
        : v));
      m.outputs!.audiobook = { ...m.outputs!.audiobook!, path: newRel, label };
    });
    if (!saved.success) {
      for (const [from, to] of moves) await renameWithRetry(path.join(outDir, to), path.join(outDir, from));
      console.log(`    manifest not saved (${saved.error}); the files were moved back.`);
      continue;
    }
    const bound = await regenerateBoundSidecars(path.join(outDir, newName));
    console.log(`    done; sidecars: ${bound ? JSON.stringify({ vtt: bound.vtt?.action, cover: bound.cover?.action }) : 'not rebound'}`);
  }
  console.log(`${found} render(s) sharing a name with another audiobook${apply ? '' : ' (dry run; --apply to rename)'}.`);
}

void main();
