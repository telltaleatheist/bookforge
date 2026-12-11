#!/usr/bin/env node
/**
 * Keeper: a Drama 3 book is packed TOWARD its voice's target, in sentences, never past its cap.
 *
 *   npx tsc -p tsconfig.electron.json && node tools/test-drama3-target-packer.js
 *
 * Owen, decision #585 (2026-12-08): about 500-600 characters a chunk, cut at sentence ends. Crucible
 * states it as `target_chars` (550 for deathstalker-drama3) and a cap (`max_chars` 1000), and Owen
 * asked that Drama 3 not inherit Higgs's packing ("these are totally different engines").
 * `packTowardTarget` is that rule; `chunkDocument` takes it when prep is handed a target.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { skipLine } = require('./keeper-skip.js');

const REPO = path.resolve(__dirname, '..');
const MOD = path.join(REPO, 'dist', 'electron', 'narrator', 'text', 'paragraph-packer.js');
if (!fs.existsSync(MOD)) {
  console.log(skipLine('dist/electron/narrator/text/paragraph-packer.js is not built — run npx tsc -p tsconfig.electron.json'));
  process.exit(0);
}
const packer = require(MOD);

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`FAIL  ${name}\n      ${err && err.message}`);
  }
}

let at = 0;
const block = (text, kind = 'paragraph') => ({ text, kind, doc: 'd', index: at++ });
/** A sentence of about `n` characters, ending in a full stop. */
function sentence(n, word = 'word') {
  const words = [];
  while (words.join(' ').length < n - 1) words.push(word);
  const s = words.join(' ');
  return `${s[0].toUpperCase()}${s.slice(1)}.`;
}
const spokenLength = (chunk) => chunk.replace(/\[[a-z]+\]/g, '').length;
const LEAD = '[break]';

check('long paragraphs are cut at sentence ends into chunks near the target', () => {
  at = 0;
  const para = Array.from({ length: 30 }, () => sentence(90)).join(' ');
  const report = packer.packTowardTarget([block(para), block(para)], 550, 1000);
  const lengths = report.chunks.map((c) => spokenLength(c.text));
  // Every chunk but each run's last lands within one sentence of the target.
  for (const n of lengths.slice(0, -1)) assert.ok(n >= 550 - 90 && n <= 550 + 90, `a chunk of ${n} chars, target 550`);
  for (const c of report.chunks) {
    assert.ok(c.text.startsWith(LEAD), 'a chunk lost its lead marker');
    assert.ok(/\.$/.test(c.text), `a chunk does not end at a sentence end: ${c.text.slice(-20)}`);
  }
});

check('short paragraphs join until the target, and never past the cap', () => {
  at = 0;
  const blocks = Array.from({ length: 20 }, () => block(sentence(120)));
  const report = packer.packTowardTarget(blocks, 550, 1000);
  for (const c of report.chunks) assert.ok(spokenLength(c.text) <= 1000);
  const firsts = report.chunks.slice(0, -1).map((c) => spokenLength(c.text));
  // Within half a paragraph (121 chars) of the target, counted with the 7-char lead marker the cap counts.
  for (const n of firsts) assert.ok(Math.abs(n + LEAD.length - 550) <= 61, `a chunk of ${n} chars, target 550`);
  assert.ok(report.merges > 0, 'nothing merged');
});

check('a heading starts a chunk and travels with the text after it; a scene break stands between', () => {
  at = 0;
  const blocks = [
    block(sentence(300)),
    block('Chapter Two', 'heading'),
    block(sentence(300)),
    block('', 'scene-break'),
    block(sentence(300)),
  ];
  const report = packer.packTowardTarget(blocks, 550, 1000);
  assert.strictEqual(report.chunks.length, 3, report.chunks.map((c) => c.text.slice(0, 30)).join(' | '));
  assert.ok(report.chunks[1].text.startsWith(`${LEAD}[heading]Chapter Two`), report.chunks[1].text.slice(0, 40));
  assert.deepStrictEqual(report.chunks[1].blocks, [1, 2]);
});

check('a sentence over the cap is cut at a clause, and one no clause divides is refused by name', () => {
  at = 0;
  const long = `${Array.from({ length: 12 }, () => sentence(100).slice(0, -1)).join(', ')}.`;
  const report = packer.packTowardTarget([block(long)], 550, 600);
  for (const c of report.chunks) assert.ok(spokenLength(c.text) <= 600, `a ${spokenLength(c.text)}-char chunk past a 600 cap`);
  assert.ok(report.sentencesClauseSplit > 0, 'the clause cut was not used');
  at = 0;
  assert.throws(() => packer.packTowardTarget([block(`${'a'.repeat(700)}.`)], 550, 600), packer.SentenceOverCapUnsplittable);
});

check('every clause piece fits behind the lead marker, not only the first (Kershaw, 2026-12-09)', () => {
  // Cut at ';', the second piece is under the 500 cap but over the 493 the lead marker leaves.
  // It must be cut again at its comma, never packed into a chunk past the cap.
  at = 0;
  const first = sentence(400).slice(0, -1);
  const second = `${sentence(250).slice(0, -1).toLowerCase()}, ${sentence(245).slice(0, -1).toLowerCase()}.`;
  assert.ok(second.length > 500 - LEAD.length && second.length <= 500, `the fixture's second piece is ${second.length} chars`);
  const report = packer.packTowardTarget([block(`${first}; ${second}`)], 450, 500);
  for (const c of report.chunks) assert.ok(c.text.length <= 500, `a ${c.text.length}-char chunk past a 500 cap`);
});

check('a target above the cap is refused', () => {
  assert.throws(() => packer.packTowardTarget([block('Hi.')], 1200, 1000), /within the cap/);
});

check('chunkDocument packs toward the target when prep hands it one, and by the band when it does not', () => {
  const html = `<html><body>${Array.from({ length: 12 }, () => `<p>${Array.from({ length: 4 }, () => sentence(110)).join(' ')}</p>`).join('')}</body></html>`;
  const base = { cap: 1000, floorChars: 300, sourceKind: packer.EPUB_NATIVE, skipHeadings: false, sentencePerParagraph: false, log: () => undefined };
  const aimed = packer.chunkDocument(0, html, 'd.xhtml', { ...base, targetChars: 550 });
  const banded = packer.chunkDocument(0, html, 'd.xhtml', base);
  const middle = (chunks) => chunks.slice(0, -1).map(spokenLength);
  for (const n of middle(aimed.texts)) assert.ok(Math.abs(n - 550) <= 120, `target policy made a ${n}-char chunk`);
  assert.notDeepStrictEqual(aimed.texts, banded.texts, 'the target changed nothing');
  assert.strictEqual(aimed.paragraphStarts.length, aimed.texts.length, 'paragraph starts are not index-aligned with the texts');
});

check('a chunk is marked paragraphStart exactly when its text begins a paragraph (BF-14, for Crucible lanes)', () => {
  at = 0;
  // Three paragraphs of four 110-char sentences each, aimed at 250: every paragraph is cut mid-way.
  const paras = Array.from({ length: 3 }, (_, p) => Array.from({ length: 4 }, (_, n) => `P${p}s${n} ${sentence(105)}`).join(' '));
  const report = packer.packTowardTarget(paras.map((t) => block(t)), 250, 1000);
  const opensParagraph = (c) => /^\[break\](\[heading\])?P\ds0 /.test(c.text);
  assert.ok(report.chunks.some((c) => !c.paragraphStart), 'no chunk fell mid-paragraph, so the test proves nothing');
  for (const c of report.chunks) {
    assert.strictEqual(c.paragraphStart, opensParagraph(c), `paragraphStart=${c.paragraphStart} on ${c.text.slice(0, 20)}`);
  }
  at = 0;
  const headed = packer.packTowardTarget([block('Chapter Two', 'heading'), block(sentence(100))], 550, 1000);
  assert.ok(headed.chunks[0].paragraphStart, 'a chunk opening with a heading is a paragraph start');
});

const caps = require(path.join(REPO, 'dist', 'electron', 'narrator', 'text', 'caps.js'));

check('Drama 3 joins spaced capitals into the acronym they spell; A and I stay words (BF-12)', () => {
  const cases = [
    ['The F B I had the file.', 'The FBI had the file.'],
    ['The S S and the S A marched.', 'The SS and the SA marched.'],
    ['He joined the N S D A P in nineteen twenty-five.', 'He joined the NSDAP in nineteen twenty-five.'],
    ['The U S and the U K signed.', 'The US and the UK signed.'],
    ['J R R Tolkien wrote it.', 'JRR Tolkien wrote it.'],
    ["The F B I's file, the S S-Obergruppenführer.", "The FBI's file, the SS-Obergruppenführer."],
    ['[break][heading]The U S A. Then I went.', '[break][heading]The USA. Then I went.'],
    ['Plan A I think so.', 'Plan A I think so.'],
    ['PART I A NEW DAWN', 'PART I A NEW DAWN'],
    ['I said I would, and Vitamin B helped.', 'I said I would, and Vitamin B helped.'],
  ];
  for (const [given, want] of cases) assert.strictEqual(caps.joinSpacedCapitals(given), want, given);
});

const d3 = require(path.join(REPO, 'dist', 'electron', 'narrator', 'text', 'drama3-text.js'));

check('Drama 3 folds a spaced dash between words to an unspaced em dash, and nothing else', () => {
  const cases = [
    ['Hitler himself - written in fury.', 'Hitler himself\u2014written in fury.'],
    ['the court \u2013 wary as ever', 'the court\u2014wary as ever'],
    ['a pause \u2014 then more', 'a pause\u2014then more'],
    ['"Go," he said - "now."', '"Go," he said\u2014"now."'],
    ['a well-known Hitler\u2013Stalin pact', 'a well-known Hitler\u2013Stalin pact'],
    ['- Opening line.', '- Opening line.'],
    ['ministers\u2014wary', 'ministers\u2014wary'],
  ];
  for (const [given, want] of cases) assert.strictEqual(d3.foldSpacedDashes(given), want, given);
});

check('Drama 3 folds a caps lead-in to sentence case; a whole caps heading keeps Title Case', () => {
  const cases = [
    [['DROPPING THE golden cup, he spoke.', false], 'Dropping the golden cup, he spoke.'],
    [['WHEN I WAS young, the FBI came.', false], 'When I was young, the FBI came.'],
    [['THE FBI AGENTS came at dawn.', false], 'The FBI agents came at dawn.'],
    [['"WHY NOT," she said.', false], '"Why not," she said.'],
    [['The LORD said no.', false], 'The LORD said no.'],
    [['THE FOUR-YEAR PLAN', true], 'THE FOUR-YEAR PLAN'],
    [['THE FOUR-YEAR PLAN', false], 'The Four-year Plan'],
    [['The F B I came - late.', false], 'The FBI came\u2014late.'],
  ];
  for (const [[given, heading], want] of cases) assert.strictEqual(d3.drama3Text(given, heading), want, given);
  // Higgs and Listen keep Title Case lead-ins.
  assert.strictEqual(caps.foldCapsRun('DROPPING THE golden cup'), 'Dropping The golden cup');
});

check('chunkDocument applies the Drama 3 text rules only when asked, never for Higgs', () => {
  const html = '<html><body><h2>THE FOUR-YEAR PLAN</h2><p>DROPPING THE cup, the F B I and the S S met - late. Then they left.</p></body></html>';
  const base = { cap: 1000, floorChars: 0, sourceKind: packer.EPUB_NATIVE, skipHeadings: false, sentencePerParagraph: false, log: () => undefined };
  const drama = packer.chunkDocument(0, html, 'd.xhtml', { ...base, targetChars: 550, drama3Text: true }).texts.join(' | ');
  const higgs = packer.chunkDocument(0, html, 'd.xhtml', { ...base, floorChars: 120 }).texts.join(' | ');
  assert.ok(drama.includes('[heading]The Four-year Plan'), drama);
  assert.ok(drama.includes('Dropping the cup, the FBI and the SS met\u2014late.'), drama);
  assert.ok(higgs.includes('Dropping The cup, the F B I and the S S met - late.'), higgs);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exitCode = failures.length === 0 ? 0 : 1;
