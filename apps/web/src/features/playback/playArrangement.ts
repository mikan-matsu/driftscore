"use client";

import type { Arrangement } from "@/features/score-viewer";
import type { Note } from "@/features/piano-roll";
import {
  GM_KICK,
  GM_SIDE_STICK,
  GM_SNARE,
  GM_LOW_TOM,
  GM_MID_TOM,
  GM_HIGH_TOM,
  GM_HIHAT_CLOSED,
  GM_RIDE,
  GM_AGOGO_HIGH,
  GM_AGOGO_LOW,
  GM_MARACAS,
} from "@/features/score-viewer/percussionMap";
import { loadSampledInstruments, stopAllSampledInstruments } from "./sampledInstruments";
import { swingForPlayback } from "./swingPlayback";

interface Disposable {
  dispose(): void;
}

/**
 * Mix balance across the four roles a part can play, loudest to quietest:
 * melody > bass > harmony/comping accompaniment > drums & percussion.
 * Deliberately not loaded from the engine's `roleAffinity` (infra/cdk's
 * instruments.ts) since that's each instrument's *natural* affinity, not
 * necessarily which role it was actually assigned in a given arrangement
 * (assignRoles.ts can reassign roles in a small/custom ensemble) — but the
 * fixed-preset bass instruments below cover every bass-role instrument in
 * the current catalog, and the melody part is always known exactly via
 * `Arrangement.melodyPartId`, so this is a close approximation without
 * needing a backend change to carry the real per-arrangement role through.
 *
 * Pitched instruments are mixed by scaling each note's MIDI `velocity`
 * (smplr's `start()` has no separate per-note volume — velocity already
 * drives its gain via `volumeToGain`) rather than the shared instrument's
 * own output volume: several DriftScore instrument ids with the same GM
 * name share one cached Smplr instance (see sampledInstruments.ts), so
 * e.g. clarinetBb (possibly melody) and clarinetBb2 (possibly harmony)
 * can't each get their own fixed output level on that shared object —
 * only a per-note multiplier (applied independently at schedule time)
 * works regardless of which ids happen to share an underlying instrument.
 *
 * The constants below are target GAIN ratios (linear, relative to the
 * note's own velocity-implied loudness) — NOT the velocity multiplier
 * itself. smplr's default `volumeToGain` (`midiVelToGain`) is QUADRATIC in
 * velocity (`vel² / 127²`), so a naive linear velocity multiplier
 * compounds into a much steeper gain cut than intended: an earlier version
 * of this file multiplied velocity directly by e.g. 0.2, which actually
 * produced 0.2² ≈ 0.04× gain (-28dB) — reported by the user as "completely
 * inaudible" even though 0.2 reads as "still a fifth of the volume".
 * `scaleVelocity` takes the square root of the target gain here so the
 * *gain* this ratio actually lands on scales linearly as intended.
 */
const MELODY_GAIN = 1;
const BASS_GAIN = 0.85 * 0.85; // unchanged from the original (pre-bug) 0.85 velocity multiplier — bass balance was never flagged as off.
// Lowered repeatedly (2026-10-03, user feedback: harmony/accompaniment
// kept sounding too loud) — but every prior step here was a velocity
// multiplier, not a gain ratio (see the quadratic-gain note above), so the
// actual audible levels tested were quite different from what the raw
// numbers suggest. Re-based as a real gain ratio, landing between the last
// value that was "still a bit loud" (0.32 velocity mult ⇒ ~0.10 gain) and
// the one that went inaudible (0.2 velocity mult ⇒ ~0.04 gain).
const HARMONY_GAIN = 0.07;
/** Routed through its own Tone.Volume bus instead (see createDrumKit) since
 * the drum kit's synths are plain Tone.js instruments, not smplr ones —
 * Tone.Volume's dB scale has no equivalent compounding issue, so this one
 * wasn't affected by the bug above. */
const PERCUSSION_VOLUME_DB = -14;

/** Every instrument in the engine's catalog (infra/cdk/lambda/arrange/engine/instruments.ts)
 * with `roleAffinity: "bass"` — duplicated here per this app's existing
 * practice of mirroring just the ids a given frontend feature needs (see
 * apps/web/src/features/arrange-options/types.ts's INSTRUMENT_CATALOG for
 * the same pattern), since apps/web and the lambda share no package. */
const BASS_INSTRUMENT_IDS = new Set(["electricBass", "bassoon", "tuba", "euphonium"]);

function roleGain(partId: string, melodyPartId: string): number {
  if (partId === melodyPartId) return MELODY_GAIN;
  if (BASS_INSTRUMENT_IDS.has(partId)) return BASS_GAIN;
  return HARMONY_GAIN;
}

/** smplr's NoteEvent.velocity is a MIDI value (1-127); the scale factor is
 * sqrt(targetGain) since smplr's default volumeToGain is quadratic in
 * velocity (see the comment above) — this is what makes `targetGain` an
 * accurate linear gain ratio rather than a velocity multiplier. Clamped
 * after scaling so a role multiplier can't push a loud accent past the
 * valid range or an already-quiet note down to (or past) silence. */
function scaleVelocity(velocity: number, targetGain: number): number {
  return Math.round(Math.min(127, Math.max(1, velocity * Math.sqrt(targetGain))));
}

// Every note was scheduled at an exactly deterministic time and velocity —
// no humanization existed anywhere in this file (confirmed 2026-10-03 while
// investigating why played-back arrangements read as "obviously generated").
// Real players never land a note at the mathematically exact instant nor
// hit the exact same velocity twice in a row, even when reading a steady
// groove off a chart — that perfect regularity is itself a strong "this is
// a machine" cue independent of the actual notes/rhythm being musically
// fine. Applied AFTER swing reshaping (so it doesn't fight that deliberate,
// much larger timing shift) as a small, genuinely random (not pattern-based)
// jitter — kept deliberately subtle so it doesn't blur fast passages
// together or pull the ensemble out of sync with itself; this is meant to
// read as "a slightly imperfect real player," not as a new rhythmic feel.
const HUMANIZE_TIME_JITTER_SECONDS = 0.012;
const HUMANIZE_VELOCITY_JITTER = 5;

function humanizeTime(time: number): number {
  return Math.max(0, time + (Math.random() * 2 - 1) * HUMANIZE_TIME_JITTER_SECONDS);
}

function humanizeVelocity(velocity: number): number {
  return Math.round(Math.min(127, Math.max(1, velocity + (Math.random() * 2 - 1) * HUMANIZE_VELOCITY_JITTER)));
}

/** Kick/snare/hihat/ride each need a different Tone.js instrument shape — none of
 * them take a pitched "note" argument the way melodic synths do, so this
 * normalizes them to a single (duration, time) trigger. Built from Tone's own
 * built-in synths, not sampled drum audio: no new dependency, no runtime
 * fetch of external sample files. */
/**
 * Clamps a MetalSynth/NoiseSynth's own decay+release to fit inside the note
 * duration it's about to play, then triggers it. Each of these synths has a
 * FIXED envelope set at construction time, independent of how long the note
 * actually is — fine for slower patterns, but the jazz ride's swung
 * "ding-a-ding" (0.25-beat gaps) and other tight 16th-note patterns can
 * retrigger the same synth before its fixed decay/release curve finishes,
 * which throws "Start time must be strictly greater than previous start
 * time" from Tone's internal envelope automation (the next attack lands
 * before the previous release curve's already-scheduled tail). Rescaling
 * the envelope per hit keeps every synth's tail shorter than its own gap to
 * the next hit, regardless of tempo or pattern.
 */
function triggerMetal(
  synth: { set(props: Record<string, unknown>): void; triggerAttackRelease(duration: number, time: number): void },
  baseDecay: number,
  baseRelease: number,
  duration: number,
  time: number,
) {
  const decay = Math.min(baseDecay, duration * 0.6);
  const release = Math.min(baseRelease, duration * 0.2);
  synth.set({ envelope: { decay, release } });
  synth.triggerAttackRelease(duration, time);
}

function createDrumKit(Tone: typeof import("tone")): { trigger: (gmKey: number, duration: number, time: number) => void; voices: Disposable[] } {
  // All drum/percussion voices share one bus (rather than each going
  // .toDestination() individually) so the whole kit can be mixed as one
  // role — see PERCUSSION_VOLUME_DB's comment above.
  const bus = new Tone.Volume(PERCUSSION_VOLUME_DB).toDestination();
  const kick = new Tone.MembraneSynth().connect(bus);
  const snare = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.15, sustain: 0 } }).connect(bus);
  const hihat = new Tone.MetalSynth({
    envelope: { attack: 0.001, decay: 0.08, release: 0.01 },
    harmonicity: 5.1,
    modulationIndex: 32,
    resonance: 4000,
    octaves: 1.5,
  }).connect(bus);
  const ride = new Tone.MetalSynth({
    envelope: { attack: 0.001, decay: 0.3, release: 0.05 },
    harmonicity: 4,
    modulationIndex: 20,
    resonance: 3000,
    octaves: 1,
  }).connect(bus);
  // Shaker: a much tighter noise burst than the snare's, so it reads as a
  // continuous shimmer rather than a backbeat hit.
  const maracas = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.04, sustain: 0 } }).connect(bus);
  // Agogô bells: two MetalSynths tuned apart (like hihat/ride above) rather
  // than one instrument pitched dynamically, since MetalSynth's trigger
  // doesn't take a note argument.
  const agogoHigh = new Tone.MetalSynth({
    envelope: { attack: 0.001, decay: 0.2, release: 0.05 },
    harmonicity: 8,
    modulationIndex: 16,
    resonance: 5200,
    octaves: 0.8,
  }).connect(bus);
  const agogoLow = new Tone.MetalSynth({
    envelope: { attack: 0.001, decay: 0.25, release: 0.05 },
    harmonicity: 6,
    modulationIndex: 16,
    resonance: 3600,
    octaves: 0.8,
  }).connect(bus);
  // Rim click: an even tighter/drier noise burst than the maracas shimmer —
  // reads as a "tick" rather than a hit, distinct from the snare's full
  // backbeat crack.
  const sideStick = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.02, sustain: 0 } }).connect(bus);
  // One shared pitched-membrane voice for all three toms (unlike the metal
  // synths above, MembraneSynth's triggerAttackRelease takes a real note
  // argument, so no need for three separate instances) — envelope kept
  // short enough for the samba fill's back-to-back 16th-note tom run.
  const toms = new Tone.MembraneSynth({ octaves: 3, envelope: { attack: 0.001, decay: 0.15, sustain: 0, release: 0.05 } }).connect(bus);

  // Tone's underlying oscillators require every start() on the same voice to
  // be at a strictly later time than the previous one — in practice, times
  // computed as `note.start * secondsPerBeat` for two notes on the same drum
  // voice can land close enough together that floating-point rounding (or
  // Web Audio's own scheduling precision) makes the second one not strictly
  // greater, which throws instead of silently reordering. A tiny enforced
  // minimum gap per voice, independent of how the times were computed
  // upstream, is the only way to guarantee this rather than just making it
  // less likely.
  const MIN_GAP = 0.002; // 2ms — inaudible, just enough to break exact/near ties
  const lastTriggerTime: Partial<Record<number, number>> = {};
  const nextTime = (gmKey: number, time: number) => {
    const last = lastTriggerTime[gmKey];
    const t = last !== undefined && time <= last ? last + MIN_GAP : time;
    lastTriggerTime[gmKey] = t;
    return t;
  };

  const trigger = (gmKey: number, duration: number, time: number) => {
    const t = nextTime(gmKey, time);
    try {
      switch (gmKey) {
        case GM_KICK:
          kick.triggerAttackRelease("C1", duration, t);
          break;
        case GM_SNARE:
          triggerMetal(snare, 0.15, 0, duration, t);
          break;
        case GM_HIHAT_CLOSED:
          triggerMetal(hihat, 0.08, 0.01, duration, t);
          break;
        case GM_RIDE:
          triggerMetal(ride, 0.3, 0.05, duration, t);
          break;
        case GM_MARACAS:
          triggerMetal(maracas, 0.04, 0, duration, t);
          break;
        case GM_AGOGO_HIGH:
          triggerMetal(agogoHigh, 0.2, 0.05, duration, t);
          break;
        case GM_AGOGO_LOW:
          triggerMetal(agogoLow, 0.25, 0.05, duration, t);
          break;
        case GM_SIDE_STICK:
          triggerMetal(sideStick, 0.02, 0, duration, t);
          break;
        case GM_LOW_TOM:
          toms.triggerAttackRelease("G2", duration, t);
          break;
        case GM_MID_TOM:
          toms.triggerAttackRelease("C3", duration, t);
          break;
        case GM_HIGH_TOM:
          toms.triggerAttackRelease("F3", duration, t);
          break;
      }
    } catch {
      // Tone clamps a scheduled time to the audio context's actual current
      // time if playback has fallen behind (e.g. the JS thread stalls for a
      // moment scheduling hundreds of drum hits at once, more likely in a
      // dev build than production) — two nearby hits on the same voice can
      // then both get clamped to the same instant, which Tone's underlying
      // oscillator rejects as "not strictly greater than the previous start
      // time". This is an inherent real-time-scheduling race, not a data
      // bug (verified: the generated note timings themselves never
      // collide) — dropping the one hit that lost the race is inaudible and
      // far better than the whole playback erroring out.
    }
  };

  return { trigger, voices: [kick, snare, hihat, ride, maracas, agogoHigh, agogoLow, sideStick, toms, bus] };
}

/**
 * Pass this as a part's id (see page.tsx's melody-preview playback) to get a
 * plain Tone.js synth voice instead of a sampled real-instrument sound.
 * Originally the melody preview used the "lead" DriftScore instrument id
 * (mapped to a sampled violin — see sampledInstruments.ts's GM_INSTRUMENT),
 * same as a generated comboQuartet arrangement's actual melody part — but
 * user feedback (2026-10-03) was that the preview's violin sound didn't fit
 * a quick "just hear the raw melody" preview, AND that fast/short notes
 * (sixteenths, triplets) sometimes didn't sound at all. A dedicated
 * PolySynth sidesteps both: no sample loading/network fetch before the
 * first note, and Tone's own polyphonic voice allocation handles fast
 * overlapping notes natively, unlike relying on smplr's own scheduler.
 * Deliberately a separate id from "lead" rather than changing "lead"'s own
 * GM mapping — that would also silently change comboQuartet's real
 * generated arrangement's sound, which wasn't asked for.
 */
export const PREVIEW_SYNTH_PART_ID = "__previewSynth";

function createPreviewSynth(Tone: typeof import("tone")): { instrument: { start(e: { note: number; time: number; duration: number; velocity: number }): void }; voices: Disposable[] } {
  // A simple, generic "electronic tone" — triangle oscillator (softer than
  // a buzzy square/sawtooth, but still clearly synthetic, not imitating any
  // real instrument) with a quick, clean envelope so fast passages stay
  // articulate rather than blurring together.
  const synth = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: "triangle" },
    envelope: { attack: 0.005, decay: 0.1, sustain: 0.3, release: 0.2 },
  }).toDestination();
  return {
    instrument: {
      start({ note, time, duration, velocity }) {
        synth.triggerAttackRelease(Tone.Frequency(note, "midi").toFrequency(), duration, time, velocity / 127);
      },
    },
    voices: [synth],
  };
}

let stopCurrent: (() => void) | null = null;

export function stopPlayback() {
  stopCurrent?.();
  stopCurrent = null;
}

/**
 * `partId` restricts playback to a single part — mirrors the score view's
 * own per-part tab (selectedPartId in page.tsx), so soloing a part on
 * screen and soloing it in playback stay in sync. Falls back to every part
 * (the normal full-score playback) when omitted or when it doesn't match
 * any part in this arrangement, rather than silently playing nothing.
 *
 * `onLoading` fires while this arrangement's sampled instruments (most of
 * them — see sampledInstruments.ts) are being fetched, so a caller can show
 * a loading indicator: unlike a synthesized oscillator, a sample-based
 * instrument's first use in a session genuinely has to download audio
 * before it can play anything.
 *
 * `mutedPartIds` silences specific parts (e.g. "just mute the drums") while
 * everything else still plays — independent of `partId` soloing one part
 * to the exclusion of all others. Muting the same part a solo already
 * selects plays nothing for that part, same as any other combination.
 */
export async function playArrangement(
  arrangement: Arrangement,
  bpm = 108,
  partId?: string | null,
  onLoading?: (loading: boolean) => void,
  mutedPartIds?: Set<string>,
) {
  stopPlayback();

  const Tone = await import("tone");
  await Tone.start();

  const secondsPerBeat = 60 / bpm;
  const disposables: Disposable[] = [];

  const partsToPlay = (
    partId && arrangement.parts.some((p) => p.id === partId)
      ? arrangement.parts.filter((p) => p.id === partId)
      : arrangement.parts
  ).filter((p) => !mutedPartIds?.has(p.id));

  const pitchedInstrumentIds = partsToPlay.filter((p) => p.clef !== "percussion").map((p) => p.id);
  onLoading?.(true);
  const sampledInstruments = await loadSampledInstruments(Tone, pitchedInstrumentIds, arrangement.genre);
  onLoading?.(false);

  const isJazz = arrangement.genre === "jazz";

  for (const part of partsToPlay) {
    if (part.clef === "percussion") {
      const kit = createDrumKit(Tone);
      disposables.push(...kit.voices);
      // Swung per voice (up/down), never on the combined list — the two
      // voices' notes interleave at the same starting beats (e.g. a kick
      // and a ride both starting on beat 1), and swingForPlayback's pairing
      // is blind to which voice a note belongs to: run on a merged list, a
      // down-voice kick with no real partner of its own could accidentally
      // steal the up-voice ride note that actually pairs with it, corrupting
      // both. Each voice's own note stream never has this ambiguity.
      const upNotes = isJazz ? swingForPlayback(part.melody.notes) : part.melody.notes;
      const downNotes = part.secondaryVoice
        ? isJazz
          ? swingForPlayback(part.secondaryVoice.notes)
          : part.secondaryVoice.notes
        : [];
      const drumNotes = [...upNotes, ...downNotes];
      for (const note of drumNotes) {
        const pitches = note.pitches && note.pitches.length > 0 ? note.pitches : [note.pitch];
        const time = humanizeTime(note.start * secondsPerBeat);
        const duration = note.duration * secondsPerBeat * 0.95;
        Tone.Transport.scheduleOnce((t) => {
          for (const gmKey of pitches) kit.trigger(gmKey, duration, t);
        }, time);
      }
      continue;
    }

    // PREVIEW_SYNTH_PART_ID gets a plain Tone.js synth instead of a sampled
    // real-instrument sound — see its own doc comment above. Every other
    // pitched DriftScore instrument maps to a real-instrument sample set
    // (see sampledInstruments.ts) — an unmapped id would mean a new
    // instrument was added to the engine's catalog without a GM mapping,
    // which should be fixed there rather than silently substituted here.
    let instrument;
    if (part.id === PREVIEW_SYNTH_PART_ID) {
      const synthVoice = createPreviewSynth(Tone);
      disposables.push(...synthVoice.voices);
      instrument = synthVoice.instrument;
    } else {
      instrument = sampledInstruments.get(part.id);
    }
    if (!instrument) continue;

    const scheduleVoice = (voiceNotes: Note[], targetGain: number) => {
      const notes = isJazz ? swingForPlayback(voiceNotes) : voiceNotes;
      for (const note of notes) {
        const pitches = note.pitches && note.pitches.length > 0 ? note.pitches : [note.pitch];
        const time = humanizeTime(note.start * secondsPerBeat);
        const duration = note.duration * secondsPerBeat * 0.95;
        const velocity = scaleVelocity(humanizeVelocity(note.velocity), targetGain);
        Tone.Transport.scheduleOnce((t) => {
          for (const pitch of pitches) {
            instrument.start({ note: pitch, time: t, duration, velocity });
          }
        }, time);
      }
    };
    scheduleVoice(part.melody.notes, roleGain(part.id, arrangement.melodyPartId));
    // A pitched part's secondaryVoice (currently only the real-piano-trio
    // preset's self-comping piano — see assignRoles.ts) is a second,
    // independent voice through the SAME instrument, not a separate part —
    // always comping-quiet (HARMONY_GAIN) regardless of the primary voice's
    // own role, since it plays the chords under whatever the primary voice
    // is doing (the tune), never the tune itself.
    if (part.secondaryVoice) scheduleVoice(part.secondaryVoice.notes, HARMONY_GAIN);
  }

  const lastEnd = Math.max(
    0,
    ...partsToPlay.flatMap((p) =>
      [...p.melody.notes, ...(p.secondaryVoice?.notes ?? [])].map((n) => n.start + n.duration),
    ),
  );

  const cleanup = () => {
    Tone.Transport.stop();
    Tone.Transport.cancel();
    stopAllSampledInstruments();
    for (const d of disposables) d.dispose();
  };
  Tone.Transport.scheduleOnce(() => {
    cleanup();
    stopCurrent = null;
  }, lastEnd * secondsPerBeat + 0.5);

  stopCurrent = cleanup;
  Tone.Transport.start();
}
