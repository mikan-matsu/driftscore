"use client";

import { Soundfont, SplendidGrandPiano, type Smplr } from "smplr";

/**
 * Maps each DriftScore instrument id (infra/cdk/lambda/arrange/engine/instruments.ts)
 * to a General MIDI instrument name from the FluidR3_GM soundfont (free,
 * openly-licensed multi-sampled recordings — see smplr's own README) rather
 * than a synthesized oscillator. Several DriftScore ids intentionally share
 * one GM name (e.g. every clarinet chair uses "clarinet") — see
 * `loadSampledInstruments`, which loads and caches by GM name, not by
 * DriftScore id, so those chairs share a single fetched instrument instead
 * of re-downloading the same samples per chair.
 *
 * "lead" (a generic placeholder melody voice used when no real melodic
 * instrument exists, e.g. comboQuartet) has no real-instrument identity to
 * match — mapped to violin as a flexible, pleasant default. "guitar" moves
 * here too (off the old PluckSynth physical model) for consistency with
 * every other instrument now being sample-based; TAB notation is unaffected
 * since that's a notation-layer decision, unrelated to the audio engine.
 * "piano" gets its own dedicated multi-velocity-layer sample set
 * (SplendidGrandPiano) rather than the general soundfont's piano patch, for
 * a comping role that's heard almost constantly.
 */
export const GM_INSTRUMENT: Record<string, string> = {
  lead: "violin",
  electricBass: "electric_bass_finger",
  flute: "flute",
  oboe: "oboe",
  clarinetBb: "clarinet",
  clarinetBb2: "clarinet",
  clarinetBb3: "clarinet",
  trumpetBb: "trumpet",
  trumpetBb2: "trumpet",
  trumpetBb3: "trumpet",
  hornF: "french_horn",
  hornF2: "french_horn",
  bassoon: "bassoon",
  guitar: "acoustic_guitar_steel",
  trombone: "trombone",
  // (guitar's actual GM patch is genre-dependent — see GUITAR_GM_BY_GENRE
  // below; this entry is only the fallback for a genre with no override.)
  trombone2: "trombone",
  tuba: "tuba",
  altoSax1: "alto_sax",
  altoSax2: "alto_sax",
  // No dedicated GM euphonium patch exists — french_horn is the closer
  // timbral match (mellow, lyrical) versus tuba's much darker, heavier tone.
  euphonium: "french_horn",
};

// One fixed guitar GM patch across every genre read as a mismatch on its
// own, independent of any one patch's recording quality: rock's power-chord
// chugging/riffs (genreStyles.ts's GUITAR_CHORD_PATTERNS) want a driven
// electric tone, jazz's shell voicings want a clean hollow-body electric
// tone, and samba's fingerstyle batida and classical's Alberti arpeggiation
// both want a nylon-string acoustic tone — steel-string acoustic for all
// four is the "one guitar sound for everything" complaint independent of
// which specific GM recording is used. Keyed by Arrangement.genre; a genre
// with no entry here falls back to GM_INSTRUMENT.guitar above.
const GUITAR_GM_BY_GENRE: Record<string, string> = {
  rock: "overdriven_guitar",
  jazz: "electric_guitar_jazz",
  samba: "acoustic_guitar_nylon",
  classical: "acoustic_guitar_nylon",
  // Funk rhythm guitar ("chicken scratch") is a clean, percussive electric
  // tone — neither jazz's warm hollow-body sound nor rock's driven/overdriven
  // one, both of which would mask the scratch pattern's short, dry staccato
  // character.
  funk: "electric_guitar_clean",
};

function resolveGuitarGmName(genre: string | undefined): string {
  return (genre && GUITAR_GM_BY_GENRE[genre]) || GM_INSTRUMENT.guitar;
}

// "lead" is comboQuartet's placeholder melody voice (no real instrument
// identity — see GM_INSTRUMENT's own comment) and violin reads as
// genre-wrong for a jazz combo, whose lead is conventionally a horn (sax or
// trumpet), not a string. Only jazz is populated here as of the 2026-10-03
// quality-validation sprint (scoped to jazz+comboQuartet only) — every other
// genre still falls back to GM_INSTRUMENT.lead (violin) below, unreviewed.
const LEAD_GM_BY_GENRE: Record<string, string> = {
  jazz: "alto_sax",
};

function resolveLeadGmName(genre: string | undefined): string {
  return (genre && LEAD_GM_BY_GENRE[genre]) || GM_INSTRUMENT.lead;
}

// MusyngKite over FluidR3_GM: FluidR3_GM's brass/reed patches (trumpet,
// french_horn, trombone, oboe, alto_sax) are thin, synth-like recordings —
// exactly the instruments flagged as still sounding wrong after switching
// to samples, while its flute/clarinet/tuba patches (recorded better in
// that particular soundfont) already sounded fine. MusyngKite is a
// larger, more consistently-recorded GM soundfont across the whole
// instrument set, not just a fix for the specific instruments flagged so
// far — same free/open license, same gleitz/midi-js-soundfonts host, same
// smplr Soundfont API, just a different `kit` value.
const KIT = "MusyngKite" as const;

// Guitar specifically stayed on FluidR3_GM rather than following every other
// instrument to MusyngKite: user feedback (2026-09-28) on MusyngKite's
// electric_guitar_jazz was "sounds like a synth, not a real guitar" — the
// same category of per-instrument soundfont-quality gap already documented
// above for MusyngKite fixing brass/reed but FluidR3_GM being fine for
// flute/clarinet/tuba, just running the other direction for this one
// instrument. `smplr`'s only other sample libraries (VCSL/Versilian) were
// checked and have zero guitar entries in their ~183-instrument catalog, so
// a GM soundfont patch is the only option either way — this is a same-cost
// swap to test, not a guess with a real downside. Revert to MusyngKite here
// if FluidR3_GM's guitar patches turn out no better once actually heard.
const GUITAR_KIT = "FluidR3_GM" as const;

interface CachedInstrument {
  instrument: Smplr;
  ready: Promise<void>;
}

/** Module-level cache, not per-playback: instruments are fetched once per
 * (kit, GM name) pair for the whole session and reused across every
 * subsequent generation/replay, so only genuinely new instruments (a
 * newly-picked custom ensemble instrument the session hasn't used yet) cost
 * a fetch. Keyed by kit as well as name since guitar now uses a different
 * kit than everything else (see GUITAR_KIT above). */
const cache = new Map<string, CachedInstrument>();

function getAudioContext(Tone: typeof import("tone")): BaseAudioContext {
  return Tone.getContext().rawContext as unknown as BaseAudioContext;
}

// Was 70 (2026-09-28 fix for "ピアノの音がデカすぎる" — SplendidGrandPiano's
// recordings sit noticeably louder than the GM soundfont instruments at the
// same nominal volume). A SEPARATE fix five days later (2026-10-03,
// HARMONY_GAIN in playArrangement.ts, repeatedly lowered for "harmony/
// accompaniment too loud") then attenuated every comping-role instrument's
// per-note gain too — including piano, which was already quietened here.
// The two fixes stacked without either session being aware of the other,
// landing piano at roughly 70/127 (this file) × a harmony-role gain tuned
// assuming instruments at smplr's default 100 — user-confirmed (2026-10-03)
// as now "too quiet", not inaudible. Restored to smplr's default (100, same
// as every other instrument) so HARMONY_GAIN alone is the single source of
// truth for comping-role loudness; if piano specifically still reads as too
// loud/quiet relative to the others after this, re-tune HARMONY_GAIN itself
// (shared across all comping instruments) rather than reintroducing a
// second, piano-only knob that can silently double up again.
const PIANO_VOLUME = 100;

function loadOne(Tone: typeof import("tone"), gmName: string, kit: string): CachedInstrument {
  const cacheKey = `${kit}/${gmName}`;
  const existing = cache.get(cacheKey);
  if (existing) return existing;

  const ctx = getAudioContext(Tone);
  const instrument =
    gmName === "piano" ? SplendidGrandPiano(ctx, { volume: PIANO_VOLUME }) : Soundfont(ctx, { kit, instrument: gmName });
  const entry: CachedInstrument = { instrument, ready: instrument.ready };
  cache.set(cacheKey, entry);
  return entry;
}

/**
 * Ensures every GM instrument this arrangement's parts need is loaded
 * (fetching only names not already cached from a previous play), and
 * returns a lookup from DriftScore instrument id to its ready Smplr
 * instance. Callers should await this — and ideally show a loading
 * indicator while it's pending — before scheduling any notes, since a
 * `.start()` call before `.ready` resolves plays nothing.
 */
export async function loadSampledInstruments(
  Tone: typeof import("tone"),
  instrumentIds: string[],
  genre?: string,
): Promise<Map<string, Smplr>> {
  const resolveGmName = (id: string): string | undefined => {
    if (id === "piano") return "piano";
    if (id === "guitar") return resolveGuitarGmName(genre);
    if (id === "lead") return resolveLeadGmName(genre);
    return GM_INSTRUMENT[id];
  };
  const resolveKit = (id: string): string => (id === "guitar" ? GUITAR_KIT : KIT);

  const needed = new Map<string, { gmName: string; kit: string }>();
  for (const id of instrumentIds) {
    const gmName = resolveGmName(id);
    if (!gmName) continue;
    const kit = resolveKit(id);
    needed.set(`${kit}/${gmName}`, { gmName, kit });
  }

  const entries = [...needed.values()].map(({ gmName, kit }) => loadOne(Tone, gmName, kit));
  await Promise.all(entries.map((entry) => entry.ready));

  const byId = new Map<string, Smplr>();
  for (const id of instrumentIds) {
    const gmName = resolveGmName(id);
    const entry = gmName ? cache.get(`${resolveKit(id)}/${gmName}`) : undefined;
    if (entry) byId.set(id, entry.instrument);
  }
  return byId;
}

/** Stops every currently-ringing voice across every loaded sampled
 * instrument — called on playback stop, since these instruments persist
 * across plays (see the module-level cache) rather than being disposed. */
export function stopAllSampledInstruments() {
  for (const { instrument } of cache.values()) {
    instrument.stop();
  }
}
