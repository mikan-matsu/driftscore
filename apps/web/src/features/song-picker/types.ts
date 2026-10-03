import type { Melody } from "@/features/piano-roll";

export interface PresetSong {
  id: string;
  title: string;
  /** Why this is safe to use publicly, e.g. "伝承曲(パブリックドメイン)" */
  attribution: string;
  melody: Melody;
  /**
   * dur/moll label already known with certainty (e.g. "Ddur") — set only
   * for a `generateRandomMelody()` result, which picks its own root/scale
   * and therefore already KNOWS the true key, unlike a preset song. Takes
   * priority over `estimateKeyLabel(melody)`'s live re-estimation when
   * present: that heuristic can (and did — see 2026-10-03 user report) mix
   * up a relative major/minor pair sharing the same key signature (e.g.
   * guessing "Ddur" for a melody actually generated in its relative minor,
   * Hmoll — both use the same 2 sharps, so a pitch-histogram-based guess
   * genuinely can't always tell them apart), which showed a melody titled
   * "Ddur" ending on its real tonic (B, i.e. H) instead of D. Left unset
   * for preset songs, which keep using the live re-estimation as before
   * (also needed there so the label stays correct after the user drags a
   * note's pitch in the preview editor).
   */
  keyLabel?: string;
  /**
   * MusicXML `<fifths>` value already known with certainty, alongside
   * `keyLabel` — same "set only for generateRandomMelody()'s result"
   * reasoning, but fixing a different bug: melodyToMusicXml's OWN live
   * re-estimation (independent of this type's keyLabel, and independent of
   * the estimateKey() used for keyLabel above) weighs pitch classes by
   * actual note DURATION in the generated melody, which can disagree with
   * the generator's own intended key signature even when keyLabel is
   * already correct — confirmed live (2026-10-03) rendering an exotic
   * scale with up to 6 accidentals despite the scale having been
   * deliberately chosen to need ≤2. See randomMelody.ts's
   * rootsWithinTwoAccidentals and melodyToMusicXml's fifthsOverride param.
   */
  fifths?: number;
  /**
   * Overrides only the WRITTEN time signature (see melodyToMusicXml's
   * `displayTimeSignature` param) — set only for a "2/2" (cut time)
   * `generateRandomMelody()` result, whose `melody.beatsPerBar` stays 4
   * internally (same bar length as 4/4) but should be printed as 2/2, not
   * 4/4. Unset for every other time signature, where the written signature
   * already matches `melody.beatsPerBar` directly.
   */
  displayTimeSignature?: { beats: number; beatType: number };
}
