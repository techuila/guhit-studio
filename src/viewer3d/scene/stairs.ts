// Stairs in the 3D view (lane L2): straight, L and U, from the engine's
// `Derived.stairs` (DECISIONS D54), never from the stair's own numbers. Each
// flight is a concrete sawtooth with a sloped soffit, extruded across its
// width; each landing a 200 mm slab under its top. The treads and risers
// are clad in a stone finish with a nosing over each riser, and a flight
// side against a wall gets a handrail on brackets. The concrete is one
// mesh, the finish another, the handrails a third, all cut at the cutaway
// height.

import * as THREE from "three";
import type { Level, RailingRun, Stair, StairGeometry, Wall } from "../../contract/bindings";
import type { Pt } from "../geom/coords";
import { MeshData, pushPrism, type P3 } from "../geom/meshData";
import { clipHalfPlane, ensureCCW, orientedRect, pointInPolygon, signedArea, triangulate } from "../geom/polygon";
import type { SceneHost } from "./buildScene";
import { tagElement, type Kit } from "./kit";
import type { MaterialLibrary } from "./materials";
import { pushWallRail, RAIL } from "./trim";

/** The concrete under a flight, measured across its nosing line. */
export const STAIR_WAIST_MM = 200;
/** A landing's slab. */
export const LANDING_SLAB_MM = 200;
/**
 * The stone finish, mm: a tread's thickness, a riser's, and how far each
 * tread's nosing stands out past the riser under it.
 */
export const STAIR_FINISH = { tread: 20, riser: 15, nosing: 20 } as const;
/** The finish material when nothing else is set: polished granite, the usual PH stair. */
export const STAIR_FINISH_MATERIAL = "mat-tile-granite";

/** The engine's geometry of a stair, if the document has it. */
export function stairGeometryOf(derived: { stairs?: StairGeometry[] } | null | undefined, id: string): StairGeometry | null {
  return derived?.stairs?.find((g) => g.stair_id === id) ?? null;
}

/** Every stair on a shown level, while the Stairs layer is on, into `host.root`. */
export function buildStairs(host: SceneHost): void {
  const { doc, lib, kit, root, levels, lowest, levelShown, levelCut, visible, locked, addBounds, walls } = host;
  lib.category = "stair";
  if (!visible("stairs")) return;
  for (const e of doc.project.elements) {
    if (e.kind !== "stair") continue;
    const level = levels.get(e.level_id) ?? lowest;
    if (!level || !levelShown(level)) continue;
    const cut = levelCut(level);
    const g = stairGeometryOf(doc.derived, e.id);
    const stair = buildStair(kit, lib, e, level, cut === null ? null : cut / 1000, g);
    if (!stair) continue;
    if (g) {
      const rails = new MeshData();
      const onLevel = [...walls.values()].filter((w) => w.level_id === level.id);
      const guards = (doc.derived?.railings ?? []).filter((r) => r.host_id === e.id && r.kind === "stair_side");
      pushStairWallRails(rails, g, level.elevation_mm, cut, onLevel, guards);
      if (rails.triangleCount > 0) stair.add(kit.mesh(kit.fromMeshData(rails), lib.get("mat-steel", undefined, false)));
    }
    tagElement(stair, e.id, locked("stairs"));
    root.add(stair);
    const top = level.elevation_mm + (cut ?? level.height_mm);
    for (const piece of g ? stairPieces(g) : [fallbackOutline(e)]) addBounds(piece, level.elevation_mm, top);
  }
}

/** Plan pieces of a derived stair: its flights and landings. */
export function stairPieces(g: StairGeometry): Pt[][] {
  return [...g.flights.map((f) => f.outline), ...g.landings.map((l) => l.polygon)];
}

/** One straight flight from its fields, for a stair the engine has not answered for yet. */
function fallbackOutline(s: Stair): Pt[] {
  const a = (s.rotation_deg * Math.PI) / 180;
  const mid = { x: s.origin.x - Math.sin(a) * (s.run_mm / 2), y: s.origin.y + Math.cos(a) * (s.run_mm / 2) };
  return orientedRect(mid, s.width_mm, s.run_mm, s.rotation_deg);
}

/**
 * A flight's side profile, (u up the flight, z above its own base), mm: the
 * sawtooth of its treads and risers, the top riser to the next floor or
 * landing, and a soffit `STAIR_WAIST_MM` under the nosing line back down to
 * the base. Under a finish the risers stand `setback` back from the nosing
 * line and the treads `drop` under the walking surface, which leaves room
 * for the finish (`pushFlightFinish`).
 */
export function flightProfile(treads: number, going: number, rise: number, setback = 0, drop = 0): Pt[] {
  const run = treads * going;
  const pts: Pt[] = [{ x: setback, y: 0 }];
  for (let i = 0; i < treads; i++) {
    pts.push({ x: i * going + setback, y: (i + 1) * rise - drop });
    pts.push({ x: Math.min((i + 1) * going + setback, run), y: (i + 1) * rise - drop });
  }
  const topH = treads * rise;
  const under = Math.max(topH - rise - STAIR_WAIST_MM, 0);
  pts.push({ x: run, y: under });
  if (under > 0) {
    const slope = rise / going;
    pts.push({ x: Math.max(run - under / slope, going * 0.5, setback + 1), y: 0 });
  }
  return pts;
}

/** A box in a flight's frame: `u0` to `u1` up the flight, the full width, heights above `base`, cut at `cutRel` (above `base`). */
function pushFlightBox(md: MeshData, origin: Pt, up: Pt, half: number, base: number, u0: number, u1: number, h0: number, h1: number, cutRel: number | null): void {
  const top = cutRel === null ? h1 : Math.min(h1, cutRel);
  if (top - h0 < 0.5 || u1 - u0 < 0.5) return;
  const right = { x: up.y, y: -up.x };
  const at = (u: number, s: number): Pt => ({ x: origin.x + up.x * u + right.x * s, y: origin.y + up.y * u + right.y * s });
  pushPrism(md, [at(u0, -half), at(u1, -half), at(u1, half), at(u0, half)], { bottom: () => base + h0, top: () => base + top });
}

/**
 * The finish on a flight laid out like `flightProfile` with its setback and
 * drop: a stone slab on every tread, its front edge on the nosing line, and
 * a thinner one on every riser, set back under the nosing. `landingAbove`
 * adds the riser and nosing of the landing it climbs to. Heights above
 * `base`; `cutRel` (above `base`) is the cutaway.
 */
export function pushFlightFinish(
  md: MeshData,
  origin: Pt,
  up: Pt,
  half: number,
  base: number,
  treads: number,
  going: number,
  rise: number,
  cutRel: number | null,
  landingAbove = false,
): void {
  const { tread: T, riser: R, nosing: N } = STAIR_FINISH;
  const run = treads * going;
  for (let i = 0; i < treads; i++) {
    const z = (i + 1) * rise;
    // The tread reaches back under the next riser's finish.
    const back = i === treads - 1 ? run : (i + 1) * going + N + R;
    pushFlightBox(md, origin, up, half, base, i * going, back, z - T, z, cutRel);
    pushFlightBox(md, origin, up, half, base, i * going + N, i * going + N + R, i * rise, z - T, cutRel);
  }
  if (landingAbove) {
    const z = (treads + 1) * rise;
    pushFlightBox(md, origin, up, half, base, run - R, run, treads * rise, z - T, cutRel);
    pushFlightBox(md, origin, up, half, base, run - R - N, run, z - T, z, cutRel);
  }
}

/**
 * A vertical profile `prof` (x along `up` from `origin`, y height above
 * `base`), extruded `half` to each side of the `up` line, into `md`.
 */
export function pushProfile(md: MeshData, prof: Pt[], origin: Pt, up: Pt, half: number, base: number): void {
  const poly = ensureCCW(prof);
  if (poly.length < 3) return;
  const right = { x: up.y, y: -up.x };
  const at = (p: Pt, side: number): P3 => ({ x: origin.x + up.x * p.x + right.x * side, y: origin.y + up.y * p.x + right.y * side, h: base + p.y });
  const uvSide = (p: P3): [number, number] => [((p.x - origin.x) * up.x + (p.y - origin.y) * up.y) * 0.001, p.h * 0.001];
  for (const side of [-half, half]) {
    // World outward of the side face: plan right maps to world (x, -y).
    const out: [number, number, number] = [right.x * Math.sign(side), 0, -right.y * Math.sign(side)];
    for (const [i, j, k] of triangulate(poly)) {
      const a = at(poly[i], side);
      const b = at(poly[j], side);
      const c = at(poly[k], side);
      md.pushTri(a, b, c, out, uvSide(a), uvSide(b), uvSide(c));
    }
  }
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const du = q.x - p.x;
    const dz = q.y - p.y;
    const len = Math.hypot(du, dz);
    if (len < 1e-6) continue;
    // Outward of a counter-clockwise profile edge: its right, (dz, -du) in (u, z).
    const nu = dz / len;
    const nz = -du / len;
    const out: [number, number, number] = [up.x * nu, nz, -up.y * nu];
    const uv = (pt: P3): [number, number] => [((pt.x - origin.x) * right.x + (pt.y - origin.y) * right.y) * 0.001, (((pt.x - origin.x) * up.x + (pt.y - origin.y) * up.y) + pt.h) * 0.001];
    md.pushQuad(at(p, -half), at(q, -half), at(q, half), at(p, half), out, uv);
  }
}

/** Plan frame of a derived flight from its outline: first riser middle, up, width, run. */
export function flightFrame(f: StairGeometry["flights"][number]): { origin: Pt; up: Pt; width: number; run: number } | null {
  if (f.outline.length !== 4) return null;
  const [b0, b1, , t0] = f.outline;
  const width = Math.hypot(b1.x - b0.x, b1.y - b0.y);
  const run = (t0.x - b0.x) * f.up.x + (t0.y - b0.y) * f.up.y;
  if (!(width > 1 && run > 1)) return null;
  return { origin: { x: (b0.x + b1.x) / 2, y: (b0.y + b1.y) / 2 }, up: f.up, width, run };
}

/**
 * The solids of a derived stair into `md`, heights in mm above the project
 * zero: every flight's profile and every landing's slab, clipped to `cutMm`
 * above its level's floor when given. With `finish`, the concrete sits back
 * and down by the finish and the stone treads, risers and landing tops go
 * into `finish`, so the walking surface stays where the engine put it.
 */
export function pushStairGeometry(md: MeshData, g: StairGeometry, floorMm: number, cutMm: number | null, finish: MeshData | null = null): void {
  const rise = g.riser_mm;
  const T = finish ? STAIR_FINISH.tread : 0;
  const setback = finish ? STAIR_FINISH.nosing + STAIR_FINISH.riser : 0;
  for (const f of g.flights) {
    const fr = flightFrame(f);
    if (!fr || f.nosings.length === 0) continue;
    const below = Math.max(Math.round(f.nosings[0].z / rise) - 1, 0);
    const baseZ = below * rise;
    const treads = f.nosings.length;
    const going = fr.run / treads;
    if (cutMm !== null && cutMm - baseZ < 20) continue;
    let prof = flightProfile(treads, going, rise, Math.min(setback, going * 0.4), T);
    if (cutMm !== null) prof = clipHalfPlane(prof, 0, 1, cutMm - baseZ);
    if (prof.length >= 3) pushProfile(md, prof, fr.origin, fr.up, fr.width / 2, floorMm + baseZ);
    if (finish) {
      // A landing one riser over the top tread, at the head of the flight.
      const probe = { x: fr.origin.x + fr.up.x * (fr.run + 30), y: fr.origin.y + fr.up.y * (fr.run + 30) };
      const landingAbove = g.landings.some((l) => Math.abs(l.z - (baseZ + (treads + 1) * rise)) < rise * 0.25 && pointInPolygon(probe, l.polygon));
      pushFlightFinish(finish, fr.origin, fr.up, fr.width / 2, floorMm + baseZ, treads, going, rise, cutMm === null ? null : cutMm - baseZ, landingAbove);
    }
  }
  for (const l of g.landings) {
    const top = cutMm === null ? l.z - T : Math.min(l.z - T, cutMm);
    const bottom = l.z - LANDING_SLAB_MM;
    if (Math.abs(signedArea(l.polygon)) < 1) continue;
    if (top - bottom >= 20) pushPrism(md, l.polygon, { bottom: () => floorMm + bottom, top: () => floorMm + top });
    if (finish) {
      const fTop = cutMm === null ? l.z : Math.min(l.z, cutMm);
      if (fTop - (l.z - T) > 0.5) pushPrism(finish, l.polygon, { bottom: () => floorMm + l.z - T, top: () => floorMm + fTop });
    }
  }
}

/**
 * Handrails on the walls a flight runs along (the engine guards only open
 * sides, `stair_side` runs): for each long side of each flight with a wall
 * of `walls` beside it and no guard rail of `guards` on it, a round rail
 * `RAIL.wallHeight` over the nosing line, `RAIL.wallGap` out from the wall
 * face, on brackets. `cutMm` is the cutaway above the floor.
 */
export function pushStairWallRails(md: MeshData, g: StairGeometry, floorMm: number, cutMm: number | null, walls: readonly Wall[], guards: readonly RailingRun[]): number {
  const rise = g.riser_mm;
  let drawn = 0;
  for (const f of g.flights) {
    const fr = flightFrame(f);
    if (!fr || f.nosings.length < 2) continue;
    const half = fr.width / 2;
    const right = { x: fr.up.y, y: -fr.up.x };
    const below = Math.max(Math.round(f.nosings[0].z / rise) - 1, 0);
    const baseZ = below * rise;
    const treads = f.nosings.length;
    const going = fr.run / treads;
    for (const sign of [1, -1]) {
      const side = { x: right.x * sign, y: right.y * sign };
      const off = (p: Pt) => (p.x - fr.origin.x) * side.x + (p.y - fr.origin.y) * side.y;
      const upAt = (p: Pt) => (p.x - fr.origin.x) * fr.up.x + (p.y - fr.origin.y) * fr.up.y;
      // A guard rail on this side already: no wall here.
      if (guards.some((r) => r.points.some((p) => off(p) > half * 0.5 && upAt(p) > -100 && upAt(p) < fr.run + 100))) continue;
      let face: number | null = null;
      for (const w of walls) {
        const wl = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y);
        if (wl < 1) continue;
        const wd = { x: (w.end.x - w.start.x) / wl, y: (w.end.y - w.start.y) / wl };
        if (Math.abs(wd.x * fr.up.y - wd.y * fr.up.x) > 0.05) continue;
        const wf = off(w.start) - w.thickness_mm / 2;
        if (wf < half - 80 || wf > half + 200) continue;
        const u0 = Math.max(Math.min(upAt(w.start), upAt(w.end)), 0);
        const u1 = Math.min(Math.max(upAt(w.start), upAt(w.end)), fr.run);
        if (u1 - u0 < fr.run * 0.5) continue;
        face = face === null ? wf : Math.min(face, wf);
      }
      if (face === null) continue;
      const railOff = face - RAIL.wallGap;
      // The rail's top over the first and the last nosing.
      const at = (u: number, h: number): P3 => ({
        x: fr.origin.x + fr.up.x * u + side.x * railOff,
        y: fr.origin.y + fr.up.y * u + side.y * railOff,
        h: floorMm + baseZ + h,
      });
      const a = at(0, rise + RAIL.wallHeight);
      const b = at((treads - 1) * going, treads * rise + RAIL.wallHeight);
      pushWallRail(md, a, b, side, cutMm === null ? null : floorMm + cutMm);
      drawn++;
    }
  }
  return drawn;
}

/**
 * A stair as a group: the concrete in one mesh and the stone finish on its
 * treads, risers and landings in another (`finishId`, granite by default).
 * With the engine's geometry `g`, every flight and landing; without it (a
 * ghost the engine has not answered for), the straight flight its fields
 * give, as Wave 1 drew it. `maxHeight` (meters above the level floor) is
 * the cutaway height.
 */
export function buildStair(
  kit: Kit,
  lib: MaterialLibrary,
  s: Stair,
  level: Level,
  maxHeight?: number | null,
  g?: StairGeometry | null,
  finishId: string = STAIR_FINISH_MATERIAL,
): THREE.Group | null {
  const cutMm = maxHeight == null ? null : maxHeight * 1000;
  if (cutMm !== null && cutMm < 20) return null;
  const md = new MeshData();
  const finish = new MeshData();
  if (g) {
    pushStairGeometry(md, g, level.elevation_mm, cutMm, finish);
  } else {
    const risers = Math.min(Math.max(Math.round(s.riser_count), 1), 200);
    const treads = Math.max(risers - 1, 1);
    const rise = level.height_mm / risers;
    if (!(s.run_mm > 10 && s.width_mm > 10 && level.height_mm > 10)) return null;
    const going = s.run_mm / treads;
    const setback = Math.min(STAIR_FINISH.nosing + STAIR_FINISH.riser, going * 0.4);
    let prof = flightProfile(treads, going, rise, setback, STAIR_FINISH.tread);
    if (cutMm !== null) prof = clipHalfPlane(prof, 0, 1, cutMm);
    if (prof.length < 3) return null;
    const a = (s.rotation_deg * Math.PI) / 180;
    const up = { x: -Math.sin(a), y: Math.cos(a) };
    pushProfile(md, prof, s.origin, up, s.width_mm / 2, level.elevation_mm);
    pushFlightFinish(finish, s.origin, up, s.width_mm / 2, level.elevation_mm, treads, going, rise, cutMm);
  }
  if (md.triangleCount === 0) return null;
  const group = new THREE.Group();
  group.add(kit.mesh(kit.fromMeshData(md), lib.get("mat-floor-concrete")));
  if (finish.triangleCount > 0) group.add(kit.mesh(kit.fromMeshData(finish), lib.get(finishId, "mat-tile-ceramic")));
  return group;
}
