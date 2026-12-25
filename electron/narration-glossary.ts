/**
 * THE NARRATION GLOSSARY — the book's pronunciation guide: how each of its
 * printed forms is said, decided from the WHOLE BOOK before the cleanup reads it,
 * and written into every spot it is printed (Owen, 2026-10-03).
 *
 * ── Why ─────────────────────────────────────────────────────────────────────
 *
 * The cleanup asks about one sentence at a time, and one sentence is often not
 * enough to know what a form IS. *Deathstalker: Hellworld* prints "esp" 26
 * times for a psychic sense; shown "touched the sphere with her esp." alone the
 * model read it "especial", and the book came out saying "ESP" once and
 * "especial" twice — and "Wolf the Fourth" for a planet everyone else calls
 * "Wolf Four". The evidence is in the book, just not in the sentence.
 *
 * And one form can be two things in one book. Owen: *"we need a way to know if
 * it's an instance of "esp" the mental ability or "esp." meaning especially.
 * there might be multiple use cases in one book."* So a form is decided in two
 * steps, each by the kind of question its model is good at.
 *
 * ── What ────────────────────────────────────────────────────────────────────
 *
 *   1. COLLECT — Foundry lists the book's printed forms (`foundry clean-forms`:
 *      roman numerals WITH the word before them, runs of capitals outside
 *      headings, abbreviations), each with sample sentences spread across the
 *      book — every printed spelling among them — and EVERY occurrence, named as
 *      a spot (block, which run of that spelling, its sentence). Code decides
 *      nothing.
 *   2. MEANINGS — a chat per form, with its samples: as printed, or the one or
 *      more MEANINGS the book uses it in, each with how it is said ("ESP, the
 *      psychic sense" → "ESP"; "esp., short for especially" → "especially").
 *   3. PLACING — the decide verb, per OCCURRENCE: which of those meanings is
 *      this one, or none of them. A fixed choice over one sentence is exactly
 *      what the decide door answers in one forward pass. Every occurrence of a
 *      form with a reading is placed — a form with ONE meaning too, because a
 *      meaning the samples missed shows up as "none of these".
 *   4. ONE SECOND LOOK — when occurrences came back "none of these", the chat is
 *      asked again with THOSE sentences as evidence, and the form is placed again.
 *   5. THE GUIDE — every placed occurrence becomes a spot (`--fixed-readings`
 *      with `at`/`nth`): a reading, or the form KEPT as printed. Foundry applies
 *      them and protects every one from the sentence pass, in the triage and the
 *      cleanup alike. An occurrence nothing decided goes to the sentence pass.
 *
 * ── Measured before it was built (2026-10-03, Hellworld + The Pursuit of Power) ──
 *
 * Owen: *"we'll test it. if it isnt going to work the way we expect, we wont
 * implement."* The meanings step is the measured one: the clean's own 9B was
 * unstable ("esp" was ESP, then "espionage"); the 27B — the server's `analysis`
 * model on both machines, named by the server, never by this file — got
 * Hellworld 3/3 and every ruler right, 180 of 184 identical across two runs.
 * The decide verb as the FIRST step (choosing reading / as printed) was slower
 * and wrong on "esp"; it is used here for what it is good at, placing.
 *
 * ── Ownership ───────────────────────────────────────────────────────────────
 *
 * Owen: *"foundry is for written texts. bookforge extends foundry's
 * functionality into spoken text"*. So the glossary is this app's; Foundry knows
 * only how to list a book's forms and a list of strings to read at given spots.
 *
 * ── ITS OWN STEP, AND THE CLEANUP ONLY READS IT (Owen, 2026-10-03) ──────────
 *
 * *"the glossary building step should be its own process. and if the user wants
 * to rebuild the glossary from zero, they can"* — and *"cleaning a book with no
 * guide yet - it runs the guide building step automatically"*. So:
 *
 *   · THE GUIDE STEP (`queue-steps/narration-guide.ts`, the tree's "Pronunciation
 *     guide") builds it, and may be told to START FROM ZERO — every decision
 *     dropped, a person's included (*"i dont think they should be protected on
 *     every clean"*).
 *   · A GUIDE IS ONE STEP'S (Owen, 2026-10-10): made from the text at that step,
 *     and read by a cleanup made from that step. A translation or a simplify is a
 *     different text, so its steps have guides of their own (`GuideFiles`).
 *   · A CLEANUP never rebuilds it. It reads its step's guide as it stands, decides
 *     only what the guide has not (a form or a spot the text did not print when the
 *     guide was made — all of it, when there is no guide yet), and hands it on.
 *   · A person reviews it in BookForge's own window (the tree's "Pronunciation
 *     guide" tile): a reading changed, a form or a spot left to the narrator.
 *
 * ── Cost, and what is never paid twice ──────────────────────────────────────
 *
 * Selective by construction: one chat per form (Hellworld: 3; a history book
 * ~180) and one decide item per occurrence. A decision in the guide is never asked
 * again until the guide is started from zero.
 *
 * ── Its own session, closed before the engine starts ────────────────────────
 *
 * The analysis model is not the cleanup's model, so the two cannot share a
 * session. The glossary opens one, asks, and CLOSES it before Foundry opens the
 * cleanup's — a session left open would hold the card against Foundry's own.
 * Not `withCrucibleLease`: inside a row scope that hands the session to the row.
 */

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { CrucibleBusy, CrucibleUnreachable } from '@crucible/client';
import { requestNeed } from '@owen/foundry-core/node/context-need';

import { asSessionWait, takeCrucibleLease, type CrucibleLease } from './crucible/lease';
import { CRUCIBLE_CLIENT_NAME, crucibleClientFor } from './crucible/servers';
import { CRUCIBLE_BATCH_QUEUE } from '../shared/crucible/server-queue';
import { samplingFor } from './crucible/sampling';
import { isUpstreamModelId } from './crucible/text-acts';
import { modelForAct, processTextVenueHost } from './crucible/text-venue';
import { renameWithRetry } from './fs-retry';
import type { FoundryFormsAtLister, FoundryFormsLister, FoundryJobRequest } from './foundry-host-queue';

// ─────────────────────────────────────────────────────────────────────────────
// The files
// ─────────────────────────────────────────────────────────────────────────────

export const GLOSSARY_FORMAT = 'narration-glossary/v2';
/** The prompt's version: meanings decided under another prompt are a different question. */
export const GLOSSARY_PROMPT_VERSION = 'g7';
/** What Foundry reads (its src/clean/fixed-readings.ts). */
const FIXED_READINGS_FORMAT = 'fixed-readings/v1';

/** One occurrence of a form, as Foundry names it (`printed-forms/v1`). */
export interface FormOccurrence {
  /** The block's target key. */
  at: string;
  /** Which whole-token run of `printed` in that block, from 0. */
  nth: number;
  printed: string;
  sentence: string;
  /** Where in `sentence` it starts. */
  inSentence: number;
  endsSentence: boolean;
}

/** One printed form, as Foundry lists it (`printed-forms/v1`). */
export interface PrintedForm {
  key: string;
  kind: 'roman' | 'caps' | 'abbreviation';
  count: number;
  printed: Record<string, number>;
  samples: { parts: string; sentence: string }[];
  occurrences: FormOccurrence[];
}

/**
 * WHAT A MEANING IS — the model's classification, from which one reading follows
 * by rule: an ACRONYM is said as printed, whatever the model offered as its
 * reading (`acronymRead`). Measured 2026-10-03: told in the prompt never to expand
 * an acronym, the 27B still read the psychic sense "extrasensory perception" once
 * the same book also used "esp." as an abbreviation — so the rule moved out of the
 * prompt's hope and into the classification the model is good at.
 */
export type SenseKind = 'initials' | 'acronym' | 'abbreviation' | 'numeral' | 'word';

/** One way the book uses a form, and how it is said. */
export interface GlossarySense {
  /** A few words naming it: "ESP, the psychic sense". */
  meaning: string;
  /** What it is (see {@link SenseKind}). Absent in a person's sense, which is taken as written. */
  kind?: SenseKind;
  /** What the narrator says. '' means as printed. */
  reading: string;
  /**
   * Whether a period right after the form, in this meaning, is the
   * ABBREVIATION's ("esp." for especially, "ed.") — consumed by the reading
   * unless it also ends the sentence — or can only be the SENTENCE's ("her
   * esp." for the psychic sense), and stays.
   */
  periodIsPart: boolean;
  /** Why this meaning's reading cannot be given to the book, when it cannot. Its spots stay as printed. */
  problem?: string;
}

/** Where one occurrence was placed. */
export interface PlacedOccurrence {
  at: string;
  nth: number;
  printed: string;
  /** The index of its meaning in `senses`, or null: placed nowhere, left to the sentence pass. */
  sense: number | null;
  /** The decide door's confidence in that placing, or null when a person placed it. */
  p: number | null;
  /** A person placed it in the review. */
  byPerson?: true;
  /** Its sentence and whether it ends it — what the review shows. */
  sentence?: string;
  endsSentence?: boolean;
}

export interface GlossaryEntry {
  key: string;
  kind: PrintedForm['kind'];
  count: number;
  printed: Record<string, number>;
  /** `as-printed`: nothing to say. `reading`: see `senses`. */
  decision: 'as-printed' | 'reading';
  senses: GlossarySense[];
  /** The model's sentence of evidence, or what went wrong. */
  why: string;
  /** Who decided the meanings: the model, or a person in the review. */
  by: 'model' | 'person';
  /**
   * A person took this word OUT of the applied text (Owen, 2026-11-01: "with the
   * ability to reverse it if we want. like applied changes"). The guide still
   * decides it, and a cleanup still reads it; only Apply leaves it as printed.
   */
  unapplied?: true;
  model?: string;
  /** The meanings question's digest — form, samples, prompt version, model. */
  question?: string;
  /** The placing's digest when the model placed it (a record; nothing is redone by it). */
  placed?: string;
  occurrences: PlacedOccurrence[];
  at: string;
}

export interface GlossaryFile {
  format: typeof GLOSSARY_FORMAT;
  /** The project key the glossary belongs to. */
  book: string;
  /** When the guide was last started from zero (or first built). */
  built?: string;
  entries: GlossaryEntry[];
}

/**
 * Where ONE STEP'S guide lives: the decisions, and the readings a cleanup of that step is handed.
 *
 * A GUIDE BELONGS TO A STEP, NOT TO THE BOOK (Owen, 2026-10-10: *"sometimes we change books
 * pretty dramatically in cleanup, in translation, in simplify, etc. maybe it should be a step
 * specific thing. in fact, i think it should"*). It is made from the text at `step`, and a
 * cleanup made from `step` reads it — a translation's guide is never the original's.
 */
export interface GuideFiles { glossary: string; readings: string; book: string; step: string }

/**
 * WHAT A GUIDE IS MADE FROM — its files, and the book's printed forms as the run
 * will see them. A cleanup's guide lists the book its request names
 * (`guideOfRequest`); the guide step's lists the step a person pressed on
 * (`guideAtStep`). One builder, two doors.
 */
export interface GuideSource {
  files: GuideFiles;
  list: (onLine?: (line: string) => void) => Promise<unknown>;
}

export function guideOfRequest(request: FoundryJobRequest, lister: FoundryFormsLister): GuideSource {
  return { files: glossaryPathsFor(request), list: (onLine) => lister(request, onLine) };
}

/** The guide of one step of a project, listed at that step. */
export function guideAtStep(projectDir: string, at: string, lister: FoundryFormsAtLister): GuideSource {
  return { files: guidePathsOfStep(projectDir, at), list: (onLine) => lister(projectDir, at, onLine) };
}

/** A step's guide files, named from the project's own key — the name every cleanup's records carry. */
export function guidePathsOfStep(projectDir: string, step: string): GuideFiles {
  const manifest = path.join(projectDir, 'project.json');
  const key = (JSON.parse(fs.readFileSync(manifest, 'utf8').replace(/^\uFEFF/, '')) as { key?: unknown }).key;
  if (typeof key !== 'string' || key.length === 0) {
    throw new Error(`${manifest} names no project key, so there is no telling what its pronunciation guide is called.`);
  }
  return guidePaths(path.join(projectDir, 'readings'), key, step);
}

/** `readings/<key>.<step>.narration-glossary.json`, and its readings beside it. */
function guidePaths(dir: string, book: string, step: string): GuideFiles {
  if (step === '' || /[\\/:]/.test(step)) {
    throw new Error(`"${step}" is not a step id, so there is no telling which step's pronunciation guide is meant.`);
  }
  return {
    book,
    step,
    glossary: path.join(dir, `${book}.${step}.narration-glossary.json`),
    readings: path.join(dir, `${book}.${step}.narration-glossary.readings.json`),
  };
}

/** Whether this step has a guide — what decides that a cleanup made from it builds one first. */
export function hasGuide(files: GuideFiles): boolean {
  return fs.existsSync(files.glossary);
}

/**
 * WHERE A CLEANUP'S GUIDE LIVES — beside its records, named from the same project
 * key and the step the cleanup is made from, so a cleanup and its triage find one guide.
 */
export function glossaryPathsFor(request: FoundryJobRequest): GuideFiles {
  const named = request.kind === 'clean' ? request.recordsPath
    : request.kind === 'clean-triage' ? request.outputPath : undefined;
  if (typeof named !== 'string' || named.length === 0) {
    throw new Error(
      `A ${request.kind} request names no records or verdicts file, so there is nowhere to keep its `
      + 'narration glossary. The row was composed without the path Foundry gives every cleanup.',
    );
  }
  const dir = path.dirname(named);
  const base = path.basename(named);
  const cut = base.indexOf('.clean.');
  if (cut <= 0) {
    throw new Error(`${named} is not named <book>.clean.…, so the glossary cannot tell which book it is for.`);
  }
  const book = base.slice(0, cut);
  // The step it is made from: pinned at the press, or the greyed row it waits on.
  const deferred = request['deferred'] as { from?: unknown } | undefined;
  const step = typeof request['at'] === 'string' ? request['at']
    : typeof deferred?.from === 'string' ? deferred.from : null;
  if (step === null) {
    throw new Error(`This ${request.kind} names no step it is made from, so there is no telling which step's `
      + 'pronunciation guide it reads. Press it again from one of the book\'s steps.');
  }
  return guidePaths(dir, book, step);
}

/**
 * The glossary file, or an empty one. A `narration-glossary/v1` file (the first
 * build, the same day) held one reading per form and no placings; it is a cache
 * of the model's answers and nothing a person wrote, so it is started afresh
 * rather than half-read.
 */
export function readGlossary(file: string, book: string): GlossaryFile {
  if (!fs.existsSync(file)) return { format: GLOSSARY_FORMAT, book, entries: [] };
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')) as { format?: unknown; entries?: unknown };
  if (parsed.format === 'narration-glossary/v1') {
    const people = (parsed.entries as { by?: unknown }[] | undefined)?.some((e) => e.by === 'person') === true;
    if (people) {
      throw new Error(`${file} is a narration-glossary/v1 file holding a person's decisions, which this build cannot `
        + 'carry over by itself. Move them into a narration-glossary/v2 entry ("senses") and run again.');
    }
    return { format: GLOSSARY_FORMAT, book, entries: [] };
  }
  if (parsed.format !== GLOSSARY_FORMAT || !Array.isArray(parsed.entries)) {
    throw new Error(`${file} is not a ${GLOSSARY_FORMAT} file, so the glossary in it cannot be read. Nothing was asked.`);
  }
  const built = (parsed as { built?: unknown }).built;
  return {
    format: GLOSSARY_FORMAT, book, ...(typeof built === 'string' ? { built } : {}), entries: parsed.entries as GlossaryEntry[],
  };
}

export function writeGlossary(file: string, glossary: GlossaryFile): Promise<void> {
  return writeAtomically(file, glossary);
}

/**
 * Write beside, then replace. THE REPLACE IS RETRIED: on Windows any other holder of
 * the file (a sync client, the indexer, a scanner — the library is on a share)
 * refuses it for a moment with EPERM, and that is weather, not a failure (Pursuit of
 * Power's guide, 2026-10-10). `fs-retry` is the one policy for it.
 */
async function writeAtomically(file: string, body: unknown): Promise<void> {
  const partial = `${file}.partial`;
  fs.writeFileSync(partial, `${JSON.stringify(body, null, 2)}\n`, 'utf8');
  await renameWithRetry(partial, file);
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 2: the meanings
// ─────────────────────────────────────────────────────────────────────────────

/**
 * THE PROMPT THAT MEASURED BEST (round five, 2026-10-03), with MEANINGS in place
 * of "depends". Every rule was bought by a wrong answer: the literal narrator
 * (kings "as printed"), roman numerals never as printed, acronyms never expanded
 * (SPD → "Social Democratic Party's"), no words beyond the form's own reading
 * ("Pope Pius the Ninth"). Two people with one name and number are one meaning
 * when they are said the same way.
 */
export const GLOSSARY_SYSTEM = [
  'You prepare a book for an audiobook. The narrator is a text-to-speech voice: it says exactly what is printed. It does not expand an abbreviation or read a numeral the way a person would: it reads "Henry IV" as "Henry I V" and "Dr" as "D R". So wherever a human reader would silently say something other than what is printed, you write out the words to say.',
  '',
  'You decide how one printed form is said in this book. You are shown the form and sentences from across the book where it appears.',
  '',
  'HOW THE AUTHOR PRINTED IT IS THE SIGNAL. Keep what the author printed wherever it can be said as printed:',
  '- A form in lower case used as an ordinary word in its sentences ("a laser", "his radar", a clipped word like "rep" or "lab", a word the author coined) is a word, said as printed, even if it began as initials or as a longer word. Never turn it into capitals and never expand it.',
  '- Initials, in capitals or with periods ("FBI", "USMC", "U.S."; "e.g." aside), are NEVER expanded into what they stand for: "US" is never "United States". Say only whether they are said LETTER BY LETTER (FBI, US, USMC, SS, BEF) or AS A WORD (NASA, NATO, AIDS, UNESCO).',
  '- A common English word set in capitals only for emphasis or display (THE, SHOT, REVOLUTION) is that word: give it in lower case.',
  '',
  'Expand only what a reader expands without thinking:',
  '- a title before a name: "Dr" → "Doctor", "Mr" → "Mister", "Mrs" → "Missus", "St" → "Saint", "Rev." → "Reverend";',
  '- an abbreviation of an ordinary word, usually with a period: "vols." → "volumes", "ch." → "chapter", "approx." → "approximately", "Oct." → "October", "e.g." → "for example";',
  '- a roman numeral: a ruler\'s or a pope\'s number is an ordinal ("Henry IV" → "Henry the Fourth"); any other — a planet, a part, a chapter, a war, a year, a page — is a cardinal ("Rigel VII" → "Rigel Seven", "Part II" → "Part Two", "World War II" → "World War Two", "page xii" → "twelve"). Give the whole phrase as shown. This holds in a heading set in capitals ("PART II" → "Part Two") and for a page number in an index or a list of pages ("anarchism xx, 108" → "twenty").',
  '',
  'Answer with one of two decisions:',
  '- "as-printed": saying it as printed is right everywhere. Still list its meaning(s) in "senses", each with "reading" "".',
  '- "reading": somewhere the narrator must say something other than what is printed. List in "senses" each distinct MEANING the form has in these sentences — usually one. A form can mean two things in one book: "No." for number (said "Number") and "no" the word (said as printed) are two senses. Senses differ only where they are SAID differently: a noun and an adjective use of one thing are one sense, and so are two kings with the same name and number.',
  '',
  'For each sense give:',
  '- "meaning": a few words naming it, enough to recognise it in a sentence.',
  '- "kind": "initials" if the form is initials said letter by letter, "acronym" if it is initials said as a word (both with "reading" "": the narrator is given the letters, never the name); "abbreviation" if it shortens a word or phrase the narrator says in full; "numeral" for a roman numeral; "word" for a word or a name.',
  '- "reading": the words the narrator says for it, in ordinary spelling, or "" if that sense is said as printed.',
  '- "periodIsPart": true if a period right after the form belongs to it as an abbreviation\'s period ("approx.", "ed.", "Dr."); false if a period after it can only end the sentence.',
  '',
  'Never add words that are not the reading of the form itself, never use digits, and leave out a possessive "\'s".',
  'Give "why" in at most twenty words, naming the evidence in the sentences.',
].join('\n');

const ANSWER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['decision', 'senses', 'why'],
  properties: {
    decision: { type: 'string', enum: ['as-printed', 'reading'] },
    senses: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['meaning', 'kind', 'reading', 'periodIsPart'],
        properties: {
          meaning: { type: 'string' },
          kind: { type: 'string', enum: ['initials', 'acronym', 'abbreviation', 'numeral', 'word'] },
          reading: { type: 'string' },
          periodIsPart: { type: 'boolean' },
        },
      },
    },
    why: { type: 'string' },
  },
} as const;

/**
 * A SECOND LOOK: the sentences the decide door placed in NONE of the meanings the
 * first answer gave, and those meanings. Said to the model in so many words —
 * handed back as more samples, the same answer came back (2026-10-03: "St
 * Petersburg" fitted "Abbreviation for Saint" for nobody, and was asked again
 * as plain evidence, and placed nowhere again).
 */
export interface SecondLook {
  sentences: readonly string[];
  meanings: readonly GlossarySense[];
}

export function questionFor(form: PrintedForm, secondLook: SecondLook | null = null, focus: string | null = null): string {
  const printed = Object.keys(form.printed).map((p) => `"${p}"`).join(', ');
  const name = form.kind === 'roman' ? `"${form.key}"` : printed;
  const lines = form.samples.map((s, i) => `${i + 1}. ${s.sentence}`).join('\n');
  let question = `The form: ${name} — printed ${form.count} time${form.count === 1 ? '' : 's'} in this book.\n\n`
    + `Sentences from across the book:\n${lines}\n\n`;
  if (secondLook !== null) {
    question += 'You were asked this before, and gave these senses:\n'
      + secondLook.meanings.map((m) => `- ${m.meaning} (said ${m.reading.length > 0 ? `"${m.reading}"` : 'as printed'})`).join('\n')
      + '\n\nThese sentences from the book were judged to fit NONE of them:\n'
      + secondLook.sentences.map((s, i) => `${i + 1}. ${s}`).join('\n')
      + '\n\nGive the senses again so that every sentence above fits one: keep the ones that are right, and add or '
      + 'rename one for these. A sense can be the same reading under a wider meaning (a title that is also part '
      + 'of a place name, say).\n\n';
  }
  if (focus !== null) {
    question += `In every one of these sentences the form has ONE meaning: ${focus}. Give exactly one sense, for that `
      + 'meaning, and how the narrator says it.\n\n';
  }
  return question + (form.kind === 'roman' ? `A reading replaces the whole phrase "${form.key}".` : 'A reading replaces the form.');
}

/** The digest the meanings are filed under: a different question is asked again. */
export function questionDigest(form: PrintedForm, model: string): string {
  return createHash('sha256').update([
    GLOSSARY_PROMPT_VERSION, model, form.kind, form.key,
    ...Object.keys(form.printed).sort(), ...form.samples.map((s) => s.sentence),
  ].join('\u0000'), 'utf8').digest('hex');
}

export interface GlossaryAnswer { decision: 'as-printed' | 'reading'; senses: GlossarySense[]; why: string }

/** What a reply's text says, or what is wrong with it. */
export function parseAnswer(content: string): GlossaryAnswer | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return `the answer was not JSON (${content.slice(0, 80)})`;
  }
  const one = parsed as { decision?: unknown; senses?: unknown; why?: unknown };
  if ((one.decision !== 'as-printed' && one.decision !== 'reading') || !Array.isArray(one.senses) || typeof one.why !== 'string') {
    return `the answer did not have its three fields (${content.slice(0, 80)})`;
  }
  const senses: GlossarySense[] = [];
  for (const raw of one.senses as { meaning?: unknown; kind?: unknown; reading?: unknown; periodIsPart?: unknown }[]) {
    if (typeof raw?.meaning !== 'string' || typeof raw.reading !== 'string' || typeof raw.periodIsPart !== 'boolean'
      || !['initials', 'acronym', 'abbreviation', 'numeral', 'word'].includes(raw.kind as string)) {
      return `a sense in the answer did not have its four fields (${content.slice(0, 80)})`;
    }
    senses.push({ meaning: raw.meaning.trim(), kind: raw.kind as SenseKind, reading: raw.reading.trim(), periodIsPart: raw.periodIsPart });
  }
  // Initials' reading is their letters, given by rule, so it may come back empty.
  if (one.decision === 'reading' && !senses.some((s) => s.reading.length > 0 || s.kind === 'acronym' || s.kind === 'initials')) {
    return 'it chose a reading and gave none';
  }
  /*
   * AN AS-PRINTED FORM KEEPS ITS MEANINGS, every reading "" — so it is placed like
   * any other, and an occurrence that is something else is found. Measured
   * 2026-10-03: God's People's "no" was decided as printed from samples that were
   * all the word, and its twelve "No. 12" citations were never looked at again.
   */
  const kept = one.decision === 'reading' ? senses : senses.map((sense) => ({ ...sense, reading: '' }));
  return { decision: one.decision, senses: kept, why: one.why.trim() };
}

/**
 * IS THIS MEANING'S READING ONE THE BOOK CAN BE GIVEN — or what is wrong with it.
 *
 * Detection only, never a reading: a meaning that fails keeps its place (its
 * occurrences are still placed, so they are not mistaken for another meaning)
 * and its spots stay as printed, for the sentence pass. The shapes are the ones
 * measured wrong: a reading that DROPS the word in front of a numeral ("Pius
 * IX" → "Pope the Ninth"), one that prints a digit, one that is the form again.
 */
export function senseProblem(form: PrintedForm, sense: GlossarySense): string | null {
  const reading = sense.reading;
  if (reading.length === 0) return null;
  /*
   * CAPITALS ARE NEVER EXPANDED. Measured 2026-10-03 on Shift: told so in the
   * prompt, the model still read "CEO" as "Chief Executive Officer" and "GPA" as
   * "grade point average". A form printed in capitals may be read as its letters
   * (spaced or not — the voice says them alike) or, where it is a common word set
   * in capitals for emphasis, as that word in lower case — never as what it stands for.
   */
  /*
   * A numeral printed in capitals the collector did not take for one ("XXXXI Corps",
   * measured 2026-10-31 on Blitzkrieg Legend: "Forty-One" was refused as an
   * expansion) is a numeral, held to the numeral's own rule below.
   */
  const capsNumeral = form.kind === 'caps' && sense.kind === 'numeral' && /^[IVXLCDM]+$/.test(form.key);
  if (form.kind === 'caps' && !capsNumeral) {
    const letters = reading.replace(/[\s.]/g, '');
    if (letters.toUpperCase() !== form.key) return `"${form.key}" is printed in capitals and is never expanded ("${reading}")`;
  }
  if (capsNumeral && !numberWordsOnly(reading)) return `the reading "${reading}" says more than the numeral`;
  // Initials with periods ("U.S.", "h.c.") likewise: their letters, never the name (measured: "United States").
  if (isDottedInitials(form) && reading.replace(/[\s.]/g, '').toLowerCase() !== form.key.replace(/\./g, '')) {
    return `"${Object.keys(form.printed)[0]}" is initials and is never expanded ("${reading}")`;
  }
  if (/\d/.test(reading)) return `the reading "${reading}" prints a digit`;
  if (Object.keys(form.printed).includes(reading)) return `the reading "${reading}" is the form as printed`;
  if (form.kind === 'roman') {
    const words = form.key.split(' ');
    if (words.length === 2 && !reading.toLowerCase().startsWith(`${words[0]!.toLowerCase()} `)) {
      return `the reading "${reading}" does not keep "${words[0]}", the word in front of the numeral`;
    }
    const rest = words.length === 2 ? reading.slice(words[0]!.length + 1) : reading;
    // ("PART II" read "Part Two" keeps its word: a heading's case is folded at narration.)
    if (!numberWordsOnly(rest)) return `the reading "${reading}" says more than the numeral`;
  }
  // A lower-case numeral ("ii.", "xix") is read as its number and nothing else: measured
  // 2026-10-03, "Vol. ii." came back "Volume Two" — the word before it said twice.
  // Only a MEANING that is a numeral: "mm" and "cm" are numeral letters too, and are millimeters (2026-10-31).
  if (form.kind === 'abbreviation' && sense.kind === 'numeral' && /^[ivxlcdm]+$/.test(form.key) && !numberWordsOnly(reading)) {
    return `the reading "${reading}" says more than the numeral`;
  }
  return null;
}

/** Initials printed with periods: "U.S.", "e.V.", "h.c." — keyed "u.s". Not "e.g."/"i.e.", which a reader expands. */
function isDottedInitials(form: PrintedForm): boolean {
  return form.kind === 'abbreviation' && /^(\p{L}\.)+\p{L}$/u.test(form.key) && !['e.g', 'i.e'].includes(form.key);
}

const NUMBER_WORDS = new Set(('the and zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen '
  + 'fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand '
  + 'first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth '
  + 'sixteenth seventeenth eighteenth nineteenth twentieth thirtieth fortieth fiftieth sixtieth seventieth eightieth '
  + 'ninetieth hundredth thousandth').split(' '));

/** Is `reading` number words and nothing else ("the Twenty-third", "fifteen")? */
function numberWordsOnly(reading: string): boolean {
  const words = reading.toLowerCase().replace(/[.,]$/, '').split(/[\s-]+/).filter(Boolean);
  return words.length > 0 && words.every((w) => NUMBER_WORDS.has(w));
}

/**
 * INITIALS ARE NEVER EXPANDED, AND HOW THEY ARE SAID FOLLOWS FROM WHAT THEY ARE.
 * Owen, 2026-10-03, on Deathstalker's "esp": *"esp is pronounced in this book. like
 * 'essp'. not 'ee ess pee'"* — how the author printed it is the signal: a lower-case
 * acronym the author uses as a word is a word, said as printed. Capitals and dotted
 * initials (2026-10-31, g7) are said AS A WORD (`acronym`: NASA, as printed) or
 * LETTER BY LETTER (`initials`: spelled "U S M C" for the narrator, see `lettered`).
 * So once the model says which a meaning is, its reading is not a judgement.
 */
export function acronymRead(form: PrintedForm, sense: GlossarySense): GlossarySense {
  if (form.kind === 'roman') {
    /*
     * A NUMERAL'S READING GIVEN WITHOUT ITS NAME. "Leopold II" answered "the
     * Second" (measured 2026-10-03, all thirteen Leopolds in The Pursuit of Power)
     * is the numeral's reading, unambiguously: the phrase is the name and that.
     */
    const words = form.key.split(' ');
    if (words.length === 2 && sense.reading.length > 0 && numberWordsOnly(sense.reading)
      && !sense.reading.toLowerCase().startsWith(`${words[0]!.toLowerCase()} `)) {
      return { ...sense, reading: `${words[0]} ${sense.reading}` };
    }
    return sense;
  }
  const initials = form.kind === 'caps' || isDottedInitials(form);
  if (!initials) {
    // Lower case used as a word ("esp", "laser"): said as printed, whatever the model called it.
    if (sense.kind === 'acronym' || sense.kind === 'initials') return { ...sense, reading: '', periodIsPart: false };
    return sense;
  }
  if (sense.kind === 'acronym') return { ...sense, reading: '', periodIsPart: false };
  if (sense.kind === 'initials') return lettered(form, sense);
  const given = sense.reading.replace(/[\s.]/g, '');
  // A shouted word ("THE" → "the") and a numeral keep their reading; one that is the form again is as printed.
  if (sense.kind === 'word' || sense.kind === 'numeral') return given === form.key ? { ...sense, reading: '' } : sense;
  /*
   * ITS OWN LETTERS — as printed, spaced, or no reading at all. Spaced, dotted, or
   * a short run they are said one by one; a longer run with a vowel, given as
   * printed, may be a word (SOMUA) and stays as printed.
   */
  if (given === '' || given.toUpperCase() === lettersOf(form).join('')) {
    return /\s/.test(sense.reading) || isDottedInitials(form) || lettersByRule(form) ? lettered(form, sense) : { ...sense, reading: '' };
  }
  /*
   * AN EXPANSION IS REFUSED (`senseProblem`), but a short one still says what the
   * form is: initials. Two or three capitals, or a run with no vowel, is said letter
   * by letter whatever it stands for — Foundry's cleanup holds the same rule ("US"
   * is "U S", never "us") — so it gets that reading rather than going to the
   * sentence pass; so do initials with periods (U.S.S.R.), which are never a word. A
   * longer run of capitals with a vowel may be said as a word (AIDS): refused.
   */
  if (isDottedInitials(form) || lettersByRule(form)) return lettered(form, sense);
  return sense;
}

/** The letters initials are said by, in capitals: "U.S." → U, S. */
function lettersOf(form: PrintedForm): string[] {
  return [...form.key.replace(/[^\p{L}]/gu, '').toUpperCase()];
}

/** Two or three letters, or no vowel: initials said letter by letter, whatever they stand for. */
function lettersByRule(form: PrintedForm): boolean {
  const letters = lettersOf(form);
  return letters.length <= 3 || !letters.some((l) => 'AEIOUY'.includes(l));
}

/**
 * INITIALS SAID LETTER BY LETTER ARE SPELLED FOR THE NARRATOR, SPACED (Owen,
 * 2026-10-31): *"voice models often have trouble with acronyms. they sometimes try
 * to read it as a word. USMC becomes yousmeck ... we cant spell it U. S. M. C.
 * though because it reads the letters like theyre sentences, with big long pauses
 * in there. maybe U S M C would be better"* — and *"i dont want it to spell out
 * acronyms"*: never the name they stand for. Capitals, single spaces, no periods —
 * the shape Foundry's cleanup already writes ("C E N T A G"). A dotted form's
 * periods belong to it, so "U.S." is replaced whole (`spotReplace` keeps a period
 * that also ends the sentence).
 */
function lettered(form: PrintedForm, sense: GlossarySense): GlossarySense {
  const letters = lettersOf(form);
  /*
   * ONE LETTER TWICE IS SAID AS PRINTED (Owen, 2026-10-31, the listen test on
   * owen-audiobook: *"S S performed worse than SS. other than that they were all
   * fine"* — the spaced clip ran 5.9 s against 2.8 s). So "SS" stays "SS", and
   * "S.S." loses only its periods. One sample; the rule is the repeated letter.
   */
  if (letters.length > 1 && new Set(letters).size === 1) {
    return form.kind === 'caps'
      ? { ...sense, kind: 'initials', reading: '', periodIsPart: false }
      : { ...sense, kind: 'initials', reading: letters.join(''), periodIsPart: true };
  }
  return { ...sense, kind: 'initials', reading: letters.join(' '), periodIsPart: isDottedInitials(form) };
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 3: placing each occurrence
// ─────────────────────────────────────────────────────────────────────────────

/** Below this, a placing is not trusted and the spot is left to the sentence pass. */
export const PLACE_CONFIDENCE = 0.5;

/** The option a decide item answers when no listed meaning fits. */
const NONE = 'none';

/**
 * ── HOW A PLACING IS ASKED — the phrasing that measured, not the first one ──
 *
 * Measured 2026-10-03 on Hellworld's 23 "esp" (the psychic sense) and six
 * sentences using "esp." for especially, on the 27B: the occurrence marked
 * ⟦like this⟧ with "(said …)" after each meaning got 18/29 — "none" at 0.99 for
 * "Her esp kept trying to make sense of it". The PLAIN question — the sentence as
 * printed, the meanings by name, "something else" — got 29/29. So: plain. A
 * sentence printing the form twice names which one in words rather than marks.
 */
export function placingItem(occurrence: FormOccurrence): string {
  const s = occurrence.sentence;
  const times = s.split(occurrence.printed).length - 1;
  if (times <= 1) return `Sentence: ${s}`;
  const which = s.slice(0, occurrence.inSentence).split(occurrence.printed).length;
  const ordinal = ['first', 'second', 'third', 'fourth', 'fifth'][which - 1] ?? `number ${which}`;
  return `Sentence: ${s}\n(Asked about the ${ordinal} "${occurrence.printed}" in it.)`;
}

/** The decide door's options for a form: one per meaning, by name, and something else. */
export function placingOptions(senses: readonly GlossarySense[]): Record<string, string> {
  const options: Record<string, string> = {};
  senses.forEach((sense, i) => { options[`s${i}`] = sense.meaning; });
  options[NONE] = 'something else';
  return options;
}

export function placingState(form: PrintedForm): string {
  return `A book prints "${form.key}". It can mean different things. You will be shown sentences from the book.`;
}

export function placingInstructions(form: PrintedForm): string {
  return `What does "${form.key}" mean in this sentence?`;
}

/** The digest a placing is filed under: its meanings and its occurrences. */
/**
 * The digest a placing is filed under: the meanings BY NAME and the occurrences.
 * Not their readings — a placing asks which meaning, never how it is said, so a
 * reading decided after the placing (or corrected by a person) does not undo it.
 */
export function placingDigest(senses: readonly GlossarySense[], occurrences: readonly FormOccurrence[], model: string): string {
  return createHash('sha256').update(JSON.stringify([
    GLOSSARY_PROMPT_VERSION, model,
    senses.map((s) => s.meaning),
    occurrences.map((o) => [o.at, o.nth, o.printed, o.sentence, o.inSentence]),
  ]), 'utf8').digest('hex');
}

/** One decide answer: the option chosen and how sure. */
export interface PlacingAnswer {
  choice: string;
  confidence: number;
  /** The door's probability per option, where it gave them — what lets meanings said alike pool their weight. */
  probabilities?: Readonly<Record<string, number | null>>;
}

/**
 * WHERE ONE ANSWER PLACES AN OCCURRENCE, or null. Meanings said the SAME WAY are
 * one choice for the narrator, so their probabilities are pooled: "St" as a
 * saint's title and "St" in "St Petersburg" are both "Saint", and an occurrence
 * the door split between them (0.48 and 0.47, measured 2026-10-03 — thirteen left
 * unplaced) is a confident "Saint". It goes to the likeliest of the pooled meanings.
 */
export function placeAnswer(senses: readonly GlossarySense[], answer: PlacingAnswer): number | null {
  const said = (s: GlossarySense): string => `${s.reading}\u0000${s.reading.length > 0 && s.periodIsPart}`;
  const p = answer.probabilities;
  if (p === undefined) {
    const index = /^s(\d+)$/.exec(answer.choice);
    if (index === null) return null;
    // One way of saying it (see below): any meaning the door picked is that way.
    if (new Set(senses.map(said)).size === 1) return Number(index[1]);
    return answer.confidence >= PLACE_CONFIDENCE ? Number(index[1]) : null;
  }
  const pooled = new Map<string, { mass: number; best: number; bestP: number }>();
  senses.forEach((sense, i) => {
    const one = p[`s${i}`] ?? 0;
    const group = pooled.get(said(sense)) ?? { mass: 0, best: i, bestP: -1 };
    group.mass += one;
    if (one > group.bestP) { group.best = i; group.bestP = one; }
    pooled.set(said(sense), group);
  });
  let top: { mass: number; best: number } | null = null;
  for (const group of pooled.values()) if (top === null || group.mass > top.mass) top = group;
  const none = p[NONE] ?? 0;
  /*
   * ONE WAY OF SAYING IT: the form has a single reading, so an occurrence is
   * that reading unless the door is confident it is something else. Placing is a
   * choice between readings; with one there is nothing to choose, and an unsure
   * answer handed to the sentence pass is a guess where the book had already
   * decided (measured 2026-10-03: Hellworld's 25th "Wolf IV", unsure at 0.4, was
   * read "Wolf the Fourth" there).
   */
  if (pooled.size === 1 && top !== null && !(answer.choice === NONE && none >= PLACE_CONFIDENCE)) return top.best;
  return top !== null && top.mass >= PLACE_CONFIDENCE && top.mass > none ? top.best : null;
}

/**
 * Place every occurrence of one form among its meanings — injected so the keeper
 * drives the whole glossary with no server.
 */
export type GlossaryPlacer = (
  form: PrintedForm, senses: readonly GlossarySense[], occurrences: readonly FormOccurrence[],
) => Promise<PlacingAnswer[]>;

/** The occurrences one decide request carries: the shared state is primed once per request. */
const PLACE_BATCH = 40;

/** The answer room one meanings question asks for (`chatAsker`). */
const MEANINGS_ANSWER_TOKENS = 1500;
/** At most this many sentences go back in a second look (`nowhere.slice(0, 6)`) or a focused ask. */
const SECOND_LOOK_SENTENCES = 6;

/**
 * THE CONTEXT THE LARGEST REQUEST OF THIS GUIDE CAN NEED, from the book alone,
 * before the model loads (Owen, 2026-11-12: "measure every time … This should
 * apply to Bookforge as well"). Counted with Foundry's arithmetic
 * (`requestNeed`, @owen/foundry-core), so the guide and the engine's acts ask
 * Crucible for context the same way.
 *
 * The first question about a form is known exactly. What follows it depends on
 * the model's own answers, so it is BOUNDED, not guessed:
 *  - a second look (or a focused ask) carries at most six of the form's
 *    sentences, so its six longest are counted, and the meanings it hands back
 *    came out of an answer capped at {@link MEANINGS_ANSWER_TOKENS}, so that is
 *    their room;
 *  - a placement carries the form's state, its meanings as options (the same
 *    room) and one sentence, so its longest is counted, with one token of answer.
 * Null when no form needs the model.
 */
export function glossaryContextNeed(forms: readonly PrintedForm[]): number | null {
  let need: number | null = null;
  const most = (n: number): void => { need = need === null ? n : Math.max(need, n); };
  for (const form of forms) {
    const longest = [...form.occurrences].map((o) => o.sentence)
      .sort((a, b) => b.length - a.length).slice(0, SECOND_LOOK_SENTENCES);
    most(requestNeed(GLOSSARY_SYSTEM, questionFor(form), MEANINGS_ANSWER_TOKENS));
    most(requestNeed(GLOSSARY_SYSTEM, questionFor(form, { sentences: longest, meanings: [] }), MEANINGS_ANSWER_TOKENS)
      + MEANINGS_ANSWER_TOKENS);
    const longestItem = form.occurrences.map(placingItem).reduce((a, b) => (b.length > a.length ? b : a), '');
    most(requestNeed(placingState(form), `${placingInstructions(form)}
${longestItem}`, 1) + MEANINGS_ANSWER_TOKENS);
  }
  return need;
}

// ─────────────────────────────────────────────────────────────────────────────
// Step 5: the guide Foundry is handed
// ─────────────────────────────────────────────────────────────────────────────

/**
 * WHAT ONE PLACED OCCURRENCE PRINTS. A spelling with no period is replaced by the
 * reading. One ending in a period ("esp.") depends on the meaning: where the
 * period is the abbreviation's, the reading consumes it — unless the occurrence
 * also ends its sentence, where the stop stays; where the period can only be the
 * sentence's (the psychic sense), it stays.
 */
export function spotReplace(occurrence: Pick<FormOccurrence, 'printed' | 'endsSentence'>, sense: GlossarySense): string {
  if (!occurrence.printed.endsWith('.')) return sense.reading;
  if (!sense.periodIsPart || occurrence.endsSentence) return `${sense.reading}.`;
  return sense.reading;
}

export interface SpotReading { find: string; replace: string; at: string; nth: number }

/**
 * WHAT APPLY WRITES INTO THE TEXT (Owen, 2026-11-01: *"i think maybe we should be able
 * to apply the pronunciation guide to any text ... with the ability to reverse it"*).
 * Every place the guide decided a reading for — a word a person took out of the
 * applied text aside — and nothing kept as printed, because a kept place changes
 * nothing. Built from the guide alone (each placed occurrence carries its spelling,
 * spot and whether it ends its sentence), so Apply asks no model and lists nothing.
 */
export function applyReadingsOf(entries: readonly GlossaryEntry[]): SpotReading[] {
  const out: SpotReading[] = [];
  for (const entry of entries) {
    if (entry.unapplied === true) continue;
    for (const placed of entry.occurrences) {
      if (placed.sense === null) continue;
      const sense = entry.senses[placed.sense];
      if (sense === undefined || sense.problem !== undefined || sense.reading.length === 0) continue;
      const replace = spotReplace({ printed: placed.printed, endsSentence: placed.endsSentence === true }, sense);
      if (replace === placed.printed) continue;
      out.push({ find: placed.printed, replace, at: placed.at, nth: placed.nth });
    }
  }
  return out;
}

/** Where Apply's readings for a step's guide are written: `<guide>.apply.json`, beside it. */
export function applyReadingsPath(files: GuideFiles): string {
  return files.glossary.replace(/\.json$/, '.apply.json');
}

/** Write Apply's readings for a step's guide; how many places they change. */
export async function writeApplyReadings(files: GuideFiles): Promise<{ path: string; places: number }> {
  const glossary = readGlossary(files.glossary, files.book);
  const readings = applyReadingsOf(glossary.entries);
  const file = applyReadingsPath(files);
  await writeAtomically(file, { format: FIXED_READINGS_FORMAT, readings });
  return { path: file, places: readings.length };
}

/**
 * THE GUIDE'S PLACES, KEPT AND NOT READ — for a cleanup its "Pronunciation adjusted"
 * step follows (Owen, 2026-11-02). Every spot of the guide's readings file with
 * `replace` = `find`: Foundry protects a kept spot from the sentence pass and writes
 * nothing over it (fixed-readings.ts), so the cleaned text keeps the printed word at
 * every place the guide decided, and the readings pass after the cleanup finds it
 * there to write the reading in. Written beside the readings as `.protect.json`.
 */
export async function writeProtectOnlyReadings(readingsPath: string): Promise<{ path: string; places: number }> {
  const body = JSON.parse(fs.readFileSync(readingsPath, 'utf8')) as { format?: unknown; readings?: unknown };
  if (body.format !== FIXED_READINGS_FORMAT || !Array.isArray(body.readings)) {
    throw new Error(`${readingsPath} is not a ${FIXED_READINGS_FORMAT} file, so the guide's places cannot be kept.`);
  }
  const readings = (body.readings as SpotReading[]).map((r) => ({ find: r.find, replace: r.find, at: r.at, nth: r.nth }));
  const file = readingsPath.replace(/\.json$/, '.protect.json');
  await writeAtomically(file, { format: FIXED_READINGS_FORMAT, readings });
  return { path: file, places: readings.length };
}

/**
 * THE GUIDE'S SPOTS: every occurrence the guide DECIDED, read or kept.
 *
 * A spot whose meaning is said as printed is handed over too, as a KEPT spot
 * (`replace` = `find`), because Foundry protects every spot from the sentence
 * pass. Measured 2026-10-03, Hellworld's first clean with the guide: Owen's "esp",
 * decided as printed, was still rewritten "especial" twice and "ESP" once by the
 * sentence pass — a decision that changed nothing had protected nothing. A form a
 * person decided as printed outright (no meanings) keeps every occurrence. What
 * is NOT handed over is an occurrence nothing decided — placed nowhere, or in a
 * meaning whose reading cannot be given to the book — which the sentence pass
 * reads, as before the guide.
 */
export function spotReadingsOf(entries: readonly GlossaryEntry[], forms: ReadonlyMap<string, PrintedForm>): SpotReading[] {
  const out: SpotReading[] = [];
  for (const entry of entries) {
    const form = forms.get(`${entry.kind}\u0000${entry.key}`);
    if (form === undefined) continue;
    if (entry.senses.length === 0 && entry.decision === 'as-printed') {
      for (const o of form.occurrences) out.push({ find: o.printed, replace: o.printed, at: o.at, nth: o.nth });
      continue;
    }
    const where = new Map(form.occurrences.map((o) => [`${o.at}\u0000${o.printed}\u0000${o.nth}`, o] as const));
    for (const placed of entry.occurrences) {
      if (placed.sense === null) continue;
      const sense = entry.senses[placed.sense];
      if (sense === undefined || sense.problem !== undefined) continue;
      const occurrence = where.get(`${placed.at}\u0000${placed.printed}\u0000${placed.nth}`);
      if (occurrence === undefined) continue;
      const replace = sense.reading.length === 0 ? occurrence.printed : spotReplace(occurrence, sense);
      out.push({ find: occurrence.printed, replace, at: occurrence.at, nth: occurrence.nth });
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Asking
// ─────────────────────────────────────────────────────────────────────────────

/** One meanings question, answered — injected so the keeper drives the glossary with no server. */
export type GlossaryAsker = (
  form: PrintedForm, secondLook: SecondLook | null, focus: string | null,
) => Promise<GlossaryAnswer | string>;

/** Meanings questions in flight at once: the depth the measurement ran at. */
const GLOSSARY_DEPTH = 8;
/** Placing requests in flight at once. */
const PLACE_DEPTH = 4;

/**
 * A GUIDE IS A QUEUE ROW, SO ITS QUESTIONS WAIT IN THE SERVER'S LINE
 * ({@link CRUCIBLE_BATCH_QUEUE}). It keeps {@link GLOSSARY_DEPTH} questions in
 * flight and an engine admits what it admits — the Mac's mlx-lm took 4 — so
 * with this app's default of "never queue" the rest were refused
 * `chat_queue_full` on every wave, the four tries below ran out in ~14 s, and
 * the row parked (2026-10-22). Busy is the server's line to hold, not a
 * refusal to retry here.
 *
 * WEATHER ON ONE REQUEST IS RETRIED, then waited on with a sentence. Four tries
 * over ~14 s; past it the row waits and asks again, and every decision already
 * made is in the file, so the resume asks only what is left.
 */
const WEATHER_TRIES = 4;
const WEATHER_BACKOFF_MS = [2_000, 4_000, 8_000];

function isWeather(err: unknown): boolean {
  if (err instanceof CrucibleUnreachable || err instanceof CrucibleBusy) return true;
  const status = (err as { status?: unknown })?.status;
  return typeof status === 'number' && (status === 502 || status === 503 || status === 504);
}

async function withWeather<T>(signal: AbortSignal, call: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call();
    } catch (err) {
      if (signal.aborted) throw err;
      if (!isWeather(err) || attempt >= WEATHER_TRIES) throw err;
      await new Promise((resolve) => setTimeout(resolve, WEATHER_BACKOFF_MS[attempt - 1] ?? 8_000));
    }
  }
}

function chatAsker(server: string, model: string, signal: AbortSignal): GlossaryAsker {
  return async (form, secondLook, focus) => {
    const client = await crucibleClientFor(server, CRUCIBLE_CLIENT_NAME, CRUCIBLE_BATCH_QUEUE);
    const sampling = await samplingFor(client, server, model, 0);
    const reply = await withWeather(signal, () => client.chat({
      model,
      act: 'analysis',
      ...sampling,
      maxTokens: MEANINGS_ANSWER_TOKENS,
      thinking: false,
      messages: [
        { role: 'system', content: GLOSSARY_SYSTEM },
        { role: 'user', content: questionFor(form, secondLook, focus) },
      ],
      responseFormat: {
        type: 'json_schema',
        json_schema: { name: 'glossary_meanings', strict: true, schema: ANSWER_SCHEMA },
      },
      signal,
    }));
    if (reply.finishReason === 'length') return 'the answer was cut off before it finished';
    // Null only when the model called tools (client 2.0.30), and none were offered.
    if (reply.content === null) return 'the answer was tool calls with no text, and no tools were offered';
    return parseAnswer(reply.content);
  };
}

function decidePlacer(server: string, model: string, signal: AbortSignal): GlossaryPlacer {
  return async (form, senses, occurrences) => {
    const client = await crucibleClientFor(server, CRUCIBLE_CLIENT_NAME, CRUCIBLE_BATCH_QUEUE);
    const options = placingOptions(senses);
    const state = placingState(form);
    const out: PlacingAnswer[] = [];
    for (let from = 0; from < occurrences.length; from += PLACE_BATCH) {
      const batch = occurrences.slice(from, from + PLACE_BATCH);
      const reply = await withWeather(signal, () => client.decideItems({
        model,
        state,
        instructions: placingInstructions(form),
        options,
        items: batch.map((o) => ({ text: placingItem(o) })),
        // A label outside the engine's top tokens answers over the letters it did return.
        missing: 'report',
      }, { act: 'analysis', signal }));
      for (const answer of reply.answers) {
        out.push({ choice: answer.choice, confidence: answer.confidence, probabilities: answer.probabilities });
      }
    }
    return out;
  };
}

/** Run `work` over `items`, `depth` at a time. */
async function pool<T>(items: readonly T[], depth: number, signal: AbortSignal, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(depth, items.length) }, async () => {
    while (next < items.length) {
      if (signal.aborted) throw signal.reason;
      await work(items[next++]!);
    }
  }));
}

export interface GlossaryOutcome {
  /** The guide to hand the run, or null when nothing in the book is read differently. */
  readingsPath: string | null;
  /** How many forms the book prints. */
  forms: number;
  /** How many meanings questions were asked this time (0 when every one was already answered). */
  asked: number;
  /** How many occurrences were placed this time. */
  placed: number;
  /** How many spots the guide reads. */
  readings: number;
  /** Occurrences of a form with a reading that are left as printed, to their sentence: placed in no meaning, or in an unusable one. */
  unplaced: number;
}

export interface EnsureGlossaryOptions {
  /** The step's guide files and its forms (`guideOfRequest` / `guideAtStep`). */
  source: GuideSource;
  /** The Crucible the run was admitted to, by name. The glossary asks the same machine. */
  server: string;
  signal: AbortSignal;
  /** One line for the row and the log. */
  report: (line: string) => void;
  /** Injected for the keeper; production chats. */
  ask?: GlossaryAsker;
  /** Injected for the keeper; production asks the decide door. */
  place?: GlossaryPlacer;
  /** The model's name, when the two are injected. Production asks the server. */
  model?: string;
  /**
   * START FROM ZERO: every decision in the guide is dropped, a person's included,
   * and the whole book is decided again. Only the guide step is ever told this; a
   * cleanup keeps the guide as it stands and decides only what it lacks.
   */
  fromZero: boolean;
}

/**
 * MAKE SURE THIS BOOK'S GUIDE ANSWERS EVERY FORM AND EVERY SPOT IT PRINTS, and
 * write the readings the run will be handed. Returns where they are.
 *
 * What the guide already decides is KEPT — a form's meanings, and every spot
 * already placed — and only what it lacks is asked: a form it has never seen, an
 * occurrence it has not placed. Nothing at all, for a book whose guide is whole.
 */
export async function ensureNarrationGlossary(opts: EnsureGlossaryOptions): Promise<GlossaryOutcome> {
  const { server, report, signal } = opts;
  const files = opts.source.files;

  report('glossary: listing the book\'s printed forms');
  const listed = await opts.source.list() as { format?: unknown; forms?: unknown };
  if (listed?.format !== 'printed-forms/v1' || !Array.isArray(listed.forms)) {
    throw new Error('Foundry listed the book\'s printed forms in a shape this app does not read (expected printed-forms/v1).');
  }
  const forms = listed.forms as PrintedForm[];
  if (forms.some((f) => !Array.isArray(f.occurrences))) {
    throw new Error('Foundry listed the book\'s printed forms without their occurrences — a vendored Foundry older '
      + 'than the spot readings. Re-vendor foundry-app.');
  }
  /*
   * A BOOK THAT PRINTS NO FORM ASKS NOTHING, not even which model would answer —
   * and is handed nothing. A guide left from an earlier text is removed, because
   * what it would read is no longer printed.
   */
  if (forms.length === 0) {
    fs.rmSync(files.readings, { force: true });
    report('glossary: the book prints no form a narrator reads differently');
    return { readingsPath: null, forms: 0, asked: 0, placed: 0, readings: 0, unplaced: 0 };
  }

  // The model this app sizes the analysis act at, unless the keeper named one.
  let model = opts.model;
  if (model === undefined) {
    model = await modelForAct(server, 'analysis', processTextVenueHost());
  }
  const formKey = (f: { kind: string; key: string }): string => `${f.kind}\u0000${f.key}`;
  const formsByKey = new Map(forms.map((f) => [formKey(f), f] as const));

  const existed = hasGuide(files);
  const stored = readGlossary(files.glossary, files.book);
  /*
   * FROM ZERO, NOTHING IS KEPT — the model's decisions and a person's alike. A
   * guide is otherwise the guide: what it decides stands until it is started again.
   */
  const glossary: GlossaryFile = opts.fromZero || !existed
    ? { format: GLOSSARY_FORMAT, book: files.book, built: new Date().toISOString(), entries: [] }
    : stored;
  if (opts.fromZero && stored.entries.length > 0) {
    report(`glossary: starting over — the guide's ${stored.entries.length} decided form(s) are dropped`);
  }
  const had = new Map(glossary.entries.map((e) => [formKey(e), e] as const));
  const listedKeys = new Set(forms.map(formKey));
  /*
   * A FORM THE TEXT NO LONGER LISTS: a person's decision about it is kept in the file,
   * unread, in case it comes back. The model's is dropped — it answered a question
   * nobody is asking now, and kept it would sit in the review as a form with nothing
   * behind it (The Pursuit of Power, 2026-10-10: "m" and "c", once the collector
   * stopped taking a lone letter for a numeral).
   */
  const orphans = glossary.entries.filter((e) => !listedKeys.has(formKey(e)) && e.by === 'person');
  const dropped = glossary.entries.filter((e) => !listedKeys.has(formKey(e)) && e.by !== 'person').length;
  if (dropped > 0) report(`glossary: ${dropped} decided form(s) the text no longer lists are dropped`);

  const spotKey = (o: { at: string; printed: string; nth: number }): string => `${o.at}\u0000${o.printed}\u0000${o.nth}`;
  // ── What needs asking: a form the guide has never seen ───────────────────
  const entries = new Map<string, GlossaryEntry>();
  const toAsk: PrintedForm[] = [];
  for (const form of forms) {
    const before = had.get(formKey(form));
    if (before !== undefined) {
      // Its decisions stand; a spot the book no longer lists as this form is dropped from it.
      const listedSpots = new Set(form.occurrences.map(spotKey));
      entries.set(formKey(form), {
        ...before, count: form.count, printed: form.printed,
        occurrences: before.occurrences.filter((o) => listedSpots.has(spotKey(o))),
      });
    } else {
      toAsk.push(form);
    }
  }
  if (existed && !opts.fromZero) {
    report(toAsk.length === 0
      ? `glossary: this step's guide decides all ${forms.length} printed form(s)`
      : `glossary: this step's guide decides ${forms.length - toAsk.length} of ${forms.length} printed form(s); `
        + `${toAsk.length} it has not seen are decided now`);
  }
  // A form with meanings is placed where the guide has not placed it: every spot, for a form asked now.
  const toPlace = (): PrintedForm[] => forms.filter((form) => {
    const entry = entries.get(formKey(form));
    if (entry === undefined || entry.senses.length === 0) return false;
    const placed = new Set(entry.occurrences.map(spotKey));
    return form.occurrences.some((o) => !placed.has(spotKey(o)));
  });
  /** The forms whose meanings were asked in THIS run — only these get a second look or a sense-by-sense read. */
  const askedNow = new Set<string>();

  /*
   * ONE WRITE AT A TIME. The pool saves from several workers, and a write that is
   * waiting out a held file must not have the next one write the same `.partial`
   * underneath it. Each save takes the entries as they stand when it is called.
   */
  let saving: Promise<void> = Promise.resolve();
  const save = (): Promise<void> => {
    const ordered = forms.map((f) => entries.get(formKey(f))).filter((e): e is GlossaryEntry => e !== undefined);
    const body = { ...glossary, entries: [...ordered, ...orphans] };
    saving = saving.then(() => writeAtomically(files.glossary, body));
    return saving;
  };

  let asked = 0;
  let placedNow = 0;
  const needsModel = toAsk.length > 0 || toPlace().length > 0;
  if (needsModel) {
    report(`glossary: ${forms.length} printed form(s); asking ${model} on "${server}" about ${toAsk.length}`);
    let lease: CrucibleLease | null = null;
    try {
      // An upstream-routed class has no card to hold (text-acts.ts); a local one needs its turn.
      if (opts.ask === undefined && !isUpstreamModelId(model)) {
        try {
          // Sized for this guide's largest request, measured from the forms still to decide.
          const pending = new Set([...toAsk, ...toPlace()].map(formKey));
          const contextTokens = glossaryContextNeed(forms.filter((f) => pending.has(formKey(f))));
          report(contextTokens === null
            ? 'glossary: no request to size'
            : `glossary: the largest request can need ${contextTokens} tokens; the model loads at that`);
          lease = await takeCrucibleLease({
            server, kind: 'model', id: model, act: 'analysis', signal,
            ...(contextTokens === null ? {} : { contextTokens }),
            onQueue: (line) => report(`glossary: ${line}`),
            onLog: (line) => console.log(`[GLOSSARY] ${line}`),
          });
        } catch (err) {
          throw asSessionWait(err, server, 'analysis');
        }
      }
      const ask = opts.ask ?? chatAsker(server, model, signal);
      const place = opts.place ?? decidePlacer(server, model, signal);
      const at = new Date().toISOString();

      const meaningsOf = async (form: PrintedForm, secondLook: SecondLook | null): Promise<GlossaryEntry> => {
        let answer: GlossaryAnswer | string;
        try {
          answer = await ask(form, secondLook, null);
        } catch (err) {
          throw weatherWait(err, server);
        }
        const base = {
          key: form.key, kind: form.kind, count: form.count, printed: form.printed,
          by: 'model' as const, model, question: questionDigest(form, model), occurrences: [], at,
        };
        if (typeof answer === 'string') {
          // An answer nobody can read leaves the form as printed — the sentence pass, as before.
          return { ...base, decision: 'as-printed', senses: [], why: `left to each sentence: ${answer}` };
        }
        const senses = answer.senses.map((given) => {
          const sense = acronymRead(form, given);
          const problem = senseProblem(form, sense);
          return problem === null ? sense : { ...sense, problem };
        });
        // Initials the model kept as printed are spelled by rule, and a spelling is a reading.
        const decision = senses.some((s) => s.reading.length > 0 && s.problem === undefined) ? 'reading' : answer.decision;
        return { ...base, decision, senses, why: answer.why };
      };

      // ── Step 2: the meanings ──────────────────────────────────────────────
      let done = 0;
      await pool(toAsk, GLOSSARY_DEPTH, signal, async (form) => {
        entries.set(formKey(form), await meaningsOf(form, null));
        askedNow.add(formKey(form));
        asked += 1;
        done += 1;
        report(`glossary: meanings ${done}/${toAsk.length}`);
        await save();
      });

      // ── Steps 3 and 4: placing, with one second look ──────────────────────
      const placing = toPlace();
      const total = placing.reduce((n, f) => n + f.occurrences.length, 0);
      let placedSoFar = 0;
      const placeForm = async (form: PrintedForm, entry: GlossaryEntry): Promise<{ entry: GlossaryEntry; nowhere: string[] }> => {
        // What the guide already placed stands; only the spots it has not placed are asked.
        const kept = new Map(entry.occurrences.map((o) => [spotKey(o), o] as const));
        const open = form.occurrences.filter((o) => !kept.has(spotKey(o)));
        let answers: PlacingAnswer[];
        try {
          answers = open.length === 0 ? [] : await place(form, entry.senses, open);
        } catch (err) {
          throw weatherWait(err, server);
        }
        if (answers.length !== open.length) {
          throw new Error(`The decide door answered ${answers.length} of ${open.length} occurrences of "${form.key}". `
            + 'Nothing was placed for it.');
        }
        const nowhere: string[] = [];
        const placed: PlacedOccurrence[] = form.occurrences.map((o) => {
          const before = kept.get(spotKey(o));
          if (before !== undefined) return { ...before, sentence: o.sentence, endsSentence: o.endsSentence };
          const answer = answers[open.indexOf(o)]!;
          const sense = placeAnswer(entry.senses, answer);
          if (sense === null && answer.choice === NONE && answer.confidence >= PLACE_CONFIDENCE) nowhere.push(o.sentence);
          return {
            at: o.at, nth: o.nth, printed: o.printed, sense, p: answer.confidence,
            sentence: o.sentence, endsSentence: o.endsSentence,
          };
        });
        placedNow += open.length;
        placedSoFar += open.length;
        report(`glossary: placing ${Math.min(placedSoFar, total)}/${total} occurrence(s)`);
        return {
          entry: { ...entry, occurrences: placed, placed: placingDigest(entry.senses, form.occurrences, model!) },
          nowhere,
        };
      };
      await pool(placing, PLACE_DEPTH, signal, async (form) => {
        const first = await placeForm(form, entries.get(formKey(form))!);
        let entry = first.entry;
        /*
         * A MEANING THE SAMPLES MISSED. Occurrences the door placed confidently in
         * NONE of the meanings are evidence of another: the meanings are asked
         * again with those sentences, and the form placed again — once. A person's
         * meanings are theirs, so a form they decided is never re-asked.
         */
        if (first.nowhere.length > 0 && entry.by === 'model' && askedNow.has(formKey(form))) {
          const again = await meaningsOf(form, { sentences: [...new Set(first.nowhere)].slice(0, 6), meanings: entry.senses });
          asked += 1;
          if (again.senses.length > 0) entry = (await placeForm(form, again)).entry;
          else entry = { ...again, why: `${again.why} (asked again: ${first.nowhere.length} occurrence(s) fitted no meaning)` };
        }
        /*
         * ── EACH MEANING'S READING, ASKED WITH ITS OWN SENTENCES ─────────────────
         *
         * Measured 2026-10-03: with one meaning, the 27B reads a form right ("esp"
         * → "ESP", "Wolf IV" → "Wolf Four"); asked to NAME two meanings and say both
         * in one answer, it expanded the psychic sense to "extrasensory perception",
         * then to "esper", and with thinking on read the planet "Wolf the Fourth".
         * So a form of several meanings is read meaning by meaning, once placed:
         * each is asked alone, shown only the sentences placed in it — the
         * one-meaning question the model answers well, with better evidence than
         * the first samples. A person's meanings are theirs and are not re-read.
         */
        if (entry.by === 'model' && askedNow.has(formKey(form)) && entry.decision === 'reading' && entry.senses.length > 1) {
          const read: GlossarySense[] = [];
          for (const [i, sense] of entry.senses.entries()) {
            const mine = form.occurrences.filter((o) => entry.occurrences.some((p) => p.sense === i
              && p.at === o.at && p.printed === o.printed && p.nth === o.nth));
            if (mine.length === 0) { read.push(sense); continue; }
            const step = Math.max(1, Math.floor(mine.length / 6));
            const samples = mine.filter((_, k) => k % step === 0).slice(0, 6).map((o) => ({ parts: o.at, sentence: o.sentence }));
            let answer: GlossaryAnswer | string;
            try {
              answer = await ask({ ...form, count: mine.length, samples }, null, sense.meaning);
            } catch (err) {
              throw weatherWait(err, server);
            }
            asked += 1;
            if (typeof answer === 'string') {
              read.push({ ...sense, problem: `its own reading could not be asked: ${answer}` });
              continue;
            }
            const alone = answer.senses[0];
            const given: GlossarySense = alone === undefined
              ? { ...sense, kind: 'word', reading: '', periodIsPart: sense.periodIsPart }
              : { meaning: sense.meaning, kind: alone.kind, reading: alone.reading, periodIsPart: alone.periodIsPart };
            const settled = acronymRead(form, given);
            const problem = senseProblem(form, settled);
            read.push(problem === null ? settled : { ...settled, problem });
          }
          entry = { ...entry, senses: read };
        }
        entries.set(formKey(form), entry);
        await save();
      });
    } finally {
      await lease?.release();
    }
  }
  await save();

  // ── Step 5: the guide ─────────────────────────────────────────────────────
  const final = forms.map((f) => entries.get(formKey(f))!);
  const readings = spotReadingsOf(final, formsByKey);
  // Left to their sentence: placed in no meaning, or in one whose reading cannot be given to the book.
  const unplaced = final.filter((e) => e.decision === 'reading')
    .reduce((n, e) => n + e.occurrences.filter((o) => o.sense === null || e.senses[o.sense]?.problem !== undefined).length, 0);
  const outcome = { forms: forms.length, asked, placed: placedNow, readings: readings.length, unplaced };
  if (readings.length === 0) {
    fs.rmSync(files.readings, { force: true });
    report(`glossary: ${forms.length} printed form(s), and no spot the guide decided`);
    return { readingsPath: null, ...outcome };
  }
  await writeAtomically(files.readings, { format: FIXED_READINGS_FORMAT, readings });
  const read = readings.filter((r) => r.replace !== r.find).length;
  report(`glossary: ${read} spot(s) read and ${readings.length - read} kept as printed across ${forms.length} form(s)`
    + `${unplaced > 0 ? `; ${unplaced} occurrence(s) left to their sentence` : ''}`
    + `${asked === 0 && placedNow === 0 ? ' (every decision already made)' : ''}`);
  return { readingsPath: files.readings, ...outcome };
}

/** Weather past its budget is the row's wait; anything else travels as it is. */
function weatherWait(err: unknown, server: string): unknown {
  if (!isWeather(err)) return err;
  const line = `glossary: crucible "${server}" did not answer after ${WEATHER_TRIES} tries `
    + `(${err instanceof Error ? err.message : String(err)}); the decisions made so far are kept`;
  return Object.assign(new Error(line), { transient: true as const, transientLine: line });
}
