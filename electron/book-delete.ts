/**
 * book-delete — deleting a book deletes its Foundry projects too (one per version
 * opened in Foundry since BF-18), deleting a version deletes the project made from
 * it, and either forgets what was cached about what went.
 *
 * Until 2026-11-08 a book delete was `manifestService.deleteProject`: the book's
 * folder under `projects/` went to the library's trash and nothing else moved.
 * A book imported through Foundry keeps the file the user imported, the working
 * copy and every edit made in the Foundry window in its Foundry project
 * (`<library>/foundry/projects/<key>`), and that stayed behind. Foundry's own
 * Home went on listing it, its recents kept their rows, and importing the same
 * file again landed on the same content-keyed folder with the old work still in
 * it. The confirmation had promised "the file you imported, your working copy
 * and every edit recorded against it".
 *
 * FOUNDRY FIRST, THROUGH FOUNDRY'S OWN DOOR (`deleteProjectFolder`), because it
 * is the half that can refuse: a job writing into the project, or a file some
 * other process holds open. A refusal is Foundry's sentence, and nothing has been
 * deleted when the person reads it. The book's own folder can only fail to MOVE,
 * and library-trash.ts finishes that delete behind a note rather than refusing.
 *
 * THE CACHES ARE THE DELETE'S TO CLEAR. `derivation-cache.json` and
 * `duration-cache.json` key facts by absolute path, and nothing ever removed an
 * entry for a file that had been deleted: the derivation cache only drops
 * entries when it outgrows its limit, and the duration cache never does. The
 * delete knows exactly which trees went, so it forgets what is under them. No
 * sweep: a sweep would be a second owner guessing what the first already knew.
 *
 * Studio's delete (`manifest:delete`) and the Bookshelf's (`DELETE /api/project`)
 * both come here. Main hands in the doors this needs at startup
 * (`setBookDeleteDoors`), which keeps this module free of the window, the mount
 * and the Bookshelf server, and lets tools/test-book-delete.js run it against a
 * real temp library.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as manifestService from './manifest-service';
import { forgetDerivedUnder } from './derivation-cache';
import { planVersionDelete } from './foundry-version-projects';

/** What a book delete needs from outside this module, handed in once by main. */
export interface BookDeleteDoors {
  /** `<library>/foundry/projects`, where a manifest's `foundryProjects[].dir` keys live. */
  foundryProjectsDir(): string;
  /** Foundry's own project delete (foundry-core `deleteProjectFolder`): its sentence on success, a throw on refusal. */
  deleteFoundryProject(dir: string): Promise<string>;
  /** Forget the Bookshelf's remembered durations for every file under these folders. */
  forgetDurationsUnder(dirs: readonly string[]): void;
}

let doors: BookDeleteDoors | null = null;

export function setBookDeleteDoors(handed: BookDeleteDoors): void {
  doors = handed;
}

function requireDoors(): BookDeleteDoors {
  if (doors === null) {
    throw new Error('A book was deleted before main handed book-delete its doors (setBookDeleteDoors in electron/main.ts).');
  }
  return doors;
}

/**
 * The book's Foundry project folders — one per version opened in Foundry
 * (BF-18) — or none.
 *
 * A book with no manifest (an article, an old project) has no Foundry project. A
 * manifest that will not parse is refused by name rather than read as "none":
 * deleting the book anyway is exactly how a Foundry project gets orphaned, and
 * the file is something a person can repair.
 */
async function foundryProjectsOf(projectId: string): Promise<string[]> {
  if (!fs.existsSync(manifestService.getManifestPath(projectId))) return [];
  let keys: string[];
  try {
    keys = (await manifestService.readFoundryProjects(manifestService.getProjectPath(projectId)))
      .map((e) => e.dir);
  } catch (err) {
    throw new Error(
      `${manifestService.getManifestPath(projectId)} could not be read (${(err as Error).message}), so `
      + 'which Foundry projects belong to this book is unknown. Nothing was deleted: deleting the '
      + 'book alone would leave its Foundry projects behind. Repair or remove that file, then delete again.',
    );
  }
  const root = requireDoors().foundryProjectsDir();
  return keys.map((key) => path.join(root, key));
}

/** What the confirmation says goes, beyond the book's own folder: every Foundry project still on disk. */
export async function describeBookDelete(projectId: string): Promise<{ foundryDirs: string[] }> {
  return { foundryDirs: (await foundryProjectsOf(projectId)).filter((dir) => fs.existsSync(dir)) };
}

/**
 * Delete these Foundry projects through Foundry's own door, in order, stopping
 * at the first refusal. Answers the ones that are gone now (deleted here, or
 * already absent) and the refusal, if there was one — Foundry's sentence.
 */
async function deleteFoundryProjects(
  dirs: readonly string[],
  who: string,
): Promise<{ gone: string[]; refusal: string | null }> {
  const handed = requireDoors();
  const gone: string[] = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      // The record names a project that is not there: nothing on that side to delete.
      console.log(`[book-delete] ${who}'s Foundry project ${dir} is already gone.`);
      gone.push(dir);
      continue;
    }
    try {
      console.log(`[book-delete] ${await handed.deleteFoundryProject(dir)}`);
      gone.push(dir);
    } catch (err) {
      return { gone, refusal: (err as Error).message };
    }
  }
  return { gone, refusal: null };
}

/** Delete a book: all its Foundry projects first, then its own folder, then what was cached about any of them. */
export async function deleteBook(
  projectId: string,
): Promise<{ success: boolean; error?: string; note?: string }> {
  const handed = requireDoors();
  const projectDir = manifestService.getProjectPath(projectId);
  if (!fs.existsSync(projectDir)) {
    return { success: false, error: `Project not found: ${projectId}` };
  }
  let foundryDirs: string[];
  try {
    foundryDirs = await foundryProjectsOf(projectId);
  } catch (err) {
    return { success: false, error: (err as Error).message };
  }

  const deleted = await deleteFoundryProjects(foundryDirs, projectId);
  if (deleted.refusal !== null) {
    // Projects deleted before the refusal are gone, so the book stops listing
    // them; the book itself and every project after the refusal stay.
    if (deleted.gone.length > 0) {
      await manifestService.forgetFoundryProjects(projectDir, deleted.gone.map((d) => path.basename(d)))
        .catch((err) => console.error(`[book-delete] ${(err as Error).message}`));
      forgetCaches(deleted.gone);
    }
    return {
      success: false,
      error: deleted.gone.length === 0
        ? deleted.refusal
        : `${deleted.refusal} (${deleted.gone.length} of its ${foundryDirs.length} Foundry projects `
          + 'were deleted before that; the book and the rest are untouched.)',
    };
  }

  const discarded = await manifestService.deleteProject(projectId);
  if (!discarded.success) {
    return {
      success: false,
      error: foundryDirs.length === 0
        ? discarded.error
        : `Its Foundry project${foundryDirs.length === 1 ? ' was' : 's were'} deleted, but the book's own folder was not: ${discarded.error}`,
    };
  }

  forgetCaches([projectDir, ...foundryDirs]);
  return discarded;

  function forgetCaches(gone: string[]): void {
    for (const dir of gone) forgetDerivedUnder(dir);
    handed.forgetDurationsUnder(gone);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Deleting ONE VERSION deletes the Foundry project made from it (BF-18)
// ─────────────────────────────────────────────────────────────────────────────
//
// Owen, 2026-12-13: "if i delete an epub, it should delete the file. if i upload
// a new one, it should upload the new one." A version's Foundry project holds
// the copy of its file Foundry imported and every edit made in the window; left
// behind, it is what the book went on opening after the version was gone.
//
// `variant:delete` (electron/main.ts) owns the version's own records and bytes;
// this is the Foundry half, run FIRST because it is the half that can refuse.
// What goes is `planVersionDelete`: the projects made from the version, and the
// export versions on loan from them (their `final/` files die with the project,
// so they go too, and the confirmation names them).

/** What the version-delete confirmation names beyond the version's own file. */
export interface VersionDeleteDescription {
  /** Foundry project folders that go, those still on disk. */
  foundryDirs: string[];
  /** Other versions that go with it: exports on loan from those projects. */
  alsoVersions: { id: string; title: string }[];
}

async function planFor(projectId: string, variantId: string): Promise<{
  variantIds: string[];
  projectKeys: string[];
  titles: Map<string, string>;
}> {
  const got = await manifestService.getManifest(projectId);
  if (!got.success || !got.manifest) {
    throw new Error(
      `${projectId} could not be read (${got.error || 'no reason given'}), so what deleting this `
      + 'version takes with it in Foundry is unknown. Nothing was deleted.');
  }
  const versions = manifestService.getVariants(got.manifest).variants;
  const plan = planVersionDelete(versions, got.manifest.foundryProjects, variantId);
  const titles = new Map(versions.map((v) => [
    v.id,
    (v.metadata?.title || '').trim() || v.path.split('/').pop() || v.id,
  ]));
  return { ...plan, titles };
}

/** What deleting this version takes in Foundry, for the confirmation. */
export async function describeVersionDelete(
  projectId: string,
  variantId: string,
): Promise<VersionDeleteDescription> {
  const plan = await planFor(projectId, variantId);
  const root = requireDoors().foundryProjectsDir();
  return {
    foundryDirs: plan.projectKeys.map((k) => path.join(root, k)).filter((d) => fs.existsSync(d)),
    alsoVersions: plan.variantIds.slice(1).map((id) => ({ id, title: plan.titles.get(id) ?? id })),
  };
}

/**
 * Delete the Foundry projects made from this version, through Foundry's door,
 * and drop them from the book's list. Answers the version ids the caller must
 * remove (the version itself first, then the exports on loan from those
 * projects), or Foundry's refusal.
 *
 * On a refusal the projects already deleted are dropped from the list (they are
 * gone; listing them would deep-link a missing folder) and nothing else moves.
 */
export async function withdrawVersionFoundryProjects(
  projectId: string,
  variantId: string,
): Promise<{ variantIds: string[]; refusal: string | null }> {
  const plan = await planFor(projectId, variantId);
  if (plan.projectKeys.length === 0) return { variantIds: plan.variantIds, refusal: null };
  const root = requireDoors().foundryProjectsDir();
  const projectDir = manifestService.getProjectPath(projectId);
  const deleted = await deleteFoundryProjects(plan.projectKeys.map((k) => path.join(root, k)), projectId);
  if (deleted.gone.length > 0) {
    await manifestService.forgetFoundryProjects(projectDir, deleted.gone.map((d) => path.basename(d)));
    for (const dir of deleted.gone) forgetDerivedUnder(dir);
    requireDoors().forgetDurationsUnder(deleted.gone);
  }
  return { variantIds: plan.variantIds, refusal: deleted.refusal };
}
