// Roof meshes (lane L2). Every roof the view draws comes from the engine's
// `Derived.roofs` (DECISIONS D54): `buildDerivedRoof` turns each plane into a
// sloped prism (covering on top, soffit and edges in a trim mesh),
// `buildDerivedInfill` gives the gable ends a wall's thickness, and
// `buildRoofTrim` hangs the fascia along eaves and rakes and the gutter
// along the eaves, `buildDownspouts` takes each gutter run down a wall to
// the ground, and `buildRoofCaps` folds caps over the ridges and hips and
// lays flashing in the valleys. Nothing here works out where a roof goes.

import type { RoofGeometry, RoofLine, Vec3 } from "../../contract/bindings";
import type { Pt, Triple } from "./coords";
import { MeshData, pushPrism, sideUv, type P3, type Uv } from "./meshData";
import { clipHalfPlane, ensureCCW, pointInPolygon, triangulate } from "./polygon";
import { pushTube } from "./tube";

// ------------------------------------------------------------ derived roofs

/** A roof plane's top as heights over plan: z = z0 + gx * x + gy * y, mm. */
export interface PlaneFit {
  gx: number;
  gy: number;
  z0: number;
}

/** The plane through a planar polygon (Newell normal). Null when it stands upright or has under three corners. */
export function fitPlane(pts: readonly Vec3[]): PlaneFit | null {
  if (pts.length < 3) return null;
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    nx += (a.y - b.y) * (a.z + b.z);
    ny += (a.z - b.z) * (a.x + b.x);
    nz += (a.x - b.x) * (a.y + b.y);
  }
  if (Math.abs(nz) < 1e-9) return null;
  const gx = -nx / nz;
  const gy = -ny / nz;
  const o = pts[0];
  return { gx, gy, z0: o.z - gx * o.x - gy * o.y };
}

const planeAt = (f: PlaneFit, p: Pt) => f.z0 + f.gx * p.x + f.gy * p.y;

/** True when a plane edge a-b runs along a ridge, hip or valley: an inner edge with no side face. */
function innerEdge(lines: readonly RoofLine[], a: Pt, b: Pt): boolean {
  const near = (p: Pt, l: RoofLine) => {
    const dx = l.b.x - l.a.x;
    const dy = l.b.y - l.a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.min(Math.max(((p.x - l.a.x) * dx + (p.y - l.a.y) * dy) / len2, 0), 1) : 0;
    return Math.hypot(l.a.x + dx * t - p.x, l.a.y + dy * t - p.y) < 1;
  };
  return lines.some((l) => (l.kind === "ridge" || l.kind === "hip" || l.kind === "valley") && near(a, l) && near(b, l));
}

export interface DerivedRoofMesh {
  /** Highest point of the top side, mm above the project zero. */
  peak: number;
  /** Lowest point of the underside, mm above the project zero. */
  low: number;
  /** Every plane's plan polygon. */
  planes: Pt[][];
}

/**
 * A derived roof's covering into `md` (the sloped tops, sheets running down
 * each slope) and its soffit and outer edges into `trim`, together one
 * closed solid per plane with no faces inside along ridges, hips and
 * valleys. `floorMm` is the floor of the level it sits on.
 */
export function buildDerivedRoof(g: RoofGeometry, floorMm: number, md: MeshData, trim: MeshData = md): DerivedRoofMesh {
  let peak = -Infinity;
  let low = Infinity;
  const planes: Pt[][] = [];
  for (const plane of g.planes) {
    const fit = fitPlane(plane);
    if (!fit) continue;
    const poly = plane.map((p) => ({ x: p.x, y: p.y }));
    planes.push(poly);
    const top = (p: Pt) => floorMm + planeAt(fit, p);
    const under = (p: Pt) => top(p) - g.vertical_mm;
    // Sheets and tiles run down the slope: u along the eave, v down the slope.
    const tan = Math.hypot(fit.gx, fit.gy);
    const up = tan > 1e-9 ? { x: fit.gx / tan, y: fit.gy / tan } : { x: 0, y: 1 };
    const cos = 1 / Math.sqrt(1 + tan * tan);
    const slopeUv = (p: P3): Uv => [(p.x * up.y - p.y * up.x) * 0.001, ((p.x * up.x + p.y * up.y) / cos) * 0.001];
    pushPrism(md, poly, { bottom: under, top, topUv: slopeUv, skipBottom: true, skipSides: true });
    pushPrism(trim, poly, { bottom: under, top, skipTop: true, skipEdge: (_i, a, b) => innerEdge(g.lines, a, b) });
    for (const p of poly) {
      peak = Math.max(peak, top(p));
      low = Math.min(low, under(p));
    }
  }
  return { peak, low, planes };
}

/**
 * The gable-end infill (`RoofGeometry.infill`, vertical polygons on the wall
 * line) as solids `thickness` deep, inward of the wall line. Each polygon
 * runs along its first edge, the wall top, the outline's way round, so
 * inward is its left.
 */
export function buildDerivedInfill(g: RoofGeometry, floorMm: number, thickness: number, md: MeshData): void {
  const t = Math.max(thickness, 10);
  for (const poly of g.infill) {
    if (poly.length < 3) continue;
    const a = poly[0];
    const b = poly[1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1) continue;
    const dir = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    const inward = { x: -dir.y, y: dir.x };
    // The polygon in its own plane: u along the wall, z up.
    const flat: Pt[] = poly.map((p) => ({ x: (p.x - a.x) * dir.x + (p.y - a.y) * dir.y, y: p.z }));
    const ring = ensureCCW(flat);
    if (ring.length < 3) continue;
    const at = (q: Pt, depth: number): P3 => ({ x: a.x + dir.x * q.x + inward.x * depth, y: a.y + dir.y * q.x + inward.y * depth, h: floorMm + q.y });
    const uv = sideUv(dir);
    // Plan outward (the right of the wall line) maps to world (x, 0, -y).
    const outward: Triple = [-inward.x, 0, inward.y];
    const inside: Triple = [inward.x, 0, -inward.y];
    for (const [i, j, k] of triangulate(ring)) {
      for (const [depth, face] of [
        [0, outward],
        [t, inside],
      ] as const) {
        const p = at(ring[i], depth);
        const q = at(ring[j], depth);
        const r = at(ring[k], depth);
        md.pushTri(p, q, r, face, uv(p), uv(q), uv(r));
      }
    }
    const base = Math.min(...ring.map((q) => q.y));
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      // The edge on the wall top needs no face.
      if (Math.abs(p.y - base) < 1e-6 && Math.abs(q.y - base) < 1e-6) continue;
      const du = q.x - p.x;
      const dz = q.y - p.y;
      const l = Math.hypot(du, dz);
      if (l < 1e-6) continue;
      const nu = dz / l;
      const nz = -du / l;
      const out: Triple = [dir.x * nu, nz, -dir.y * nu];
      md.pushQuad(at(p, 0), at(q, 0), at(q, t), at(p, t), out, uv);
    }
  }
}

/** Fascia board: thickness, and how far its face reaches under the roof edge for each mm of its size. */
export const FASCIA_THICK_MM = 25;
const FASCIA_DROP_PER_MM = 0.9;

/**
 * A box gutter, mm: the sheet, the back (against the fascia) and the front
 * lip as parts of the gutter's size, the front kept lower so it spills away
 * from the house.
 */
export const GUTTER = { sheet: 10, back: 0.75, front: 0.6 } as const;

/** One fascia or gutter edge: plan ends, outward normal and the outward normals of the edges joined at each end. */
interface TrimEdge {
  a: Vec3;
  b: Vec3;
  eave: boolean;
  dir: Pt;
  n: Pt;
  len: number;
}

/** The roof's eave runs and rakes as edges, each with its outward side. */
function trimEdges(g: RoofGeometry): TrimEdge[] {
  const planes = g.planes.map((pl) => pl.map((p) => ({ x: p.x, y: p.y })));
  const inside = (p: Pt) => planes.some((poly) => pointInPolygon(p, poly));
  const raw: { a: Vec3; b: Vec3; eave: boolean }[] = [];
  for (const run of g.eaves) for (let i = 0; i + 1 < run.length; i++) raw.push({ a: run[i], b: run[i + 1], eave: true });
  for (const l of g.lines) if (l.kind === "rake") raw.push({ a: l.a, b: l.b, eave: false });
  const out: TrimEdge[] = [];
  for (const { a, b, eave } of raw) {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1) continue;
    const dir = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    // Outward: the side of the edge away from the roof.
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    let n = { x: dir.y, y: -dir.x };
    if (inside({ x: mid.x + n.x * 10, y: mid.y + n.y * 10 })) n = { x: -n.x, y: -n.y };
    out.push({ a, b, eave, dir, n, len });
  }
  return out;
}

const samePt = (p: Pt, q: Pt) => Math.hypot(p.x - q.x, p.y - q.y) < 1;

/**
 * The offset of an edge's end, per mm out from the roof edge: its own
 * normal at a free end, the miter with the edge joined there otherwise, so
 * boards and gutters meet in a clean corner. Null `other` is a free end.
 */
function miter(n: Pt, other: Pt | null): Pt {
  if (!other) return n;
  const k = 1 + n.x * other.x + n.y * other.y;
  // Nearly folded back on itself: no miter.
  if (k < 0.3) return n;
  return { x: (n.x + other.x) / k, y: (n.y + other.y) / k };
}

/** The outward normal of the edge in `pool` (other than `self`) that shares the plan point `p`. */
function joinedAt(pool: readonly TrimEdge[], self: TrimEdge, p: Pt): Pt | null {
  for (const e of pool) if (e !== self && (samePt(e.a, p) || samePt(e.b, p))) return e.n;
  return null;
}

/** Gutter runs: the level eave edges, which are the only ones that carry a gutter. */
function gutterEdges(edges: readonly TrimEdge[]): TrimEdge[] {
  return edges.filter((e) => e.eave && Math.abs(e.b.z - e.a.z) < 1);
}

/**
 * Fascia along every eave run and rake (`size` is its face, mm; null for
 * none) into `fascia`, and a box gutter along the eave runs (`gutterSize`,
 * null for none) into `gutter`. Each board sits just outside the roof's
 * edge, from the top side down past the underside; boards and gutters are
 * mitered where two edges meet. A gutter is a trough: a sheet floor, a back
 * against the fascia, a lower front lip, and a stop end where it does not
 * turn a corner.
 */
export function buildRoofTrim(
  g: RoofGeometry,
  floorMm: number,
  size: number | null,
  gutterSize: number | null,
  fascia: MeshData,
  gutter: MeshData,
): void {
  const edges = trimEdges(g);
  const gutters = gutterEdges(edges);
  for (const e of edges) {
    const { a, b, dir, n, len } = e;
    const along = (p: Pt) => Math.min(Math.max(((p.x - a.x) * dir.x + (p.y - a.y) * dir.y) / len, 0), 1);
    const topAt = (p: Pt) => floorMm + a.z + (b.z - a.z) * along(p);
    if (size !== null) {
      const drop = g.vertical_mm + size * FASCIA_DROP_PER_MM;
      const ma = miter(n, joinedAt(edges, e, a));
      const mb = miter(n, joinedAt(edges, e, b));
      const t = FASCIA_THICK_MM;
      const quad = [a, { x: a.x + ma.x * t, y: a.y + ma.y * t }, { x: b.x + mb.x * t, y: b.y + mb.y * t }, b];
      pushPrism(fascia, quad, { bottom: (p) => topAt(p) - drop, top: topAt });
    }
    if (gutterSize !== null && gutters.includes(e)) {
      const w = gutterSize;
      const sheet = GUTTER.sheet;
      const off = size !== null ? FASCIA_THICK_MM : 0;
      const z = floorMm + a.z - g.vertical_mm - gutterSize * 0.5;
      const joinA = joinedAt(gutters, e, a);
      const joinB = joinedAt(gutters, e, b);
      const ma = miter(n, joinA);
      const mb = miter(n, joinB);
      const strip = (o0: number, o1: number) => [
        { x: a.x + ma.x * o0, y: a.y + ma.y * o0 },
        { x: a.x + ma.x * o1, y: a.y + ma.y * o1 },
        { x: b.x + mb.x * o1, y: b.y + mb.y * o1 },
        { x: b.x + mb.x * o0, y: b.y + mb.y * o0 },
      ];
      pushPrism(gutter, strip(off, off + w), { bottom: () => z, top: () => z + sheet });
      pushPrism(gutter, strip(off, off + sheet), { bottom: () => z, top: () => z + w * GUTTER.back });
      pushPrism(gutter, strip(off + w - sheet, off + w), { bottom: () => z, top: () => z + w * GUTTER.front });
      // Stop ends, their tops sloping from the back down to the front lip.
      for (const [end, inward, joined] of [
        [a, dir, joinA],
        [b, { x: -dir.x, y: -dir.y }, joinB],
      ] as const) {
        if (joined) continue;
        const out = (o: number, i: number) => ({ x: end.x + n.x * o + inward.x * i, y: end.y + n.y * o + inward.y * i });
        const plate = [out(off, 0), out(off + w, 0), out(off + w, sheet), out(off, sheet)];
        const outAt = (p: Pt) => (p.x - end.x) * n.x + (p.y - end.y) * n.y;
        const top = (p: Pt) => z + w * (GUTTER.back - (GUTTER.back - GUTTER.front) * ((outAt(p) - off) / w));
        pushPrism(gutter, plate, { bottom: () => z, top });
      }
    }
  }
}

// ------------------------------------------------------------- downspouts

/** A downspout: round uPVC or pre-painted pipe, mm. */
export const DOWNSPOUT = {
  radius: 38,
  sides: 10,
  /** Straight drop out of the gutter before the offset toward the wall. */
  outlet: 90,
  /** Clear gap between the pipe and the wall face. */
  standoff: 30,
  /** Pipe clips on the wall, this far apart. */
  clipEvery: 1500,
  /** The kick-out at the foot, horizontal and vertical. */
  shoe: 130,
  /** Open runs longer than this get a downspout at both ends. */
  bothEndsOver: 10000,
} as const;

/** Where one downspout leaves its gutter: the plan point in the gutter, and the gutter's outward normal there. */
export interface DownspoutSpot {
  at: Pt;
  n: Pt;
  /** Height of the gutter floor, mm above the project zero. */
  z: number;
}

/**
 * Where downspouts leave the gutters: at the end of each open run (and at
 * its start too when it is long), and at two opposite corners of a run that
 * goes all the way round. Gutters are level, so either end is a low end;
 * runs that end at a rake take the last point. Each spot sits inside the
 * trough, a little in from the end or the corner.
 */
export function downspoutSpots(g: RoofGeometry, floorMm: number, fasciaSize: number | null, gutterSize: number): DownspoutSpot[] {
  const edges = gutterEdges(trimEdges(g));
  if (edges.length === 0) return [];
  const off = fasciaSize !== null ? FASCIA_THICK_MM : 0;
  const z = (e: TrimEdge) => floorMm + e.a.z - g.vertical_mm - gutterSize * 0.5;
  // Chains of gutter edges, end to end, in order.
  const left = new Set(edges);
  const chains: TrimEdge[][] = [];
  while (left.size > 0) {
    const first = left.values().next().value as TrimEdge;
    left.delete(first);
    const chain = [first];
    for (let grew = true; grew; ) {
      grew = false;
      for (const e of left) {
        if (samePt(e.a, chain[chain.length - 1].b)) {
          chain.push(e);
          left.delete(e);
          grew = true;
        } else if (samePt(e.b, chain[0].a)) {
          chain.unshift(e);
          left.delete(e);
          grew = true;
        }
      }
    }
    chains.push(chain);
  }
  const out: DownspoutSpot[] = [];
  const inset = gutterSize * 0.5 + 40;
  // Near the end `toward` of edge e: `toward` is 1 for its b end, 0 for its a end.
  const spot = (e: TrimEdge, toward: 0 | 1): DownspoutSpot => {
    const end = toward === 1 ? e.b : e.a;
    const back = Math.min(inset, e.len / 2);
    const s = toward === 1 ? -back : back;
    const o = off + gutterSize / 2;
    return { at: { x: end.x + e.dir.x * s + e.n.x * o, y: end.y + e.dir.y * s + e.n.y * o }, n: e.n, z: z(e) };
  };
  for (const chain of chains) {
    const closed = chain.length > 2 && samePt(chain[chain.length - 1].b, chain[0].a);
    const total = chain.reduce((s, e) => s + e.len, 0);
    if (closed) {
      // The corner after the first edge, and the corner about halfway round.
      out.push(spot(chain[0], 1));
      let run = 0;
      let best = 0;
      let bestGap = Infinity;
      for (let i = 0; i < chain.length; i++) {
        run += chain[i].len;
        const gap = Math.abs(run - (chain[0].len + total / 2));
        if (gap < bestGap && i !== 0) {
          bestGap = gap;
          best = i;
        }
      }
      out.push(spot(chain[best], 1));
    } else {
      out.push(spot(chain[chain.length - 1], 1));
      if (total > DOWNSPOUT.bothEndsOver) out.push(spot(chain[0], 0));
    }
  }
  return out;
}

/** The point of `polys`' outlines nearest to `p`, and how far it is. */
function nearestOutline(p: Pt, polys: readonly Pt[][]): { q: Pt; d: number; inside: boolean } | null {
  let best: { q: Pt; d: number; inside: boolean } | null = null;
  for (const poly of polys) {
    const inside = pointInPolygon(p, poly);
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.min(Math.max(((p.x - a.x) * dx + (p.y - a.y) * dy) / l2, 0), 1) : 0;
      const q = { x: a.x + dx * t, y: a.y + dy * t };
      const d = Math.hypot(p.x - q.x, p.y - q.y);
      if (!best || d < best.d) best = { q, d, inside };
    }
  }
  return best;
}

/**
 * A downspout from every spot of `downspoutSpots` into `md`: a short drop
 * out of the gutter, a 45 degree offset back to the nearest wall of
 * `walls` (the building outlines, outer faces), down the wall on clips to a
 * kick-out at the ground (`groundMm`). With no wall within reach (a carport
 * on posts) the pipe drops straight to the ground. Returns how many it drew.
 */
export function buildDownspouts(
  g: RoofGeometry,
  floorMm: number,
  fasciaSize: number | null,
  gutterSize: number | null,
  groundMm: number,
  walls: readonly Pt[][],
  md: MeshData,
): number {
  if (gutterSize === null) return 0;
  const D = DOWNSPOUT;
  const r = D.radius;
  let count = 0;
  for (const s of downspoutSpots(g, floorMm, fasciaSize, gutterSize)) {
    const top = s.z + GUTTER.sheet - 1;
    // Low enough that the offset passes under the fascia board.
    const fasciaBottom = fasciaSize === null ? Infinity : s.z + gutterSize * 0.5 - fasciaSize * FASCIA_DROP_PER_MM;
    const below = Math.min(s.z - D.outlet, fasciaBottom - 10 + gutterSize / 2 - r * Math.SQRT2);
    if (below - groundMm < 300) continue;
    const near = nearestOutline(s.at, walls);
    const reach = gutterSize + 2500;
    const path: P3[] = [
      { ...s.at, h: top },
      { ...s.at, h: below },
    ];
    let foot = s.at;
    let out: Pt | null = null;
    if (near && !near.inside && near.d < reach && near.d > r + D.standoff + 5) {
      out = { x: (s.at.x - near.q.x) / near.d, y: (s.at.y - near.q.y) / near.d };
      foot = { x: near.q.x + out.x * (r + D.standoff), y: near.q.y + out.y * (r + D.standoff) };
      const run = Math.hypot(foot.x - s.at.x, foot.y - s.at.y);
      if (below - run - groundMm > D.shoe + 300) path.push({ ...foot, h: below - run });
      else {
        foot = s.at;
        out = null;
      }
    }
    if (out) {
      path.push({ ...foot, h: groundMm + D.shoe + 30 });
      path.push({ x: foot.x + out.x * D.shoe, y: foot.y + out.y * D.shoe, h: groundMm + 30 });
    } else {
      path.push({ ...foot, h: groundMm });
    }
    pushTube(md, path, r, { sides: D.sides });
    count++;
    // Clips round the pipe on its way down the wall.
    if (out) {
      const hi = path[2].h - 250;
      const lo = groundMm + D.shoe + 250;
      const clips = Math.max(1, Math.floor((hi - lo) / D.clipEvery) + 1);
      for (let k = 0; k < clips && hi > lo; k++) {
        const h = clips === 1 ? (hi + lo) / 2 : hi - ((hi - lo) * k) / (clips - 1);
        pushTube(md, [{ ...foot, h: h - 12 }, { ...foot, h: h + 12 }], r + 5, { sides: D.sides });
        // The clip's tab back to the wall.
        const wall = { x: foot.x - out.x * (r + D.standoff), y: foot.y - out.y * (r + D.standoff) };
        pushTube(md, [{ ...wall, h }, { x: foot.x - out.x * r, y: foot.y - out.y * r, h }], 9, { sides: 6 });
      }
    }
  }
  return count;
}

// ------------------------------------------------------------ caps, flashing

/** Ridge and hip caps, mm: each wing's width down the slope, its lift off the covering at the fold and at its edge, its sheet, and the apron down a one-sided ridge. */
export const CAP = { wing: 190, lift: 24, edge: 6, sheet: 3, apron: 70 } as const;
/** Valley flashing, mm: each side's width, its lift off the covering, its sheet. */
export const VALLEY = { wing: 230, lift: 3, sheet: 2 } as const;

/** True when plan point p lies on the plan segment of `l`, within 1 mm. */
function onLine(p: Pt, l: RoofLine): boolean {
  const dx = l.b.x - l.a.x;
  const dy = l.b.y - l.a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.min(Math.max(((p.x - l.a.x) * dx + (p.y - l.a.y) * dy) / len2, 0), 1) : 0;
  return Math.hypot(l.a.x + dx * t - p.x, l.a.y + dy * t - p.y) < 1;
}

/**
 * A ridge cap on every ridge and a hip cap on every hip, folded metal in
 * the covering's own material, into `caps`; a flat galvanized flashing in
 * every valley into `flashing`. Each cap is a wing on each plane along the
 * line, parallel to the plane and just above it, raised at the fold and
 * nearly touching at its edge, trimmed to the plane so it never sticks out
 * past an eave. A ridge with a plane on one side only (a shed's top) folds
 * down over the edge as an apron. Returns the caps and flashings drawn.
 */
export function buildRoofCaps(g: RoofGeometry, floorMm: number, caps: MeshData, flashing: MeshData): number {
  const planes = g.planes
    .map((pl) => ({ fit: fitPlane(pl), poly: ensureCCW(pl.map((p) => ({ x: p.x, y: p.y }))) }))
    .filter((p): p is { fit: PlaneFit; poly: Pt[] } => p.fit !== null && p.poly.length >= 3);
  let drawn = 0;
  for (const l of g.lines) {
    if (l.kind !== "ridge" && l.kind !== "hip" && l.kind !== "valley") continue;
    const valley = l.kind === "valley";
    const md = valley ? flashing : caps;
    const wing = valley ? VALLEY.wing : CAP.wing;
    const lift0 = valley ? VALLEY.lift : CAP.lift;
    const lift1 = valley ? VALLEY.lift : CAP.edge;
    const sheet = valley ? VALLEY.sheet : CAP.sheet;
    // The plane edges along this line.
    const along: { poly: Pt[]; fit: PlaneFit; i: number }[] = [];
    for (const { poly, fit } of planes) {
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i];
        const q = poly[(i + 1) % poly.length];
        if (Math.hypot(q.x - p.x, q.y - p.y) > 1 && onLine(p, l) && onLine(q, l)) along.push({ poly, fit, i });
      }
    }
    if (along.length === 0) continue;
    const twoSided = along.length > 1;
    for (const { poly, fit, i } of along) {
      const k = poly.length;
      const p = poly[i];
      const q = poly[(i + 1) % k];
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      const dir = { x: (q.x - p.x) / len, y: (q.y - p.y) / len };
      // The plane is to the left of its counter-clockwise edge.
      const inward = { x: -dir.y, y: dir.x };
      const slope = fit.gx * inward.x + fit.gy * inward.y;
      const wp = wing / Math.sqrt(1 + slope * slope);
      let quad: Pt[] = [p, q, { x: q.x + inward.x * wp, y: q.y + inward.y * wp }, { x: p.x + inward.x * wp, y: p.y + inward.y * wp }];
      // Trim to the plane at the edges next to this one, where they turn
      // inward (a convex corner); a reflex corner needs no trim.
      const prev = poly[(i - 1 + k) % k];
      const next = poly[(i + 2) % k];
      const cutBy = (u: Pt, v: Pt) => {
        const nx = v.y - u.y;
        const ny = -(v.x - u.x);
        quad = clipHalfPlane(quad, nx, ny, nx * u.x + ny * u.y);
      };
      const turn = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - a.y) - (a.y - o.y) * (b.x - a.x);
      if (turn(prev, p, q) > 1e-6) cutBy(prev, p);
      if (turn(p, q, next) > 1e-6) cutBy(q, next);
      if (quad.length < 3) continue;
      // A normal lift of `c` mm off the plane, as a height.
      const sec = Math.sqrt(1 + fit.gx * fit.gx + fit.gy * fit.gy);
      const out = (pt: Pt) => Math.min(Math.max((pt.x - p.x) * inward.x + (pt.y - p.y) * inward.y, 0), wp);
      const liftAt = (pt: Pt) => lift0 + (lift1 - lift0) * (out(pt) / wp);
      const surf = (pt: Pt) => floorMm + planeAt(fit, pt);
      // Linear in plan, so the wing stays planar (the clamp in `out` never bites inside the strip).
      const bottom = (pt: Pt) => surf(pt) + liftAt(pt) * sec;
      const top = (pt: Pt) => surf(pt) + (liftAt(pt) + sheet) * sec;
      const capUv = (pt: P3): Uv => [((pt.x - p.x) * dir.x + (pt.y - p.y) * dir.y) * 0.001, out(pt) * Math.sqrt(1 + slope * slope) * 0.001];
      pushPrism(md, quad, {
        bottom,
        top,
        topUv: capUv,
        // The fold: no face where two wings meet, nor under an apron.
        skipEdge: (_j, a, b) => onLine(a, l) && onLine(b, l),
      });
      if (!twoSided && !valley) {
        // Down over the open edge: a plate just outside it, from the cap's top to below the soffit.
        const t = sheet;
        const plate = [p, { x: p.x - inward.x * t, y: p.y - inward.y * t }, { x: q.x - inward.x * t, y: q.y - inward.y * t }, q];
        pushPrism(md, plate, { bottom: (pt) => surf(pt) - g.vertical_mm - CAP.apron, top: (pt) => surf(pt) + (lift0 + sheet) * sec });
      }
    }
    drawn++;
  }
  return drawn;
}
