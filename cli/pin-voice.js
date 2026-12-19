/**
 * pin-voice.js — which voice a CLI render narrates with: an id AND its identity, as the app's picker gives (BF-31).
 *
 * The app's voice picker carries `<id>#a:<adapter>` (or `#c:`/`#r:`), and the run is pinned to that model:
 * a server holding a different model under the same id is never chosen. The CLI used to send the id alone,
 * so every server listing the id counted as the voice. On 2026-12-19 a PC render of thirdreich-drama3 went to
 * the Mac, whose adapter was the one the PC had just replaced, because the PC's fresh row was not loadable
 * yet; the book would have been narrated with the old model, and nothing would have said so.
 *
 * So `--voice` is resolved the way the narration dialog resolves its choice, through the same functions
 * (`narrationVoicePicker` → `voiceOffer` → `resolveVoiceChoice`): a picker key is that model or nothing,
 * and a bare id is the one model the answering servers agree on, refused by name when they disagree.
 */
'use strict';
const path = require('path');

const DIST = path.resolve(__dirname, '..', 'dist');

/**
 * @param {string} chosen  `--voice`: a bare Crucible id, or a picker key `<id>#a:<adapter>`
 * @param {'higgs' | 'drama3'} engine
 * @param {() => Promise<object>} [picker]  the servers' answer; production asks every enabled server
 * @returns {Promise<{ voice: string, identity: object, label: string }>}
 */
async function pinVoice(chosen, engine, picker) {
  const { voiceOffer, offeredVoices, resolveVoiceChoice } = require(path.join(DIST, 'shared', 'tts', 'voice-choice.js'));
  const { readVoiceChoice, describeVoiceIdentity } = require(path.join(DIST, 'shared', 'crucible', 'voice-identity.js'));
  const asked = picker ?? require(path.join(DIST, 'electron', 'crucible', 'voice-picker.js')).narrationVoicePicker;
  const offer = voiceOffer(await asked(), engine);
  if (offeredVoices(offer).length === 0) {
    throw new Error(`No enabled Crucible server that answered lists a ${engine} voice, so --voice ${chosen} `
      + 'cannot be pinned to a model. Start one, or enable one in Settings → Crucible Servers.');
  }
  const { voice, identity } = readVoiceChoice(chosen);
  const resolved = resolveVoiceChoice(offer, chosen);
  if (resolved.kind === 'not-offered') {
    throw new Error(identity !== undefined
      ? `No answering server holds "${voice}" as ${describeVoiceIdentity(identity)}. The voice was changed or `
        + 'removed; pass the id alone to see what the servers hold now.'
      : `"${voice}" is not a ${engine} voice any answering Crucible server lists.`);
  }
  if (resolved.kind === 'ambiguous') {
    throw new Error(`The servers list "${voice}" as ${resolved.rows.length} different models, so the run would `
      + 'narrate with whichever machine took it. Name the one you mean:\n'
      + resolved.rows.map((r) => `  --voice ${r.value}   ${r.label}`).join('\n'));
  }
  const row = resolved.row;
  if (row.unavailable !== null) {
    throw new Error(`The voice "${row.chosenLabel ?? row.label}" cannot render yet: ${row.unavailable}`);
  }
  return { voice: row.voice, identity: row.identity, label: `${row.voice} (${describeVoiceIdentity(row.identity)})` };
}

module.exports = { pinVoice };
