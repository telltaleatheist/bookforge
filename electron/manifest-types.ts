/**
 * Manifest Types for Electron Main Process
 *
 * These types mirror the Angular types in src/app/core/models/manifest.types.ts
 * Keep both in sync when making changes.
 */

import type { TTSEngine } from '../shared/tts/engine-caps';

import type { TextBlock, Category } from '../shared/ocr/text-block';
import type { NarrationDeletions, NarrationEpubOutput } from '../shared/vlm/narration-deletions';
import type { EditorLayoutIdentity } from '../shared/document/editor-layout';

export type { NarrationDeletions, NarrationEpubOutput, EditorLayoutIdentity };

// ─────────────────────────────────────────────────────────────────────────────
// Core Types
// ─────────────────────────────────────────────────────────────────────────────

export type ProjectType = 'book' | 'article';
export type SourceType = 'pdf' | 'epub' | 'url' | 'audiobook';
export type PipelineStageStatus = 'none' | 'pending' | 'processing' | 'complete' | 'error';

// ─────────────────────────────────────────────────────────────────────────────
// Manifest Schema (Version 2)
// ─────────────────────────────────────────────────────────────────────────────

export interface ProjectManifest {
  version: 2;
  projectId: string;
  projectType: ProjectType;
  createdAt: string;
  modifiedAt: string;
  source: ManifestSource;
  metadata: ManifestMetadata;
  chapters: ManifestChapter[];
  pipeline: ManifestPipeline;
  outputs: ManifestOutputs;
  /**
   * LEGACY LOCATION — the pre-sidecar home of the picker's working state.
   *
   * Editor state now lives in `<projectDir>/editor-state.json` and is owned by
   * electron/editor-state-store.ts. This key is declared only because manifests
   * written before that change still carry it; it is migrated OUT on contact
   * (and by the startup sweep), and while it is present it is the authoritative
   * copy — see the precedence rule in editor-state-store.ts.
   *
   * NO CODE MAY WRITE IT. Every manifest write path strips it, loudly, because
   * this is what made a 26 MB manifest that `manifest:list` re-parsed on every
   * Studio load.
   */
  editor?: ManifestEditorState;

  // Organization
  archived?: boolean;
  sortOrder?: number;

  // Archive
  archive?: ArchiveEntry[];

  /**
   * The project's WORKING CHAINS, one per archive-grade EPUB, in the order they
   * were minted. See {@link BookFamily} and shared/document/book-families.ts.
   *
   * Absent means the project predates families and has not been opened since;
   * `ensureBookFamilies` mints them once, from what the project already records.
   * An EMPTY list is a different fact and a real one: a project whose archive
   * original is a PDF nobody has converted has nothing archive-grade to hang a
   * chain off yet.
   */
  families?: BookFamily[];

  // Book variants — distinct editions/languages/formats of the SAME book in one
  // project (English epub, German epub, the m4b audiobook…). The primaryVariantId
  // variant represents the project (its metadata mirrors `metadata`). Separate
  // from pipeline "versions" (original/exported/cleaned…), which are stages of the
  // active source. Derived lazily from archive[]/outputs for older projects.
  variants?: ProjectVariant[];
  primaryVariantId?: string;

  /**
   * WHICH version the user marked as this book's TTS file, or absent.
   *
   * Owen, 2026-08-17: "The user can mark the file as a tts file if they want."
   * At most one per book, which is why it is a scalar POINTER beside
   * `primaryVariantId` rather than a boolean on every variant — one slot cannot
   * hold two answers, so marking a second version clears the first by
   * construction and no sweep can ever leave two marked.
   *
   * NEVER set automatically. An export landing does not mark itself: the mark is
   * a statement about which file the user wants read aloud, and a pipeline that
   * made it for them would silently redirect the shelf's Process button the next
   * time Foundry exported anything.
   *
   * Absent means "the user has not said", which the shelf answers by its own
   * precedence rule rather than by guessing (see `TtsTarget`).
   */
  ttsVariantId?: string;

  /**
   * Completed audiobook analyses, keyed by the stable audiobook variant id.
   * The referenced report is usable only after the protocol verifies both hashes
   * against the current variant. Document analysis remains in pipeline.analysis.
   */
  audiobookAnalyses?: Record<string, AudiobookAnalysisManifestEntry>;

  /**
   * THE HOSTED-FOUNDRY PROJECTS OF THIS BOOK — one per version that has been
   * opened in Foundry, or absent/empty when none has.
   *
   * Owen, 2026-12-13 (BF-18): "if i delete an epub, it should delete the file.
   * if i upload a new one, it should upload the new one." Until then a book had
   * ONE project (`foundryProject`), minted from whichever version was opened
   * first, and Open on any other version landed in it — a corrected EPUB opened
   * the flawed one it replaced, and Open on the EPUB opened the PDF. Each version
   * now has its own project: minted the first time that version is opened,
   * deep-linked every time after, and deleted with the version.
   *
   * A LIST ON THE MANIFEST, NOT A FIELD ON THE VARIANT: `arch:` versions are
   * synthesized by `getVariants` and never persisted, so a field on them would
   * have nowhere to live. Keyed by `sourceVariantId`; a key appears at most once
   * per book, and a non-null source at most once (see
   * electron/foundry-version-projects.ts for the rules and the reasons).
   *
   * Absent is the ordinary state and a real one, never defaulted and never
   * derived from the title or the projectId — a project exists when Foundry
   * announced it.
   *
   * The single `foundryProject?: { dir, sourceVariantId? }` it replaces is
   * folded into this list on every read (`foldLegacyFoundryProject`, called by
   * manifest-service's readers), and the first write drops it from disk.
   * Nothing reads it any more.
   */
  foundryProjects?: FoundryProjectEntry[];

  // `foundryExports?: FoundryExportRecord[]` was declared here from 2026-08-16
  // to 2026-08-17 — a list of REFERENCES into Foundry's own `final/` tray.
  //
  // Owen's ruling retired it: "I think exports should go to the project as a
  // version." An export is COPIED into the project's `output/` and minted as an
  // ordinary {@link ProjectVariant} carrying {@link FoundryVariantSource}
  // provenance (`addFoundryOutputVariant`, electron/library-actions.ts). A
  // version can be narrated, promoted, renamed and deleted; a reference to a
  // file in somebody else's tray was none of those.
  //
  // The records a library still holds are NOT migrated and are no longer read.
  // They are at most a night's worth, each naming a file still sitting in
  // Foundry's tray, and re-exporting lands each one properly as a version.
  // Undeclared is not erased: `modifyManifest` round-trips the JSON, so the key
  // survives on disk untouched, and `legacy-variant-migration`'s
  // LIBRARY_RELATIVE_TRAILS still classifies its paths correctly if one turns up.
}

/**
 * ONE hosted Foundry project of a book, and the version it was made from.
 *
 * `dir` is the project KEY — the folder name under
 * `<libraryRoot>/foundry/projects/` — and not a path. An absolute path recorded
 * here would name a volume rather than a project, and every one of them would
 * be wrong the moment the user pointed the library setting at another drive.
 * Main joins the key onto the live library root (`foundryProjectsDir()`), which
 * is the only place the two meet.
 */
export interface FoundryProjectEntry {
  dir: string;
  /**
   * WHICH version of this book was imported into that Foundry project — the
   * version whose Open button deep-links it, the parent every export from it
   * derives from, and the version whose delete takes it — or null when the
   * import named no version of ours.
   *
   * Learned at FIRST CONTACT (`onImport`), which is the only moment the answer
   * exists: Foundry announces the file the user opened, and that file is a
   * variant of this book or it is not.
   *
   * Null is a real state, not a hole: a user can import a stray file inside the
   * Foundry window. Exports from such a project nest under nothing and render at
   * top level rather than being attached to a guessed parent.
   */
  sourceVariantId: string | null;
}

/**
 * WHERE a version came from, when Foundry made it.
 *
 * Present only on variants landed by an export (`addFoundryOutputVariant`), and
 * CLEARED when the user promotes one to `archive/` — promotion is the user
 * saying "this is my file now", and a promoted version is a top-level version of
 * the book rather than a derivative of another one.
 *
 * `projectKey` + `fileName` together are the RE-EXPORT IDENTITY. Foundry rewrites
 * the same file in its tray every time the user exports again, so a landing that
 * matches an existing variant on both replaces that variant's file in place —
 * same id, same row, same TTS mark — instead of piling up a version per export.
 * Neither half is enough alone: two books' Foundry projects can both export
 * "book.epub", and one project can export several differently-named files.
 */
export interface FoundryVariantSource {
  /** The folder name under `<library>/foundry/projects/`, never a path. */
  projectKey: string;
  /** The basename Foundry left in `final/`, compared case-insensitively. */
  fileName: string;
  /**
   * The variant this one derives from — the file that was imported into Foundry
   * — or null when the mapping records none.
   *
   * Null is rendered as a top-level row, NOT as a guess. There is no way to
   * infer a parent from an export's contents, and attaching it to whichever
   * version sorted first is exactly the ambiguity Owen's identity law exists to
   * refuse.
   */
  parentVariantId: string | null;
  /** ISO timestamp of the landing this record describes; refreshed on re-export. */
  landedAt: string;
  /**
   * THE LEDGER STEP FOUNDRY CAST THIS EXPORT FROM, when the landing said so.
   *
   * What it buys is a press on a STEP. Narrate is offered on every step that has
   * words behind it (Owen: "i dont think its intuitive to know you have to create
   * an epub before you can narrate"), and the first thing such a press asks is
   * whether this library already holds the file that step made. Without this
   * field the question has no answer at all, and every step press would re-export
   * a book that was already exported a minute earlier.
   *
   * ABSENT MEANS "I DO NOT KNOW", never "no step", and the distinction is the
   * whole compatibility story: every version filed before Foundry began
   * announcing the step has none, and so does every version the tray sweep found,
   * because a sweep reads files rather than announcements. An absent value can
   * never match a pressed step id, which is the correct behaviour for a record
   * that cannot answer the question — it re-exports once, learns its step from
   * that landing, and answers instantly afterwards.
   *
   * REFRESHED WITH THE FILE on a re-export, and cleared with it when the new
   * landing carries no step. The record describes the bytes that are there now,
   * and keeping the old step against a new file would be a claim about where
   * those bytes came from that nothing supports.
   */
  stepId?: string;
}

export interface AudiobookAnalysisManifestEntry {
  protocolVersion: 1;
  analysisId: string;
  variantId: string;
  reportPath: string; // project-relative canonical report path
  reportHashAlgorithm: 'sha256';
  reportSha256: string;
  m4bHashAlgorithm: 'sha256';
  m4bSha256: string;
  m4bSizeBytes: number;
  transcriptDigestAlgorithm: 'bookforge-vtt-cues-v1';
  transcriptSha256: string;
  cueCount: number;
  analyzedAt: string;
}

export type VariantKind = 'ebook' | 'audiobook';

export interface VariantMetadata {
  title?: string;
  subtitle?: string;
  author?: string;
  /** Structured authors, when the source declared them — mirrors ProjectMetadata's. */
  contributors?: Array<{ first: string; last: string }>;
  year?: string;
  language?: string;
  narrator?: string;
  series?: string;
  seriesPosition?: number;
  description?: string;
  coverPath?: string; // library-relative, e.g. "media/cover_ab12.jpg"
}

/**
 * WHO A MINTED FILE SAYS IT IS — `ExportLanding.metadata`, in the shape frozen
 * in Foundry's shared/types.ts at 6646153 (agreed between the two sessions on
 * 2026-08-24 and amended the same day: `language` is a plain primary subtag —
 * en, de, … — never a full BCP-47 tag, because every select and engine on this
 * side keys on the two-letter form).
 *
 * ABSENT AS A WHOLE means "minted before the field existed", never "no
 * metadata" — the same compatibility posture as `FoundryVariantSource.stepId`.
 * When present, it is the mint's own declaration: the modal's answers for a
 * user mint, the stored project block for a host mint — EXCEPT `language`,
 * which always follows the step's own chain, so an auto-export of a German
 * step says `de` whatever anyone last typed in a form.
 */
export interface FoundryMintMetadata {
  title: string;
  subtitle?: string;
  contributors: Array<{ first: string; last: string }>;
  year?: string;
  language?: string;
  /** The basename actually minted on disk, already in the naming convention. */
  filename: string;
}

export interface ProjectVariant {
  id: string;
  kind: VariantKind;
  format: string; // 'epub' | 'pdf' | 'm4b' | …
  path: string;   // project-relative: "archive/…epub" or "output/…m4b"
  descriptor?: string; // free text: "German", "First edition", "TTS", …
  metadata: VariantMetadata;
  vttPath?: string;        // audiobook variants: project-relative synced transcript
  sourceFileHash?: string; // dedup
  addedAt: string;
  professionallyRead?: boolean;  // audiobook variants: user-settable "professionally read" flag
  /**
   * This version is a Foundry EXPORT, and this says which and from what.
   *
   * Absent on every version the user added themselves — which is what makes it
   * the test for "render this nested under its parent". See
   * {@link FoundryVariantSource}.
   */
  foundrySource?: FoundryVariantSource;
  /**
   * THIS VERSION *WAS* A FOUNDRY EXPORT AND THE USER KEPT IT.
   *
   * Promotion deletes `foundrySource` so the row stops offering "Temporary —
   * keep" and stops nesting — but the export sweep builds its already-landed set
   * from that same field, so deleting it told the sweep the file still in
   * Foundry's tray had never been taken, and the next sweep landed it AGAIN.
   * Owen watched a version reappear in the position he had just cleared
   * (2026-08-19). The provenance is kept; only its meaning changes. See the
   * fuller note on the renderer's mirror of this interface.
   */
  promotedFrom?: FoundryVariantSource;
}

/**
 * A variant as handed to the RENDERER — with its file already resolved.
 *
 * `ProjectVariant.path` is project-relative and slash-separated, so it means
 * nothing without the project directory it belongs to. The renderer used to join
 * the two itself, reading the live "currently selected book" path at click time;
 * because the variant rows load asynchronously, a row could be paired with a
 * DIFFERENT book's directory in the window between the selection changing and the
 * rows finishing their reload — addressing a file that has never existed
 * ("<project B>/archive/<book A>.pdf": ENOENT).
 *
 * So resolution happens HERE, in main, in the same call that produces the row:
 * `absPath` is bound to the project the variant was read from and cannot drift.
 * `exists` is that path stat'ed at list time, so a caller can refuse an action
 * with a message that names the missing file instead of failing later, deeper,
 * with a path the user cannot place.
 */
export interface ResolvedProjectVariant extends ProjectVariant {
  absPath: string;  // absolute, platform-native, NFC-normalized
  exists: boolean;  // absPath was a regular file when this list was produced
  /** `vttPath` resolved the same way, or null when the variant declares no VTT. */
  vttAbsPath: string | null;
  /** vttAbsPath was a regular file when this list was produced (false when null). */
  vttExists: boolean;
}

export interface ArchiveEntry {
  path: string;           // Relative: "archive/Title. Author. (2022).pdf"
  role: 'original' | 'translation' | 'export' | 'audiobook';
  format: string;         // 'pdf', 'epub', 'm4b', etc.
  language?: string;      // For translations: 'en', 'de', etc.
  label?: string;         // User-facing: "Original PDF", "English Translation"
  archivedAt: string;     // ISO timestamp
  size?: number;          // File size in bytes
}

export interface ManifestSource {
  type: SourceType;
  originalFilename: string;
  fileHash?: string;
  url?: string;
  fetchedAt?: string;
  deletedBlockIds?: string[];
  /**
   * INERT. The scan-line identity a deletion used to be recorded under, from
   * when block ids were re-minted by every blocks run and the exporter had to
   * re-resolve them against the scan on disk.
   *
   * Nothing reads it any more: a deletion is `/FoundryDeleted` on the block's own
   * annotation in the working document, which is the block itself rather than a
   * name for it, so there is nothing left to re-resolve and nothing that can go
   * stale. Still declared because manifests on disk carry it and a type that
   * refused to admit a field the file has would make those projects unreadable.
   */
  deletedBlockLines?: { scanId: string; lineIds: string[] };
  /**
   * INERT, for the same reason as `deletedBlockLines` above: the editor's
   * one-title rule is gone, and a relabel is now a category written into the
   * block's own annotation rather than a ruling held beside it.
   */
  foundryAutoDiscardedLines?: { scanId: string; lineIds: string[] };
  pageOrder?: number[];
  /**
   * Pages the picker struck out, by the page number of the LAYOUT they were
   * struck in — the PDF's own pages for a PDF project, mupdf's pagination of the
   * book for a project curated on an EPUB.
   *
   * Written by the project save (main's `project:save-to-path`) since long
   * before this declaration existed; declared now because the narration export
   * reads it (electron/narration-editor-state.ts), and a field the type refused
   * to admit would have to be read through a cast, which is how it went
   * unnoticed that nothing read it at all.
   */
  deletedPages?: number[];
  /**
   * WHICH LAYOUT the two records above, and everything under `editor`, were made
   * against — see shared/document/editor-layout.ts.
   *
   * A page number and a block id are both functions of a pagination rather than
   * of the book, and in August 2026 the pagination of an EPUB changed: mupdf's
   * reflow gave way to quire's fragmentation of the book's own DOM, which puts
   * *Killing America* on 183 pages where mupdf put it on 218 and mints block ids
   * from a different string entirely. Replaying a record from one layout against
   * the other strikes out paragraphs the user never touched.
   *
   * So a save STATES the layout it was made in, and an EPUB project that carries
   * records but no stamp is read as the mupdf era — the absence is the answer,
   * not a gap. A PDF project never carries one: mupdf's pagination of a PDF is
   * the PDF's own pages and did not change.
   */
  editorLayout?: EditorLayoutIdentity;
  /** Written by the markup-preserving EPUB export — see ExportProvenance. */
  exportProvenance?: ExportProvenance;
}

/**
 * Which file an export came out of, and what came out.
 *
 * The markup-preserving EPUB export aligns the editor's blocks against a
 * specific EPUB; the edits only mean anything against THAT file. Recording both
 * hashes binds the three artifacts together — the source, the edit set that was
 * applied to it, and the produced exported.epub — so a later reader can prove
 * the export still matches what it claims to (the same dual-hash discipline as
 * `audiobookAnalyses`, which will not trust a report whose hashes drifted).
 */
export interface ExportProvenance {
  sourceSha256: string;      // hash of the epub the edits were aligned against
  sourceRelPath: string;     // project-relative, slash-separated
  exportedSha256: string;    // hash of the produced export EPUB
  exportedAt: string;        // ISO timestamp
}

export interface ManifestMetadata {
  title: string;
  author: string;
  authorFileAs?: string;
  year?: string;
  language: string;
  publisher?: string;
  description?: string;
  coverPath?: string;
  byline?: string;
  excerpt?: string;
  wordCount?: number;
  narrator?: string;
  series?: string;
  seriesPosition?: number;
  outputFilename?: string;
  contributors?: Array<{ first: string; last: string }>;
  tags?: string[];
  /**
   * Per-format overrides for the AUDIOBOOK, independent from the ebook/canonical
   * fields above. Only the fields the user changed for the audiobook are stored;
   * unset fields fall back to the canonical values (see effectiveAudiobookMetadata).
   * This is what gets embedded into the m4b's tags.
   */
  audiobook?: {
    title?: string;
    author?: string;
    year?: string;
    narrator?: string;
    series?: string;
    seriesPosition?: number;
    description?: string;
    coverPath?: string;
  };
}

/**
 * ⚠ TWO DIFFERENT THINGS ARE WRITTEN TO `manifest.chapters`, AND THIS IS ONLY
 * ONE OF THEM. Measured across the library 2026-08-09, pre-existing, not
 * introduced by the quire cutover.
 *
 * What is ACTUALLY on disk is the PICKER's `Chapter` — declared three times over
 * (electron/pdf-analyzer.ts, electron/preload.ts,
 * src/app/core/services/electron.service.ts) as
 * `{ id, title, page, blockId?, mergedBlockIds?, y?, level, source, confidence? }`
 * — written verbatim by main's `project:save-to-path`
 * (`manifest.chapters = mergedData.chapters`) from the picker's own
 * `chapters` signal, and read back verbatim by `projects:load-from-path`.
 * Of the 942 chapter entries on EPUB projects, 942 carry `page` and ZERO carry
 * `sentences`; 159 carry a `blockId`.
 *
 * `ManifestChapter` — this type, `order` + `sentences` — has NO live writer
 * anywhere in the repo. Its one reader is the bilingual player
 * (src/app/features/language-learning/components/bilingual-player), which
 * filters on `ch.sentences?.length > 0` and sorts on `a.order - b.order`:
 * against every real manifest that filter removes everything and that sort
 * compares undefined, so the lookup silently yields nothing. It is a leftover
 * of the pre-picker sentence pipeline.
 *
 * Left declared rather than repaired here on purpose: `manifest.chapters` is
 * the picker's field and the picker is being rebuilt for EPUBs in parallel
 * (Phase B/C of the quire cutover). Deciding which of the two concepts owns the
 * key — and giving the other one its own — is a change to that surface, and
 * doing it from this file would be two agents editing the same contract. What
 * belongs here is the record that the collision exists, since neither
 * declaration admitted it before.
 *
 * NOTE for the quire cutover: because the picker's markers carry a `page`, they
 * are layout-keyed like `deletedPages`, and `source.editorLayout` governs them —
 * a stale-layout project's chapters are withheld on load and left alone on save
 * (electron/legacy-epub-layout.ts).
 */
export interface ManifestChapter {
  id: string;
  title: string;
  order: number;
  sourceIndex?: number;
  sentences: ManifestSentence[];
}

export interface ManifestSentence {
  id: string;
  text: Record<string, string>;
  audio?: Record<string, string>;
  order: number;
  deleted?: boolean;
}

export interface ManifestPipeline {
  cleanup?: CleanupStage;
  translations?: Record<string, TranslationStage>;
  tts?: Record<string, TTSStage>;
}

export interface CleanupStage {
  status: PipelineStageStatus;
  outputPath?: string;
  completedAt?: string;
  error?: string;
  model?: string;
}

export interface TranslationStage {
  status: PipelineStageStatus;
  completedAt?: string;
  error?: string;
  model?: string;
  sentenceCount?: number;
}

export interface TTSStage {
  status: PipelineStageStatus;
  sessionId?: string;
  sessionDir?: string;
  completedAt?: string;
  error?: string;
  progress?: { completed: number; total: number };
  settings?: TTSSettings;
}

/**
 * WHAT A FINISHED NARRATION WAS RENDERED WITH, as the manifest records it.
 *
 * `engine` WAS `'xtts' | 'orpheus'`, and that union was worse than the XTTS
 * remnant it looked like (audit docs/SETUP-AND-SETTINGS-AROUND-CRUCIBLE.md
 * section 5): it named a RETIRED engine and, in the same breath, made `higgs`
 * -- a currently selectable one -- untypeable in a manifest. So it is
 * {@link TTSEngine}, the one table in `shared/tts/engine-caps.ts`, which is
 * deliberately WIDER than the selectable set: a record written last year must
 * still PARSE and DISPLAY ("XTTS (retired)"), and refusing to read it would be
 * the worse failure.
 *
 * `engine` IS OPTIONAL, and that is the second half of the same fix. The
 * legacy `abProject` record carried no engine at all, and the migration used
 * to stamp `'xtts'` into every manifest it wrote regardless of what had
 * actually rendered the book. Absent is the truthful value for a record whose
 * source never said which engine spoke.
 */
export interface TTSSettings {
  engine?: TTSEngine;
  device: 'gpu' | 'mps' | 'cpu';
  voice: string;
  temperature?: number;
  speed?: number;
  workerCount?: number;
}

// `pipeline.bilingualAssembly` and its `BilingualAssemblyStage` were declared here
// until 2026-09-05, when the language-learning feature was removed. A manifest
// written before then still HAS the key on disk and still loads: the manifest is
// parsed into a plain object and written back from it, so an undeclared key rides
// through untouched. What is gone is any code that writes or reads one.

export interface ManifestOutputs {
  audiobook?: AudiobookOutput;
  bilingualAudiobooks?: Record<string, AudiobookOutput>;
  /**
   * The book cast from a PDF's pages — archive-grade, and never the file the
   * user edits. See GeneratedEpubOutput.
   *
   * Still project-global, and correctly so: a project has ONE archive original,
   * a PDF is cast exactly once, and the cast is a FAMILY SOURCE rather than a
   * link in a chain (`BookFamily.source`, kind `generated-epub`).
   */
  generatedEpub?: GeneratedEpubOutput;
  /**
   * LEGACY. The project's one converted book, from before a project could have
   * more than one.
   *
   * Read by exactly one function — `ensureBookFamilies`, which MOVES it under
   * the family that owns it and deletes it here — and written by nothing. It is
   * still declared because every manifest on disk carries it until that
   * migration has run, and a type that refused to admit a field the file has
   * would make those projects unreadable (the same reason
   * `ManifestSource.deletedBlockLines` is still declared).
   *
   * Nothing else may read it. The book lives at `families[].epub`, and a second
   * reader here is how a project with two chains would come to have one of them
   * silently treated as "the" book.
   */
  epub?: EpubOutput;
  /**
   * LEGACY, exactly as `epub` above is, and moved by the same migration into
   * `families[].ttsEpub`.
   *
   * The narration copy: the book with what the user struck out of it removed. A
   * SECOND file, never the book — the book stays complete; this is what the TTS
   * step reads when it is there. Written by `book:export-narration-epub` from
   * its family's `epub.narrationDeletions`; see shared/vlm/narration-deletions.ts.
   */
  ttsEpub?: NarrationEpubOutput;
}

/**
 * ONE WORKING CHAIN: an archive-grade EPUB, and everything derived from it.
 *
 * Owen, 2026-08-10: "we'll change the architecture to make working chains
 * per-archive-file… i do have different versions of books, and i want to be able
 * to run adjustment chains on different versions."
 *
 * The rules about family IDENTITY — which family a question is about, what the
 * files in one are named after — are pure and live in
 * shared/document/book-families.ts, because main, the modules that hold their
 * own manifest, and the renderer's library scan all have to agree about them.
 * This is the storage side: the records those rules resolve to.
 *
 * ── Why the records live INSIDE the family ──────────────────────────────────
 *
 * Because they describe a specific file, and there are now several. A strike is
 * positional inside one book; a ledger entry's snapshot is a copy of one book; a
 * narration copy is cut from one book. Keeping them beside the family's own
 * `epub` is what makes "delete this version's changes" reach exactly the records
 * that version owns — the same reason `narrationDeletions` lives inside
 * `EpubOutput` rather than beside it.
 */
export interface BookFamily {
  /** `fam-<8 hex>` — opaque, minted once, never derived. See FamilyIdentity. */
  id: string;
  /**
   * The archive-grade EPUB this chain hangs off. Its `path` is repointed when
   * the file is renamed; the `id` above never moves.
   */
  source: {
    path: string;
    kind: 'archive-epub' | 'generated-epub';
    /**
     * The source's sha256 when this chain was minted, or NULL when the file was
     * not there to be measured.
     *
     * Null is a real state rather than a gap: a project whose archive EPUB the
     * user moved away still has a book they can read, narrate and export, and
     * the chain that records all of that is entitled to say "I never saw those
     * bytes" instead of carrying a digest of nothing. Nothing proves a copy with
     * it — `deriveWorkingCopy` measures the source and the copy at the moment it
     * makes one, which is the only measurement that can say a copy came out
     * right — so this is provenance, not a check.
     */
    sha256: string | null;
  };
  /** This family's working copy — `source/<family stem>.working.epub`. */
  epub?: EpubOutput;
  /** This family's narration copy — `source/<family stem>.tts.epub`. */
  ttsEpub?: NarrationEpubOutput;
}

/**
 * The book a page reader cast from a PDF — `source/<archive basename>.generated.epub`.
 *
 * ── Why a PDF project has TWO EPUBs now ─────────────────────────────────────
 *
 * Owen, 2026-08-09: "same goes for an epub generated from a pdf. it should be
 * treated as an archive file. a working copy of the generated epub is created."
 *
 * `foundry vlm-convert` used to write straight onto `outputs.epub`, which made
 * the cast book and the editable book ONE file. That put an hour of GPU inside
 * the thing a user throws away when they want to start their edits over: erasing
 * changes meant re-reading every page. So the cast lands here instead, this file
 * joins `archive/` in the class of things nothing may write to, and
 * `outputs.epub` is a byte-identical working copy minted from it — the same
 * derivation, digest check and reset an EPUB-native project's copy gets.
 *
 * Deliberately NOT an entry in `manifest.archive`. That list is the files the
 * USER handed us, and `archiveOriginalEntry` / `workingEpubStem` key the whole
 * naming convention off it; a generated book is derived, so it lives with the
 * other derived artifacts and the archive keeps meaning what it says.
 */
export interface GeneratedEpubOutput {
  /** Project-relative, forward slashes, e.g. `source/Killing America.generated.epub`. */
  path: string;
  /** When it was written (a cast) or adopted (a migration). */
  modifiedAt: string;
  /** Its sha256 when it was recorded — what a working copy is proved against. */
  sha256: string;
  /**
   * Where these bytes came from, and it changes what "erase all changes" means.
   *
   *  - `cast` — foundry read the PDF's pages and wrote this. Erasing changes
   *    puts the book back exactly as the reader cast it.
   *  - `adopted` — the project was made before generated books were kept, so its
   *    working copy WAS the cast and had already been edited when BookForge
   *    started keeping one. These bytes are that copy at the moment of the
   *    migration, which is the earliest state of the book still on this disk;
   *    the pristine cast is not recoverable without re-reading the pages. Said
   *    out loud rather than papered over, because a user erasing their changes
   *    is entitled to know which book they land on.
   */
  origin: 'cast' | 'adopted';
}

/**
 * The EPUB the editor produced: the project's converted book, not a throwaway
 * TTS artifact. Its filename comes from the book's title, so this record is the
 * ONE authority on where it is — nothing may scan `source/` for a name pattern.
 */
export interface EpubOutput {
  /** Project-relative, forward slashes, e.g. `source/The Waste Land.epub`. */
  path: string;
  modifiedAt: string;
  /**
   * Every pass that has been applied to this file, oldest first.
   *
   * A pass rewrites the book IN PLACE, so the file itself carries no evidence of
   * what was done to it — this list is the only record. It is also what Studio
   * reads to answer "has this been OCR-corrected / simplified / translated?",
   * which is why it is per-file rather than a pipeline stage status: the stage
   * copies it replaced (`stages/01-cleanup/cleaned.epub`, `simplified.epub`) are
   * gone for the mono pipeline.
   */
  appliedPasses?: AppliedPass[];
  /**
   * The LEDGER: the passes the user committed to, each one deletable on its own,
   * oldest first.
   *
   * Absent is a real state and the common one — a book nothing has been run
   * over. It is never an empty list standing in for "we did not look".
   *
   * A ledger entry is a SUPERSET of an `appliedPasses` entry, and the two answer
   * different questions. `appliedPasses` says what has been done to the bytes
   * that are there now; the ledger says what can be TAKEN BACK, and it can only
   * say that because each entry keeps a snapshot of the book as its pass left
   * it. A pass that ran before the ledger existed, or one whose snapshot was
   * refused (see `registerLedgerPass`), appears in `appliedPasses` and not here:
   * it happened, and it cannot be undone in isolation.
   *
   * It lives inside this record deliberately, where `registerEpubExport` drops
   * it — a rebuild writes a book the snapshots are not a chain to, so a ledger
   * that survived would offer to "go back" to a file that is not this book's
   * ancestor. The one derivation that means to keep it says so, by carrying it
   * (`deriveWorkingCopy` → `registerEpubExport`'s `carry`).
   */
  ledger?: LedgerEntry[];
  /**
   * What the user has struck out of this book FOR NARRATION — never applied to
   * the file itself.
   *
   * It lives inside this record on purpose: `registerEpubExport` replaces
   * `outputs.epub` wholesale on a rebuild, so a book that has been rebuilt loses
   * the strikes made against the old one in the same act that ends its
   * provenance. See shared/vlm/narration-deletions.ts for the identity of an
   * element and why the record is stamped with the book's sha256 anyway.
   */
  narrationDeletions?: NarrationDeletions;
  /**
   * Every edit that rewrote this book's own MARKUP, oldest first.
   *
   * Distinct from `appliedPasses`, which names WHICH PASS ran over the whole
   * file. These are single, deliberate, user-made edits to particular elements,
   * and each one carries what the element said before and what it says now.
   *
   * Owen, 2026-08-09, on the chapter-opening fold: "as long as we have a record
   * of what it was before and what it was changed to, it can be changed." This
   * list IS that record, and it is why the edit is allowed at all — the working
   * copy is editable, the archive original beside it is not, and the difference
   * between an edit and a corruption is whether the book can say what happened
   * to it.
   */
  bookEdits?: BookEdit[];
}

/**
 * The chapter-opening fold: one opening rewritten to its chapter's stored name,
 * with the elements folded into it removed from the markup.
 *
 * `openerKey` and the folded keys are narration element keys — `<zip entry>#<index>`,
 * positions in the one enumeration walk everything shares
 * (shared/vlm/narration-deletions.ts). They name POSITIONS IN THE BOOK BEFORE
 * THIS EDIT, which is the only book those numbers ever described: the fold
 * renumbers everything after the folds, and the strike record is carried across
 * in the same manifest transaction that appends this entry.
 */
export interface MergeChapterOpeningEdit {
  kind: 'merge-chapter-opening';
  at: string;
  /** The zip entry that was rewritten. */
  file: string;
  openerKey: string;
  /** What the opening printed before, whitespace collapsed. */
  openerTextBefore: string;
  /** What it says now: the chapter's stored name, single line. */
  openerTextAfter: string;
  /** The elements that went, each with the text it held. */
  folded: Array<{ key: string; textBefore: string }>;
  /** The book's sha256 before the edit and after it. */
  fromSha256: string;
  toSha256: string;
}

/**
 * The chapter-opening NAMING: every named chapter's opening rewritten to say
 * what the book's own table of contents calls that chapter.
 *
 * Unattended — it runs when the project opens and after a chapter is renamed —
 * and TEXT-ONLY. No element is removed, which is the whole difference from
 * {@link MergeChapterOpeningEdit}: every text-unit index and image ordinal is
 * where it was, so the narration strike record is re-stamped onto the book's
 * new bytes with its keys untouched rather than migrated.
 *
 * One entry per RUN, not per chapter: a pass that named nineteen openings is
 * one act, and the nineteen are its subject. A run that named nothing writes no
 * entry at all.
 */
export interface NameChapterOpenersEdit {
  kind: 'name-chapter-openers';
  at: string;
  /** Every opening rewritten, with the words it printed before. */
  named: Array<{
    /** The zip entry it is in. */
    file: string;
    /** `<zip entry>#<index>` — the position, unchanged by this edit. */
    openerKey: string;
    /** What it printed, whitespace collapsed: "2", "CHAPTER TWO", "". */
    textBefore: string;
    /** What it says now: the chapter's stored name, single line. */
    textAfter: string;
  }>;
  /** The book's sha256 before the pass and after it. */
  fromSha256: string;
  toSha256: string;
}

/**
 * A RELABEL: one element of the book now states a different category, because a
 * person looking at the page said so.
 *
 * The picker's category palette, for a book. It writes `data-bf-user-cat` onto
 * the one element (electron/epub-processor.ts, `USER_CATEGORY_ATTR`), which is
 * what makes the correction visible to every derivation that reads the book —
 * the naming pass above all, which re-runs unattended at every project open and
 * would otherwise keep answering out of the book's original markup.
 *
 * TEXT-FREE and STRUCTURE-FREE: no element is added, removed or moved and no
 * word changes, so the narration strike record is re-stamped onto the new bytes
 * with its keys untouched — the same claim {@link NameChapterOpenersEdit} makes.
 *
 * One entry per RELABELLED ELEMENT, because that is the act: a person pointed at
 * one block and said what it is.
 */
export interface SetBlockCategoryEdit {
  kind: 'set-block-category';
  at: string;
  /** The zip entry the element lives in. */
  file: string;
  /** `<zip entry>#<index>` — the position, unchanged by this edit. */
  elementKey: string;
  /** The element's tag, so the record names something a person can find again. */
  tag: string;
  /**
   * What the book said it was, or null when the book stated nothing about it and
   * the category on screen was the analyzer's classifier's.
   */
  categoryBefore: string | null;
  /** What the book says it is now — a member of the one palette. */
  categoryAfter: string;
  /** Its text, whitespace collapsed and cut short. */
  excerpt: string;
  /** The book's sha256 before the edit and after it. */
  fromSha256: string;
  toSha256: string;
}

/**
 * The ELEMENT-ID STAMP: every narration unit and every picture of the book given
 * a stable `data-bf-uid` it keeps for the rest of the book's life.
 *
 * Unattended — it runs when the project opens, immediately before the naming
 * pass — and IDEMPOTENT: a book whose every walked element already carries an id
 * is not rewritten, and writes no entry here.
 *
 * STRUCTURE-PRESERVING, with one thing worth saying plainly. The stamp writes an
 * attribute onto elements that already existed, and it also PERSISTS the
 * synthesized `<div>` wrappers the enumeration walk has always created in memory
 * around stray text runs (electron/epub-processor.ts, `collectExportUnits`). So
 * a book's first stamp can add markup — but it adds no ELEMENT to the walk,
 * because the walk already counted those wrappers every time it ran. Every
 * text-unit index and every image ordinal is where it was, which is why the
 * narration strike record is re-stamped onto the new bytes with its keys
 * untouched, exactly as {@link NameChapterOpenersEdit} does.
 *
 * One entry per RUN, not per element: stamping a book is one act.
 */
export interface StampElementIdsEdit {
  kind: 'stamp-element-ids';
  at: string;
  /** How many elements were given an id they did not have. */
  stamped: number;
  /** How many elements the book's walk produces in total. */
  total: number;
  /** The zip entries rewritten, in spine order. */
  files: string[];
  /** How many synthesized wrappers this run turned into real markup. */
  wrappersPersisted: number;
  /** The book's sha256 before the pass and after it — provenance only. */
  fromSha256: string;
  toSha256: string;
}

/**
 * A RENAME: one chapter of the book is called something else now, in the book's
 * own table(s) of contents.
 *
 * The picker's Chapter tab, for a book. It rewrites the entry's title in every
 * table of contents that lists the document — the nav and the NCX both, because
 * a rename that reached only one leaves two lists disagreeing about a chapter's
 * name (electron/book-chapters.ts).
 *
 * TEXT-FREE inside the chapter and STRUCTURE-FREE: only the navigation
 * document's title text changes, so every text-unit index and image ordinal is
 * where it was and the narration strike record is re-stamped onto the new bytes
 * with its keys untouched — the same claim {@link NameChapterOpenersEdit} makes.
 *
 * One entry per RENAMED CHAPTER, because that is the act: a person pointed at
 * one chapter and said what it is called.
 */
export interface RenameChapterEdit {
  kind: 'rename-chapter';
  at: string;
  /** The chapter document's zip entry name — the identity a strike is keyed by. */
  file: string;
  /** What the book's first table of contents called it. */
  titleBefore: string;
  /** What every table of contents calls it now. */
  titleAfter: string;
  /** The book's sha256 before the rename and after it. */
  fromSha256: string;
  toSha256: string;
}

/**
 * An ADD: a spine document the book's table(s) of contents did not list is
 * listed now, under a name a person typed.
 *
 * Its own kind and not a {@link RenameChapterEdit} with an empty `titleBefore`,
 * because the two are different acts and the history has to be able to say which
 * happened. A rename replaces what a book already said about a chapter; this is
 * the book saying anything at all about a document for the first time, which is
 * what makes the chapter navigable and gives the audiobook a title to announce.
 *
 * STRUCTURE-BEARING, unlike every other edit here, and only in one place: the
 * entry is inserted into each table of contents, so a table of contents that is
 * ITSELF a spine document gains an element and every narration key after it in
 * that one document would name something else. `addBookChapter` refuses before
 * writing when a strike names such a document, rather than re-stamping a record
 * whose positions the insert moved. Everywhere else — the chapter document's
 * `<head><title>`, the NCX, a nav that is not in the spine — no element of any
 * walked document moves, so the strike record is re-stamped onto the new bytes
 * with its keys untouched, the same claim {@link RenameChapterEdit} makes.
 *
 * One entry per LISTED CHAPTER, because that is the act.
 */
export interface AddChapterEdit {
  kind: 'add-chapter';
  at: string;
  /** The chapter document's zip entry name — the identity a strike is keyed by. */
  file: string;
  /** The name every table of contents now lists it under. */
  title: string;
  /** The tables of contents the entry was inserted into, as zip entry names. */
  tocFiles: string[];
  /** The book's sha256 before the add and after it. */
  fromSha256: string;
  toSha256: string;
}

/**
 * A HEADING INSERT: a new chapter heading, written into the book where the
 * pages never had one.
 *
 * Owen, 2026-08-12: "theres a book that lost the chapter headers but kept the
 * body text. i have ot insert chapter headers in where they belong for this
 * book." No relabel can answer that — there is no element to promote — so the
 * element is ADDED: an `<h1>` carrying the conversion stamp and the user
 * category for `chapter`, immediately before the element the user pointed at
 * (electron/epub-processor.ts, `insertChapterHeadingInBookFile`).
 *
 * STRUCTURE-BEARING, like the fold and unlike every text edit here: the walk
 * of the touched document gains one text unit, so every narration key at or
 * after the insertion point in that file names the element one further on. The
 * strike record is carried `+1` — fingerprints travelling with their keys — in
 * the same manifest transaction that appends this entry
 * (shared/vlm/narration-deletions.ts, `migrateNarrationDeletionsForHeadingInsert`).
 * `beforeElementKey` names a position in the book BEFORE this edit;
 * `insertedKey` is the heading's own key in the book after it, which is also
 * the position `beforeElementKey` used to name.
 *
 * One entry per INSERTED HEADING, because that is the act.
 */
export interface InsertChapterHeadingEdit {
  kind: 'insert-chapter-heading';
  at: string;
  /** The zip entry the heading was inserted into. */
  file: string;
  /** `<zip entry>#<index>` — the element the heading sits before, counted before this edit. */
  beforeElementKey: string;
  /** The heading's own key in the book after the edit: the position it took over. */
  insertedKey: string;
  /** What the heading says. */
  title: string;
  /** The PDF page the heading was stamped with — its neighbour's own stamp. */
  sourcePage: number;
  /** The book's sha256 before the edit and after it. */
  fromSha256: string;
  toSha256: string;
}

/**
 * The heading insert's exact inverse: an inserted chapter heading, taken back
 * out of the book.
 *
 * Its own kind and not a deletion, because deleting an arbitrary element is
 * deliberately not a thing the pipeline can record (blocked until keys stop
 * being positional): the remover refuses everything that is not the shape the
 * insert writes. STRUCTURE-BEARING the other way — the strike record is
 * carried `-1` in the same transaction, and a strike ON the heading refuses
 * the removal rather than being dropped
 * (`migrateNarrationDeletionsForHeadingRemoval`). `elementKey` names the
 * heading's position in the book BEFORE this edit.
 */
export interface RemoveInsertedHeadingEdit {
  kind: 'remove-inserted-heading';
  at: string;
  /** The zip entry the heading was removed from. */
  file: string;
  /** `<zip entry>#<index>` — the heading, counted before this edit. */
  elementKey: string;
  /** What the heading said when it was removed. */
  textBefore: string;
  /** The book's sha256 before the edit and after it. */
  fromSha256: string;
  toSha256: string;
}

/**
 * One edit to a book's markup. A union on purpose: every edit gets its own
 * `kind` and its own before/after fields rather than a shared "details" bag
 * nothing can read.
 */
/**
 * A TEXT FIX: one element of the book now reads differently, because a person
 * looking at the page retyped it.
 *
 * The picker's text editor, for a book. It used to write into editor state —
 * keyed by BLOCK ID, which is a function of the page the element landed on, and
 * read by the picker's own export and by nothing else. So a corrected chapter
 * title was corrected on screen and wrong in the audiobook, and was thrown away
 * whenever the pagination moved. It is an edit of the BOOK now, addressed by
 * element, exactly as {@link SetBlockCategoryEdit} is.
 *
 * STRUCTURE-FREE but NOT text-free, which is the difference from every other
 * edit in this union: words change. No element is added, removed or moved — the
 * writer verifies the document's element and picture counts across the write —
 * so the narration strike record's KEYS are still exact and are re-stamped onto
 * the new bytes. What a strike's FINGERPRINT says about this element is not:
 * the fingerprint is taken from the element's text, and the text is what
 * changed. A strike on an edited element is therefore re-fingerprinted in the
 * same transaction, which is the only place the two can be kept in step.
 *
 * One entry per EDITED ELEMENT, because that is the act: a person pointed at one
 * block and said what it should read.
 */
export interface SetBlockTextEdit {
  kind: 'set-block-text';
  at: string;
  /** The zip entry the element lives in. */
  file: string;
  /** `<zip entry>#<index>` — the position, unchanged by this edit. */
  elementKey: string;
  /** The element's tag, so the record names something a person can find again. */
  tag: string;
  /** What it read before, whitespace collapsed. */
  textBefore: string;
  /** What it reads now, whitespace collapsed. */
  textAfter: string;
  /** The book's sha256 before the edit and after it. */
  fromSha256: string;
  toSha256: string;
}

export type BookEdit =
  | MergeChapterOpeningEdit
  | NameChapterOpenersEdit
  | SetBlockCategoryEdit
  | SetBlockTextEdit
  | StampElementIdsEdit
  | RenameChapterEdit
  | AddChapterEdit
  | InsertChapterHeadingEdit
  | RemoveInsertedHeadingEdit;

/**
 * What has ever been done to a book — the things that can be done to one now,
 * plus every name books already record.
 *
 * ONLY THE RUNNABLE SET SHRINKS. A manifest is a BOOK'S OWN HISTORY, so a name
 * that leaves the pipeline stays in this type forever: dropping it would make a
 * real book's provenance unreadable — the history would silently shorten rather
 * than say what happened.
 *
 * `RetiredPassKind` is everything that can no longer be asked for. The Aug 2026
 * wave is the big one: `foundry vlm-convert` became the only PDF→EPUB
 * conversion, and the whole Tesseract-era document pipeline went with it —
 * `get-text` (the cast), `blocks` (Detect), `reflow` (the exporter) and the AI
 * `footnotes` pass, which had already absorbed `tesseract`, `ocr-correction`
 * and `detection` from the wave before it.
 */
export type RetiredPassKind =
  | 'get-text'
  | 'blocks'
  | 'reflow'
  | 'footnotes'
  | 'tesseract'
  | 'ocr-correction'
  | 'detection';

export type AppliedPassKind =
  | 'simplify'
  | 'translate'
  // The digits-only footnote-reference strip, applied to the BOOK rather than to
  // the narration copy (shared/text/sup-markers.ts,
  // `stripFootnoteReferencesFromBook`). Deterministic and seconds long, which is
  // why it is offered a synchronous door as well as the queue — and distinct
  // from the retired `footnotes` kind below, which was an AI pass that decided
  // for itself what a footnote was.
  | 'footnote-refs'
  // THE NARRATION TEXT CLEANUP: punctuation canonicalization, then the
  // deterministic number rules, then the model on whatever digits are left
  // (`foundry clean-text`, electron/narration-clean-text.ts). It edits the BOOK,
  // once, and stamps it,
  // the Narrate button offers it when the file it is about to read carries no
  // stamp — so this is the pass that stands between a finished book and a render
  // reading its digits as printed. Offered, never demanded (Owen, 2026-09-05).
  | 'narration-text'
  // The route to a book: a document vision model read the pages and foundry
  // assembled them (`foundry vlm-convert`). A book's ORIGIN rather than a
  // transformation of one, so it is the first record in a converted book's
  // provenance and never appears after another pass. It is not a queue job type
  // and the chain planner refuses it — see shared/vlm/conversion.ts.
  | 'vlm-convert'
  | RetiredPassKind;

/** One completed pass. Appended when the pass finishes, never on failure. */
export interface AppliedPass {
  kind: AppliedPassKind;
  /** ISO timestamp of completion. */
  at: string;
  /** What the pass was told to do — model, mode, languages. Free-form per kind. */
  params?: Record<string, unknown>;
  /**
   * Project-relative path to this pass's diff, forward slashes
   * (`stages/02-footnotes/diff.json`). Absent for the passes that have nothing
   * to diff against (tesseract) or nothing meaningful to diff (translate).
   */
  diff?: string;
}

/**
 * One entry in the book's ledger: a pass, and the book as that pass left it.
 *
 * ── Why a snapshot and not a reverse diff ───────────────────────────────────
 *
 * Because a pass is an AI rewrite of a whole book, and the only thing that can
 * reliably put the previous text back is the previous text. Owen licensed the
 * copies outright — "we can create as many copies as we need logistically, this
 * is just how the ui should work" — so the entry keeps the bytes rather than a
 * recipe for reconstructing them.
 *
 * The chain reads base → entry[0].snapshot → entry[1].snapshot → …, and the
 * working copy is derived from the LAST snapshot. Deleting an entry re-derives
 * from the one before it (`deleteLedgerEntry` in manifest-service).
 */
export interface LedgerEntry {
  /**
   * Stable, unique, and also the name of the directory this entry owns —
   * `NN-<kind>-<random>`, e.g. `01-simplify-3f2a9c11`. The ordinal is for a
   * human reading `source/ledger/`; the random tail is what keeps two runs of
   * the same pass at the same position from colliding.
   */
  id: string;
  kind: AppliedPassKind;
  /** What the row says, e.g. "Simplify". */
  label: string;
  /** When the pass finished — the same instant as `pass.at`. */
  createdAt: string;
  /** The directory this entry owns, project-relative: `source/ledger/<id>`. */
  dir: string;
  /**
   * The book as this pass left it, project-relative. Deriving the working copy
   * from it is a byte-for-byte copy, proved by digest like every other mint.
   */
  snapshot: string;
  /** The snapshot's sha256 when it was taken — what a derivation proves against. */
  snapshotSha256: string;
  /**
   * The pass's diff, FROZEN into this entry's directory when the pass ran, or
   * null.
   *
   * Owen: "the diff is frozen in time when the footnote removal ran." It is a
   * copy rather than a pointer at `stages/NN-<kind>/diff.json` precisely because
   * that directory is cleared by every rebuild of the book
   * (`passesAfterEpubEvent`), and a receipt that vanished when the book was
   * re-derived would be a review button with nothing behind it.
   *
   * Null is a REAL state, not a missing value: `translate` deliberately records
   * no diff (a translation shares no words with what it replaced), and a pass
   * whose diff was never written has none to freeze. It is reported as "no diff
   * was recorded", never rebuilt.
   */
  receipt: string | null;
  /**
   * The provenance record these snapshot bytes carry.
   *
   * Held on the entry so a derivation can put `appliedPasses` back truthfully:
   * `registerEpubExport` ends the old book's provenance wholesale, which is
   * right for a rebuild and wrong for a re-derivation of a book that still HAS
   * these passes applied. Its `diff` points at this entry's frozen receipt, not
   * at the stage directory, for the reason above.
   */
  pass: AppliedPass;
}

export interface AudiobookOutput {
  path: string;
  vttPath?: string;
  sentencePairsPath?: string;
  duration?: number;
  completedAt?: string;
  professionallyRead?: boolean;  // user-settable "professionally read" flag
  /**
   * What tells this render apart from the book's other readings: its engine and
   * voice, e.g. "Drama 3 · deathstalker" (audiobook-variant-filing.renderLabel).
   * Written by each render that knows them; read when a later render is filed
   * beside this one, to name the version this one becomes.
   */
  label?: string;
}

export interface ManifestEditorState {
  undoStack?: EditorHistoryAction[];
  redoStack?: EditorHistoryAction[];
  deletedSelectors?: string[];
  /**
   * A completed OCR pass: the categorized paragraph blocks, and the category
   * records they were classified into.
   *
   * Written by the picker's save (`project:save-to-path`) and by
   * `cli/ocr-pdf.js --project` via `ocr-project-store.ts`; read back by
   * `projects:load-from-path`, which is what makes reopening an OCR'd book show
   * the stored blocks instead of re-OCRing. Typed here because the CLI writes
   * them from outside the renderer — `project:save-to-path` still assigns them
   * through an untyped parsed manifest, so this declaration documents the
   * contract rather than enforcing it there.
   *
   * Block IDs are FROZEN once written: `categoryCorrections` keys hand labels by
   * block id, so replacing these blocks orphans those labels.
   */
  ocrBlocks?: TextBlock[];
  ocrCategories?: Record<string, Category>;

  // ── The rest of what `project:save-to-path` actually writes ───────────────
  //
  // Measured 2026-08-09: main's save handler persists SIXTEEN keys under
  // `manifest.editor`, and until this block twelve of them appeared in neither
  // this declaration nor the renderer's. They round-trip through
  // `projects:load-from-path` and are cleared by `pipeline:reset-editor-state`,
  // so they are as real as the five above — the type simply did not admit them,
  // which is how it went unnoticed that a change of paginator invalidates most
  // of them (see `editorLayout` on ManifestSource).
  //
  // They are typed as loosely as they are written. The picker owns their exact
  // shapes and this file is not the place to re-specify them; what it must state
  // is that they EXIST and which of them a layout explains, because that is what
  // the migration reads. `unknown` rather than `any`, so nothing here can be
  // silently mis-consumed by a reader that guesses.
  //
  // LAYOUT-KEYED (block ids or page numbers — retired by a paginator change,
  // see LAYOUT_KEYED_EDITOR_FIELDS in shared/document/editor-layout.ts):
  /** `{ "<block id>": { text } }` — hand-edited block text. */
  blockEdits?: Record<string, unknown>;
  /** Highlight rectangles, each on a page of the layout. */
  customCategories?: unknown;
  /** Blocks the user drew by hand, each with an id and a page. */
  manualBlocks?: TextBlock[];
  /** `[["<block id>", "<category>"], …]` — labels set by hand. */
  categoryCorrections?: unknown;
  /** The same pairs, learned from the corrections rather than set. */
  learnedCategories?: unknown;
  /** `["<block id>", …]` — where a paragraph was declared to break. */
  paragraphBreaks?: string[];
  /** Split definitions, keyed by the block that was split. */
  blockSplits?: unknown;
  /** `[{ mergedBlockId, sourceBlockIds }]`. */
  blockMerges?: unknown;
  /**
   * `{ "<block id>": TextBlock }` — the ONE table the undo/redo stacks, the
   * splits and the merges name their blocks in, holding only the blocks the
   * document could not produce again on the next open. Every record above is
   * ids alone. Kept so migrated manifests still PARSE; nothing writes it now.
   */
  historyBlocks?: unknown;
  /** Crop rectangles, each on a page of the layout. */
  cropRegions?: unknown;
  /** Text fixes, keyed by block id. */
  textCorrections?: unknown;
  //
  // NOT layout-keyed — these survive a change of paginator untouched:
  /** Tuning numbers for the classifier. Names no position. */
  classificationThresholds?: unknown;
  /** sha256 of the source file the editor state was made against. */
  sourceFileSha256?: string;
  /**
   * A rubric run's predictions, keyed in THAT run's own id space
   * (`ocr_p4_0_7r8inz`) rather than in the picker's, and naming files outside
   * the project. Not the picker's block ids, so not the picker's layout.
   */
  rubricPredictions?: unknown;
}

export interface EditorHistoryAction {
  type: 'delete' | 'restore' | 'reorder';
  ids: string[];
  timestamp: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// IPC Result Types
// ─────────────────────────────────────────────────────────────────────────────

export interface ManifestGetResult {
  success: boolean;
  manifest?: ProjectManifest;
  projectPath?: string;
  error?: string;
}

export interface ManifestSaveResult {
  success: boolean;
  manifestPath?: string;
  error?: string;
}

export interface ManifestCreateResult {
  success: boolean;
  projectId?: string;
  projectPath?: string;
  manifestPath?: string;
  error?: string;
}

/**
 * Which kinds of narration a project actually has. Both can be true — a book can
 * carry a bought human-narrated m4b AND a TTS render — and both false means it has
 * no audiobook at all, which is why "AI" is not the negation of "professional".
 *
 * Derived in the main process from getVariants(), the ONE place that knows how
 * audiobook outputs dedupe against real variants and which default each kind takes.
 * Never persisted to a manifest.
 */
export interface NarrationFlags {
  professional: boolean;
  ai: boolean;
}

/**
 * WHICH file the shelf's Process button would narrate for one book, and why.
 *
 * Owen, 2026-08-16: "im going to need a tts processing button on the homepage
 * once i export a tts-able epub." The shelf shows a card, not a version list, so
 * the button has to name ONE file — and the whole of Owen's identity law is that
 * the button carries the file rather than the far side looking one up. This is
 * that answer, computed once in main where the variants are already read, rather
 * than by every card making its own IPC call.
 *
 * ── The precedence, and why each rung is where it is ───────────────────────
 *
 * 'marked'       — the user said so ({@link ProjectManifest.ttsVariantId}). A
 *                  stated choice outranks anything derived, always.
 * 'newest-export' — the most recent EPUB Foundry exported. This is the case
 *                  Owen asked for: he exports a cleaned EPUB and wants to
 *                  narrate it. It sits ABOVE 'sole-epub' because a book that has
 *                  been through Foundry has at least two EPUBs (what went in and
 *                  what came out), so 'sole-epub' would almost never fire for
 *                  exactly the books this button exists for.
 * 'sole-epub'    — the book has exactly ONE EPUB version, so there is nothing to
 *                  be ambiguous about.
 *
 * ABSENT IS THE FOURTH ANSWER and the important one: several EPUBs, none marked
 * and none exported, means the shelf cannot say which — so it draws no button
 * and the versions page, which shows every row, keeps the choice. Guessing here
 * would narrate whichever version sorted first, which is precisely the failure
 * the identity law names.
 */
export interface TtsTarget {
  /** The version record this names — a real `variants[]` id. */
  variantId: string;
  /** Absolute, platform-native, resolved in main against THIS project's dir. */
  absPath: string;
  /** absPath was a regular file when this list was produced. */
  exists: boolean;
  /** What the row calls itself, for the button's tooltip. */
  title: string;
  /** WHICH rule fired, so the tooltip can say why this file and not another. */
  rule: 'marked' | 'newest-export' | 'sole-epub';
}

export interface ManifestListResult {
  success: boolean;
  projects?: ProjectManifest[];
  /** Narration flags per projectId. Populated for EVERY returned project. */
  narration?: Record<string, NarrationFlags>;
  /**
   * The shelf's Process target per projectId — present ONLY for books that have
   * one. A missing entry means "this book gets no Process button on the shelf",
   * which is a real answer and never "look one up".
   */
  ttsTargets?: Record<string, TtsTarget>;
  error?: string;
}

export interface MigrationResult {
  success: boolean;
  projectId?: string;
  manifestPath?: string;
  error?: string;
  warnings?: string[];
}

export interface MigrationProgress {
  phase: 'scanning' | 'migrating' | 'complete' | 'error';
  current: number;
  total: number;
  currentProject?: string;
  migratedProjects: string[];
  failedProjects: Array<{ path: string; error: string }>;
}


/**
 * A patch for `updateManifest`. The sub-objects it merges — source, metadata,
 * pipeline, outputs, editor — are SHALLOW-MERGED into the stored manifest
 * (`{...manifest.source, ...update.source}`), so a caller is meant to send only
 * the fields it is changing. `Partial<ProjectManifest>` alone made each of those
 * optional-but-complete, which forced callers to either restate required fields
 * they were not touching or cast the whole patch away.
 */
export type ManifestUpdate =
  Partial<Omit<ProjectManifest, 'projectId' | 'version' | 'source' | 'metadata' | 'pipeline' | 'outputs' | 'editor'>>
  & {
    projectId: string;
    source?: Partial<ProjectManifest['source']>;
    metadata?: Partial<ProjectManifest['metadata']>;
    pipeline?: Partial<ProjectManifest['pipeline']>;
    outputs?: Partial<ProjectManifest['outputs']>;
    editor?: Partial<ProjectManifest['editor']>;
  };
