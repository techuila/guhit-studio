// Trim and the D50 slab parts of the 3D model: skirting boards along room
// walls (the roof fascia and gutters are in geom/roofMesh.ts), railings along the runs the
// engine works out (`Derived.railings`), and the pieces a void cuts out of a
// floor. Pure geometry into MeshData, plan mm, no three.js objects, so the
// shapes are tested without a GPU (trim.test.ts).
//
// The engine decides where rails go (DECISIONS D50: "the plan, the 3D view
// and the exports draw these and never work out open edges themselves");
// this file only gives them a form.

import type { RailingRun, RailingStyle } from "../../contract/bindings";
import type { Pt } from "../geom/coords";
import { MeshData, pushPrism, type P3 } from "../geom/meshData";
import { pushTube } from "../geom/tube";
import { ensureCCW, signedArea, triangulate } from "../geom/polygon";

/** Skirting: 100 mm tall, 12 mm proud of the wall, the usual PH tile skirting. */
export const SKIRTING_HEIGHT_MM = 100;
export const SKIRTING_THICK_MM = 12;
/** Runs shorter than this are left out (a sliver between a door and a corner). */
const MIN_RUN_MM = 20;

/** A door on its wall's centerline, for the gaps in the skirting. */
export interface DoorSpan {
  a: Pt;
  b: Pt;
  /** Half the host wall's thickness. */
  halfThick: number;
}

/**
 * Where the skirting runs along a room: every edge of its polygon (inner
 * wall faces, counter-clockwise) less the doors in the walls it follows. A
 * door counts for an edge when its wall runs parallel to the edge and the
 * edge lies on that wall's face.
 */
export function skirtingRuns(polyIn: Pt[], doors: DoorSpan[]): [Pt, Pt][] {
  const poly = ensureCCW(polyIn);
  const out: [Pt, Pt][] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    if (len < MIN_RUN_MM) continue;
    const ux = (q.x - p.x) / len;
    const uy = (q.y - p.y) / len;
    let keep: [number, number][] = [[0, len]];
    for (const d of doors) {
      const dl = Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y);
      if (dl < 1) continue;
      const dx = (d.b.x - d.a.x) / dl;
      const dy = (d.b.y - d.a.y) / dl;
      if (Math.abs(ux * dy - uy * dx) > 0.02) continue;
      const off = Math.abs(ux * (d.a.y - p.y) - uy * (d.a.x - p.x));
      if (off > d.halfThick + 30) continue;
      const t1 = (d.a.x - p.x) * ux + (d.a.y - p.y) * uy;
      const t2 = (d.b.x - p.x) * ux + (d.b.y - p.y) * uy;
      const lo = Math.min(t1, t2);
      const hi = Math.max(t1, t2);
      const next: [number, number][] = [];
      for (const [a, b] of keep) {
        if (hi <= a || lo >= b) next.push([a, b]);
        else {
          if (lo > a) next.push([a, lo]);
          if (hi < b) next.push([hi, b]);
        }
      }
      keep = next;
    }
    for (const [a, b] of keep) {
      if (b - a < MIN_RUN_MM) continue;
      out.push([
        { x: p.x + ux * a, y: p.y + uy * a },
        { x: p.x + ux * b, y: p.y + uy * b },
      ]);
    }
  }
  return out;
}

/** Skirting along a room's walls, standing on `floorMm` (absolute). */
export function pushSkirting(md: MeshData, poly: Pt[], doors: DoorSpan[], floorMm: number, maxTopMm: number | null = null): void {
  const top = Math.min(floorMm + SKIRTING_HEIGHT_MM, maxTopMm ?? Infinity);
  if (!(top > floorMm + 1)) return;
  for (const [a, b] of skirtingRuns(poly, doors)) {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    // Inward: the left of a counter-clockwise edge.
    const nx = (-(b.y - a.y) / len) * SKIRTING_THICK_MM;
    const ny = ((b.x - a.x) / len) * SKIRTING_THICK_MM;
    const quad = [a, b, { x: b.x + nx, y: b.y + ny }, { x: a.x + nx, y: a.y + ny }];
    pushPrism(md, quad, { bottom: () => floorMm, top: () => top, skipBottom: true });
  }
}

// --------------------------------------------------------------- railings

/**
 * Railing parts, mm. Steel rails are round: a 45 mm handrail, 42 mm posts
 * on base plates, 16 mm balusters and a 32 mm bottom rail; a wall handrail
 * stands off the wall on brackets.
 */
export const RAIL = {
  /** Post diameter, and its base plate's diameter and thickness. */
  post: 42,
  plate: 80,
  plateT: 8,
  postEvery: 1500,
  /** Handrail diameter. `topD` is how far the handrail reaches below the rail's top. */
  rail: 45,
  topD: 45,
  bar: 16,
  barEvery: 110,
  /** The bottom rail's center above the foot, and its diameter. */
  bottomAt: 100,
  bottomD: 32,
  glass: 12,
  glassFoot: 80,
  solid: 120,
  cap: 160,
  capD: 40,
  /** Facets round a rail, post or bar. */
  sides: 10,
  barSides: 8,
  /** Wall handrail: rail center out from the wall face, top above the nosing line, bracket spacing. */
  wallGap: 75,
  wallHeight: 900,
  bracketEvery: 1100,
} as const;

/** Where a railing's parts go: steel (posts, rails, bars), glass panels, and solid parapets. */
export interface RailingMeshes {
  steel: MeshData;
  glass: MeshData;
  solid: MeshData;
}

/**
 * A beam from `a` to `b` (its axis, plan mm and heights) with a horizontal
 * width `w` across it and a vertical depth `d`: a parapet's cap, flat or
 * along a flight. The section stays vertical on a slope, as a cap's sides are.
 */
export function pushBeam(md: MeshData, a: P3, b: P3, w: number, d: number): void {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 1) return;
  const sx = (-(b.y - a.y) / len) * (w / 2);
  const sy = ((b.x - a.x) / len) * (w / 2);
  const c = (p: P3, s: number, h: number): P3 => ({ x: p.x + sx * s, y: p.y + sy * s, h: p.h + h * (d / 2) });
  const a00 = c(a, -1, -1);
  const a10 = c(a, 1, -1);
  const a11 = c(a, 1, 1);
  const a01 = c(a, -1, 1);
  const b00 = c(b, -1, -1);
  const b10 = c(b, 1, -1);
  const b11 = c(b, 1, 1);
  const b01 = c(b, -1, 1);
  // World directions: plan (x, y, h) to world (x, h, -y).
  const along: [number, number, number] = [(b.x - a.x) / len, 0, -(b.y - a.y) / len];
  const side: [number, number, number] = [sx, 0, -sy];
  const uv = (p: P3): [number, number] => [(p.x + p.y) * 0.001, p.h * 0.001];
  md.pushQuad(a01, a11, b11, b01, [0, 1, 0], uv);
  md.pushQuad(a00, b00, b10, a10, [0, -1, 0], uv);
  md.pushQuad(a10, b10, b11, a11, side, uv);
  md.pushQuad(a00, a01, b01, b00, [-side[0], 0, -side[2]], uv);
  md.pushQuad(a00, a10, a11, a01, [-along[0], 0, -along[2]], uv);
  md.pushQuad(b00, b01, b11, b10, along, uv);
}

/**
 * A round upright on `p` from `h0` to `h1` (absolute), on a base plate when
 * `plate`. A baluster (no plate) leaves its ends open where they sit inside
 * the rails, and caps its top only where the cutaway cut it (`cut`).
 */
function pushPost(md: MeshData, p: Pt, diameter: number, h0: number, h1: number, sides: number, plate: boolean, cut = false): void {
  if (!(h1 > h0 + 0.5)) return;
  pushTube(md, [{ ...p, h: h0 }, { ...p, h: h1 }], diameter / 2, { sides, capStart: plate, capEnd: plate || cut });
  if (plate) pushTube(md, [{ ...p, h: h0 }, { ...p, h: Math.min(h0 + RAIL.plateT, h1) }], RAIL.plate / 2, { sides, capStart: false });
}

/**
 * A round rail along the polyline `line` (plan mm, absolute heights) into
 * `md`, cut where it would rise past `cap`. With `hang` the line is the
 * rail's top and the tube hangs under it; otherwise the line is its axis.
 * Open ends are cut plumb; a line that comes back to its start, uncut, is
 * a closed loop with every corner mitered. Returns the axis pieces drawn.
 */
export function pushRoundRail(md: MeshData, line: readonly P3[], diameter: number, cap: number, hang: boolean, sides: number = RAIL.sides): P3[][] {
  const r = diameter / 2;
  // Pieces of the line under the cap.
  const pieces: P3[][] = [];
  let cur: P3[] = [];
  let cut = false;
  for (let i = 0; i + 1 < line.length; i++) {
    const A = line[i];
    const B = line[i + 1];
    const flat = Math.hypot(B.x - A.x, B.y - A.y);
    if (Math.hypot(flat, B.h - A.h) < 1) continue;
    // How far the tube reaches over its axis, at a plumb cut.
    const reach = hang ? 0 : flat > 1e-9 ? (r * Math.hypot(flat, B.h - A.h)) / flat : r;
    const top0 = A.h + reach;
    const top1 = B.h + reach;
    let t0 = 0;
    let t1 = 1;
    if (top0 > cap && top1 > cap) t1 = -1;
    else {
      if (top0 > cap) t0 = (cap - top0) / (top1 - top0);
      if (top1 > cap) t1 = (cap - top0) / (top1 - top0);
    }
    if (t1 - t0 < 1e-3) {
      if (cur.length > 1) pieces.push(cur);
      cur = [];
      cut = true;
      continue;
    }
    const at = (t: number): P3 => ({ x: A.x + (B.x - A.x) * t, y: A.y + (B.y - A.y) * t, h: A.h + (B.h - A.h) * t });
    if (t0 > 1e-6) {
      if (cur.length > 1) pieces.push(cur);
      cur = [];
      cut = true;
    }
    if (cur.length === 0) cur.push(at(t0));
    cur.push(at(t1));
    if (t1 < 1 - 1e-6) {
      pieces.push(cur);
      cur = [];
      cut = true;
    }
  }
  if (cur.length > 1) pieces.push(cur);
  const drawn: P3[][] = [];
  for (const piece of pieces) {
    const first = piece[0];
    const last = piece[piece.length - 1];
    const closed = !cut && pieces.length === 1 && piece.length > 3 && Math.hypot(first.x - last.x, first.y - last.y, first.h - last.h) < 1;
    const pts = closed ? piece.slice(0, -1) : piece;
    const n = pts.length;
    // Each piece's up-facing normal in its vertical plane, plan (x, y, h).
    const ups: [number, number, number][] = [];
    const segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      const run = Math.hypot(b.x - a.x, b.y - a.y);
      const len = Math.hypot(run, b.h - a.h);
      const rise = (b.h - a.h) / len;
      const flat = run / len;
      const dx = run > 1e-9 ? (b.x - a.x) / run : 0;
      const dy = run > 1e-9 ? (b.y - a.y) / run : 0;
      ups.push([-dx * rise, -dy * rise, flat]);
    }
    const axis = pts.map((p, i): P3 => {
      if (!hang) return p;
      if (!closed && (i === 0 || i === n - 1)) {
        // A plumb end: the axis is r / cos(slope) under the top.
        const u = ups[i === 0 ? 0 : segs - 1];
        return { ...p, h: p.h - r / Math.max(u[2], 0.2) };
      }
      const u0 = ups[(i - 1 + segs) % segs];
      const u1 = ups[i % segs];
      const k = 1 + u0[0] * u1[0] + u0[1] * u1[1] + u0[2] * u1[2];
      const o = r / Math.max(k, 0.2);
      return { x: p.x - (u0[0] + u1[0]) * o, y: p.y - (u0[1] + u1[1]) * o, h: p.h - (u0[2] + u1[2]) * o };
    });
    const dir = (a: P3, b: P3): Pt => ({ x: b.x - a.x, y: b.y - a.y });
    pushTube(md, axis, r, {
      sides,
      closed,
      startCut: closed ? null : dir(axis[0], axis[1]),
      endCut: closed ? null : dir(axis[n - 2], axis[n - 1]),
    });
    drawn.push(axis);
  }
  return drawn;
}

/**
 * One railing run in the style it asks for. `baseMm` is its level's floor
 * (the run's point heights are above it); `maxTopMm`, absolute, cuts it at
 * the cutaway height: uprights stop there and rails above it are left out.
 */
export function pushRailing(out: RailingMeshes, run: Pick<RailingRun, "points" | "height_mm" | "style">, baseMm: number, maxTopMm: number | null = null): void {
  const pts = run.points;
  const h = Math.max(run.height_mm, 100);
  const cap = maxTopMm ?? Infinity;
  const style: RailingStyle = run.style;
  const r = RAIL.rail / 2;
  if (style !== "solid") {
    // One continuous handrail along the whole run, its top `h` over the foot.
    pushRoundRail(out.steel, pts.map((p) => ({ x: p.x, y: p.y, h: baseMm + p.z + h })), RAIL.rail, cap, true);
    if (style === "bars") pushRoundRail(out.steel, pts.map((p) => ({ x: p.x, y: p.y, h: baseMm + p.z + RAIL.bottomAt })), RAIL.bottomD, cap, false);
  }
  for (let i = 0; i + 1 < pts.length; i++) {
    const A = pts[i];
    const B = pts[i + 1];
    const len = Math.hypot(B.x - A.x, B.y - A.y);
    if (len < 1) continue;
    const dir = { x: (B.x - A.x) / len, y: (B.y - A.y) / len };
    const footAt = (t: number) => baseMm + A.z + (B.z - A.z) * t;
    const at = (t: number): Pt => ({ x: A.x + (B.x - A.x) * t, y: A.y + (B.y - A.y) * t });
    // A beam at `offset` above the foot, cut where it meets the cutaway.
    const beam = (md: MeshData, offset: number, w: number, d: number) => {
      let t0 = 0;
      let t1 = 1;
      const top0 = footAt(0) + offset + d / 2;
      const top1 = footAt(1) + offset + d / 2;
      if (top0 > cap && top1 > cap) return;
      if (top0 > cap) t0 = (cap - top0) / (top1 - top0);
      if (top1 > cap) t1 = (cap - top0) / (top1 - top0);
      if (t1 - t0 < 1e-3) return;
      const p0 = at(t0);
      const p1 = at(t1);
      pushBeam(md, { ...p0, h: footAt(t0) + offset }, { ...p1, h: footAt(t1) + offset }, w, d);
    };
    const upright = (md: MeshData, t: number, size: number, from: number, to: number, sides: number, plate: boolean) => {
      const f = footAt(t);
      pushPost(md, at(t), size, f + from, Math.min(f + to, cap), sides, plate, f + to > cap);
    };
    if (style === "solid") {
      // A parapet: a wall along the edge with a wider cap.
      const ws = RAIL.solid / 2;
      const nx = -dir.y * ws;
      const ny = dir.x * ws;
      const quad = [
        { x: A.x - nx, y: A.y - ny },
        { x: B.x - nx, y: B.y - ny },
        { x: B.x + nx, y: B.y + ny },
        { x: A.x + nx, y: A.y + ny },
      ];
      const foot = (p: Pt) => footAt(((p.x - A.x) * dir.x + (p.y - A.y) * dir.y) / len);
      const wallTop = (p: Pt) => Math.min(foot(p) + h - RAIL.capD, cap);
      if (Math.min(wallTop(A), wallTop(B)) > Math.min(foot(A), foot(B)) + 1) {
        pushPrism(out.solid, quad, { bottom: foot, top: wallTop });
      }
      beam(out.solid, h - RAIL.capD / 2, RAIL.cap, RAIL.capD);
      continue;
    }
    // Posts at the start of every segment and along it; the last one closes
    // the run. Each stops inside the handrail.
    const posts = Math.max(1, Math.ceil(len / RAIL.postEvery));
    for (let k = 0; k < posts; k++) upright(out.steel, k / posts, RAIL.post, 0, h - r, RAIL.sides, true);
    if (i + 2 === pts.length) upright(out.steel, 1, RAIL.post, 0, h - r, RAIL.sides, true);
    if (style === "glass") {
      // One panel per segment between the foot and the handrail.
      const g0 = RAIL.glassFoot;
      const g1 = h - RAIL.topD;
      if (g1 > g0) {
        const ws = RAIL.glass / 2;
        const nx = -dir.y * ws;
        const ny = dir.x * ws;
        const inset = Math.min(RAIL.post / 2 + 10, len / 4);
        const a = { x: A.x + dir.x * inset, y: A.y + dir.y * inset };
        const b = { x: B.x - dir.x * inset, y: B.y - dir.y * inset };
        const quad = [
          { x: a.x - nx, y: a.y - ny },
          { x: b.x - nx, y: b.y - ny },
          { x: b.x + nx, y: b.y + ny },
          { x: a.x + nx, y: a.y + ny },
        ];
        const foot = (p: Pt) => footAt(((p.x - A.x) * dir.x + (p.y - A.y) * dir.y) / len);
        pushPrism(out.glass, quad, { bottom: (p) => Math.min(foot(p) + g0, cap), top: (p) => Math.min(foot(p) + g1, cap) });
      }
      continue;
    }
    // Bars: upright balusters from the bottom rail into the handrail.
    const bars = Math.max(1, Math.floor(len / RAIL.barEvery));
    for (let k = 1; k < bars; k++) {
      const t = k / bars;
      // Leave room for the posts.
      const fromPost = (t * len) % (len / posts);
      if (fromPost < RAIL.post || len / posts - fromPost < RAIL.post) continue;
      upright(out.steel, t, RAIL.bar, RAIL.bottomAt, h - r, RAIL.barSides, false);
    }
  }
}

/**
 * A handrail on a wall: a round rail whose top runs from `a` to `b` (plan
 * points on the rail's axis, absolute heights of its top), `toWall` the
 * plan unit vector from the rail to the wall face `RAIL.wallGap` away. Each
 * uncut end returns into the wall; brackets (a round rose on the wall and
 * a bent arm up under the rail) carry it every `RAIL.bracketEvery` or so.
 * Cut at `maxTopMm` like a railing. Returns the brackets drawn.
 */
export function pushWallRail(md: MeshData, a: P3, b: P3, toWall: Pt, maxTopMm: number | null = null): number {
  const cap = maxTopMm ?? Infinity;
  const r = RAIL.rail / 2;
  const gap = RAIL.wallGap;
  const plan = Math.hypot(b.x - a.x, b.y - a.y);
  if (plan < 1) return 0;
  let t0 = 0;
  let t1 = 1;
  if (a.h > cap && b.h > cap) return 0;
  if (a.h > cap) t0 = (cap - a.h) / (b.h - a.h);
  if (b.h > cap) t1 = (cap - a.h) / (b.h - a.h);
  if (t1 - t0 < 1e-3) return 0;
  const at = (t: number): P3 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, h: a.h + (b.h - a.h) * t });
  const cos = plan / Math.hypot(plan, b.h - a.h);
  const drop = r / cos;
  const axis = (t: number): P3 => {
    const p = at(t);
    return { ...p, h: p.h - drop };
  };
  const intoWall = (p: P3, by: number): P3 => ({ x: p.x + toWall.x * by, y: p.y + toWall.y * by, h: p.h });
  const s = axis(t0);
  const e = axis(t1);
  // Returns into the wall at the ends the cutaway leaves whole; their tips are in the wall.
  const path: P3[] = [];
  if (t0 < 1e-6) path.push(intoWall(s, gap + 2));
  path.push(s, e);
  if (t1 > 1 - 1e-6 && e.h + r <= cap) path.push(intoWall(e, gap + 2));
  const dir: Pt = { x: b.x - a.x, y: b.y - a.y };
  pushTube(md, path, r, { sides: RAIL.sides, startCut: t0 < 1e-6 ? null : dir, endCut: path.length > 2 && t1 > 1 - 1e-6 ? null : dir });
  // Brackets, spread evenly and kept off the ends.
  const count = Math.max(2, Math.ceil(plan / RAIL.bracketEvery));
  let drawn = 0;
  for (let k = 0; k < count; k++) {
    const t = 0.12 + (0.76 * k) / (count - 1);
    if (t < t0 || t > t1) continue;
    const c = axis(t);
    const hb = c.h - 60;
    const wall = intoWall(c, gap);
    // The rose on the wall face.
    pushTube(md, [wall, intoWall(c, gap - 8)].map((p) => ({ ...p, h: hb })), 28, { sides: RAIL.sides });
    // The arm: out from the wall, then up into the rail.
    pushTube(md, [{ ...wall, h: hb }, { ...c, h: hb }, { ...c, h: c.h - r * 0.5 }], 7, { sides: 6 });
    drawn++;
  }
  return drawn;
}

// ------------------------------------------------------------------- voids

/**
 * A polygon as convex pieces (itself when it is convex, else its
 * triangles), for `subtractWells`, which cuts convex holes.
 */
export function convexPieces(polyIn: Pt[]): Pt[][] {
  const poly = ensureCCW(polyIn);
  if (poly.length < 3 || Math.abs(signedArea(poly)) < 1) return [];
  let convex = true;
  for (let i = 0; i < poly.length && convex; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const c = poly[(i + 2) % poly.length];
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) < -1e-6) convex = false;
  }
  if (convex) return [poly];
  return triangulate(poly).map(([i, j, k]) => ensureCCW([poly[i], poly[j], poly[k]]));
}

/** True when `p` is inside a convex, counter-clockwise polygon. */
export function insideConvex(p: Pt, poly: Pt[]): boolean {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) < 0) return false;
  }
  return true;
}
