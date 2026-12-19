import type { Melody, Note } from "@/features/piano-roll";
import { durMollLabel, estimateKey, fifthsForKey, spellTonicLetter, type KeyEstimate } from "@/features/score-viewer/keySpelling";

const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
// Natural minor (Aeolian) — see presetSongs.ts's own NATURAL_MINOR_SCALE for
// the same interval set; duplicated here rather than imported since
// song-picker and its random-melody generator have no existing dependency on
// presetSongs.ts's internals.
const NATURAL_MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10];

/**
 * Every (root, isMinor) key with at most 2 sharps/flats in its signature —
 * user feedback (2026-10-03): a fully unrestricted 12-pitch-class random
 * root produced themes in keys like "A#moll" (7 sharps, or equivalently
 * Bb minor's 5 flats — either way a wall of accidentals), which asked for
 * "せめて、調子記号は2つまで" (at least cap it at 2 accidentals). Built from
 * fifthsForKey (score-viewer/keySpelling.ts) rather than a separately
 * hand-picked pitch-class list, so this one list is the single source of
 * truth for "which keys are allowed" — it can't silently drift out of sync
 * with how fifths/spelling actually get computed.
 */
const ALLOWED_KEYS: KeyEstimate[] = Array.from({ length: 12 }, (_, root) => root)
  .flatMap((root) => [
    { root, isMinor: false },
    { root, isMinor: true },
  ])
  .filter((key) => Math.abs(fifthsForKey(key)) <= 2);

/** Labels an exotic scale's tonic by borrowing whichever ALLOWED_KEYS entry
 * happens to share that root — major vs. minor doesn't matter here since a
 * tonic's own letter spelling is the same either way for a given pitch
 * class (see keySpelling.ts's spellTonicLetter). Falls back to a bare
 * natural-pitch-class guess for a root with no ALLOWED_KEYS entry (can
 * still happen for an exotic scale's own root pool — see
 * rootsWithinTwoAccidentals below, which isn't restricted to
 * ALLOWED_KEYS' roots). */
function tonicLetterFor(root: number): string {
  const key = ALLOWED_KEYS.find((k) => k.root === root);
  return key ? spellTonicLetter(key) : spellTonicLetter({ root, isMinor: false });
}

/**
 * Which roots (0-11) keep an exotic scale's actual notation within 2
 * accidentals, each paired with the EXACT fifths value that root needs —
 * unlike a plain major/minor scale, an exotic scale/mode's own GOVERNING
 * key signature isn't simply "this many accidentals from the tonic
 * itself": e.g. E Mixolydian's notes are exactly A major's 7 notes (3
 * sharps), not whatever E major/minor would suggest, since a mode borrows
 * its parent major scale's signature. Hand-deriving each mode's
 * modal-parent-key math per scale is exactly the kind of thing that's easy
 * to get subtly wrong (confirmed live, 2026-10-03: E Mixolydian rendered
 * with 3 sharps despite an earlier version of this root-selection logic
 * assuming ≤2 was already guaranteed). Computing this directly from the
 * same estimateKey/fifthsForKey machinery the notation layer itself uses —
 * by building a tiny synthetic melody out of the scale's own pitch classes
 * (one of each, equal weight) and asking what key signature it would
 * render with — avoids re-deriving modal theory by hand for each scale.
 *
 * Critically, the caller must use the SPECIFIC fifths value returned here
 * (not re-estimate from the real generated melody later): a second bug,
 * also confirmed live the same day, was that melodyToMusicXml's own
 * estimateKey(melody) call weighs pitch classes by actual note DURATION in
 * the generated piece, which a random walk skews quite differently from
 * this function's idle, evenly-weighted read of the scale's pitch-class
 * set — producing as many as 6 accidentals in testing even for a root
 * this function correctly identified as ≤2, and even for plain diatonic
 * dur/moll keys which should never exceed 2 by construction. See
 * melodyToMusicXml.ts's `fifthsOverride` parameter, which this value feeds.
 */
function rootsWithinTwoAccidentals(intervals: number[]): { root: number; fifths: number }[] {
  const candidates: { root: number; fifths: number }[] = [];
  for (let root = 0; root < 12; root++) {
    const notes: Note[] = intervals.map((iv, i) => ({
      id: `s${i}`,
      pitch: 60 + ((root + iv) % 12),
      start: i,
      duration: 1,
      velocity: 100,
    }));
    const fifths = fifthsForKey(estimateKey({ beatsPerBar: 4, notes }));
    if (Math.abs(fifths) <= 2) candidates.push({ root, fifths });
  }
  // Every scale tried so far has at least one root within 2 accidentals,
  // but fall back to every root (with its own best-fit fifths, whatever
  // that turns out to be) rather than an empty pool — which would make
  // `pick` return undefined and crash — in case a future scale here
  // genuinely has none within 2.
  if (candidates.length > 0) return candidates;
  return Array.from({ length: 12 }, (_, root) => {
    const notes: Note[] = intervals.map((iv, i) => ({ id: `s${i}`, pitch: 60 + ((root + iv) % 12), start: i, duration: 1, velocity: 100 }));
    return { root, fifths: fifthsForKey(estimateKey({ beatsPerBar: 4, notes })) };
  });
}

/**
 * Non-diatonic/exotic scale presets — user request (2026-10-03): "ジプシー
 * とか、琉球音階とか、中国のやつとか" / "アイルランドの音階とかあるっけ？" /
 * "音階選択は、10個ぐらいあるといいね" (wanted a dropdown of maybe ~10
 * scale choices, not just major/minor). Each is a real, named scale/mode
 * from actual music theory (not a copyrighted melody — a scale itself,
 * like a I-V-vi-IV progression, is a generic building block, not
 * protectable expression; see this project's existing copyright-caution
 * entries elsewhere for the same reasoning applied to drum/arranging
 * patterns). Degree/octave math below is generalized to each scale's own
 * `intervals.length` rather than a hardcoded 7, so a 5- or 6-note scale
 * works through the same walk as the 7-note diatonic ones.
 */
const EXOTIC_SCALES = {
  // 琉球音階 (Ryukyu/Okinawan) — do-mi-fa-so-ti, major with the 2nd/6th
  // degrees dropped. See this project's CLAUDE.md domain-know-how for the
  // same scale definition already used for Okinawan preset songs.
  ryukyu: { intervals: [0, 4, 5, 7, 11], label: "琉球音階" },
  // 都節音階 (miyako-bushi) — a different, equally standard Japanese
  // pentatonic, built on half-steps rather than Ryukyu's wide gaps, giving
  // a distinctly different "和風" character (more melancholic/koto-like).
  miyakobushi: { intervals: [0, 1, 5, 7, 8], label: "都節音階(和風)" },
  // ジプシー音階/ハンガリー短音階 (Gypsy/Hungarian minor) — harmonic minor
  // with a raised 4th, the two augmented-2nd gaps giving its exotic sound.
  gypsy: { intervals: [0, 2, 3, 6, 7, 8, 11], label: "ジプシー音階" },
  // A pentatonic commonly labeled "Chinese scale" in Western theory/media
  // (distinct from the actual Chinese gong/pentatonic modes, which are just
  // the ordinary major pentatonic starting on a different degree) — two
  // augmented-2nd gaps give it its stereotypically "exotic East Asian" sound.
  chinese: { intervals: [0, 4, 6, 7, 11], label: "中国風音階" },
  // Mixolydian (major with a flatted 7th) — the mode most commonly cited as
  // "sounds Irish," pervasive in traditional reels/jigs (Dorian is the
  // other common one, but Mixolydian is the more recognizable single pick).
  irish: { intervals: [0, 2, 4, 5, 7, 9, 10], label: "アイリッシュ風(Mixolydian)" },
  // Minor pentatonic plus the "blue note" (flat 5th).
  blues: { intervals: [0, 3, 5, 6, 7, 10], label: "ブルース" },
  // Whole tone — six equal whole-step intervals, a dreamy/floating,
  // tonally ambiguous sound (Debussy, impressionism) quite unlike anything
  // else in this list.
  wholetone: { intervals: [0, 2, 4, 6, 8, 10], label: "ホールトーン" },
};

/** Each exotic scale's own allowed-root pool — computed once at module
 * load via rootsWithinTwoAccidentals rather than per generateRandomMelody
 * call, since it only depends on the fixed interval sets above. */
const EXOTIC_SCALE_ROOTS = Object.fromEntries(
  Object.entries(EXOTIC_SCALES).map(([id, def]) => [id, rootsWithinTwoAccidentals(def.intervals)]),
) as Record<keyof typeof EXOTIC_SCALES, { root: number; fifths: number }[]>;

// Small steps most of the time (like a real singable tune), an occasional
// bigger leap, weighted by repetition rather than an explicit probability
// table — simplest way to express "mostly stepwise, rarely a big jump."
// Varies by style below: relaxed/pop stay closer to stepwise (smoother,
// more "singable"), uptempo widens into bigger leaps (more energetic
// contour) — rhythmic keeps the original default spread, since its
// character comes from the rhythm cells, not the leap width.
const DEFAULT_STEP_CHOICES = [-2, -1, -1, 0, 1, 1, 2, 2, 3, -3];
const STEP_CHOICES_BY_STYLE: Record<RandomMelodyStyle, number[]> = {
  relaxed: [-2, -1, -1, -1, 0, 1, 1, 1, 2],
  pop: [-2, -1, -1, 0, 1, 1, 2, -1, 1],
  rhythmic: DEFAULT_STEP_CHOICES,
  uptempo: [-3, -2, -2, -1, 1, 2, 2, 3, 3, -3],
};

/**
 * Time signature presets — user request (2026-10-03): "拍子も選択できる
 * ようにしましょう。4/4しかないけど、2/2とか、3拍子とかも". `beatsPerBar`
 * is this engine's internal unit (1 beat = 1 quarter note, used for every
 * duration/tempo calculation throughout randomMelody.ts and playback);
 * `displayBeats`/`displayBeatType` are what actually gets printed in the
 * `<time>` signature (see melodyToMusicXml's displayTimeSignature param).
 * These match for every simple-meter choice here (2/4, 3/4, 4/4 — just a
 * different beatsPerBar, denominator always 4) but deliberately diverge for
 * 2/2 (cut time): it's the SAME total bar length as 4/4 (beatsPerBar: 4),
 * just conventionally written/felt as 2 half-note beats instead of 4
 * quarter-note ones — not a shorter bar. Scoped to simple (denominator-4)
 * meters plus 2/2 specifically, since those are the two concrete examples
 * asked for; a true compound meter (e.g. 6/8, felt in 2 or 4 dotted-quarter
 * beats grouped by 3 eighth notes each) would need its own idiomatically
 * different rhythm-cell pool to feel authentically compound rather than
 * just a relabeled simple meter, which is out of scope for this pass.
 */
export type RandomMelodyTimeSignature = "2/4" | "3/4" | "4/4" | "2/2";

export const RANDOM_MELODY_TIME_SIGNATURES: {
  id: RandomMelodyTimeSignature;
  label: string;
  beatsPerBar: number;
  displayBeats: number;
  displayBeatType: number;
}[] = [
  { id: "2/4", label: "2拍子(2/4)", beatsPerBar: 2, displayBeats: 2, displayBeatType: 4 },
  { id: "3/4", label: "3拍子(3/4)", beatsPerBar: 3, displayBeats: 3, displayBeatType: 4 },
  { id: "4/4", label: "4拍子(4/4)", beatsPerBar: 4, displayBeats: 4, displayBeatType: 4 },
  { id: "2/2", label: "2/2(カットタイム)", beatsPerBar: 4, displayBeats: 2, displayBeatType: 2 },
];

// Whole-number ticks per beat, not fractional beats directly — a triplet
// eighth note is 1/3 of a beat, which JS floats can't represent exactly, so
// accumulating many of them via repeated float addition (the old `t += duration`
// loop) would drift further off-grid with every triplet used. 12 is the
// smallest number divisible by both 4 (sixteenth notes) and 3 (triplet
// eighths), so every duration below is an exact integer number of ticks;
// only the final conversion to beats (ticks / TICKS_PER_BEAT, done once per
// note, never accumulated) carries any float imprecision, matching
// melodyToMusicXml.ts's own TRIPLET_EIGHTH_BEATS = 1/3 exactly.
const TICKS_PER_BEAT = 12;
const SIXTEENTH = TICKS_PER_BEAT / 4;
const TRIPLET_EIGHTH = TICKS_PER_BEAT / 3;
const EIGHTH = TICKS_PER_BEAT / 2;
const QUARTER = TICKS_PER_BEAT;
const HALF = TICKS_PER_BEAT * 2;

/** A mood/feel preset for the random walk — user feedback (2026-10-03):
 * the generator's one fixed rhythm mix always came out "細かいリズム多い"
 * (too many fussy short notes) for what someone actually wanted, and asked
 * for a way to pick ゆったり(relaxed)/アップテンポ(uptempo)/リズミカル
 * (rhythmic)/pop instead. Each preset varies the rhythm-cell pool (how
 * busy the note durations are), the step-choice pool (how wide the melodic
 * leaps are), and a suggested tempo matching the feel — all still built on
 * the same weighted-random-walk engine below, just with different dials. */
export type RandomMelodyStyle = "relaxed" | "uptempo" | "rhythmic" | "pop";

export const RANDOM_MELODY_STYLES: { id: RandomMelodyStyle; label: string; suggestedBpm: number }[] = [
  { id: "relaxed", label: "ゆったり", suggestedBpm: 72 },
  { id: "pop", label: "ポップ", suggestedBpm: 104 },
  { id: "rhythmic", label: "リズミカル", suggestedBpm: 116 },
  { id: "uptempo", label: "アップテンポ", suggestedBpm: 144 },
];

// Each entry is a short rhythmic "cell" — one or more consecutive note
// durations (in ticks) placed back to back, each getting its own fresh
// random-walk pitch. Picking whole cells (not single durations) is what
// makes a sixteenth or triplet actually read as a recognizable rhythmic
// figure instead of a single oddly-short note stranded among quarters.
// Weighted by repetition. This is a "theme" (テーマ) — something a beginner
// could sing back after one listen — not a solo/fill, so even the busier
// presets below stay rooted in quarters/eighths rather than going as dense
// as a genuinely improvised fill would.
// User feedback (2026-10-03): fine subdivisions (16ths/triplets) and tempo
// should trade off against each other, not vary independently per style —
// "テンポ上げるんだったら、細かいリズムはいらないし。テンポが76とかなら、
// 細かいリズムたまにはあっていい" (raise the tempo and you don't need fine
// rhythm; at a slow ~76bpm, the occasional fine rhythm is fine). A fast
// tempo already makes a plain eighth note go by quickly — stacking busy
// 16th/triplet runs on top reads as cluttered, not energetic. A slow tempo
// has the opposite problem: nothing but quarters/halves for a whole theme
// drags, so a RARE fine flourish adds welcome interest without rushing the
// pace. Applied below by giving `relaxed` (72bpm) a low-weight 16th cell it
// didn't have before, and removing `uptempo`'s (144bpm) one 16th cell
// entirely — `rhythmic` keeps its heavy 16th/triplet mix since being
// deliberately busy (not merely fast) is that preset's whole purpose, and
// its 116bpm is only moderately quick.
const RHYTHM_CELLS_BY_STYLE: Record<RandomMelodyStyle, number[][]> = {
  // Long, sustained notes predominate, with one low-weight sixteenth cell
  // (1 of 9) for an occasional flourish — slow enough here that a rare fine
  // subdivision reads as interest, not clutter.
  relaxed: [
    [HALF],
    [HALF],
    [HALF],
    [QUARTER],
    [QUARTER],
    [QUARTER],
    [QUARTER],
    [EIGHTH, EIGHTH],
    [SIXTEENTH, SIXTEENTH, EIGHTH],
  ],
  // The original default mix: mostly quarters/eighths, an occasional half
  // to breathe, only a rare sixteenth/triplet flourish — a steady, catchy
  // pop feel.
  pop: [
    [QUARTER],
    [QUARTER],
    [QUARTER],
    [QUARTER],
    [QUARTER],
    [HALF],
    [HALF],
    [EIGHTH, EIGHTH],
    [EIGHTH, EIGHTH],
    [EIGHTH, EIGHTH],
    [SIXTEENTH, SIXTEENTH, EIGHTH],
    [TRIPLET_EIGHTH, TRIPLET_EIGHTH, TRIPLET_EIGHTH],
  ],
  // Sixteenth bursts and triplets dominate, in varied groupings (not just
  // one fixed shape) — syncopated, busy, the genuinely "fussy" end of the
  // spectrum on purpose this time. Its 116bpm is only moderately fast, so
  // this stays as the one preset that's busy by design rather than by tempo.
  rhythmic: [
    [SIXTEENTH, SIXTEENTH, EIGHTH],
    [SIXTEENTH, SIXTEENTH, EIGHTH],
    [EIGHTH, SIXTEENTH, SIXTEENTH],
    [SIXTEENTH, SIXTEENTH, SIXTEENTH, SIXTEENTH],
    [TRIPLET_EIGHTH, TRIPLET_EIGHTH, TRIPLET_EIGHTH],
    [TRIPLET_EIGHTH, TRIPLET_EIGHTH, TRIPLET_EIGHTH],
    [EIGHTH, EIGHTH],
    [QUARTER],
  ],
  // Mostly plain straight eighths/quarters — the fastest suggested tempo
  // here (144bpm) means even a plain eighth note is already brisk, so
  // stacking sixteenths on top as a common occurrence would read as
  // cluttered rather than driving. User feedback (2026-10-03) was that
  // dropping them to zero went too far the other way ("たまには16部音符
  // 出していいよ" — it's fine to have one occasionally) — one low-weight
  // (1 of 7) sixteenth cell restores that rare flourish without making it
  // a regular occurrence.
  uptempo: [
    [EIGHTH, EIGHTH],
    [EIGHTH, EIGHTH],
    [EIGHTH, EIGHTH],
    [EIGHTH, EIGHTH],
    [QUARTER],
    [QUARTER],
    [SIXTEENTH, SIXTEENTH, EIGHTH],
  ],
};

function pick<T>(choices: T[]): T {
  return choices[Math.floor(Math.random() * choices.length)];
}

/** How many bars' worth of rhythm gets decided once and then reused for the
 * whole theme — user feedback (2026-10-03): picking a fresh rhythm cell
 * independently for every single note-group made the whole piece "なんか
 * ランダムすぎる" with "一貫性のかけらもない" (no shred of consistency);
 * a real theme settles into a short rhythmic motif early on and reuses it
 * (varying the pitches, not the rhythm) rather than re-rolling the rhythm
 * shape constantly. 2 bars is a common real phrase-repetition length and
 * divides every offered bar count (8/12/16) evenly. */
const MOTIF_BARS = 2;

/** Builds one motif-length (MOTIF_BARS bars) sequence of note durations
 * (in ticks) by the same weighted rhythm-cell picking generateRandomMelody
 * used to do for the WHOLE piece — called once per generateRandomMelody
 * call, then cycled by the caller for the rest of the piece, which is what
 * actually gives the theme its rhythmic consistency. */
function buildMotifDurations(rhythmCells: number[][], motifTicks: number): number[] {
  const durations: number[] = [];
  let t = 0;
  while (t < motifTicks) {
    const remaining = motifTicks - t;
    let cell = pick(rhythmCells);
    const cellTotal = cell.reduce((sum, ticks) => sum + ticks, 0);
    // Same remaining-ticks clamp as the main generation loop used to do
    // inline — see its own comment (now here) for why plain eighths.
    if (cellTotal > remaining) {
      cell = new Array(remaining / EIGHTH).fill(EIGHTH);
    }
    durations.push(...cell);
    t += cell.reduce((sum, ticks) => sum + ticks, 0);
  }
  return durations;
}

export interface RandomMelodyResult {
  melody: Melody;
  /** e.g. "Ddur" / "amoll" / "C琉球音階" — dur/moll for the diatonic
   * choices (this project's Japanese music-education convention, not
   * English "major"/"minor"), or "<tonic><scale name>" for an exotic,
   * non-diatonic scale — so the generated theme's key/scale is actually
   * visible instead of silently always being an unlabeled C major. */
  keyLabel: string;
  /** The exact MusicXML `<fifths>` value this melody was generated to need
   * (≤2 accidentals either way) — pass as melodyToMusicXml's
   * `fifthsOverride` rather than letting it re-estimate from the generated
   * notes, which can disagree with the intended key (see
   * rootsWithinTwoAccidentals's own doc comment for why). */
  fifths: number;
}

/** "dur"/"moll" force that diatonic mode; "random" (the default) picks
 * either with equal probability — added (2026-10-03) after user feedback
 * that leaving it to chance "felt like" it only ever landed on moll (an
 * unverified impression, not a confirmed bias in the 50/50 coin flip, but
 * giving explicit control sidesteps the question either way). Every other
 * value selects one of EXOTIC_SCALES above (user request, same date:
 * "ジプシーとか、琉球音階とか、中国のやつとか" / "アイルランドの音階とか
 * あるっけ？" / "音階選択は、10個ぐらいあるといいね"). */
export type RandomMelodyScale = "random" | "dur" | "moll" | keyof typeof EXOTIC_SCALES;

export const RANDOM_MELODY_SCALES: { id: RandomMelodyScale; label: string }[] = [
  { id: "random", label: "お任せ" },
  { id: "dur", label: "長調(dur)" },
  { id: "moll", label: "短調(moll)" },
  { id: "ryukyu", label: EXOTIC_SCALES.ryukyu.label },
  { id: "miyakobushi", label: EXOTIC_SCALES.miyakobushi.label },
  { id: "gypsy", label: EXOTIC_SCALES.gypsy.label },
  { id: "chinese", label: EXOTIC_SCALES.chinese.label },
  { id: "irish", label: EXOTIC_SCALES.irish.label },
  { id: "blues", label: EXOTIC_SCALES.blues.label },
  { id: "wholetone", label: EXOTIC_SCALES.wholetone.label },
];

/** "random" (default) picks the root pitch class the same way it always
 * has (via ALLOWED_KEYS/EXOTIC_SCALE_ROOTS, filtered to ≤2 accidentals);
 * a specific pitch class (0=C .. 11=B) pins the walk to that tonic
 * instead, added 2026-10-05 per user request — the scale-type picker
 * (dur/moll/exotic) already existed but had no way to also fix WHICH key,
 * only "some random key using this scale type". */
export type RandomMelodyRootChoice = "random" | number;

/** Which root pitch classes are actually valid (≤2 accidentals) for a
 * given scale choice, each with its own correctly-spelled display label —
 * feeds the UI's key-root dropdown, which must only ever offer roots
 * resolveScale can actually honor (the ≤2-accidentals invariant every
 * other scale-selection path already enforces). For "random" this returns
 * every dur-or-moll root pooled together (deduped by pitch class, dur
 * spelling wins) since the scale type itself is also random in that case —
 * picking a root doesn't commit to major or minor. */
export function rootChoicesForScale(scale: RandomMelodyScale): { id: number; label: string }[] {
  if (scale === "random" || scale === "dur" || scale === "moll") {
    const pool = scale === "moll" ? ALLOWED_KEYS.filter((k) => k.isMinor) : ALLOWED_KEYS.filter((k) => !k.isMinor);
    // "random"/"dur" both use the major-spelled pool; "moll" has its own
    // minor-spelled roots. A root missing from a pool (possible for moll,
    // whose ≤2-accidentals set can differ from dur's) is simply omitted —
    // resolveScale's own fallback-to-full-candidates handles that case if
    // the UI ever got out of sync with it.
    const seen = new Set<number>();
    const out: { id: number; label: string }[] = [];
    for (const key of pool) {
      if (seen.has(key.root)) continue;
      seen.add(key.root);
      out.push({ id: key.root, label: spellTonicLetter(key) });
    }
    return out.sort((a, b) => a.id - b.id);
  }
  const seen = new Set<number>();
  const out: { id: number; label: string }[] = [];
  for (const { root } of EXOTIC_SCALE_ROOTS[scale]) {
    if (seen.has(root)) continue;
    seen.add(root);
    out.push({ id: root, label: tonicLetterFor(root) });
  }
  return out.sort((a, b) => a.id - b.id);
}

/** Resolves a RandomMelodyScale choice to concrete walk parameters: which
 * scale-degree intervals to walk over, which MIDI pitch class to root them
 * at, and the display label. Split out from generateRandomMelody so the
 * dur/moll/random path (needs ALLOWED_KEYS' major-vs-minor interval choice
 * and durMollLabel) and the exotic-scale path (fixed intervals, borrowed
 * tonic spelling) each stay simple on their own.
 *
 * `rootChoice` pins the tonic to a specific pitch class when given
 * (0-11); "random" (the default) keeps the original random-root
 * behavior. Filters candidates to the requested root first and falls back
 * to the unfiltered pool if that leaves nothing (keeps this function safe
 * even if a caller passes a root the current scale doesn't actually
 * support, rather than throwing). */
function resolveScale(
  scale: RandomMelodyScale,
  rootChoice: RandomMelodyRootChoice = "random",
): { intervals: number[]; rootPitchClass: number; keyLabel: string; fifths: number } {
  if (scale === "random" || scale === "dur" || scale === "moll") {
    let candidates = scale === "random" ? ALLOWED_KEYS : ALLOWED_KEYS.filter((k) => k.isMinor === (scale === "moll"));
    if (rootChoice !== "random") {
      const filtered = candidates.filter((k) => k.root === rootChoice);
      if (filtered.length > 0) candidates = filtered;
    }
    const key = pick(candidates);
    return {
      intervals: key.isMinor ? NATURAL_MINOR_SCALE : MAJOR_SCALE,
      rootPitchClass: key.root,
      keyLabel: durMollLabel(key),
      fifths: fifthsForKey(key),
    };
  }
  const def = EXOTIC_SCALES[scale];
  let rootCandidates = EXOTIC_SCALE_ROOTS[scale];
  if (rootChoice !== "random") {
    const filtered = rootCandidates.filter((r) => r.root === rootChoice);
    if (filtered.length > 0) rootCandidates = filtered;
  }
  const { root: rootPitchClass, fifths } = pick(rootCandidates);
  return { intervals: def.intervals, rootPitchClass, keyLabel: `${tonicLetterFor(rootPitchClass)}${def.label}`, fifths };
}

/**
 * Generates a plausible, always-available melody (default 8 bars) via a
 * weighted random walk over a scale, for a user who doesn't want to pick a
 * preset song or (eventually) hum/input their own — not meant to be "good"
 * composition, just a quick, no-decision-required starting point to
 * arrange. Root pitch class is randomized per call (a fixed "always C
 * major" would make the key label above pointless); the /arrange API's own
 * key transposition option (see ArrangeOptions.keyRoot) covers changing
 * the key again afterward regardless of what's picked here.
 *
 * `style` (defaults to "pop") picks which rhythm-cell/step-choice preset to
 * walk with — see RANDOM_MELODY_STYLES/RHYTHM_CELLS_BY_STYLE above.
 * `scaleChoice` (defaults to "random") picks dur/moll/random or one of the
 * exotic scales above — see resolveScale.
 * `timeSignature` (defaults to "4/4") picks beatsPerBar — see
 * RANDOM_MELODY_TIME_SIGNATURES above. Note this only varies the MELODY;
 * the backend arrangement engine's genre comping/bass/drum pattern tables
 * (infra/cdk/lambda/arrange/engine/genreStyles.ts et al.) are all written
 * assuming a 4-beat bar, so generating a full arrangement from a 2/4 or 3/4
 * melody here is untested and may not comp correctly — not fixed as part
 * of this change.
 */
export function generateRandomMelody(
  barCount = 8,
  style: RandomMelodyStyle = "pop",
  scaleChoice: RandomMelodyScale = "random",
  timeSignature: RandomMelodyTimeSignature = "4/4",
  rootChoice: RandomMelodyRootChoice = "random",
): RandomMelodyResult {
  const rhythmCells = RHYTHM_CELLS_BY_STYLE[style];
  const stepChoices = STEP_CHOICES_BY_STYLE[style];
  const { intervals: scale, rootPitchClass, keyLabel, fifths } = resolveScale(scaleChoice, rootChoice);
  const scaleLen = scale.length;
  const root = 60 + rootPitchClass; // C4-B4, i.e. one octave from the walk's own root
  const beatsPerBar = RANDOM_MELODY_TIME_SIGNATURES.find((t) => t.id === timeSignature)!.beatsPerBar;
  const totalTicks = beatsPerBar * barCount * TICKS_PER_BEAT;
  // Keeps the random walk within about 1.5 octaves either side of the root
  // — wide enough for a real melodic contour, narrow enough to stay
  // singable — scaled to the actual scale's note count (a 5-note pentatonic
  // walk needs a smaller degree range than a 7-note diatonic one to cover
  // the same pitch span) rather than a fixed 7-note-scale-shaped constant.
  const minDegree = -Math.round(scaleLen * 0.43);
  const maxDegree = Math.round(scaleLen * 1.43);
  // Decided once, then cycled for the whole piece (see MOTIF_BARS) — only
  // the WALK over pitch (below) keeps generating fresh per note; the rhythm
  // shape itself repeats, which is what gives the theme real consistency
  // instead of a fresh, unrelated rhythm every single note-group.
  const motifDurations = buildMotifDurations(rhythmCells, MOTIF_BARS * beatsPerBar * TICKS_PER_BEAT);

  const notes: Note[] = [];
  let degree = 0;
  let t = 0; // ticks
  let id = 0;
  let motifIndex = 0;

  while (t < totalTicks) {
    const remaining = totalTicks - t;
    // motifDurations' own total is always an exact multiple of EIGHTH
    // ticks (built the same clamped way as this), so clamping the final
    // cycle's leftover the same way here guarantees the piece still ends
    // exactly on totalTicks even if barCount ever isn't a clean multiple
    // of MOTIF_BARS.
    const ticks = Math.min(motifDurations[motifIndex % motifDurations.length], remaining);
    motifIndex++;
    // A theme should open on the tonic, not wherever the first random step
    // happens to land — only the walk from the SECOND note onward is
    // actually random.
    if (id > 0) {
      degree = Math.max(minDegree, Math.min(maxDegree, degree + pick(stepChoices)));
    }
    const octave = Math.floor(degree / scaleLen);
    const idx = ((degree % scaleLen) + scaleLen) % scaleLen;
    const pitch = root + octave * 12 + scale[idx];
    notes.push({ id: `n${id++}`, pitch, start: t / TICKS_PER_BEAT, duration: ticks / TICKS_PER_BEAT, velocity: 100 });
    t += ticks;
  }

  // An unconstrained random walk can end on any scale degree with whatever
  // short rhythm-cell duration happened to land last, which reads as
  // unresolved/still-going — not as a phrase actually ending. A real short
  // theme needs a clearly sustained final tonic. Replacing every note that
  // falls in the LAST bar with one single whole-bar tonic note (rather than
  // just overriding the final note's own pitch/duration, which a first pass
  // at this tried — the walk's last cell often lands on a short eighth or
  // sixteenth right at the very end, and stretching just that one note out
  // still reads oddly since it's still "one of several notes in a busy bar")
  // gives an unambiguous cadence: the whole last bar is nothing but one long
  // tonic note.
  const lastBarStart = (barCount - 1) * beatsPerBar;
  const keptNotes = notes.filter((n) => n.start < lastBarStart);
  const tonicDegree = Math.abs(degree - 0) <= Math.abs(degree - scaleLen) ? 0 : scaleLen;
  const finalPitch = root + Math.floor(tonicDegree / scaleLen) * 12 + scale[0];
  keptNotes.push({
    id: `n${keptNotes.length}`,
    pitch: finalPitch,
    start: lastBarStart,
    duration: beatsPerBar,
    velocity: 100,
  });
  notes.length = 0;
  notes.push(...keptNotes);

  return { melody: { beatsPerBar, notes }, keyLabel, fifths };
}
