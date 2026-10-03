export interface Note {
  id: string;
  /** Primary/lowest pitch (MIDI note number) */
  pitch: number;
  /** If set, a stacked chord voicing sounding together for `duration` */
  pitches?: number[];
  start: number;
  duration: number;
  velocity: number;
}

export interface Melody {
  notes: Note[];
  beatsPerBar: number;
}

export type Genre = "jazz" | "rock" | "classical" | "samba" | "funk";

export type ChordQuality = "maj" | "min" | "dim";

export interface ChordSymbol {
  /** Pitch class 0-11 */
  root: number;
  quality: ChordQuality;
  bar: number;
}

export type SectionKind = "intro" | "theme" | "solo" | "break" | "reprise" | "ending";

/** A span of the full song form (intro/theme/solo/break/reprise/ending), in bars. */
export interface Section {
  kind: SectionKind;
  /** 0-based, matches ChordSymbol.bar */
  startBar: number;
  barCount: number;
}

export interface ArrangementPart {
  id: string;
  name: string;
  clef: "treble" | "bass" | "percussion";
  /** written pitch = sounding pitch + this many semitones */
  transposeSemitones: number;
  polyphonic: boolean;
  melody: Melody;
  /** A second, independent voice sharing the same one-staff part (stem-up in
   * `melody`, stem-down here) rather than a separate ArrangementPart — used
   * for percussion (up-stem hihat/snare/toms, down-stem kick, the standard
   * drum-notation convention) and for the real-piano-trio preset's piano
   * part (up-stem embellished melody, down-stem self-comping chords — see
   * assignRoles.ts's selfCompingVoice, a lead-sheet/"cocktail piano" style
   * single-staff reduction, not a full two-staff grand staff). */
  secondaryVoice?: Melody;
}

/** Pitch class 0-11 root + major/minor — the key this arrangement actually
 * ended up in (either the input melody's estimated key, or the user's chosen
 * `targetKeyRoot` when one was picked). Surfaced to the frontend since
 * "お任せ" (auto) key selection otherwise gives no way to know what key was
 * actually used. */
export interface KeySignature {
  root: number;
  isMinor: boolean;
}

export interface Arrangement {
  genre: Genre;
  distortion: number;
  ensembleId: string;
  beatsPerBar: number;
  key: KeySignature;
  chords: ChordSymbol[];
  /** id of the part carrying the original melody — chord symbols attach to this part */
  melodyPartId: string;
  parts: ArrangementPart[];
  /** Song-form sections. A single [{kind:"theme", startBar:0, barCount:chords.length}] in "theme"-only mode. */
  sections: Section[];
}
