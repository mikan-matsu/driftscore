"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Note } from "@/features/piano-roll";
import type { Arrangement } from "./arrangementTypes";

/** Minimal surface of OSMD's cursor we need to drive playback sync, kept local so callers don't need the full OSMD type. */
export interface ScoreCursor {
  show(): void;
  hide(): void;
  reset(): void;
  next(): void;
  iterator: {
    EndReached: boolean;
    currentTimeStamp: { RealValue: number };
  };
}

interface OsmdPoint {
  x: number;
  y: number;
}

interface OsmdGraphicalNote {
  sourceNote: {
    Pitch?: { halfTone: number };
    getAbsoluteTimestamp(): { RealValue: number };
  };
  setColor(color: string, options: Record<string, never>): void;
  // Chain used to trace a clicked GraphicalNote back to which of our own
  // ArrangementParts it belongs to — see resolveClickedNote() below.
  parentVoiceEntry: {
    parentStaffEntry: {
      parentMeasure: {
        ParentStaff: {
          ParentInstrument: { IdString: string };
        };
      };
    };
  };
}

/** Minimal surface of OSMD's own instance we need for click-to-note hit-testing (see project memory
 * `project_osmd_note_id_finding` — OSMD drops the MusicXML note `id` entirely, so resolving a click has
 * to go through OSMD's own coordinate-conversion + nearest-object APIs instead). Not part of OSMD's
 * public TS types (GraphicSheet's hit-testing methods exist but aren't re-exported at the top level). */
interface OsmdInstance {
  GraphicSheet: {
    domToSvg(point: OsmdPoint): OsmdPoint;
    svgToOsmd(point: OsmdPoint): OsmdPoint;
    GetNearestNote(clickPosition: OsmdPoint, maxClickDist: OsmdPoint): OsmdGraphicalNote | undefined;
  };
}

/**
 * Traces a clicked GraphicalNote back to the underlying (partId, Note) it
 * came from. OSMD's parsed model has no reference to the MusicXML note `id`
 * (see project memory `project_osmd_note_id_finding`), so this instead
 * addresses by (part, pitch, absolute beat) — the instrument's MusicXML
 * part-id (`ParentInstrument.IdString`, which arrangementToMusicXml.ts sets
 * to our own ArrangementPart.id) plus a pitch+timestamp match within that
 * part's Melody, which is self-verifying (a mismatch means "not found"
 * rather than silently resolving the wrong note).
 *
 * OSMD's `Pitch.halfTone` is a full octave (12 semitones) below the
 * equivalent MIDI note number (OSMD's octave 0 = MIDI octave -1) — confirmed
 * empirically in-browser: the tonic note of a C-major melody resolved to
 * halfTone 48, i.e. MIDI 60 (C4) minus 12.
 */
function resolveClickedNote(graphicalNote: OsmdGraphicalNote, arrangement: Arrangement): { partId: string; note: Note } | null {
  const halfTone = graphicalNote.sourceNote.Pitch?.halfTone;
  if (halfTone === undefined) return null; // unpitched (percussion) — not resolvable this way yet
  const midiPitch = halfTone + 12;
  // getAbsoluteTimestamp() is a whole-note fraction (1.0 = one whole note)
  // regardless of time signature — *4 converts to quarter-note beats, which
  // is the unit our own Note.start/duration are always in.
  const beats = graphicalNote.sourceNote.getAbsoluteTimestamp().RealValue * 4;
  const partId = graphicalNote.parentVoiceEntry.parentStaffEntry.parentMeasure.ParentStaff.ParentInstrument.IdString;
  const part = arrangement.parts.find((p) => p.id === partId);
  if (!part) return null;
  const note = part.melody.notes.find((n) => Math.abs(n.pitch - midiPitch) < 0.5 && Math.abs(n.start - beats) < 0.01);
  return note ? { partId, note } : null;
}

const PITCH_CLASS_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** MIDI pitch number to a display name like "C#4", for the drag-preview label. */
function pitchName(midiPitch: number): string {
  const pitchClass = PITCH_CLASS_NAMES[((midiPitch % 12) + 12) % 12];
  const octave = Math.floor(midiPitch / 12) - 1;
  return `${pitchClass}${octave}`;
}

/** Pixels of vertical mouse movement per semitone of pitch change while dragging a note.
 * Tuned by feel against the current rendering scale (OSMD zoom 0.7 * container CSS zoom 0.5) —
 * not derived from OSMD's own unit system, since a chromatic semitone isn't a fixed number of
 * staff units (that depends on the note's diatonic position/accidentals). Re-tune if either zoom changes. */
const PX_PER_SEMITONE = 6;

// OSMD reads the container's *measured* offsetWidth as each page's actual
// pixel width, regardless of `pageFormat` (see the render effect's own
// comment on this) — so a container with no width of its own stretches to
// fill its parent (the wide, multi-page-capable result section) and OSMD
// produces one huge, landscape-proportioned "page" containing the whole
// piece instead of real A4-portrait pages. Forcing the container to this
// width just for the render() call, then releasing it, lets OSMD paginate
// for real while still leaving the (now correctly page-widthed) SVGs free to
// lay out side by side via the container's own CSS grid.
//
// Was 734 (an actual A4-proportioned width) — but at that width, with a
// real multi-instrument arrangement's comping/chord-heavy content, OSMD's
// OWN overflow-driven auto-wrap (independent of anything this file or
// arrangementToMusicXml.ts decides) packed as little as 1-2 measures per
// system — and even after widening, a DECLARED 8-measure system (the old
// default) still got unevenly sub-split by that same auto-wrap (4+4 in one
// place, 5+3 in another), while a declared 4-measure system never did. See
// arrangementToMusicXml.ts's MEASURES_PER_SYSTEM comment for that half of
// the fix; this constant is the other half.
//
// Investigated (2026-10-03) and confirmed `osmd.zoom` below has ZERO effect
// on this — despite OSMD's source computing `pageWidth = containerWidth /
// zoom / 10` internally, changing zoom between 0.4 and 0.7 produced
// pixel-for-pixel identical system/measure layouts in a direct screenshot
// comparison (the visible on-screen note size is instead controlled by the
// separate CSS `zoom` the container below applies post-layout — see its own
// comment). Container WIDTH, not zoom, is the one lever that actually moves
// OSMD's line-break decision. Doubled here (734→1470); confirmed via OSMD's
// own internal StaffLine.Measures (ground truth — cross-checked against the
// source MusicXML's own measure numbers, not pixel-guessing) that every
// declared 4-measure system now renders as exactly 4, across several fresh
// genre/full-song-form generations. The later CSS zoom halves the
// on-screen footprint back down, so the doubled width doesn't make pages
// look physically larger on screen than before.
const A4_PAGE_WIDTH_PX = 1470;

/** Cycle of selectable note durations in beats (16th through whole note), for double-click
 * duration editing. Matches the base durations arrangementToMusicXml.ts's noteTypeAndDots()
 * already knows how to render (it also handles the *1.5 dotted variant of each, but dotted
 * values aren't offered here to keep the double-click cycle short and predictable). */
const DURATION_STEPS = [0.25, 0.5, 1, 2, 4];

/** Next duration in DURATION_STEPS after `current`, wrapping around, but never exceeding
 * `maxDuration` (the gap to the next note, so a duration change never overlaps a neighbor) —
 * wraps to the shortest step instead when every longer step would overlap. */
function nextDuration(current: number, maxDuration: number): number {
  const candidates = DURATION_STEPS.filter((d) => d <= maxDuration + 1e-9);
  if (candidates.length === 0) return DURATION_STEPS[0];
  const currentIndex = candidates.findIndex((d) => Math.abs(d - current) < 1e-9);
  return candidates[(currentIndex + 1) % candidates.length];
}

interface DragState {
  partId: string;
  note: Note;
  startClientY: number;
  currentPitch: number;
}

export function ScoreViewer({
  musicXml,
  title,
  header,
  arrangement,
  onCursorReady,
  onNoteClick,
  onNoteEdit,
  onNoteDurationEdit,
  compact,
}: {
  musicXml: string;
  title?: string;
  /** Custom title/subtitle markup rendered inside the score area's own bordered
   * card, above the staff — for callers that pass title="" to suppress OSMD's
   * own drawTitle (e.g. a key/scale label under the title, which OSMD can't
   * lay out reliably; see the melody-preview caller in page.tsx). Rendering
   * this outside the card instead would leave the title floating above the
   * visible score box rather than reading as part of it. */
  header?: ReactNode;
  /** When given, enables click-to-select and drag-to-edit-pitch: resolved via resolveClickedNote(). */
  arrangement?: Arrangement;
  onNoteClick?: (partId: string, note: Note) => void;
  /** Called once, on mouse-up, if a drag actually changed the note's pitch. */
  onNoteEdit?: (partId: string, note: Note, newPitch: number) => void;
  /** Called on double-click, cycling the note's duration (see nextDuration()). */
  onNoteDurationEdit?: (partId: string, note: Note, newDuration: number) => void;
  onCursorReady?: (cursor: ScoreCursor | null) => void;
  /** Skips A4 pagination and renders as a single system sized to its own content
   * (OSMD's "endless" mode) instead of a fixed full-page height — for a short
   * preview (e.g. a raw melody before arranging) where a whole blank A4 page
   * below a single line of notation would be mostly empty space. */
  compact?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const osmdRef = useRef<OsmdInstance | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [dragPreview, setDragPreview] = useState<{ partId: string; pitch: number } | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function render() {
      if (!containerRef.current) return;
      try {
        const { OpenSheetMusicDisplay } = await import("opensheetmusicdisplay");
        if (cancelled || !containerRef.current) return;

        containerRef.current.innerHTML = "";
        // Constrain to a single page's width only for the render() call
        // below (see A4_PAGE_WIDTH_PX) — released right after, so the CSS
        // grid can size itself around the resulting, already-fixed-width
        // page SVGs instead of the container dictating page size forever.
        if (!compact) containerRef.current.style.width = `${A4_PAGE_WIDTH_PX}px`;
        const osmd = new OpenSheetMusicDisplay(containerRef.current, {
          // Was `true` — OSMD's autoResize sets up a ResizeObserver on this
          // same container and re-lays-out (using whatever width it sees at
          // that moment) on every resize. Since the fixed-page-width trick
          // right below deliberately resizes this container twice (narrow it
          // to one page's width, render, then release it back to auto so the
          // CSS grid can lay pages out side by side), autoResize would catch
          // that second resize and immediately re-render at the container's
          // now-wide auto width — silently undoing the fix and collapsing
          // everything back into one oversized page. Nothing else in this
          // component re-renders on window resize, so disabling this has no
          // other effect.
          autoResize: false,
          backend: "svg",
          drawTitle: Boolean(title),
          // follow: false — during actual playback the cursor is driven
          // manually via style.left/top in useCursorSync's rAF loop, never
          // through OSMD's own cursor.next(), so OSMD's follow-scroll never
          // fires during playback anyway. It WAS firing during
          // buildLineSegments's silent pre-playback walk (which calls
          // cursor.next() a lot to measure line spans), triggering a native
          // scrollIntoView({block:"center"}) on every step and leaving the
          // score scrolled to an arbitrary position — including cutting off
          // page 1's title — before playback even started. See project
          // memory `project_score_title_clipping_bug` for the earlier,
          // different left-clip bug this superficially resembles.
          cursorsOptions: [{ type: 1, color: "#60a5fa", alpha: 1, follow: false }],
          // Real A4 pages with page breaks (not one endless horizontal
          // strip) — "フル版" score look, pages laid out in a single
          // horizontally-scrolling row (see the container below), like
          // spreading printed pages out side by side on a desk.
          // Skipped in `compact` mode (leaving OSMD's default, undefined
          // "Endless" format): OSMD always derives the actual page WIDTH
          // from the container's own measured offsetWidth regardless of
          // what `pageFormat` says (a custom "<w>x<h>" format's width field
          // only feeds an aspect-ratio calculation, never the real layout
          // width — confirmed by reading OSMD's own source), so passing a
          // width here can't achieve anything a plain container width
          // already doesn't. What a *defined* pageFormat DOES change is the
          // page HEIGHT — OSMD sets it to containerWidth/aspectRatio, a
          // real fixed page height regardless of content — which is exactly
          // what produced a large blank area below a short preview. Leaving
          // pageFormat undefined makes OSMD use its "endless" height
          // instead (rules.PageHeight = 100001, effectively unbounded), so
          // the rendered SVG's actual height tracks the content it drew.
          ...(compact ? {} : { pageFormat: "A4_P", pageBackgroundColor: "#FFFFFF" }),
          // newSystemFromXML honors arrangementToMusicXml's computed <print
          // new-system="yes"/> marks (now a flat MEASURES_PER_SYSTEM=4 grid
          // — see that file's own comment for why the old 8-measure-default/
          // 4-for-dense scheme was dropped). At the OLD, narrower
          // A4_PAGE_WIDTH_PX, honoring these marks wasn't enough on its own:
          // OSMD's own overflow-driven auto-wrap ALSO sub-wrapped inside
          // each declared system when the content was too wide, landing as
          // little as 1-2 measures/line regardless of what the XML asked
          // for. Fixed (2026-10-03) by widening the container (see
          // A4_PAGE_WIDTH_PX's own comment) AND dropping the per-system
          // size to a flat 4 — confirmed via OSMD's own internal
          // StaffLine.Measures (ground truth, cross-checked against the
          // XML's own measure numbers) that a declared 4-measure system
          // reliably renders as exactly one system, every time; a declared
          // 8-measure one did not, even at the wider container.
          newSystemFromXML: true,
          // OSMD still needs an explicit <print new-page="yes"/> (which
          // arrangementToMusicXml.ts still computes, from the same
          // measure-count grid) to paginate a long full-song-form
          // arrangement across multiple A4 pages at all — leaving page
          // breaks fully automatic was never revisited here and may have
          // the same hidden assumption system breaks did, but the explicit
          // marks are confirmed still working correctly post-fix.
          newPageFromXML: true,
          // Off by default in OSMD — without it, a MusicXML <note color="...">
          // attribute (used to grey out a muted part, see
          // arrangementToMusicXml.ts's MUTED_COLOR) is silently ignored and
          // every notehead renders plain black regardless of what the XML says.
          coloringEnabled: true,
        });
        // Both off by default in OSMD for a TAB staff (guitar's part — see
        // arrangementToMusicXml.ts's isTabPart) — without them, a real chart
        // showing a 4/4 time signature and beamed rhythm above the fret
        // numbers instead rendered as neither: no time signature at all, and
        // every eighth/16th note as an isolated flag instead of connected
        // beams, making the rhythm unreadable from the TAB staff alone.
        osmd.EngravingRules.TabTimeSignatureRendered = true;
        osmd.EngravingRules.TabBeamsRendered = true;
        // OSMD's own `zoom` only scales the notation *within* each A4 page —
        // the page (the <svg> canvas) itself stays a fixed pixel size
        // regardless, so this alone can't make more of the score fit on
        // screen. Kept at a legible engraving size; the container's CSS
        // `zoom` below is what actually shrinks each page's on-screen
        // footprint. Confirmed (2026-10-03) this really has NO effect on
        // how many measures/system OSMD lays out — see A4_PAGE_WIDTH_PX's
        // comment; don't reach for this value to fix a bars-per-line
        // complaint, it won't do anything.
        osmd.zoom = 0.7;
        await osmd.load(musicXml);
        if (cancelled) return;
        osmd.render();
        if (!compact) containerRef.current.style.width = "";
        setError(null);
        osmdRef.current = osmd as unknown as OsmdInstance;
        onCursorReady?.(osmd.cursor as ScoreCursor);
      } catch (e) {
        if (cancelled) return;
        console.error("ScoreViewer: failed to render score", e, musicXml);
        setError("楽譜の表示に失敗しました。もう一度生成し直してください。");
        onCursorReady?.(null);
      }
    }

    render();

    return () => {
      cancelled = true;
      onCursorReady?.(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [musicXml, title]);

  // Click resolution shared by both plain click-to-select and the start of a
  // drag (see project memory `project_osmd_note_id_finding`): OSMD never
  // carries the MusicXML <note id> into its internal model, so a click is
  // resolved through OSMD's own coordinate-conversion (domToSvg/svgToOsmd,
  // page-relative — handles our multi-page CSS grid layout automatically
  // since each page is its own backend) and GetNearestNote(), then traced
  // back to our own Note via resolveClickedNote() (pitch+timestamp match,
  // not a DOM id).
  function resolveAtClientPoint(clientX: number, clientY: number): { graphicalNote: OsmdGraphicalNote; partId: string; note: Note } | null {
    const osmd = osmdRef.current;
    if (!osmd || !arrangement) return null;
    const svgPoint = osmd.GraphicSheet.domToSvg({ x: clientX, y: clientY });
    const osmdPoint = osmd.GraphicSheet.svgToOsmd(svgPoint);
    const graphicalNote = osmd.GraphicSheet.GetNearestNote(osmdPoint, { x: 2, y: 2 });
    if (!graphicalNote) return null;
    const resolved = resolveClickedNote(graphicalNote, arrangement);
    return resolved ? { graphicalNote, ...resolved } : null;
  }

  function handlePointerDown(e: React.MouseEvent<HTMLDivElement>) {
    const resolved = resolveAtClientPoint(e.clientX, e.clientY);
    if (!resolved) return;
    resolved.graphicalNote.setColor("#e11d48", {});
    onNoteClick?.(resolved.partId, resolved.note);
    // Percussion notes never reach here — resolveClickedNote() already
    // returns null for them (no OSMD Pitch to compute a MIDI pitch from),
    // so click-to-select works for percussion but dragging never starts.
    dragRef.current = {
      partId: resolved.partId,
      note: resolved.note,
      startClientY: e.clientY,
      currentPitch: resolved.note.pitch,
    };
    setDragPreview({ partId: resolved.partId, pitch: resolved.note.pitch });
  }

  function handlePointerMove(e: React.MouseEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    // Screen y grows downward; moving the mouse up should raise the pitch.
    const semitoneDelta = Math.round((drag.startClientY - e.clientY) / PX_PER_SEMITONE);
    const newPitch = drag.note.pitch + semitoneDelta;
    if (newPitch === drag.currentPitch) return;
    drag.currentPitch = newPitch;
    setDragPreview({ partId: drag.partId, pitch: newPitch });
  }

  function handlePointerUp() {
    const drag = dragRef.current;
    dragRef.current = null;
    setDragPreview(null);
    if (!drag) return;
    if (drag.currentPitch !== drag.note.pitch) {
      onNoteEdit?.(drag.partId, drag.note, drag.currentPitch);
    }
  }

  // Double-click cycles the note's duration (see nextDuration()), clamped to
  // not overlap the next note in the same part's melody (by start time).
  function handleDoubleClick(e: React.MouseEvent<HTMLDivElement>) {
    const resolved = resolveAtClientPoint(e.clientX, e.clientY);
    if (!resolved || !arrangement) return;
    const part = arrangement.parts.find((p) => p.id === resolved.partId);
    if (!part) return;
    const laterStarts = part.melody.notes.map((n) => n.start).filter((s) => s > resolved.note.start);
    const maxDuration = laterStarts.length > 0 ? Math.min(...laterStarts) - resolved.note.start : 4;
    const newDuration = nextDuration(resolved.note.duration, maxDuration);
    if (newDuration !== resolved.note.duration) {
      onNoteDurationEdit?.(resolved.partId, resolved.note, newDuration);
    }
  }

  // Drag can end (mouseup) or continue (mousemove) after the cursor has left
  // the score container — e.g. a fast upward drag off the top edge — so
  // these listen on the whole window rather than just the container div,
  // which would otherwise silently drop the rest of the drag.
  useEffect(() => {
    function onMove(e: MouseEvent) {
      handlePointerMove(e as unknown as React.MouseEvent<HTMLDivElement>);
    }
    function onUp() {
      handlePointerUp();
    }
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  });

  const dragPreviewPart = dragPreview && arrangement?.parts.find((p) => p.id === dragPreview.partId);

  return (
    <div className="w-full overflow-x-auto rounded-2xl border border-slate-200 bg-slate-100 p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
      {error ? (
        <p className="p-4 text-sm text-red-600 dark:text-red-400">{error}</p>
      ) : (
        <>
          {header}
          {dragPreviewPart && (
            <p className="mb-2 text-xs font-medium text-rose-600 dark:text-rose-400">
              {dragPreviewPart.name}: {pitchName(dragPreview.pitch)} にドラッグ中(離して確定)
            </p>
          )}
          {/* OSMD (in paged mode) renders one <svg> per A4 page as a sibling
              inside this div — a fixed 2-column grid lays pages 1-2 side by
              side, then wraps page 3 onward to the next row underneath (a book
              spread, not an ever-widening single row). `max-content` columns
              keep each column sized to the page's own (CSS-zoomed) width
              instead of stretching pages to fill the row. CSS `zoom` (not
              OSMD's own zoom option, which only scales the notation inside a
              fixed-size page) shrinks each page's actual on-screen footprint,
              so more pages are visible at once without scrolling. */}
          <div
            ref={containerRef}
            onMouseDown={handlePointerDown}
            onDoubleClick={handleDoubleClick}
            // `justify-center` used to be here, but centering grid content
            // that's wider than the scrollable container clips its left
            // edge permanently: the browser centers the overflow evenly on
            // both sides, and since scrollLeft can never go negative, the
            // portion pushed to the left of the initial scroll position
            // becomes unreachable (this cut off the score's title, which
            // OSMD draws starting partway across page 1 — see project
            // memory for the repro). Left-aligned instead, which also
            // matches how a score is actually read: start at measure 1,
            // scroll right to continue.
            // In compact mode there's only ever one (endless-mode) "page",
            // so the multi-page 2-column grid + zoomed-out scale (tuned for
            // fitting several A4 pages on screen) would just add pointless
            // whitespace around a single short line of notation.
            className={compact ? undefined : "grid gap-4"}
            style={compact ? undefined : { zoom: 0.5, gridTemplateColumns: "repeat(2, max-content)" }}
          />
        </>
      )}
    </div>
  );
}
