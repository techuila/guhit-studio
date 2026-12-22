// The lot around the house in the 3D view: a low concrete edging just inside
// the lot boundary, and along every side whose role is a road, the street:
// a paved sidewalk from the boundary out, a raised concrete curb, the asphalt
// road (the side's `road_width_mm`, 6 m when it has none) with a dashed
// center line, and a curb on the far side. Nothing without a lot, nothing
// while the Site layer is hidden.
//
// Heights are from the 3D view's ground, `SceneHost.groundMm` (the lowest
// floor less the plinth), where environment.ts lays the lawn: the lot's own
// `grade_mm` would put the road under or over that lawn. Every top sits a
// few millimeters or more above it, so nothing z-fights with the lawn or its
// contact shadow (4 mm up), and every solid starts a little under it so no
// seam shows. Bands meet in mitered corners where two road sides (or two
// edging sides) meet; a road beside a neighbor runs on past the lot corner.

import * as THREE from "three";
import type { Element, Lot } from "../../contract/bindings";
import type { Pt } from "../geom/coords";
import { MeshData, pushPrism } from "../geom/meshData";
import { signedArea } from "../geom/polygon";
import type { SceneHost } from "./buildScene";
import { tagElement } from "./kit";

/** Concrete edging just inside the boundary: width and top above the ground, mm. */
export const EDGING_MM = { width: 120, top: 100 };
/** Sidewalk strip between the lot and the road, mm; its top is flush with the edging. */
export const SIDEWALK_MM = 1200;
/** Road curb: width and top above the ground, mm. */
export const CURB_MM = { width: 150, top: 150 };
/** Asphalt top above the ground, mm. */
export const ROAD_TOP_MM = 12;
/** Road width when the side gives none, mm. */
export const DEFAULT_ROAD_MM = 6000;
/** How far a road runs on past a lot corner that has no road beside it, mm: a short stub, so the street ends with the model's slab. */
export const ROAD_RUN_ON_MM = 1500;
/** Center line: dash, gap and width, mm, and its top above the ground. */
const DASH_MM = { dash: 3000, gap: 3000, width: 120, top: 20 };
/** Every solid starts this far under the lawn. */
const SINK_MM = 30;

/** The site's meshes before they become three.js objects: plan mm, one MeshData per material. */
export interface SiteParts {
  edging: MeshData;
  sidewalk: MeshData;
  curb: MeshData;
  road: MeshData;
  marking: MeshData;
}

/** The lot of a project, or null. */
export function lotOf(elements: readonly Element[]): Lot | null {
  for (const e of elements) if (e.kind === "lot") return e;
  return null;
}

interface Edge {
  a: Pt;
  b: Pt;
  dir: Pt;
  /** Outward normal: away from the lot. */
  out: Pt;
  len: number;
}

/** The lot's sides with their outward normals, whichever way the title winds. Null for a degenerate lot. */
function edgesOf(corners: readonly Pt[]): Edge[] | null {
  const pts = corners.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (pts.length < 3 || pts.length !== corners.length) return null;
  const area = signedArea(pts);
  if (!(Math.abs(area) > 1e3)) return null;
  const ccw = area > 0;
  const edges: Edge[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1) return null;
    const dir = { x: dx / len, y: dy / len };
    // Counter-clockwise, the outside is on the right of each side.
    const out = ccw ? { x: dir.y, y: -dir.x } : { x: -dir.y, y: dir.x };
    edges.push({ a, b, dir, out, len });
  }
  return edges;
}

const at = (p: Pt, d: Pt, k: number): Pt => ({ x: p.x + d.x * k, y: p.y + d.y * k });

/**
 * Where side `e` offset `oe` outward meets side `f` offset `of` outward, at
 * the corner they share (`e.b` = `f.a`). Nearly straight, or so sharp the
 * miter would shoot far out, it is the plain offset of the corner instead.
 * Both sides ask with the same arguments, so they share the point.
 */
function miter(e: Edge, f: Edge, oe: number, of: number): Pt {
  const p = at(e.a, e.out, oe);
  const q = at(f.a, f.out, of);
  const den = e.dir.x * f.dir.y - e.dir.y * f.dir.x;
  if (Math.abs(den) < 1e-6) return at(e.b, e.out, oe);
  const t = ((q.x - p.x) * f.dir.y - (q.y - p.y) * f.dir.x) / den;
  const hit = at(p, e.dir, t);
  if (Math.hypot(hit.x - e.b.x, hit.y - e.b.y) > Math.max(Math.abs(oe), Math.abs(of)) * 4 + 1) return at(e.b, e.out, oe);
  return hit;
}

/** An offset from a side, mm outward, per side index. */
type Offset = (side: number) => number;

/**
 * The band of side `i` between offsets `o0` and `o1`: mitered at a corner
 * where `joins` says the side beyond carries the same band, else run on
 * `runOn` mm past the corner.
 */
function band(edges: Edge[], i: number, o0: Offset, o1: Offset, joins: (j: number) => boolean, runOn: number): Pt[] {
  const n = edges.length;
  const e = edges[i];
  const pi = (i + n - 1) % n;
  const ni = (i + 1) % n;
  const start = (o: Offset) => (joins(pi) ? miter(edges[pi], e, o(pi), o(i)) : at(at(e.a, e.out, o(i)), e.dir, -runOn));
  const end = (o: Offset) => (joins(ni) ? miter(e, edges[ni], o(i), o(ni)) : at(at(e.b, e.out, o(i)), e.dir, runOn));
  return [start(o0), end(o0), end(o1), start(o1)];
}

const fixed =
  (mm: number): Offset =>
  () =>
    mm;

/** Road width of a side, mm: its own when it has a sensible one, else 6 m. */
export function roadWidthMm(w: number | null | undefined): number {
  return w !== null && w !== undefined && Number.isFinite(w) && w >= 2000 && w <= 60000 ? w : DEFAULT_ROAD_MM;
}

/** The site's geometry for a lot, standing on the ground at `groundMm`. Empty for a degenerate lot. */
export function siteParts(lot: Lot, groundMm: number): SiteParts {
  const parts: SiteParts = { edging: new MeshData(), sidewalk: new MeshData(), curb: new MeshData(), road: new MeshData(), marking: new MeshData() };
  const edges = edgesOf(lot.corners);
  if (!edges) return parts;
  const n = edges.length;
  const isRoad = (j: number) => lot.sides[j]?.role === "road";
  const slab = (md: MeshData, poly: Pt[], topMm: number) => pushPrism(md, poly, { bottom: () => groundMm - SINK_MM, top: () => groundMm + topMm, skipBottom: true });

  // The edging, all the way round inside the boundary.
  for (let i = 0; i < n; i++) slab(parts.edging, band(edges, i, fixed(-EDGING_MM.width), fixed(0), () => true, 0), EDGING_MM.top);

  // The street along each road side; two road sides meet in mitered corners, even of different widths.
  const width = (j: number) => roadWidthMm(lot.sides[j]?.road_width_mm);
  const c0 = SIDEWALK_MM;
  const r0 = c0 + CURB_MM.width;
  const r1: Offset = (j) => r0 + width(j);
  const far: Offset = (j) => r0 + width(j) + CURB_MM.width;
  const mid: Offset = (j) => r0 + width(j) / 2;
  for (let i = 0; i < n; i++) {
    if (!isRoad(i)) continue;
    slab(parts.sidewalk, band(edges, i, fixed(0), fixed(c0), isRoad, ROAD_RUN_ON_MM), EDGING_MM.top);
    slab(parts.curb, band(edges, i, fixed(c0), fixed(r0), isRoad, ROAD_RUN_ON_MM), CURB_MM.top);
    slab(parts.road, band(edges, i, fixed(r0), r1, isRoad, ROAD_RUN_ON_MM), ROAD_TOP_MM);
    slab(parts.curb, band(edges, i, r1, far, isRoad, ROAD_RUN_ON_MM), CURB_MM.top);
    // A dashed center line on a road wide enough for two lanes.
    if (width(i) < 5000) continue;
    const [s, e] = band(edges, i, mid, mid, isRoad, ROAD_RUN_ON_MM);
    const run = Math.hypot(e.x - s.x, e.y - s.y);
    if (run <= 1) continue;
    const dir = { x: (e.x - s.x) / run, y: (e.y - s.y) / run };
    const side = { x: -dir.y * (DASH_MM.width / 2), y: dir.x * (DASH_MM.width / 2) };
    for (let t = DASH_MM.gap / 2; t + DASH_MM.dash <= run; t += DASH_MM.dash + DASH_MM.gap) {
      const p = at(s, dir, t);
      const q = at(s, dir, t + DASH_MM.dash);
      const dash = [at(p, side, -1), at(q, side, -1), at(q, side, 1), at(p, side, 1)];
      pushPrism(parts.marking, dash, { bottom: () => groundMm, top: () => groundMm + DASH_MM.top, skipBottom: true, skipSides: true });
    }
  }
  return parts;
}

/** Draws the lot (see the header) into the model. Called once by buildScene. */
export function buildSite(host: SceneHost): void {
  const lot = lotOf(host.doc.project.elements);
  if (!lot || !host.visible("site")) return;
  const parts = siteParts(lot, host.groundMm);
  const { kit, lib } = host;
  const was = lib.category;
  lib.category = "floor";
  const g = new THREE.Group();
  g.name = "site";
  const looks: [MeshData, () => THREE.Material][] = [
    [parts.edging, () => lib.get("mat-concrete-fairface")],
    [parts.sidewalk, () => lib.get("mat-paving-stone")],
    [parts.curb, () => lib.get("mat-concrete-fairface")],
    [parts.road, () => lib.plain("#3a3c3f", 0.92)],
    [parts.marking, () => lib.plain("#e9e5d6", 0.7)],
  ];
  for (const [md, material] of looks) {
    if (md.triangleCount === 0) continue;
    const m = kit.mesh(kit.fromMeshData(md), material());
    // Flat paving casts no shadow worth its cost; the curbs and edging do.
    if (md === parts.road || md === parts.marking || md === parts.sidewalk) m.castShadow = false;
    g.add(m);
  }
  lib.category = was;
  if (g.children.length === 0) return;
  tagElement(g, lot.id, host.locked("site"));
  host.root.add(g);
  host.addBounds(lot.corners, host.groundMm, host.groundMm + CURB_MM.top);
}
