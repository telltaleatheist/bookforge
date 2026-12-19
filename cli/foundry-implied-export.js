/**
 * foundry-implied-export.js — the EPUB the app's Narrate makes for a book that lives in Foundry (BF-30).
 *
 * A book whose text work is done in Foundry has no recorded book EPUB: the app's Narrate asks Foundry to
 * export the step it was pressed on, into scratch (an "implied" export, filed nowhere), and narrates that
 * (main.ts `foundryNarrationTarget` → `impliedExportPathFor` → `foundryMount.exportEpubFromStep`). The CLI
 * had no such door, so it refused the book, and the only way through was `--input` on the archive
 * original — which still carries everything Foundry struck. Band of Brothers, 2026-12-19: a CLI render
 * narrated its Index and copyright page, Crucible voiced none of them, and assembly refused the book.
 *
 * So this is the same door, headless: Foundry hosted on BookForge's library exactly as `clean-step.js`
 * hosts it, the same Foundry project (`manifest-service.resolveBookFoundryDoor`, the door the version
 * row's Edit in Foundry opens), the same translation guard (`stepPressTranslationCheck`), the same
 * scratch name (`computeDescriptiveFilename` + `mintImpliedExportPath`) and Foundry's own
 * `exportEpubFromStep`. There is no press in a CLI, so the step is the one the Foundry project STANDS ON
 * (its ledger position), which is what a person standing on the book in Foundry means by it; it is
 * printed, so the run says which text it narrates.
 *
 * Hosting Foundry needs the electron stub (`node --require cli/electron-stub.js`), which every
 * bookforge-tts door already runs under.
 */
'use strict';
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const BF_DIST = path.join(REPO, 'dist', 'electron');
const FOUNDRY_DIST = path.join(REPO, 'node_modules', '@owen', 'foundry-core', 'dist');
const fdist = (rel) => require(path.join(FOUNDRY_DIST, rel));

let hosted = false;

/**
 * Foundry hosted on this library, once per process: `mountFoundry`'s facts with no window. The one
 * listener on `onExportLanded` hands each landing to the export awaiting its path, as the mount's own
 * fan-out does; without it the export is written and its caller is told nothing filed it.
 */
function hostFoundry(libraryRoot) {
  if (hosted) return;
  const hostRegistry = require(path.join(BF_DIST, 'crucible', 'host-registry.js'));
  hostRegistry.refreshHostCrucibleRegistry();
  const { app } = require('electron');
  fdist('node/platform.js').setPlatform({
    userDataDir: () => app.getPath('userData'),
    tempDir: () => app.getPath('temp'),
    broadcast: () => {},
    image: {
      createFromPath() { throw new Error('the CLI\'s Foundry export decodes no image'); },
      createFromBuffer() { throw new Error('the CLI\'s Foundry export decodes no image'); },
    },
  });
  fdist('node/host.js').recordHost({
    libraryDir: path.join(libraryRoot, 'foundry'),
    // Every landing this door asks for is unfiled, and an unfiled landing is never the host's shelf's.
    onExport: () => {},
    servers: () => hostRegistry.hostCrucibleServers(),
  });
  const mountWork = fdist('node/mount-work.js');
  fdist('node/job-queue.js').onExportLanded((landing) => mountWork.settleAwaitedExports(landing));
  hosted = true;
}

/** The ledger as `stepPressTranslationCheck` reads it (main.ts `readFoundryLedgerSteps`). */
function ledgerStepsLite(steps) {
  return steps
    .filter((s) => typeof s === 'object' && s !== null && typeof s.id === 'string' && typeof s.action === 'string')
    .map((s) => {
      const language = typeof s.params === 'object' && s.params !== null && typeof s.params.language === 'string'
        ? s.params.language : undefined;
      return {
        id: s.id,
        parent: typeof s.parent === 'string' ? s.parent : null,
        action: s.action,
        ...(typeof s.label === 'string' ? { label: s.label } : {}),
        ...(language === undefined ? {} : { language }),
      };
    });
}

/**
 * The implied export of a book's Foundry project, made now, or null when the book has no Foundry project.
 *
 * @param {string} projectDir  `{library}/projects/{slug}`
 * @param {object} manifestService  the compiled manifest-service, its library base already set
 * @returns {Promise<{ path: string, foundryProject: string, step: { id: string, label: string } } | null>}
 * @throws when the project's position cannot be exported, by Foundry's own sentence
 */
async function foundryImpliedExport(projectDir, manifestService) {
  const door = await manifestService.resolveBookFoundryDoor(projectDir);
  if (door.key === null) return null;
  const libraryRoot = path.dirname(path.dirname(projectDir));
  const foundryProject = path.join(libraryRoot, 'foundry', 'projects', door.key);
  if (!fs.existsSync(foundryProject)) {
    throw new Error(`${path.basename(projectDir)} claims Foundry project "${door.key}", and ${foundryProject} does not exist.`);
  }

  hostFoundry(libraryRoot);
  const { readManifest, ledgerOf, positionStepId } = fdist('node/projects.js');
  const stepId = await positionStepId(foundryProject);
  if (stepId === null) {
    throw new Error(`Foundry project ${door.key} stands on no step, so there is no text of it to narrate.`);
  }
  const steps = ledgerStepsLite(ledgerOf(await readManifest(foundryProject)).steps);
  const step = steps.find((s) => s.id === stepId);

  const { stepPressTranslationCheck } = require(path.join(BF_DIST, 'foundry-narrate-target.js'));
  const crossed = stepPressTranslationCheck(stepId, steps);
  if (crossed.kind === 'leaves-out-translations') {
    const into = crossed.languages.length > 0 ? ` (into ${crossed.languages.join(', ')})` : '';
    throw new Error(
      `Foundry project ${door.key} stands on "${crossed.pressedLabel}", a step from before this book was `
      + `translated${into}; an audiobook made from it would be in the untranslated language. Move the book `
      + 'in Foundry to the step you mean to hear, or pass --input with an EPUB exported from it.');
  }

  // The scratch the app writes its implied exports to, and the name it gives them (main.ts
  // `impliedExportPathFor`), stated here because narration-prep resolves its book before it states it.
  const { applyNarratorSessionsRoot } = require('./narrator-sessions-root.js');
  applyNarratorSessionsRoot(libraryRoot);
  const manifest = await manifestService.readProjectManifest(projectDir);
  const m = manifest.metadata || {};
  const fileName = manifestService.computeDescriptiveFilename(
    { title: m.title, author: m.author, year: m.year ? String(m.year) : undefined }, '.epub');
  const to = require(path.join(BF_DIST, 'narrator-paths.js')).mintImpliedExportPath(fileName);

  const landing = await fdist('node/mount-work.js').exportEpubFromStep(foundryProject, stepId, { to });
  if (landing.unfiled !== true) {
    throw new Error(
      `Foundry was asked to write ${to} and filed its export at ${landing.path} instead, so nothing was narrated.`);
  }
  return { path: landing.path, foundryProject, step: { id: stepId, label: step?.label ?? step?.action ?? stepId } };
}

module.exports = { foundryImpliedExport };
