// The finished shell of a room and of the building around it: the ceiling
// and its cornice, the wall finish a room asks for, the threshold in a
// doorway, the base band at the foot of the outside walls and the coping on
// a fence. Pure geometry into MeshData, plan mm, no three.js objects, so the
// shapes are tested without a GPU (shell.test.ts).
//
// Everything here sits on faces the wall solids already have: nothing cuts a
// wall, it only dresses one.

import type { Pt } from "../geom/coords";
import { MeshData, pushPrism } from "../geom/meshData";
import { ensureCCW, offsetPolygon } from "../geom/polygon";

/** Ceiling board. */
export const CEILING_THICK_MM = 12;
/** Cornice: a plain 50 x 15 mm cove board, the usual PH ceiling moulding. */
export const CORNICE_HEIGHT_MM = 50;
export const CORNICE_THICK_MM = 15;
/** A room's own wall finish, as a skin on the wall faces. */
export const LINING_THICK_MM = 3;
/** Base band at the foot of the outside walls. */
export const BASE_BAND_PROUD_MM = 15;
/** Fence coping: 40 mm thick, 25 mm past each face. */
export const COPING_THICK_MM = 40;
export const COPING_OVERHANG_MM = 25;
/** Runs shorter than this are left out. */
const MIN_RUN_MM = 20;

/** An opening on its wall's centerline, with its clear heights above the floor. */
export interface OpeningSpan {
  a: Pt;
  b: Pt;
  /** Half the host wall's thickness. */
  halfThick: number;
  /** Underside of the opening above the floor, mm: 0 for a door. */
  bottom: number;
  /** Head of the opening above the floor, mm. */
  top: number;
}

/** One upright piece of a wall face: along the edge from `a` to `b`, between two heights above the floor. */
export interface FacePiece {
  a: Pt;
  b: Pt;
  bottom: number;
  top: number;
}

/**
 * The solid parts of a room's wall faces between the floor and `height`:
 * every edge of its polygon, with the openings in the walls it follows cut
 * out (the wall below a window and above every head stays). An opening
 * counts for an edge when its wall runs parallel to the edge and the edge
 * lies on that wall's face, the rule the skirting uses.
 */
export function facePieces(polyIn: Pt[], openings: OpeningSpan[], height: number): FacePiece[] {
  const poly = ensureCCW(polyIn);
  const out: FacePiece[] = [];
  if (!(height > 1)) return out;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    if (len < MIN_RUN_MM) continue;
    const ux = (q.x - p.x) / len;
    const uy = (q.y - p.y) / len;
    const holes: { lo: number; hi: number; bottom: number; top: number }[] = [];
    for (const o of openings) {
      const ol = Math.hypot(o.b.x - o.a.x, o.b.y - o.a.y);
      if (ol < 1) continue;
      const dx = (o.b.x - o.a.x) / ol;
      const dy = (o.b.y - o.a.y) / ol;
      if (Math.abs(ux * dy - uy * dx) > 0.02) continue;
      const off = Math.abs(ux * (o.a.y - p.y) - uy * (o.a.x - p.x));
      if (off > o.halfThick + 30) continue;
      const t1 = (o.a.x - p.x) * ux + (o.a.y - p.y) * uy;
      const t2 = (o.b.x - p.x) * ux + (o.b.y - p.y) * uy;
      const lo = Math.max(Math.min(t1, t2), 0);
      const hi = Math.min(Math.max(t1, t2), len);
      if (hi - lo < 1) continue;
      holes.push({ lo, hi, bottom: Math.max(o.bottom, 0), top: Math.min(o.top, height) });
    }
    const cuts = [0, len];
    for (const h of holes) cuts.push(h.lo, h.hi);
    cuts.sort((x, y) => x - y);
    const at = (t: number): Pt => ({ x: p.x + ux * t, y: p.y + uy * t });
    for (let k = 0; k + 1 < cuts.length; k++) {
      const lo = cuts[k];
      const hi = cuts[k + 1];
      if (hi - lo < MIN_RUN_MM) continue;
      const mid = (lo + hi) / 2;
      const hole = holes.find((h) => mid > h.lo && mid < h.hi);
      const a = at(lo);
      const b = at(hi);
      if (!hole) {
        out.push({ a, b, bottom: 0, top: height });
        continue;
      }
      if (hole.bottom > MIN_RUN_MM) out.push({ a, b, bottom: 0, top: hole.bottom });
      if (height - hole.top > MIN_RUN_MM) out.push({ a, b, bottom: hole.top, top: height });
    }
  }
  return out;
}

/** A strip `thick` mm deep on the inside of a counter-clockwise edge. */
function inwardStrip(a: Pt, b: Pt, thick: number): Pt[] {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const nx = (-(b.y - a.y) / len) * thick;
  const ny = ((b.x - a.x) / len) * thick;
  return [a, b, { x: b.x + nx, y: b.y + ny }, { x: a.x + nx, y: a.y + ny }];
}

/** A room's wall finish on its wall faces, from `floorMm` up `height` mm (absolute floor). */
export function pushLining(md: MeshData, poly: Pt[], openings: OpeningSpan[], floorMm: number, height: number): void {
  for (const piece of facePieces(poly, openings, height)) {
    pushPrism(md, inwardStrip(piece.a, piece.b, LINING_THICK_MM), {
      bottom: () => floorMm + piece.bottom,
      top: () => floorMm + piece.top,
    });
  }
}

/**
 * The ceiling of a room: a board with its underside at `undersideMm`
 * (absolute). `open` leaves the top face out, for a board right under a slab.
 */
export function pushCeiling(md: MeshData, pieces: Pt[][], undersideMm: number, open: boolean): void {
  for (const piece of pieces) {
    pushPrism(md, piece, {
      bottom: () => undersideMm,
      top: () => undersideMm + CEILING_THICK_MM,
      skipTop: open,
      skipSides: open,
    });
  }
}

/** The cornice under a ceiling, along every wall of the room. */
export function pushCornice(md: MeshData, polyIn: Pt[], undersideMm: number): void {
  const poly = ensureCCW(polyIn);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (Math.hypot(b.x - a.x, b.y - a.y) < MIN_RUN_MM) continue;
    pushPrism(md, inwardStrip(a, b, CORNICE_THICK_MM), {
      bottom: () => undersideMm - CORNICE_HEIGHT_MM,
      top: () => undersideMm,
      skipTop: true,
    });
  }
}

/**
 * The threshold in a doorway: a slab the width of the door and the depth of
 * its wall, flush with the floor finish on both sides, so the bare structure
 * never shows between two rooms.
 */
export function pushThreshold(md: MeshData, span: OpeningSpan, floorMm: number, thickMm: number): void {
  const len = Math.hypot(span.b.x - span.a.x, span.b.y - span.a.y);
  if (len < MIN_RUN_MM || !(span.halfThick > 1)) return;
  const nx = (-(span.b.y - span.a.y) / len) * span.halfThick;
  const ny = ((span.b.x - span.a.x) / len) * span.halfThick;
  const quad = [
    { x: span.a.x - nx, y: span.a.y - ny },
    { x: span.b.x - nx, y: span.b.y - ny },
    { x: span.b.x + nx, y: span.b.y + ny },
    { x: span.a.x + nx, y: span.a.y + ny },
  ];
  // Along the wall, so a stone's veining runs the length of the step.
  const dir = { x: (span.b.x - span.a.x) / len, y: (span.b.y - span.a.y) / len };
  pushPrism(md, quad, {
    bottom: () => floorMm,
    top: () => floorMm + thickMm,
    skipBottom: true,
    topUv: (p) => [((p.x - span.a.x) * dir.x + (p.y - span.a.y) * dir.y) * 0.001, ((p.y - span.a.y) * dir.x - (p.x - span.a.x) * dir.y) * 0.001],
  });
}

/**
 * The base band at the foot of a building: the outside walls stand a little
 * proud between the ground and the floor, the plinth every raised PH floor
 * shows. It stays below the floor, so it never crosses a door.
 */
export function pushBaseBand(md: MeshData, footprint: Pt[], groundMm: number, floorMm: number): void {
  if (!(floorMm - groundMm > 1) || footprint.length < 3) return;
  const outer = offsetPolygon(ensureCCW(footprint), BASE_BAND_PROUD_MM);
  if (outer.length < 3) return;
  pushPrism(md, outer, { bottom: () => groundMm, top: () => floorMm, skipBottom: true });
}

/** The coping on a fence or boundary wall: a cap over its plan outline. */
export function pushCoping(md: MeshData, outline: Pt[], topMm: number): void {
  if (outline.length < 3) return;
  const cap = offsetPolygon(ensureCCW(outline), COPING_OVERHANG_MM);
  if (cap.length < 3) return;
  pushPrism(md, cap, { bottom: () => topMm, top: () => topMm + COPING_THICK_MM });
}
