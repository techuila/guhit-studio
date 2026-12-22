// Pipes in the live 3D view: a tube along every segment of a run, with the
// fittings a plumber would put on it (Derived.pipes). Guhit coordinates pipes,
// it does not size them: the size drawn is the nominal size the user picked,
// as the outside diameter.
//
// The fittings are drawn the way they look on site:
//
// - A bend is a swept elbow: a torus segment through the turn, with a socket
//   hub at each end where the straight run goes in. Pipe that comes in coils
//   and is bent instead (copper line sets, PE, flexible) bends smoothly with
//   no hubs. Two runs meeting end to end at an angle each draw half of one
//   elbow, so the halves meet at the middle of the turn; meeting straight,
//   each draws half of a coupling.
// - A tee or a cross is a body with a socket hub on every port.
// - A long straight run gets a coupling at every stock length (PVC 3 m, PPR
//   4 m, GI 6 m) and a strap clamp about every 1.2 m. Runs under the floor
//   (buried) get no clamps.
// - A free end gets a cap: a socket that closes over the end with a
//   chamfered top, flush with the end point. An end cut by the cutaway is a
//   clean flat section, flush with the cut walls.
// - A grey sleeve at every penetration.
//
// Two forms of the same geometry:
//
// - A "solo" per pipe: its own group, tagged with the element id, so picking,
//   highlights, fades, focus and the exporter treat a pipe like any other
//   element. Solos are cached by signature (BuildCache), so a wall edit does
//   not rebuild every pipe run in the house.
// - A "batch" per system, plus one for every sleeve and clamp: all runs of
//   that system merged into one mesh. This is what is drawn at rest, so a
//   house full of pipes costs a few draw calls however many runs, bends and
//   fittings it has.
//
// Solos sit on a layer the camera does not draw and the raycaster does, so a
// click still finds the exact run. When one pipe has to look different from
// its batch (hover, selection, an AI preview tint, an enter or exit fade), the
// engine promotes it: the solo moves to the drawn layer and its triangles in
// the batch collapse to nothing until it is demoted again.
//
// The cutaway cuts runs at the wall cut height of the active level (D40): a
// run keeps the parts of it below the cut, each ending in a flat section at
// the cut, and the fittings and sleeves above the cut go. The cut is one world height,
// so a run from a lower level rising through the active one stops there too.
//
// The live view colors every system by its token (src/contract/pipes.ts), how
// a designer checks systems. The path traced render swaps those for the real
// pipe materials (scene/pipeLooks.ts).

import * as THREE from "three";
import type { DocState, LayerKey, Level, Pipe, PipeFitting, PipeMaterial, PipePenetration, PipeSystem, Vec3 } from "../../contract/bindings";
import { PIPE_COLOR_HEX, PIPE_LAYER, PIPE_SYSTEM_ORDER } from "../../contract/pipes";
import { topRoof } from "../../contract/roof";
import type { BuildCache } from "./buildCache";
import { tagElement, type Kit } from "./kit";
import type { MaterialLibrary } from "./materials";

// System order and colors come from the pipe contract (src/contract/pipes.ts),
// the same tokens the plan, the legends and the exports use.
// `pipes.test.ts` checks them against tokens.css.

/** A sleeve reads as a separate part: neutral grey, a little larger than the pipe. Clamps share it. */
export const SLEEVE_COLOR = "#a4a8ad";

/** Solos rest on this layer: never drawn by the camera, always seen by the raycaster. */
export const PIPE_PICK_LAYER = 1;

/** The layer a run is on (docs/CONTRACT.md, "Pipes"). */
export function pipeLayer(system: PipeSystem): LayerKey {
  return PIPE_LAYER[system];
}

// --------------------------------------------------------------- geometry

type V3 = [number, number, number];

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const length = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
const unit = (a: V3): V3 => {
  const l = length(a);
  return l > 1e-12 ? mul(a, 1 / l) : [0, 1, 0];
};

/** Two unit vectors across `axis`, with u x v = axis. */
function basis(axis: V3): [V3, V3] {
  const helper: V3 = Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = unit(cross(axis, helper));
  return [u, cross(axis, u)];
}

/** Arc length of one step of a swept bend: 4 steps for a 90 degree elbow. */
const SWEEP_STEP = Math.PI / 8;

/** Indexed triangle soup in world meters. */
export class GeoBuf {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly indices: number[] = [];
  /** How many of each named part went in (elbow, hub, cap, clamp...): what the tests count fittings by. */
  readonly marks = new Map<string, number>();

  get vertexCount(): number {
    return this.positions.length / 3;
  }

  get triangleCount(): number {
    return this.indices.length / 3;
  }

  mark(name: string): void {
    this.marks.set(name, this.count(name) + 1);
  }

  count(name: string): number {
    return this.marks.get(name) ?? 0;
  }

  private v(p: V3, n: V3): number {
    this.positions.push(p[0], p[1], p[2]);
    this.normals.push(n[0], n[1], n[2]);
    return this.vertexCount - 1;
  }

  /** Open cylinder from a to b. `frame`: the section's two axes, u x v along a to b. */
  tube(a: V3, b: V3, r: number, segments: number, frame?: [V3, V3]): void {
    this.frustum(a, b, r, r, segments, frame);
  }

  /** Open cone frustum from radius ra at a to rb at b, normals square to its slope. */
  frustum(a: V3, b: V3, ra: number, rb: number, segments: number, frame?: [V3, V3]): void {
    const d = sub(b, a);
    const h = length(d);
    if (h < 1e-7 || !(ra > 0) || !(rb > 0)) return;
    const axis = mul(d, 1 / h);
    const [u, v] = frame ?? basis(axis);
    const base = this.vertexCount;
    for (let i = 0; i < segments; i++) {
      const t = (i / segments) * Math.PI * 2;
      const radial = add(mul(u, Math.cos(t)), mul(v, Math.sin(t)));
      const n = ra === rb ? radial : unit(add(mul(radial, h), mul(axis, ra - rb)));
      this.v(add(a, mul(radial, ra)), n);
      this.v(add(b, mul(radial, rb)), n);
    }
    for (let i = 0; i < segments; i++) {
      const i0 = base + 2 * i;
      const i1 = base + 2 * ((i + 1) % segments);
      this.indices.push(i0, i1, i0 + 1, i0 + 1, i1, i1 + 1);
    }
  }

  sphere(c: V3, r: number, around = 12, rings = 6): void {
    if (!(r > 0)) return;
    const base = this.vertexCount;
    for (let j = 0; j <= rings; j++) {
      const th = (j / rings) * Math.PI;
      for (let i = 0; i <= around; i++) {
        const ph = (i / around) * Math.PI * 2;
        const n: V3 = [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)];
        this.v(add(c, mul(n, r)), n);
      }
    }
    for (let j = 0; j < rings; j++) {
      for (let i = 0; i < around; i++) {
        const a = base + j * (around + 1) + i;
        const b = a + around + 1;
        if (j > 0) this.indices.push(a, a + 1, b);
        if (j < rings - 1) this.indices.push(b, a + 1, b + 1);
      }
    }
  }

  /** Flat disc facing `normal`. */
  disc(c: V3, normal: V3, r: number, segments: number): void {
    this.annulus(c, normal, 0, r, segments);
  }

  /** Flat ring between r1 and r2 facing `normal`. r1 = 0 makes a disc. */
  annulus(c: V3, normal: V3, r1: number, r2: number, segments: number): void {
    if (!(r2 > r1)) return;
    const n = unit(normal);
    const [u, v] = basis(n);
    const base = this.vertexCount;
    if (r1 <= 0) {
      this.v(c, n);
      for (let i = 0; i < segments; i++) {
        const t = (i / segments) * Math.PI * 2;
        this.v(add(c, add(mul(u, Math.cos(t) * r2), mul(v, Math.sin(t) * r2))), n);
      }
      for (let i = 0; i < segments; i++) this.indices.push(base, base + 1 + i, base + 1 + ((i + 1) % segments));
      return;
    }
    for (let i = 0; i < segments; i++) {
      const t = (i / segments) * Math.PI * 2;
      const dir = add(mul(u, Math.cos(t)), mul(v, Math.sin(t)));
      this.v(add(c, mul(dir, r1)), n);
      this.v(add(c, mul(dir, r2)), n);
    }
    for (let i = 0; i < segments; i++) {
      const in0 = base + 2 * i;
      const in1 = base + 2 * ((i + 1) % segments);
      this.indices.push(in0, in0 + 1, in1 + 1, in0, in1 + 1, in1);
    }
  }

  /** A collar along `axis` through `c`: a tube with ring ends from rIn to rOut. */
  collar(c: V3, axis: V3, halfLength: number, rIn: number, rOut: number, segments: number): void {
    const ax = unit(axis);
    const a = sub(c, mul(ax, halfLength));
    const b = add(c, mul(ax, halfLength));
    this.tube(a, b, rOut, segments);
    this.annulus(a, mul(ax, -1), rIn, rOut, segments);
    this.annulus(b, ax, rIn, rOut, segments);
  }

  /**
   * A swept bend: the part of a torus that carries a run arriving along `d1`
   * around the corner `corner` and away along `d2`, centerline radius
   * `bendR`, from `phi0` to `phi1` of the turn (0 at the tangent point on
   * the incoming leg, the whole turn at the one on the outgoing leg). The
   * section radius is `rEnds` at the first and last ring and `r` between,
   * so a socket hub of radius `rEnds` steps down into the body over the
   * first arc step with no gap. Sections stay square to the centerline and
   * never twist: each is spanned by the vector toward the bend's center and
   * the bend plane's normal, so section i of one half of an elbow lands on
   * section i of the other half.
   */
  sweep(corner: V3, d1: V3, d2: V3, bendR: number, r: number, phi0: number, phi1: number, segments: number, rStart = r, rEnd = r): void {
    const c = Math.min(Math.max(dot(d1, d2), -1), 1);
    const turn = Math.acos(c);
    if (!(turn > 1e-6) || !(r > 0) || !(phi1 > phi0)) return;
    const { n1, b, center } = bendFrame(corner, d1, d2, bendR);
    const steps = Math.max(1, Math.ceil((phi1 - phi0) / SWEEP_STEP - 1e-9));
    const base = this.vertexCount;
    for (let k = 0; k <= steps; k++) {
      const phi = phi0 + ((phi1 - phi0) * k) / steps;
      const cs = Math.cos(phi);
      const sn = Math.sin(phi);
      const at = add(center, add(mul(n1, -bendR * cs), mul(d1, bendR * sn)));
      // Toward the bend's center; with `b` it spans the section, inward x b = the tangent.
      const inward = sub(mul(n1, cs), mul(d1, sn));
      const rr = k === 0 ? rStart : k === steps ? rEnd : r;
      for (let i = 0; i < segments; i++) {
        const a = (i / segments) * Math.PI * 2;
        const n = add(mul(inward, Math.cos(a)), mul(b, Math.sin(a)));
        this.v(add(at, mul(n, rr)), n);
      }
    }
    for (let k = 0; k < steps; k++) {
      for (let i = 0; i < segments; i++) {
        const i0 = base + k * segments + i;
        const i1 = base + k * segments + ((i + 1) % segments);
        this.indices.push(i0, i1, i0 + segments, i0 + segments, i1, i1 + segments);
      }
    }
  }

  /** Appends another buffer's triangles and marks. */
  append(other: GeoBuf): void {
    const off = this.vertexCount;
    for (let i = 0; i < other.positions.length; i++) {
      this.positions.push(other.positions[i]);
      this.normals.push(other.normals[i]);
    }
    for (let i = 0; i < other.indices.length; i++) this.indices.push(other.indices[i] + off);
    for (const [k, n] of other.marks) this.marks.set(k, this.count(k) + n);
  }

  toGeometry(): THREE.BufferGeometry | null {
    if (this.indices.length === 0) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.normals, 3));
    g.setIndex(new THREE.Uint32BufferAttribute(this.indices, 1));
    g.computeBoundingSphere();
    return g;
  }
}

/**
 * The plane and center of a bend from `d1` into `d2` at `corner`: `n1`
 * square to `d1` toward the inside of the turn, `b` = d1 x n1 the plane's
 * normal, `center` the centerline arc's center.
 */
function bendFrame(corner: V3, d1: V3, d2: V3, bendR: number): { n1: V3; b: V3; center: V3; t: number } {
  const c = Math.min(Math.max(dot(d1, d2), -1), 1);
  const turn = Math.acos(c);
  const n1 = unit(sub(d2, mul(d1, c)));
  const b = cross(d1, n1);
  const t = bendR * Math.tan(turn / 2);
  return { n1, b, center: add(sub(corner, mul(d1, t)), mul(n1, bendR)), t };
}

/** Plan mm plus height mm to world meters, like `planToWorld`. */
function w(x: number, y: number, h: number): V3 {
  return [x / 1000 + 0, h / 1000 + 0, -y / 1000 + 0];
}

/** Plan direction (x east, y north, z up) to a world direction. */
function wDir(d: { x: number; y: number; z: number }): V3 {
  return unit([d.x, d.z, -d.y]);
}

/** Segments around a pipe: enough for a round look up close, few enough for a house full of runs. A multiple of 4, so mirrored sections line up. */
function radialSegments(diameterMm: number): number {
  return diameterMm >= 75 ? 16 : 12;
}

const BEND_COS = Math.cos((1 * Math.PI) / 180);
/** Sharper than this a run doubles back on itself: a round joint, not a bend. */
const MAX_SWEEP = (170 * Math.PI) / 180;
const JOINT_SCALE = 1.12;
const SLEEVE_SCALE = 1.45;
/** A ring that sits on a pipe starts a little inside it, so the pipe's flats never leave a slit. */
const INSET = 0.96;

/** Clamps are spaced no further apart than this on a straight, m. */
export const PIPE_CLAMP_SPACING_M = 1.2;

/** Stock lengths a straight run is joined from with couplings, m: PVC and uPVC 3 m, PPR 4 m, GI 6 m, EMT and IMC 10 ft. Coils have none. */
export const PIPE_STOCK_M: Partial<Record<PipeMaterial, number>> = { upvc: 3, pvc: 3, ppr: 4, gi: 6, emt: 3.05, imc: 3.05 };

/** Pipe that comes in coils and is bent on site: no sockets at its bends and no couplings. */
const BENT: ReadonlySet<PipeMaterial> = new Set<PipeMaterial>(["copper", "pe", "flexible"]);

/** Outside radius of a fitting's body around a pipe of radius r (all m). */
const bodyRadius = (r: number): number => r * 1.1 + 0.0004;
/** Outside radius of a socket hub: a little larger than the body. */
const hubRadius = (r: number): number => r * 1.22 + 0.0008;
/** Socket depth, how far a hub reaches along the pipe: about 0.6 of the diameter. */
const hubLength = (r: number): number => Math.min(Math.max(1.2 * r + 0.006, 0.016), 0.08);
const clampRadius = (r: number): number => r * 1.08 + 0.0012;
const clampHalf = (r: number): number => Math.min(Math.max(0.5 * r, 0.008), 0.015);

/** Centerline radius of a bend as a multiple of the outside diameter: short for pressure pipe, long sweeps for drains and conduit, wide for bent coil. */
function sweepRatio(system: PipeSystem, material: PipeMaterial): number {
  if (BENT.has(material)) return 3;
  if (system === "conduit") return 2.5;
  if (system === "drainage" || system === "vent" || system === "storm" || system === "condensate") return 1.5;
  return 1;
}

interface Bend {
  turn: number;
  /** Tangent length: how far the bend reaches along each leg from the corner. */
  t: number;
  bendR: number;
}

/** The bend for a turn from `d1` into `d2`, shrunk to fit `room` (m) on each leg. Null when doubled back or with no room. */
function fitBend(d1: V3, d2: V3, ratio: number, r: number, room: number): Bend | null {
  const turn = Math.acos(Math.min(Math.max(dot(d1, d2), -1), 1));
  if (turn > MAX_SWEEP) return null;
  const tan = Math.tan(turn / 2);
  const minR = bodyRadius(r) * 1.15;
  let bendR = Math.max(ratio * 2 * r, minR);
  if (bendR * tan > room) bendR = room / tan;
  if (!(bendR >= minR)) return null;
  return { turn, t: bendR * tan, bendR };
}

/**
 * A socket hub: a short collar of radius `rh` from `at` reaching `len`
 * along `out`, closed down to the pipe at its open end. `frame` lines its
 * sections up with a bend's.
 */
function hub(buf: GeoBuf, at: V3, out: V3, rPipe: number, rh: number, len: number, segments: number, frame?: [V3, V3]): void {
  const end = add(at, mul(out, len));
  buf.tube(at, end, rh, segments, frame);
  buf.annulus(end, out, rPipe * INSET, rh, segments);
  buf.mark("hub");
}

/** A cap over a free end at `p`, the run arriving along `d`: flush with `p`. Returns how far short of `p` the pipe stops. */
function cap(buf: GeoBuf, p: V3, d: V3, r: number, room: number, segments: number): number {
  const len = Math.min(hubLength(r) * 0.9, room);
  if (!(len > 0.002)) {
    buf.disc(p, d, r, segments);
    return 0;
  }
  const rc = hubRadius(r);
  const ch = Math.min(0.3 * r, len * 0.35);
  const base = sub(p, mul(d, len));
  const shoulder = sub(p, mul(d, ch));
  buf.annulus(base, mul(d, -1), r * INSET, rc, segments);
  buf.tube(base, shoulder, rc, segments);
  buf.frustum(shoulder, p, rc, rc * 0.82, segments);
  buf.disc(p, d, rc * 0.82, segments);
  buf.mark("cap");
  return ch;
}

/**
 * A tee or a cross at `at`: a body along every pair of opposite ports, an
 * arm out to every other port, and a socket hub on every port. Without an
 * opposite pair (a branch landing where a run turns) a round body joins
 * the arms.
 */
function junction(buf: GeoBuf, at: V3, ports: { d: V3; r: number }[], rMain: number, segments: number): void {
  const rB = bodyRadius(rMain);
  // Far enough out that a square branch's hub clears the body.
  const arm = rB * 1.15 + 0.002;
  const paired = new Set<number>();
  for (let i = 0; i < ports.length; i++) {
    for (let j = i + 1; j < ports.length; j++) {
      if (paired.has(i) || paired.has(j) || dot(ports[i].d, ports[j].d) > -0.999) continue;
      paired.add(i);
      paired.add(j);
      buf.tube(sub(at, mul(ports[i].d, arm)), add(at, mul(ports[i].d, arm)), rB, segments);
    }
  }
  if (paired.size === 0) {
    buf.sphere(at, rB);
    buf.mark("sphere");
  }
  ports.forEach((p, i) => {
    const rArm = paired.has(i) ? rB : Math.min(rB, bodyRadius(p.r));
    if (!paired.has(i)) buf.tube(at, add(at, mul(p.d, arm)), rArm, segments);
    const s = add(at, mul(p.d, arm));
    const rh = hubRadius(p.r);
    hub(buf, s, p.d, p.r, rh, hubLength(p.r), segments);
    // The shoulder from the body up to the hub, or down from a wider body to a reducing hub.
    if (rh > rArm) buf.annulus(s, mul(p.d, -1), rArm * INSET, rh, segments);
    else if (rh < rArm) buf.annulus(s, p.d, rh * INSET, rArm, segments);
  });
  buf.mark(ports.length >= 4 ? "cross" : "tee");
}

export interface PipeParts {
  body: GeoBuf;
  sleeves: GeoBuf;
  /** Strap clamps on the straights. Drawn with the sleeves: galvanized, not the pipe's color. */
  clamps: GeoBuf;
}

/** What meets one end of a run (`pipeJoints`). */
export interface PipeEnd {
  /**
   * The other run's direction away from the shared end (plan, unit): the
   * two ends meet end to end. Null when the end goes into a fitting drawn on
   * another run: a tee, or three or more ends meeting.
   */
  dir: Vec3 | null;
  diameterMm: number;
  /** Length of the other run's segment at the shared end, mm: both halves of a bend fit the shorter leg. */
  segmentMm: number;
  system: PipeSystem;
  material: PipeMaterial;
}

/** Another run's end at a tee: its direction away from the tee (plan, unit). */
export interface PipePort {
  dir: Vec3;
  diameterMm: number;
}

/** What a run joins (`pipeJoints`): its two ends, and the other runs' ends at each of its tees. */
export interface PipeJoints {
  start: PipeEnd | null;
  end: PipeEnd | null;
  /** By index into the run's fittings: the other runs' ends at that tee, null for an elbow. */
  ports: (PipePort[] | null)[];
}

/** Nearest segment direction of a run to a point, world. */
function runAxisAt(pts: V3[], at: V3): V3 {
  let best: V3 = [1, 0, 0];
  let bestD = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const d = sub(pts[i + 1], a);
    const l2 = dot(d, d);
    if (l2 < 1e-12) continue;
    const t = Math.min(Math.max(dot(sub(at, a), d) / l2, 0), 1);
    const dist = length(sub(at, add(a, mul(d, t))));
    if (dist < bestD) {
      bestD = dist;
      best = unit(d);
    }
  }
  return best;
}

/**
 * The parts of a run at or below `cutMm` (heights above its level floor), in
 * order: one polyline per stretch below the cut, ending exactly at the cut
 * where a segment crosses it. The cut is on the centerline, so a run lying
 * just under the cut keeps its full round. Stretches shorter than one segment
 * are dropped.
 */
export function cutRun(points: readonly Vec3[], cutMm: number): Vec3[][] {
  const pieces: Vec3[][] = [];
  let cur: Vec3[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const below = p.z <= cutMm;
    if (i > 0) {
      const a = points[i - 1];
      if (a.z <= cutMm !== below) {
        const t = (cutMm - a.z) / (p.z - a.z);
        const at = { x: a.x + (p.x - a.x) * t, y: a.y + (p.y - a.y) * t, z: cutMm };
        if (below) cur = p.z < cutMm ? [at] : [];
        else {
          if (a.z < cutMm) cur.push(at);
          pieces.push(cur);
          cur = [];
        }
      }
    }
    if (below) cur.push(p);
  }
  if (cur.length > 0) pieces.push(cur);
  return pieces.filter((piece) => piece.length >= 2);
}

/** Runs only join when they can carry the same flow (guhit-core `can_join`). */
function canJoin(a: PipeSystem, b: PipeSystem): boolean {
  return a === b || (a === "drainage" && b === "vent") || (a === "vent" && b === "drainage");
}

/**
 * What meets each end of every run in `pipes`, and the other runs' ends at
 * each of its tees. Runs meet as guhit-core joins them: the same system or
 * drainage and vent, within the larger radius and never closer than 1 mm,
 * with heights absolute so runs on different levels meet. Pass the runs a
 * build draws: an end whose partner is hidden is a free end with a cap.
 */
export function pipeJoints(pipes: readonly Pipe[], floorOf: (p: Pipe) => number, fittingsOf: (id: string) => readonly PipeFitting[]): Map<string, PipeJoints> {
  interface Run {
    pipe: Pipe;
    pts: Vec3[];
    r: number;
    floor: number;
  }
  const runs: Run[] = pipes
    .filter((p) => p.points.length >= 2)
    .map((p) => {
      const floor = floorOf(p);
      return { pipe: p, pts: p.points.map((q) => ({ x: q.x, y: q.y, z: q.z + floor })), r: Math.max(p.diameter_mm, 0) / 2, floor };
    });
  const dist = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const endOf = (run: Run, last: boolean) => run.pts[last ? run.pts.length - 1 : 0];
  const away = (run: Run, last: boolean): { dir: Vec3; len: number } => {
    const n = run.pts.length;
    const e = run.pts[last ? n - 1 : 0];
    const nx = run.pts[last ? n - 2 : 1];
    const len = dist(e, nx);
    const k = len > 1e-9 ? 1 / len : 0;
    return { dir: { x: (nx.x - e.x) * k, y: (nx.y - e.y) * k, z: (nx.z - e.z) * k }, len };
  };
  const onBody = (p: Vec3, run: Run, reach: number): boolean => {
    for (let i = 0; i + 1 < run.pts.length; i++) {
      const a = run.pts[i];
      const b = run.pts[i + 1];
      const d = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
      const l2 = d.x * d.x + d.y * d.y + d.z * d.z;
      if (l2 < 1e-12) continue;
      const t = Math.min(Math.max(((p.x - a.x) * d.x + (p.y - a.y) * d.y + (p.z - a.z) * d.z) / l2, 0), 1);
      if (dist(p, { x: a.x + d.x * t, y: a.y + d.y * t, z: a.z + d.z * t }) <= reach) return true;
    }
    return false;
  };
  const out = new Map<string, PipeJoints>();
  for (const run of runs) {
    const into = (): PipeEnd => ({ dir: null, diameterMm: run.pipe.diameter_mm, segmentMm: 0, system: run.pipe.system, material: run.pipe.material });
    const end = (last: boolean): PipeEnd | null => {
      const p = endOf(run, last);
      const meets: { o: Run; last: boolean }[] = [];
      for (const o of runs) {
        if (o === run || !canJoin(run.pipe.system, o.pipe.system)) continue;
        const reach = Math.max(run.r, o.r, 1);
        for (const ol of [false, true]) if (dist(p, endOf(o, ol)) <= reach) meets.push({ o, last: ol });
      }
      if (meets.length === 1) {
        const { o, last: ol } = meets[0];
        const a = away(o, ol);
        return { dir: a.dir, diameterMm: o.pipe.diameter_mm, segmentMm: a.len, system: o.pipe.system, material: o.pipe.material };
      }
      if (meets.length > 1) return into();
      for (const o of runs) {
        if (o === run || !canJoin(run.pipe.system, o.pipe.system)) continue;
        if (onBody(p, o, Math.max(run.r, o.r, 1))) return into();
      }
      return null;
    };
    const ports = fittingsOf(run.pipe.id).map((f): PipePort[] | null => {
      if (f.kind !== "tee") return null;
      const at = { x: f.position.x, y: f.position.y, z: f.position.z + run.floor };
      const list: PipePort[] = [];
      for (const o of runs) {
        if (o === run || !canJoin(run.pipe.system, o.pipe.system)) continue;
        const reach = Math.max(f.diameter_mm / 2, run.r, o.r, 1);
        for (const ol of [false, true]) if (dist(at, endOf(o, ol)) <= reach) list.push({ dir: away(o, ol).dir, diameterMm: o.pipe.diameter_mm });
      }
      return list;
    });
    out.set(run.pipe.id, { start: end(false), end: end(true), ports });
  }
  return out;
}

/**
 * Tubes, fittings and end caps of one run, plus its tees (the runs joined on
 * it), its sleeves and its clamps. `floorMm` is the elevation of the run's
 * level; `pipe` heights are above it. `other` finds another run, for a tee's
 * branch when `joints` is not given. `cutMm` is the cutaway height above the
 * floor: the run is cut there with a flat section, and fittings and sleeves
 * above it are left out. Null: the whole run. `joints` (`pipeJoints`) says
 * what meets each end: without it an end with a fitting is a closed socket
 * and every other end is free, with a cap.
 */
export function buildPipeParts(
  pipe: Pipe,
  floorMm: number,
  fittings: PipeFitting[],
  penetrations: PipePenetration[],
  sleeveLengthMm: (p: PipePenetration) => number,
  other: (id: string) => Pipe | undefined,
  cutMm: number | null = null,
  joints: PipeJoints | null = null,
): PipeParts {
  const body = new GeoBuf();
  const sleeves = new GeoBuf();
  const clamps = new GeoBuf();
  const parts: PipeParts = { body, sleeves, clamps };
  const r = Math.max(pipe.diameter_mm, 1) / 2000;
  const seg = radialSegments(pipe.diameter_mm);
  const toW = (p: Vec3): V3 => w(p.x, p.y, floorMm + p.z);
  const pts = pipe.points.map(toW);
  if (pts.length < 2) return parts;
  const pieces = cutMm === null ? [pipe.points] : cutRun(pipe.points, cutMm);
  const above = (z: number) => cutMm !== null && z > cutMm + 1e-6;
  const socketed = !BENT.has(pipe.material);
  const ratio = sweepRatio(pipe.system, pipe.material);
  const hubL = hubLength(r);
  const near = Math.max(r, 0.001);
  const floorY = floorMm / 1000;
  const stock = socketed ? PIPE_STOCK_M[pipe.material] : undefined;
  const tees = fittings.map((f, i) => ({ f, i })).filter(({ f }) => f.kind === "tee" && !above(f.position.z));
  const teeAt = (p: V3) => tees.some(({ f }) => length(sub(toW(f.position), p)) < near);
  const fittingAt = (p: V3) => fittings.find((f) => !above(f.position.z) && length(sub(toW(f.position), p)) < near);

  for (const plan of pieces) {
    const piece = plan.map(toW);
    const m = piece.length;
    const segLen = (i: number) => length(sub(piece[i + 1], piece[i]));
    // How far each segment stops short of its points: the fitting there takes the rest.
    const trim = new Array<number>(m).fill(0);
    // Socketed ends of each segment, where a fixing must keep clear of the hub.
    const busy = new Array<boolean>(m).fill(false);

    for (let i = 1; i + 1 < m; i++) {
      const l1 = segLen(i - 1);
      const l2 = segLen(i);
      if (l1 < 1e-6 || l2 < 1e-6 || teeAt(piece[i])) continue;
      const d1 = unit(sub(piece[i], piece[i - 1]));
      const d2 = unit(sub(piece[i + 1], piece[i]));
      if (dot(d1, d2) >= BEND_COS) continue;
      const bend = fitBend(d1, d2, ratio, r, Math.min(l1, l2) / 2 - (socketed ? hubL : 0));
      if (!bend) {
        body.sphere(piece[i], r * JOINT_SCALE);
        body.mark("sphere");
        continue;
      }
      trim[i] = bend.t;
      busy[i] = true;
      if (socketed) {
        const rh = hubRadius(r);
        body.sweep(piece[i], d1, d2, bend.bendR, bodyRadius(r), 0, bend.turn, seg, rh, rh);
        const { n1, b } = bendFrame(piece[i], d1, d2, bend.bendR);
        // Sections lined up with the bend's first and last: (b, n1) x = -d1, (inward, b) x = d2.
        const inward = sub(mul(n1, Math.cos(bend.turn)), mul(d1, Math.sin(bend.turn)));
        hub(body, sub(piece[i], mul(d1, bend.t)), mul(d1, -1), r, rh, hubL, seg, [b, n1]);
        hub(body, add(piece[i], mul(d2, bend.t)), d2, r, rh, hubL, seg, [inward, b]);
      } else {
        body.sweep(piece[i], d1, d2, bend.bendR, r, 0, bend.turn, seg);
      }
      body.mark("elbow");
    }

    for (const last of [false, true]) {
      const k = last ? m - 1 : 0;
      const kIn = last ? m - 2 : 1;
      const p = piece[k];
      const leg = length(sub(p, piece[kIn]));
      if (leg < 1e-6) continue;
      // Along the run, out through this end.
      const d = unit(sub(p, piece[kIn]));
      const real = plan[k] === (last ? pipe.points[pipe.points.length - 1] : pipe.points[0]);
      if (!real) {
        // Cut by the cutaway: a clean section, flush with the cut walls.
        body.disc(p, d, r, seg);
        continue;
      }
      if (!joints) {
        const f = fittingAt(p);
        if (!f) trim[k] = cap(body, p, d, r, leg * 0.45, seg);
        else if (f.kind === "tee") body.disc(p, d, r, seg);
        else {
          // An elbow onto a run this build knows nothing of: a closed socket.
          hub(body, p, mul(d, -1), r, hubRadius(r), Math.min(hubL, leg * 0.45), seg);
          body.disc(p, d, hubRadius(r), seg);
          busy[k] = true;
        }
        continue;
      }
      const joint = last ? joints.end : joints.start;
      if (!joint) {
        trim[k] = cap(body, p, d, r, leg * 0.45, seg);
        continue;
      }
      if (!joint.dir) {
        // Into a tee or a junction drawn on another run: hidden inside it.
        body.disc(p, d, r, seg);
        continue;
      }
      const dB = wDir(joint.dir);
      const rMax = Math.max(r, Math.max(joint.diameterMm, 1) / 2000);
      const shared = socketed || !BENT.has(joint.material);
      if (dot(d, dB) >= BEND_COS) {
        // Straight on: half of a coupling, the other run draws the rest.
        if (shared) {
          const axis = unit(sub(p, piece[kIn]));
          const canonical = axis[0] > 1e-9 || (Math.abs(axis[0]) <= 1e-9 && (axis[1] > 1e-9 || (Math.abs(axis[1]) <= 1e-9 && axis[2] > 0)));
          const [u, v] = basis(canonical ? axis : mul(axis, -1));
          // The hub runs back along -axis: u x v must be -axis.
          hub(body, p, mul(d, -1), r, hubRadius(rMax), Math.min(hubLength(rMax), leg * 0.45), seg, canonical ? [v, u] : [u, v]);
          body.mark("coupling");
          busy[k] = true;
        }
        continue;
      }
      const room = Math.min(leg, joint.segmentMm / 1000) / 2 - (shared ? hubLength(rMax) : 0);
      const bend = fitBend(d, dB, Math.max(ratio, sweepRatio(joint.system, joint.material)), rMax, room);
      if (!bend) {
        body.sphere(p, rMax * JOINT_SCALE);
        body.mark("sphere");
        continue;
      }
      trim[k] = bend.t;
      busy[k] = true;
      const { n1, b } = bendFrame(p, d, dB, bend.bendR);
      const t1 = sub(p, mul(d, bend.t));
      if (shared) {
        const rh = hubRadius(r);
        body.sweep(p, d, dB, bend.bendR, bodyRadius(rMax), 0, bend.turn / 2, seg, rh, bodyRadius(rMax));
        hub(body, t1, mul(d, -1), r, rh, hubLength(r), seg, [b, n1]);
        // A reducing elbow: close the wider body down onto the smaller hub.
        if (bodyRadius(rMax) > rh) body.annulus(t1, mul(d, -1), rh * INSET, bodyRadius(rMax), seg);
      } else {
        body.sweep(p, d, dB, bend.bendR, rMax, 0, bend.turn / 2, seg, r, rMax);
      }
      body.mark("elbow-half");
    }

    // Straights between the fittings, with couplings and clamps on them.
    for (let i = 0; i + 1 < m; i++) {
      const l = segLen(i);
      if (l < 1e-6) continue;
      const d = unit(sub(piece[i + 1], piece[i]));
      const a = add(piece[i], mul(d, trim[i]));
      const b = sub(piece[i + 1], mul(d, trim[i + 1]));
      const len = dot(sub(b, a), d);
      if (len <= 1e-4) continue;
      body.tube(a, b, r, seg);
      const couplings: number[] = [];
      if (stock) {
        const hl = hubL;
        for (let s = stock; s < len - 0.2; s += stock) {
          body.collar(add(a, mul(d, s)), d, hl, r * INSET, hubRadius(r), seg);
          body.mark("coupling");
          couplings.push(s);
        }
      }
      // Buried under the floor: no clamps.
      if (a[1] < floorY - 1e-6 && b[1] < floorY - 1e-6) continue;
      const n = Math.ceil(len / PIPE_CLAMP_SPACING_M - 1e-9) - 1;
      const gap = hubL + clampHalf(r) + 0.03;
      const lo = busy[i] || trim[i] > 0 ? hubL + clampHalf(r) + 0.02 : clampHalf(r);
      const hi = len - (busy[i + 1] || trim[i + 1] > 0 ? hubL + clampHalf(r) + 0.02 : clampHalf(r));
      for (let j = 1; j <= n; j++) {
        let s = (len * j) / (n + 1);
        const c = couplings.find((x) => Math.abs(x - s) < gap);
        if (c !== undefined) s = s >= c ? c + gap : c - gap;
        if (s < lo || s > hi) continue;
        clamps.collar(add(a, mul(d, s)), d, clampHalf(r), r * INSET, clampRadius(r), seg);
        clamps.mark("clamp");
      }
    }
  }

  // Tees and crosses: every tee at one point is one fitting.
  const groups: { at: V3; idx: number[]; fr: number }[] = [];
  for (const { f, i } of tees) {
    const at = toW(f.position);
    const fr = Math.max(f.diameter_mm, pipe.diameter_mm, 1) / 2000;
    const g = groups.find((x) => length(sub(x.at, at)) < near);
    if (g) {
      g.idx.push(i);
      g.fr = Math.max(g.fr, fr);
    } else groups.push({ at, idx: [i], fr });
  }
  for (const g of groups) {
    const ports: { d: V3; r: number }[] = [];
    const addPort = (d: V3, rp: number) => {
      const same = ports.find((p) => dot(p.d, d) > 0.999);
      if (same) same.r = Math.max(same.r, rp);
      else ports.push({ d, r: rp });
    };
    // This run's own ways out of the fitting.
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k];
      const dv = sub(pts[k + 1], a);
      const l = length(dv);
      if (l < 1e-6) continue;
      const d = mul(dv, 1 / l);
      const s = dot(sub(g.at, a), d);
      if (s < -near || s > l + near) continue;
      if (length(sub(g.at, add(a, mul(d, Math.min(Math.max(s, 0), l))))) > near) continue;
      if (s > near) addPort(mul(d, -1), r);
      if (s < l - near) addPort(d, r);
    }
    for (const i of g.idx) {
      const given = joints?.ports[i];
      if (given) {
        for (const p of given) addPort(wDir(p.dir), Math.max(p.diameterMm, 1) / 2000);
        continue;
      }
      const f = fittings[i];
      const branch = f.branch_pipe_id ? other(f.branch_pipe_id) : undefined;
      if (!branch || branch.points.length < 2) continue;
      // The branch leaves from whichever of its ends sits on the tee.
      const first = branch.points[0];
      const lastP = branch.points[branch.points.length - 1];
      const dFirst = Math.hypot(first.x - f.position.x, first.y - f.position.y, first.z - f.position.z);
      const dLast = Math.hypot(lastP.x - f.position.x, lastP.y - f.position.y, lastP.z - f.position.z);
      const [end, next] = dFirst <= dLast ? [first, branch.points[1]] : [lastP, branch.points[branch.points.length - 2]];
      addPort(unit(sub(w(next.x, next.y, next.z), w(end.x, end.y, end.z))), Math.max(branch.diameter_mm, 1) / 2000);
    }
    if (ports.length >= 2) junction(body, g.at, ports, g.fr, seg);
    else {
      // A tee with nothing known about its branch: a plain collar on the run.
      body.collar(g.at, runAxisAt(pts, g.at), Math.max(g.fr * 2.4, 0.02), r * INSET, hubRadius(g.fr), seg);
      body.mark("tee");
    }
  }

  for (const p of penetrations) {
    if (above(p.position.z)) continue;
    const at = w(p.position.x, p.position.y, floorMm + p.position.z);
    const axis = wDir(p.direction);
    const pr = Math.max(p.diameter_mm, pipe.diameter_mm, 1) / 2000;
    const len = Math.max(sleeveLengthMm(p), 80) / 1000;
    sleeves.collar(at, axis, len / 2, pr * 1.02, pr * SLEEVE_SCALE + 0.006, seg);
  }
  return parts;
}

// ------------------------------------------------------------------ batch

/**
 * One merged mesh for many solos. Hiding a solo's part collapses its index
 * range to one vertex (degenerate triangles draw nothing) and showing it
 * copies the original indices back: no rebuild, one small buffer upload.
 */
export class PipeBatch {
  readonly mesh: THREE.Mesh;
  private ranges = new Map<string, [number, number]>();
  private original: Uint32Array;
  private hidden = new Set<string>();

  constructor(parts: { id: string; geometry: THREE.BufferGeometry }[], material: THREE.Material, kit: Kit) {
    let vertices = 0;
    let indices = 0;
    for (const p of parts) {
      vertices += p.geometry.getAttribute("position").count;
      indices += p.geometry.getIndex()?.count ?? 0;
    }
    const pos = new Float32Array(vertices * 3);
    const nrm = new Float32Array(vertices * 3);
    const idx = new Uint32Array(indices);
    let v = 0;
    let i = 0;
    for (const p of parts) {
      const gp = p.geometry.getAttribute("position").array as Float32Array;
      const gn = p.geometry.getAttribute("normal").array as Float32Array;
      const gi = p.geometry.getIndex();
      pos.set(gp, v * 3);
      nrm.set(gn, v * 3);
      const start = i;
      if (gi) {
        const src = gi.array;
        for (let k = 0; k < src.length; k++) idx[i++] = src[k] + v;
      }
      this.ranges.set(p.id, [start, i - start]);
      v += gp.length / 3;
    }
    const geometry = kit.track(new THREE.BufferGeometry());
    geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
    geometry.setIndex(new THREE.BufferAttribute(idx, 1));
    geometry.computeBoundingSphere();
    this.original = idx.slice();
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.userData.batch = true;
    this.mesh.name = "pipe-batch";
    // Never picked: the solos answer the raycaster.
    this.mesh.raycast = () => {};
  }

  has(id: string): boolean {
    return this.ranges.has(id);
  }

  /** Hides exactly `ids` (the promoted solos). True when the buffer changed. */
  setHidden(ids: ReadonlySet<string>): boolean {
    const index = this.mesh.geometry.getIndex();
    if (!index) return false;
    const arr = index.array as Uint32Array;
    let changed = false;
    const touch = (id: string, hide: boolean) => {
      const range = this.ranges.get(id);
      if (!range || range[1] === 0) return;
      const [start, count] = range;
      if (hide) arr.fill(arr[start], start, start + count);
      else arr.set(this.original.subarray(start, start + count), start);
      index.addUpdateRange(start, count);
      changed = true;
    };
    for (const id of this.hidden) if (!ids.has(id)) touch(id, false);
    for (const id of ids) if (!this.hidden.has(id)) touch(id, true);
    this.hidden = new Set([...ids].filter((id) => this.ranges.has(id)));
    if (changed) index.needsUpdate = true;
    return changed;
  }
}

/** Everything the pipe layer put into one build. */
export class PipeScene {
  /** One group per pipe, a direct child of the model root. */
  readonly solos = new Map<string, THREE.Group>();
  readonly batches: PipeBatch[] = [];
  private promoted = new Set<string>();

  get size(): number {
    return this.solos.size;
  }

  /** Pipe ids drawn by their solo right now. */
  promotedIds(): ReadonlySet<string> {
    return this.promoted;
  }

  meshesOf(id: string): THREE.Mesh[] {
    const out: THREE.Mesh[] = [];
    this.solos.get(id)?.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && o.userData.pipe) out.push(o as THREE.Mesh);
    });
    return out;
  }

  /**
   * Draws exactly `ids` from their solos and everything else from the
   * batches. Cheap when nothing changed. True when something did.
   */
  promote(ids: Iterable<string>): boolean {
    const want = new Set<string>();
    for (const id of ids) if (this.solos.has(id)) want.add(id);
    let same = want.size === this.promoted.size;
    if (same) for (const id of want) if (!this.promoted.has(id)) same = false;
    if (same) return false;
    for (const [id, group] of this.solos) {
      const on = want.has(id);
      if (on === this.promoted.has(id)) continue;
      group.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && o.userData.pipe) o.layers.set(on ? 0 : PIPE_PICK_LAYER);
      });
    }
    for (const b of this.batches) b.setHidden(want);
    this.promoted = want;
    return true;
  }
}

// ------------------------------------------------------------------ build

export interface PipeBuildContext {
  doc: DocState;
  lib: MaterialLibrary;
  kit: Kit;
  cache?: BuildCache;
  levelOf: (levelId: string) => Level | null;
  levelShown: (l: Level) => boolean;
  layerVisible: (key: LayerKey) => boolean;
  layerLocked: (key: LayerKey) => boolean;
  /** Depth of the slab under a level, mm. Slab sleeves are that long. */
  slabDepth: (l: Level) => number;
  /** Cutaway height above the floor for runs on this level, mm, or null for whole runs. */
  cutOf?: (l: Level) => number | null;
  /** Adds a run to the model bounds: plan points, lowest and highest height mm. */
  addBounds?: (points: { x: number; y: number }[], z0: number, z1: number) => void;
}

/** True when a build draws this pipe: its system layer is on and its level is shown. */
export function pipeShown(
  pipe: Pipe,
  levelOf: (levelId: string) => Level | null,
  levelShown: (l: Level) => boolean,
  layerVisible: (key: LayerKey) => boolean,
): boolean {
  if (pipe.points.length < 2 || !layerVisible(pipeLayer(pipe.system))) return false;
  const level = levelOf(pipe.level_id);
  return !!level && levelShown(level);
}

/** World height of the highest pipe point, mm, or null without pipes: where a cutaway sweep over pipes starts. */
export function pipeTopMm(doc: DocState | null): number | null {
  if (!doc) return null;
  const levels = new Map(doc.project.levels.map((l) => [l.id, l.elevation_mm]));
  let top: number | null = null;
  for (const e of doc.project.elements) {
    if (e.kind !== "pipe") continue;
    const floor = levels.get(e.level_id) ?? 0;
    for (const p of e.points) top = Math.max(top ?? -Infinity, floor + p.z);
  }
  return top;
}

/** A run's points in world meters (empty when `id` is not a pipe): what a focus frames when nothing of it is drawn. */
export function pipeWorldPoints(doc: DocState, id: string): THREE.Vector3[] {
  const e = doc.project.elements.find((x) => x.id === id);
  if (!e || e.kind !== "pipe") return [];
  const levels = doc.project.levels;
  const level = levels.find((l) => l.id === e.level_id) ?? [...levels].sort((a, b) => a.elevation_mm - b.elevation_mm)[0];
  const floor = level?.elevation_mm ?? 0;
  return e.points.map((p) => new THREE.Vector3(...w(p.x, p.y, floor + p.z)));
}

/** Pipes on visible layers and shown levels, as solos and batches. */
export function buildPipes(ctx: PipeBuildContext): PipeScene {
  const out = new PipeScene();
  const { doc, lib, kit } = ctx;
  const pipes = doc.project.elements.filter((e): e is Extract<typeof e, { kind: "pipe" }> => e.kind === "pipe");
  if (pipes.length === 0) return out;
  const byId = new Map(pipes.map((p) => [p.id, p as Pipe]));
  const network = doc.derived?.pipes;
  const fittingsOf = new Map<string, PipeFitting[]>();
  for (const f of network?.fittings ?? []) {
    const list = fittingsOf.get(f.pipe_id) ?? [];
    list.push(f);
    fittingsOf.set(f.pipe_id, list);
  }
  const pensOf = new Map<string, PipePenetration[]>();
  for (const p of network?.penetrations ?? []) {
    const list = pensOf.get(p.pipe_id) ?? [];
    list.push(p);
    pensOf.set(p.pipe_id, list);
  }
  const wallThickness = new Map<string, number>();
  for (const e of doc.project.elements) if (e.kind === "wall") wallThickness.set(e.id, e.thickness_mm);
  const roofThickness = topRoof(doc.project)?.thickness_mm ?? 100;

  lib.category = "pipe";
  const sleeveMat = lib.plain(SLEEVE_COLOR, 0.6);
  // The render scene gives sleeves and clamps a galvanized look (pipeLooks.ts).
  sleeveMat.userData.pipeSleeve = true;
  const shown = pipes.filter((p) => pipeShown(p, ctx.levelOf, ctx.levelShown, ctx.layerVisible));
  const joints = pipeJoints(shown, (p) => (ctx.levelOf(p.level_id) as Level).elevation_mm, (id) => fittingsOf.get(id) ?? []);
  const bodies = new Map<PipeSystem, { id: string; geometry: THREE.BufferGeometry }[]>();
  const sleeveParts: { id: string; geometry: THREE.BufferGeometry }[] = [];

  for (const pipe of shown) {
    const layer = pipeLayer(pipe.system);
    const level = ctx.levelOf(pipe.level_id) as Level;
    const mat = lib.pipe(PIPE_COLOR_HEX[pipe.system] ?? PIPE_COLOR_HEX.cold_water, pipe.system);
    const locked = ctx.layerLocked(layer);
    const fittings = fittingsOf.get(pipe.id) ?? [];
    const pens = pensOf.get(pipe.id) ?? [];
    const sleeveLength = (p: PipePenetration): number => {
      const host = p.kind === "wall" ? (p.host_id ? wallThickness.get(p.host_id) : undefined) : p.kind === "slab" ? ctx.slabDepth(level) : roofThickness;
      return (host ?? 150) + 60;
    };
    const branchKey = fittings
      .filter((f) => f.branch_pipe_id)
      .map((f) => JSON.stringify(byId.get(f.branch_pipe_id as string)?.points ?? null))
      .join(";");
    // A run wholly under the cut is built (and cached) as a whole run.
    const cutAt = ctx.cutOf?.(level) ?? null;
    const cut = cutAt !== null && pipe.points.some((p) => p.z > cutAt) ? cutAt : null;
    const joint = joints.get(pipe.id) ?? null;
    const key = [
      "pipe",
      JSON.stringify(pipe),
      level.elevation_mm,
      JSON.stringify(fittings),
      JSON.stringify(pens.map((p) => [p, sleeveLength(p)])),
      branchKey,
      JSON.stringify(joint),
      locked,
      mat.uuid,
      sleeveMat.uuid,
      cut ?? "-",
    ].join("|");

    let group = ctx.cache?.take(key) ?? null;
    if (!group) {
      // A run wholly above the cut keeps an empty solo: the engine still
      // counts it as shown, so the cut never plays as a removal.
      const parts = buildPipeParts(pipe, level.elevation_mm, fittings, pens, sleeveLength, (id) => byId.get(id), cut, joint);
      // Clamps are galvanized like the sleeves: one mesh, one batch.
      parts.sleeves.append(parts.clamps);
      group = new THREE.Group();
      group.name = `pipe-${pipe.id}`;
      const geometries: THREE.BufferGeometry[] = [];
      const bodyGeo = parts.body.toGeometry();
      if (bodyGeo) {
        geometries.push(bodyGeo);
        const m = new THREE.Mesh(bodyGeo, mat);
        m.castShadow = true;
        m.receiveShadow = true;
        m.userData.pipe = true;
        m.userData.part = "body";
        group.add(m);
      }
      const sleeveGeo = parts.sleeves.toGeometry();
      if (sleeveGeo) {
        geometries.push(sleeveGeo);
        const m = new THREE.Mesh(sleeveGeo, sleeveMat);
        m.castShadow = true;
        m.receiveShadow = true;
        m.userData.pipe = true;
        m.userData.part = "sleeve";
        group.add(m);
      }
      tagElement(group, pipe.id, locked);
      if (ctx.cache) ctx.cache.put(key, group, geometries);
      else for (const g of geometries) kit.track(g);
    }
    // A reused solo may still be on the drawn layer from its last build.
    group.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && o.userData.pipe) o.layers.set(PIPE_PICK_LAYER);
    });
    out.solos.set(pipe.id, group);
    for (const child of group.children) {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) continue;
      if (mesh.userData.part === "sleeve") sleeveParts.push({ id: pipe.id, geometry: mesh.geometry });
      else {
        const list = bodies.get(pipe.system) ?? [];
        list.push({ id: pipe.id, geometry: mesh.geometry });
        bodies.set(pipe.system, list);
      }
    }
    if (ctx.addBounds) {
      let top = -Infinity;
      for (const p of pipe.points) top = Math.max(top, p.z);
      if (cut !== null) top = Math.min(top, cut);
      ctx.addBounds(pipe.points, level.elevation_mm, level.elevation_mm + Math.max(top, 0));
    }
  }

  for (const system of PIPE_SYSTEM_ORDER) {
    const parts = bodies.get(system);
    if (!parts || parts.length === 0) continue;
    out.batches.push(new PipeBatch(parts, lib.pipe(PIPE_COLOR_HEX[system], system), kit));
  }
  if (sleeveParts.length > 0) out.batches.push(new PipeBatch(sleeveParts, sleeveMat, kit));
  return out;
}

/** A plain run for the red ghost of a pipe an AI proposal would remove. */
export function buildPipeGhost(pipe: Pipe, floorMm: number, material: THREE.Material, kit: Kit): THREE.Mesh | null {
  const parts = buildPipeParts(pipe, floorMm, [], [], () => 0, () => undefined);
  const geo = parts.body.toGeometry();
  if (!geo) return null;
  const mesh = new THREE.Mesh(kit.track(geo), material);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 3;
  return mesh;
}
