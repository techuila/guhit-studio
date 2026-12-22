// Round tubes swept along a polyline: handrails, posts, balusters,
// downspouts and brackets. Plan mm and heights in, three.js world meters out
// through MeshData, with smooth normals round the tube so a 10-sided rail
// reads round, and mitered joints at every bend so nothing gaps or pokes
// through on the outside of a corner.

import { planToWorld, type Pt } from "./coords";
import type { MeshData, P3 } from "./meshData";

type V3 = [number, number, number];

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: V3): V3 => {
  const l = len(a);
  return l > 1e-12 ? mul(a, 1 / l) : [0, 0, 0];
};

/** `v` turned by the smallest rotation that takes unit `a` to unit `b`. */
function transport(v: V3, a: V3, b: V3): V3 {
  const k = cross(a, b);
  const s = len(k);
  const c = dot(a, b);
  if (s < 1e-9) return v;
  const kh = mul(k, 1 / s);
  return add(add(mul(v, c), mul(cross(kh, v), s)), mul(kh, dot(kh, v) * (1 - c)));
}

/** Plan-space vector (x, y, h) to a world direction. */
const worldDir = (v: V3): V3 => [v[0], v[2], -v[1]];

export interface TubeOptions {
  /** Facets round the tube, 3 or more. */
  sides?: number;
  /** A loop: the last point joins the first (pass the points without repeating the first). */
  closed?: boolean;
  /** Close the open ends with a flat cap. */
  capStart?: boolean;
  capEnd?: boolean;
  /**
   * Cut an open end in a vertical plane whose normal is this plan
   * direction, instead of square to the tube: a sloped rail ends plumb.
   */
  startCut?: Pt | null;
  endCut?: Pt | null;
}

/** Pushes one triangle with its own vertex normals, wound to face `outward` (plan space). */
function tri(md: MeshData, p: V3[], n: V3[], uv: [number, number][], outward: V3): void {
  const a = planToWorld(p[0][0], p[0][1], p[0][2]);
  let b = planToWorld(p[1][0], p[1][1], p[1][2]);
  let c = planToWorld(p[2][0], p[2][1], p[2][2]);
  let nb = n[1];
  let nc = n[2];
  let ub = uv[1];
  let uc = uv[2];
  const g = cross(sub(b, a), sub(c, a));
  if (len(g) < 1e-14) return;
  if (dot(g, worldDir(outward)) < 0) {
    [b, c] = [c, b];
    [nb, nc] = [nc, nb];
    [ub, uc] = [uc, ub];
  }
  const na = worldDir(n[0]);
  const wb = worldDir(nb);
  const wc = worldDir(nc);
  md.positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  md.normals.push(na[0], na[1], na[2], wb[0], wb[1], wb[2], wc[0], wc[1], wc[2]);
  md.uvs.push(uv[0][0], uv[0][1], ub[0], ub[1], uc[0], uc[1]);
}

/**
 * A round tube of `radius` (mm) along `path` (plan mm, heights mm) into
 * `md`. Each straight piece keeps its sides level (one facet edge on top),
 * so rails and pipes look the same from piece to piece.
 */
export function pushTube(md: MeshData, path: readonly P3[], radius: number, opts: TubeOptions = {}): void {
  const sides = Math.max(3, Math.round(opts.sides ?? 10));
  const closed = opts.closed === true;
  // Drop repeated points.
  const pts: V3[] = [];
  for (const p of path) {
    const v: V3 = [p.x, p.y, p.h];
    if (pts.length === 0 || len(sub(v, pts[pts.length - 1])) > 0.5) pts.push(v);
  }
  if (closed && pts.length > 2 && len(sub(pts[0], pts[pts.length - 1])) <= 0.5) pts.pop();
  const n = pts.length;
  if (n < 2 || !(radius > 0)) return;
  const segCount = closed ? n : n - 1;
  if (closed && n < 3) return;

  // Every piece's direction and frame: side level, w square to it and up-ish.
  const dirs: V3[] = [];
  for (let i = 0; i < segCount; i++) dirs.push(unit(sub(pts[(i + 1) % n], pts[i])));
  const sidesOf: (V3 | null)[] = dirs.map((d) => {
    const s: V3 = [d[1], -d[0], 0];
    return len(s) > 1e-6 ? unit(s) : null;
  });
  // A plumb piece borrows the side of the nearest piece that is not plumb.
  const fallback = sidesOf.find((s) => s !== null) ?? ([1, 0, 0] as V3);
  for (let i = 0; i < segCount; i++) {
    if (sidesOf[i]) continue;
    let s: V3 | null = null;
    for (let k = 1; k < segCount && !s; k++) s = sidesOf[i - k] ?? sidesOf[i + k] ?? null;
    sidesOf[i] = s ?? fallback;
  }
  const frames: { d: V3; side: V3; w: V3 }[] = [];
  for (let i = 0; i < segCount; i++) {
    const d = dirs[i];
    let side = sidesOf[i] as V3;
    // Keep the side square to the piece (a borrowed side may lean).
    side = unit(sub(side, mul(d, dot(side, d))));
    if (len(side) < 1e-6) side = unit(cross(d, [0, 1, 0]));
    // Never flip against the previous piece's side carried round the bend,
    // or the facets would cross over at the joint (a pipe that turns back
    // on itself in plan, like a downspout's kick-out at the foot).
    if (i > 0 && dot(side, transport(frames[i - 1].side, frames[i - 1].d, d)) < 0) side = mul(side, -1);
    frames.push({ d, side, w: cross(side, d) });
  }
  const angle = (k: number) => Math.PI / 2 + (2 * Math.PI * k) / sides;

  /** The ring at vertex `i`, cut by a plane through it with normal `m`, from the frame of piece `f`. */
  const ring = (i: number, f: number, m: V3): V3[] => {
    const { d, side, w } = frames[f];
    let dm = dot(d, m);
    if (Math.abs(dm) < 0.25) dm = dm < 0 ? -0.25 : 0.25;
    const out: V3[] = [];
    for (let k = 0; k < sides; k++) {
      const radial = add(mul(side, Math.cos(angle(k)) * radius), mul(w, Math.sin(angle(k)) * radius));
      const s = -dot(radial, m) / dm;
      out.push(add(add(pts[i], radial), mul(d, s)));
    }
    return out;
  };
  const cutNormal = (c: Pt | null | undefined, d: V3): V3 => {
    if (!c) return d;
    const m = unit([c.x, c.y, 0]);
    if (len(m) < 1e-6) return d;
    return dot(m, d) < 0 ? mul(m, -1) : m;
  };

  const rings: V3[][] = [];
  const normals: V3[] = [];
  for (let i = 0; i < n; i++) {
    if (!closed && i === 0) {
      normals.push(cutNormal(opts.startCut, frames[0].d));
      rings.push(ring(0, 0, normals[0]));
    } else if (!closed && i === n - 1) {
      const m = cutNormal(opts.endCut, frames[segCount - 1].d);
      normals.push(m);
      rings.push(ring(i, segCount - 1, m));
    } else {
      const fin = (i - 1 + segCount) % segCount;
      const m = unit(add(frames[fin].d, frames[i % segCount].d));
      const mm = len(m) > 1e-6 ? m : frames[fin].d;
      normals.push(mm);
      rings.push(ring(i, fin, mm));
    }
  }

  // Sides: smooth round each piece, a crease at each miter.
  let along = 0;
  for (let i = 0; i < segCount; i++) {
    const j = (i + 1) % n;
    const { side, w } = frames[i];
    const segLen = len(sub(pts[j], pts[i]));
    const u0 = along * 0.001;
    const u1 = (along + segLen) * 0.001;
    along += segLen;
    for (let k = 0; k < sides; k++) {
      const k1 = (k + 1) % sides;
      const n0 = add(mul(side, Math.cos(angle(k))), mul(w, Math.sin(angle(k))));
      const n1 = add(mul(side, Math.cos(angle(k1))), mul(w, Math.sin(angle(k1))));
      const out = unit(add(n0, n1));
      const v0 = (k * 2 * Math.PI * radius) / sides / 1000;
      const v1 = ((k + 1) * 2 * Math.PI * radius) / sides / 1000;
      const a = rings[i][k];
      const b = rings[i][k1];
      const c = rings[j][k1];
      const e = rings[j][k];
      tri(md, [a, b, c], [n0, n1, n1], [[u0, v0], [u0, v1], [u1, v1]], out);
      tri(md, [a, c, e], [n0, n1, n0], [[u0, v0], [u1, v1], [u1, v0]], out);
    }
  }

  if (closed) return;
  const cap = (r: V3[], outward: V3) => {
    const o = unit(outward);
    const uv = (p: V3): [number, number] => [p[0] * 0.001, (p[1] + p[2]) * 0.001];
    for (let k = 1; k + 1 < sides; k++) tri(md, [r[0], r[k], r[k + 1]], [o, o, o], [uv(r[0]), uv(r[k]), uv(r[k + 1])], o);
  };
  if (opts.capStart !== false) cap(rings[0], mul(normals[0], -1));
  if (opts.capEnd !== false) cap(rings[n - 1], normals[n - 1]);
}

/** Triangles `pushTube` makes, for budgets and tests. */
export function tubeTriangles(points: number, sides: number, caps: number, closed = false): number {
  const segs = closed ? points : points - 1;
  return segs * sides * 2 + caps * (sides - 2);
}
