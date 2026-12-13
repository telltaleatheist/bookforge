/**
 * foundry-version-projects — each version of a book has its own Foundry project.
 *
 * Owen, 2026-12-13 (BF-18): "i had a flawed epub in bookforge. i deleted it and
 * downloaded a cleaned, corrected epub. i opened it, and it pointed to the old
 * flawed one. if i delete an epub, it should delete the file. if i upload a new
 * one, it should upload the new one" — and, on Deathstalker Rebellion, "i opened
 * the pdf. it opened the pdf. then i hit open on the epub. it opened the pdf
 * again."
 *
 * The cause was ONE project per book (`manifest.foundryProject`), minted from
 * whichever version was opened first. `foundry-host:open` looked up that one key
 * and, for any file outside it, dropped the file and deep-linked the project — so
 * every Open after the first landed on the first version's project — and
 * deleting a version never touched it, so a book whose source version was gone
 * still opened a copy of the old file.
 *
 * THE RULING: Open on a version opens THAT version's own Foundry project, minted
 * the first time it is opened (the bare window imports the file and Foundry's
 * landing announcement records it for that version), deep-linked every time
 * after. Deleting a version deletes its project. This module holds the pure
 * rules over the list (`manifest.foundryProjects`); manifest-service writes it,
 * foundry-adopt records landings into it, main opens and deletes through it.
 *
 * ── Two versions with identical bytes ───────────────────────────────────────
 *
 * Foundry keys a project by the hash of the file it was made from, so importing
 * a second version whose bytes equal the first lands on the FIRST version's
 * project (and the landing re-fires naming the second file). An EPUB-born book
 * is exactly this on day one: its book EPUB is minted as a copy of the archive
 * original. The choice (BF-18): ONE KEY BELONGS TO ONE VERSION. The second
 * version's landing is refused by name and records nothing — Foundry has opened
 * the first version's project, which holds the same words, and the person is
 * told so. Sharing a key between two versions would make "delete a version,
 * delete its project" take the other version's project (and its edits) too, and
 * would leave every export from that project with two candidate parents.
 * Deleting the first version deletes the project; the next Open on the second
 * mints it afresh under the second.
 */
import type { FoundryProjectEntry, FoundryVariantSource, ProjectManifest } from './manifest-types';

/** The minimum of a version this module reads: its id, and where Foundry made it, if it did. */
export interface VersionLite {
  id: string;
  foundrySource?: Pick<FoundryVariantSource, 'projectKey'>;
}

/**
 * A project KEY, trimmed, or a refusal naming what is wrong with it.
 *
 * The key is a single folder name under `<library>/foundry/projects/`, and a
 * path is refused by name rather than trimmed into one: a caller holding an
 * absolute path has resolved the library root already, and storing the result is
 * what makes every record wrong the next time the library moves.
 */
export function requireFoundryProjectKey(key: string, forWhat: string): string {
  const trimmed = (key || '').trim();
  if (!trimmed) {
    throw new Error(
      `Cannot record a Foundry project for ${forWhat}: no project key was given. `
      + 'The key is the folder name under <library>/foundry/projects/.');
  }
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed === '.' || trimmed === '..') {
    throw new Error(
      `"${trimmed}" is not a Foundry project key — a key is a single folder name under `
      + '<library>/foundry/projects/, never a path. A path recorded here names a volume rather '
      + 'than a project, and stops being true when the library moves.');
  }
  return trimmed;
}

/**
 * THE MIGRATION: fold a manifest's old single `foundryProject` into the list,
 * in place. Answers whether it changed anything.
 *
 * Called by every manifest-service reader, so nothing downstream ever sees the
 * old shape, and by its writer, so the first write of a book drops the old key
 * from disk. Idempotent, and safe on a manifest that carries BOTH — which a
 * Syncthing-synced library can produce if an older build on the other machine
 * writes the old key after this one migrated: the old record is applied to the
 * list by the same rule a landing is (`withFoundryProjectEntry`), so it adds its
 * project, re-points its version, or is dropped with a line saying why.
 */
export function foldLegacyFoundryProject(manifest: ProjectManifest): boolean {
  const raw = manifest as unknown as { foundryProject?: unknown };
  if (!('foundryProject' in raw)) return false;
  const legacy = raw.foundryProject as { dir?: unknown; sourceVariantId?: unknown } | null | undefined;
  delete raw.foundryProject;
  const dir = legacy && typeof legacy.dir === 'string' ? legacy.dir.trim() : '';
  if (!dir) {
    console.warn(
      `[foundry-projects] ${manifest.projectId}: an old "foundryProject" record with no project `
      + 'key was dropped; it named no project to keep.');
    return true;
  }
  const source = legacy && typeof legacy.sourceVariantId === 'string' && legacy.sourceVariantId
    ? legacy.sourceVariantId
    : null;
  const applied = withFoundryProjectEntry(manifest.foundryProjects ?? [], dir, source);
  if (applied.outcome.kind === 'held') {
    console.warn(
      `[foundry-projects] ${manifest.projectId}: the old "foundryProject" record (${dir}, from `
      + `version ${source}) was dropped — that project already belongs to version `
      + `${applied.outcome.holder} of this book.`);
  }
  manifest.foundryProjects = applied.entries;
  return true;
}

/** What recording one (key, version) pair did to a book's list. */
export type FoundryEntryOutcome =
  /** The list already said exactly this. */
  | { kind: 'unchanged' }
  /** A new project for this version (or a new stray-file project). */
  | { kind: 'added' }
  /** This version had a different project, and now has this one. */
  | { kind: 'repointed'; previousKey: string }
  /** The project was listed as made from no version; it now names this one. */
  | { kind: 'named' }
  /** REFUSED: the project already belongs to another version of this book. */
  | { kind: 'held'; holder: string };

/**
 * Record that Foundry project `key` was made from `sourceVariantId` (or from no
 * version, null), by the rules this module's header states. Pure: answers the
 * next list and what changed, and never edits the list it was given.
 *
 * - the key is new: added; a non-null version that had another project is
 *   RE-POINTED to this one (Foundry's announcement is the authority — the user
 *   imported this version's file again and Foundry minted a different project
 *   for it, because the file's bytes changed);
 * - the key is listed for this very version: unchanged;
 * - the key is listed as made from no version and now names one: named;
 * - the key is listed for ANOTHER version: refused (`held`), list unchanged —
 *   two versions with identical bytes, see the header;
 * - the key is listed for a version and now arrives naming none (a stray file
 *   with that version's bytes): unchanged, because the project is that version's.
 */
export function withFoundryProjectEntry(
  entries: readonly FoundryProjectEntry[],
  key: string,
  sourceVariantId: string | null,
): { entries: FoundryProjectEntry[]; outcome: FoundryEntryOutcome } {
  const listed = entries.find((e) => e.dir === key);
  if (listed !== undefined) {
    const holder = listed.sourceVariantId ?? null;
    if (holder === sourceVariantId || sourceVariantId === null) {
      return { entries: [...entries], outcome: { kind: 'unchanged' } };
    }
    if (holder !== null) {
      return { entries: [...entries], outcome: { kind: 'held', holder } };
    }
    // Made from no version until now; it names one. Any other project that
    // version had is replaced, exactly as a re-point does below.
    const next = entries
      .filter((e) => e.dir === key || e.sourceVariantId !== sourceVariantId)
      .map((e) => (e.dir === key ? { dir: key, sourceVariantId } : e));
    return { entries: next, outcome: { kind: 'named' } };
  }
  if (sourceVariantId === null) {
    return { entries: [...entries, { dir: key, sourceVariantId: null }], outcome: { kind: 'added' } };
  }
  const previous = entries.find((e) => e.sourceVariantId === sourceVariantId);
  const next = [...entries.filter((e) => e.sourceVariantId !== sourceVariantId), { dir: key, sourceVariantId }];
  return previous === undefined
    ? { entries: next, outcome: { kind: 'added' } }
    : { entries: next, outcome: { kind: 'repointed', previousKey: previous.dir } };
}

/**
 * WHICH Foundry project a version opens in, or null when it has none yet.
 *
 * Its own entry, when it has one. A version ON LOAN from a Foundry project
 * (`foundrySource` — an export Foundry made, copied into `output/`) opens the
 * project it was made in: its file is that project's `final/` export, and
 * importing the copy would mint a second project from it — the Flashpoint
 * accident again, one export at a time. A PROMOTED export is the book's own file
 * (promotion clears `foundrySource`), so it is an ordinary version here.
 */
export function foundryProjectOfVersion(
  entries: readonly FoundryProjectEntry[],
  version: VersionLite,
): { key: string; onLoan: boolean } | null {
  if (version.foundrySource !== undefined) {
    return { key: version.foundrySource.projectKey, onLoan: true };
  }
  const own = entries.find((e) => e.sourceVariantId === version.id);
  return own === undefined ? null : { key: own.dir, onLoan: false };
}

/** The entry for one project key, or null when this book does not list it. */
export function foundryEntryForKey(
  entries: readonly FoundryProjectEntry[] | undefined,
  key: string,
): FoundryProjectEntry | null {
  return (entries ?? []).find((e) => e.dir === key) ?? null;
}

/**
 * WHAT DELETING ONE VERSION TAKES WITH IT: the Foundry projects made from it,
 * and the versions on loan from those projects.
 *
 * A project made from the version goes with it (the ruling), and with the
 * project goes its `final/` tray — so every export version on loan from it has
 * lost the file it is a copy of, and goes too (BF-18's choice; the tray
 * reconcile would withdraw them on its next pass anyway, and a confirmation that
 * did not name them would be promising less than happens). Followed to the end:
 * one of those exports may itself have been opened in Foundry and have a project
 * of its own.
 *
 * Promoted exports are NOT taken: promotion cleared their `foundrySource`, they
 * are the book's own files, and no tray has a say in whether they live.
 *
 * `variantIds` starts with `variantId`; both lists are in discovery order.
 */
export function planVersionDelete(
  versions: readonly VersionLite[],
  entries: readonly FoundryProjectEntry[] | undefined,
  variantId: string,
): { variantIds: string[]; projectKeys: string[] } {
  const variantIds: string[] = [];
  const projectKeys: string[] = [];
  const queue = [variantId];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (variantIds.includes(id)) continue;
    variantIds.push(id);
    for (const entry of entries ?? []) {
      if (entry.sourceVariantId !== id || projectKeys.includes(entry.dir)) continue;
      projectKeys.push(entry.dir);
      for (const v of versions) {
        if (v.foundrySource?.projectKey === entry.dir) queue.push(v.id);
      }
    }
  }
  return { variantIds, projectKeys };
}
