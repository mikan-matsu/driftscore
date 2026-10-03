import { foldToRange } from "./assignRoles";
import { triadPitchClasses } from "./chordProgression";
import type { DrumVoices } from "./drums";
import { GM_HIHAT_CLOSED, GM_KICK, GM_SNARE } from "./drums";
import type { InstrumentDef } from "./instruments";
import type { ArrangementPart, ChordSymbol, Note, Section } from "./types";

interface Hit {
  offset: number;
  duration: number;
}

// A recognizable "shout"/kime rhythm — two short stabs then a held hit —
// rather than anything genre-specific, since every instrument (including
// drums) plays exactly this same rhythm together; that unison IS the effect.
const HIT_PATTERN: Hit[] = [
  { offset: 0, duration: 0.5 },
  { offset: 1, duration: 0.5 },
  { offset: 2, duration: 2 },
];

/**
 * Resolves each of `prevPitches` (one per existing voice) to the nearest
 * octave of a chord tone, cycling through `tones` if there are more voices
 * than tones, then folds into the instrument's own technical range —
 * "nearest octave to the previous note" has no floor of its own, so a
 * `prev` sitting near the edge of the instrument's range can round to a
 * neighboring octave that's actually outside it (found via a concrete
 * repro: a solo-section melody note left `prev` a few semitones above the
 * top of clarinetBb's range, and the nearest-octave hit landed a full
 * octave below the bottom of it instead).
 */
function resolveVoicing(prevPitches: number[], tones: number[], rangeLow: number, rangeHigh: number): number[] {
  const voices = prevPitches.length > 0 ? prevPitches : [60];
  return voices.map((prev, i) => {
    const pc = tones[i % tones.length];
    const pitch = pc + 12 * Math.round((prev - pc) / 12);
    return foldToRange(pitch, rangeLow, rangeHigh);
  });
}

/**
 * Shifts `pitches` as a whole unit (never per-tone, same reasoning as
 * clearOverlaps' bestOverlapShift) by octaves until every pitch sits below
 * `ceiling` and still inside [rangeLow, rangeHigh] — the cross-part
 * counterpart to resolveVoicing's own range fold, which only ever kept a
 * single part inside ITS OWN range with zero awareness of what any other
 * part's hit landed on. `ceiling` is null for the first (highest-register)
 * part in a bar's hit, which has nothing above it to stay clear of.
 * Falls back to the unshifted, range-folded pitches (overlap accepted) when
 * no shift clears the ceiling without leaving the instrument's own range —
 * staying playable always wins, matching every other register-fitting
 * function in this engine.
 */
function foldBelowCeiling(pitches: number[], ceiling: number | null, rangeLow: number, rangeHigh: number): number[] {
  const folded = pitches.map((p) => foldToRange(p, rangeLow, rangeHigh));
  if (ceiling === null) return folded;
  for (let octaves = 0; octaves <= 4; octaves++) {
    const shifted = folded.map((p) => p - 12 * octaves);
    if (Math.min(...shifted) < rangeLow) break;
    if (Math.max(...shifted) < ceiling) return shifted;
  }
  return folded;
}

function lastPitchesBefore(notes: Note[], beat: number): number[] {
  const before = notes.filter((n) => n.start < beat).sort((a, b) => a.start - b.start);
  const last = before[before.length - 1];
  if (!last) return [];
  return last.pitches && last.pitches.length > 0 ? last.pitches : [last.pitch];
}

/**
 * Overrides a bar range with a shared unison rhythm across every part
 * (including drums) — a "キメ"/shout-chorus break, where all instruments
 * hitting the exact same rhythm together is the whole point. Done as a
 * post-process (strip the range's notes, splice in the shared hits) rather
 * than threading a break flag through genreStyles/drums/assignRoles: those
 * five-plus call sites each generate rhythm from their own genre-specific
 * pattern tables, which have nothing in common with "every part plays the
 * same rhythm" — a post-process keeps that one-off logic in one place
 * instead of spread across files that otherwise don't need to know about it.
 */
export function applyBreakHits(
  parts: ArrangementPart[],
  drumVoices: DrumVoices | null,
  chords: ChordSymbol[],
  breakSection: Section,
  beatsPerBar: number,
  instruments: InstrumentDef[],
): { parts: ArrangementPart[]; drumVoices: DrumVoices | null } {
  const breakStart = breakSection.startBar * beatsPerBar;
  const breakEnd = breakStart + breakSection.barCount * beatsPerBar;
  // Defensive: only use hits that fit within a single bar, in case beatsPerBar is ever smaller than assumed.
  const hits = HIT_PATTERN.filter((h) => h.offset + h.duration <= beatsPerBar);

  // Per-part setup (range, each part's own nearest-octave anchor from
  // whatever it was playing right before the break) — unchanged from
  // before, just hoisted out of the old per-part loop so the bar/hit loop
  // below can drive all parts together.
  const partSetup = parts.map((part) => {
    const instrument = instruments.find((i) => i.id === part.id);
    return {
      part,
      rangeLow: instrument?.rangeLow ?? 0,
      rangeHigh: instrument?.rangeHigh ?? 127,
      prevPitches: lastPitchesBefore(part.melody.notes, breakStart),
      inserted: [] as Note[],
    };
  });
  let id = 0;
  for (let bar = breakSection.startBar; bar < breakSection.startBar + breakSection.barCount; bar++) {
    const chord = chords.find((c) => c.bar === bar);
    if (!chord) continue;
    const tones = triadPitchClasses(chord.root, chord.quality);
    for (const hit of hits) {
      // Parts are already in top-to-bottom staff order (melody, harmony
      // high-to-low, bass last — see assignRoles.ts's own comment on that
      // order), so resolving them in this same order and carrying the
      // previous (higher) part's hit down as a ceiling for the next one
      // keeps every simultaneous hit in its own register, instead of each
      // part voicing its hit in total isolation (resolveVoicing's own
      // range fold has no idea what any other part landed on — found via a
      // concrete repro: the real-piano-trio preset's bass hit landing in
      // unison with its own piano's hit during a break, something the
      // normal (non-break) comping path has per-bar ceilings/floors
      // specifically to prevent, that this post-process bypassed entirely).
      let ceiling: number | null = null;
      for (const setup of partSetup) {
        const raw = resolveVoicing(setup.prevPitches, tones, setup.rangeLow, setup.rangeHigh);
        const pitches = foldBelowCeiling(raw, ceiling, setup.rangeLow, setup.rangeHigh);
        setup.inserted.push({
          id: `bk${id++}`,
          pitch: pitches[0],
          pitches: pitches.length > 1 ? pitches : undefined,
          start: bar * beatsPerBar + hit.offset,
          duration: hit.duration,
          velocity: 105,
        });
        ceiling = Math.min(...pitches);
      }
    }
  }

  const newParts = partSetup.map(({ part, inserted }) => {
    const kept = part.melody.notes.filter((n) => n.start < breakStart || n.start >= breakEnd);
    // A break/キメ is every instrument hitting the SAME unison rhythm —
    // the real-piano-trio preset's self-comping secondaryVoice (see
    // assignRoles.ts) continuing its own independent chord pattern straight
    // through the break would both miss that point and risk colliding with
    // the unison hit now playing in the primary voice on the very same
    // staff; simplest correct fix is to just rest it for the break's
    // duration, same as every other part's old content gets replaced.
    const secondaryVoice = part.secondaryVoice
      ? { ...part.secondaryVoice, notes: part.secondaryVoice.notes.filter((n) => n.start < breakStart || n.start >= breakEnd) }
      : undefined;
    return { ...part, melody: { ...part.melody, notes: [...kept, ...inserted] }, secondaryVoice };
  });

  let newDrumVoices = drumVoices;
  if (drumVoices) {
    const keepUp = drumVoices.up.filter((n) => n.start < breakStart || n.start >= breakEnd);
    const keepDown = drumVoices.down.filter((n) => n.start < breakStart || n.start >= breakEnd);
    const up: Note[] = [];
    const down: Note[] = [];
    let upId = 0;
    let downId = 0;
    for (let bar = breakSection.startBar; bar < breakSection.startBar + breakSection.barCount; bar++) {
      for (const hit of hits) {
        const start = bar * beatsPerBar + hit.offset;
        up.push({ id: `bku${upId++}`, pitch: GM_SNARE, pitches: [GM_SNARE, GM_HIHAT_CLOSED], start, duration: hit.duration, velocity: 110 });
        down.push({ id: `bkd${downId++}`, pitch: GM_KICK, start, duration: hit.duration, velocity: 110 });
      }
    }
    newDrumVoices = { up: [...keepUp, ...up], down: [...keepDown, ...down] };
  }

  return { parts: newParts, drumVoices: newDrumVoices };
}
