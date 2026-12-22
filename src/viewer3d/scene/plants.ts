// Procedural garden plants for the 3D view, registered as catalog forms in
// assets.ts: a broadleaf garden tree (mango like), a clipped box hedge, a
// coconut palm, a banana plant and a bougainvillea shrub.
//
// Same local frame as every asset form: meters, x across the width, z across
// the depth, y up from the underside, centered on the footprint. Every plant
// ends up inside its w x d x h box (`Plant.finish` scales the rare overshoot
// back in), with nothing under y = 0.
//
// Leaves are faceted low-poly clusters with flat normals, not leaf cards:
// blended foliage was rejected, and an alpha-tested leaf texture would need a
// canvas, which the unit tests do not have. Depth comes from three greens per
// plant: the faces that look down and the clusters deep in the crown take the
// darkest. Fronds and banana leaves are thin blades drawn on both sides, the
// underside one shade darker.
//
// Every random choice comes from a generator seeded by the caller (the asset
// id and key), never Math.random: a rebuild draws the same plant, and two
// trees side by side still differ. Each plant stays under the 3000 triangle
// cap of assets.test.ts.

import * as THREE from "three";
import type { Kit } from "./kit";
import type { MaterialLibrary } from "./materials";

/** What a plant needs from the asset form context (assets.ts `Ctx` fits it). */
export interface PlantCtx {
  kit: Kit;
  lib: MaterialLibrary;
  g: THREE.Group;
  w: number;
  d: number;
  h: number;
  /** World y of the local origin: parts above the cutaway (`kit.cutY`) are left out. */
  baseY: number;
}

type V = [number, number, number];

const add = (a: V, b: V): V => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V, k: number): V => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V) => Math.hypot(a[0], a[1], a[2]);
const lerp = (a: V, b: V, t: number): V => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const UP: V = [0, 1, 0];
const GOLDEN = 2.399963229728653;

function norm(a: V, fallback: V = UP): V {
  const l = len(a);
  return l > 1e-9 ? mul(a, 1 / l) : fallback;
}

/** A deterministic generator in [0, 1): FNV-1a of the seed into mulberry32. */
export function seededRandom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Triangles of one material: positions and normals, local meters. */
class Soup {
  readonly pos: number[] = [];
  readonly nrm: number[] = [];
  constructor(
    readonly color: string,
    readonly rough: number,
  ) {}

  /** One triangle facing `out`; `na`, `nb`, `nc` are smooth vertex normals, else the face normal. */
  tri(a: V, b: V, c: V, out: V, na?: V, nb?: V, nc?: V): void {
    let n = cross(sub(b, a), sub(c, a));
    const l = len(n);
    if (l < 1e-10) return;
    n = mul(n, 1 / l);
    if (dot(n, out) < 0) {
      [b, c] = [c, b];
      [nb, nc] = [nc, nb];
      n = mul(n, -1);
    }
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    for (const v of [na ?? n, nb ?? n, nc ?? n]) this.nrm.push(v[0], v[1], v[2]);
  }

  /** A thin blade seen from both sides: `top` faces `up`, the underside goes to `under`. */
  static blade(top: Soup, under: Soup, a: V, b: V, c: V, up: V): void {
    top.tri(a, b, c, up);
    under.tri(a, b, c, mul(up, -1));
  }
}

/** The triangles of a plant by material, fitted into the box and added to the group on `finish`. */
class Plant {
  private soups = new Map<string, Soup>();
  constructor(readonly c: PlantCtx) {}

  soup(color: string, rough = 0.9): Soup {
    const key = `${color}|${rough}`;
    let s = this.soups.get(key);
    if (!s) {
      s = new Soup(color, rough);
      this.soups.set(key, s);
    }
    return s;
  }

  /** One mesh per material, scaled into the footprint and height, cut at the cutaway. */
  finish(): void {
    const { c } = this;
    const soups = [...this.soups.values()].filter((s) => s.pos.length > 0);
    let mx = 0;
    let mz = 0;
    let my = 0;
    for (const s of soups) {
      for (let i = 0; i < s.pos.length; i += 3) {
        mx = Math.max(mx, Math.abs(s.pos[i]));
        my = Math.max(my, s.pos[i + 1]);
        mz = Math.max(mz, Math.abs(s.pos[i + 2]));
      }
    }
    const sx = mx > c.w / 2 ? c.w / 2 / mx : 1;
    const sy = my > c.h ? c.h / my : 1;
    const sz = mz > c.d / 2 ? c.d / 2 / mz : 1;
    const limit = c.kit.cutY === null ? Infinity : c.kit.cutY - c.baseY + 1e-6;
    for (const s of soups) {
      const pos: number[] = [];
      const nrm: number[] = [];
      const uv: number[] = [];
      for (let t = 0; t < s.pos.length; t += 9) {
        let keep = true;
        for (let k = 0; k < 3; k++) if (Math.max(0, s.pos[t + k * 3 + 1] * sy) > limit) keep = false;
        if (!keep) continue;
        for (let k = 0; k < 3; k++) {
          const i = t + k * 3;
          const x = s.pos[i] * sx;
          const y = Math.max(0, s.pos[i + 1] * sy);
          const z = s.pos[i + 2] * sz;
          pos.push(x, y, z);
          const n = norm([s.nrm[i] / sx, s.nrm[i + 1] / sy, s.nrm[i + 2] / sz]);
          nrm.push(n[0], n[1], n[2]);
          uv.push(x + z, y);
        }
      }
      if (pos.length === 0) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
      geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
      geo.computeBoundingSphere();
      c.g.add(c.kit.mesh(c.kit.track(geo), c.lib.plain(s.color, s.rough)));
    }
  }
}

/**
 * A round tube along `path` with a radius per node, `sides` around, open at
 * both ends (a radius of 0 closes an end into a point). Smooth normals. The
 * ring frame is carried along the path, so a bending branch does not twist.
 * `soup` may pick the material per segment (a palm trunk's rings).
 */
function tube(soup: Soup | ((segment: number) => Soup), path: V[], radii: number[], sides: number, phase = 0): void {
  const n = path.length;
  if (n < 2) return;
  const tangents = path.map((_, i) => norm(sub(path[Math.min(i + 1, n - 1)], path[Math.max(i - 1, 0)])));
  const t0 = tangents[0];
  let u = norm(cross(t0, Math.abs(t0[1]) < 0.9 ? UP : [1, 0, 0]));
  const rings: { p: V; n: V }[][] = [];
  for (let i = 0; i < n; i++) {
    const t = tangents[i];
    if (i > 0) {
      const projected = sub(u, mul(t, dot(u, t)));
      u = len(projected) > 1e-6 ? norm(projected) : norm(cross(t, Math.abs(t[1]) < 0.9 ? UP : [1, 0, 0]));
    }
    const v = cross(t, u);
    const ring: { p: V; n: V }[] = [];
    for (let j = 0; j < sides; j++) {
      const a = phase + (2 * Math.PI * j) / sides;
      const dir = add(mul(u, Math.cos(a)), mul(v, Math.sin(a)));
      ring.push({ p: add(path[i], mul(dir, Math.max(radii[i], 0))), n: dir });
    }
    rings.push(ring);
  }
  for (let i = 0; i + 1 < n; i++) {
    const s = typeof soup === "function" ? soup(i) : soup;
    for (let j = 0; j < sides; j++) {
      const a = rings[i][j];
      const b = rings[i][(j + 1) % sides];
      const c = rings[i + 1][(j + 1) % sides];
      const d = rings[i + 1][j];
      const out = add(add(a.n, b.n), add(c.n, d.n));
      s.tri(a.p, b.p, c.p, out, a.n, b.n, c.n);
      s.tri(a.p, c.p, d.p, out, a.n, c.n, d.n);
    }
  }
}

const PHI = (1 + Math.sqrt(5)) / 2;
const ICO_V: V[] = (
  [
    [-1, PHI, 0], [1, PHI, 0], [-1, -PHI, 0], [1, -PHI, 0],
    [0, -1, PHI], [0, 1, PHI], [0, -1, -PHI], [0, 1, -PHI],
    [PHI, 0, -1], [PHI, 0, 1], [-PHI, 0, -1], [-PHI, 0, 1],
  ] as V[]
).map((v) => norm(v));
const ICO_F: [number, number, number][] = [
  [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
  [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
  [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
  [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
];

/** The box a cluster has to stay inside: half width, half depth, top and bottom. */
interface Fit {
  hx: number;
  hz: number;
  top: number;
  bottom: number;
}

/**
 * A leaf cluster: an icosahedron (20 faces) with every corner pushed in or
 * out, stretched to `r` and turned about y. Faces that look down go to
 * `under`. With `fit`, the whole cluster slides back inside the box rather
 * than being squashed.
 */
function blob(rand: () => number, top: Soup, under: Soup, center: V, r: V, rough: number, fit?: Fit): void {
  const spin = rand() * Math.PI * 2;
  const cs = Math.cos(spin);
  const sn = Math.sin(spin);
  const pts: V[] = ICO_V.map((v) => {
    const k = 1 + (rand() - 0.5) * 2 * rough;
    const x = v[0] * k * r[0];
    const z = v[2] * k * r[2];
    return [x * cs - z * sn, v[1] * k * r[1], x * sn + z * cs];
  });
  let at = center;
  if (fit) {
    const lo: V = [Infinity, Infinity, Infinity];
    const hi: V = [-Infinity, -Infinity, -Infinity];
    for (const p of pts) {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], p[k]);
        hi[k] = Math.max(hi[k], p[k]);
      }
    }
    const slide = (c: number, l: number, h: number, min: number, max: number) => {
      if (c + h > max) c = max - h;
      if (c + l < min) c = min - l;
      return c;
    };
    at = [slide(center[0], lo[0], hi[0], -fit.hx, fit.hx), slide(center[1], lo[1], hi[1], fit.bottom, fit.top), slide(center[2], lo[2], hi[2], -fit.hz, fit.hz)];
  }
  const world = pts.map((p) => add(p, at));
  for (const [i, j, k] of ICO_F) {
    const a = world[i];
    const b = world[j];
    const c = world[k];
    const out = sub(mul(add(add(a, b), c), 1 / 3), at);
    let n = cross(sub(b, a), sub(c, a));
    if (dot(n, out) < 0) n = mul(n, -1);
    (norm(n)[1] < -0.42 ? under : top).tri(a, b, c, out);
  }
}

/** Point `i` of `n` spread evenly over the unit sphere from the top down to height `yMin`. */
function spherePoint(i: number, n: number, yMin: number, turn = 0): V {
  const y = 1 - ((i + 0.5) / n) * (1 - yMin);
  const r = Math.sqrt(Math.max(0, 1 - y * y));
  const a = i * GOLDEN + turn;
  return [Math.cos(a) * r, y, Math.sin(a) * r];
}

// ------------------------------------------------------------------ tree

/** Colors of a broadleaf tree: bark and three leaf shades, darkest first. */
export interface TreePalette {
  bark: string;
  dark: string;
  mid: string;
  light: string;
}

/** A mango or acacia like garden tree: deep glossy greens. */
export const MANGO: TreePalette = { bark: "#5b4636", dark: "#24441f", mid: "#34602b", light: "#4f7f37" };
/** A jacaranda in flower: a violet crown over green inner leaves. */
export const JACARANDA: TreePalette = { bark: "#5b4636", dark: "#3d5c31", mid: "#7a5fa6", light: "#9479c4" };

/**
 * A broadleaf tree: a tapered trunk with a root flare that forks at about a
 * third of the height into three or four main branches, each with two side
 * branches, under a broad crown of some eighty leaf clusters. The crown's
 * outline wobbles and has gaps; the clusters inside it and every face that
 * looks down are the darkest green.
 */
export function plantTree(c: PlantCtx, seed: string, pal: TreePalette): void {
  const rand = seededRandom(`tree|${seed}`);
  const P = new Plant(c);
  const bark = P.soup(pal.bark, 0.95);
  const dark = P.soup(pal.dark, 0.9);
  const mid = P.soup(pal.mid, 0.85);
  const light = P.soup(pal.light, 0.8);
  const rx = c.w / 2;
  const rz = c.d / 2;
  const H = c.h;
  const crownBottom = H * 0.36;
  const ry = (H - crownBottom) / 2;
  const center: V = [(rand() - 0.5) * 0.08 * rx, crownBottom + ry, (rand() - 0.5) * 0.08 * rz];
  const trunkR = clamp(Math.min(rx, rz) * 0.075, 0.04, 0.4);
  const forkY = H * 0.3;
  const lean: V = [(rand() - 0.5) * 0.14 * rx, 0, (rand() - 0.5) * 0.14 * rz];

  // Trunk: flared at the foot, leaning a little, wobbling as it goes up.
  const fr = [0, 0.05, 0.22, 0.5, 0.78, 1];
  const trunk: V[] = fr.map((f, i) => [lean[0] * f * f + (i > 1 && i < 5 ? (rand() - 0.5) * trunkR * 0.5 : 0), forkY * f, lean[2] * f * f + (i > 1 && i < 5 ? (rand() - 0.5) * trunkR * 0.5 : 0)]);
  tube(bark, trunk, [1.6, 1.18, 1.0, 0.95, 0.9, 0.86].map((k) => k * trunkR), 7);
  const fork = trunk[trunk.length - 1];

  // Main branches leave the fork steeply and bend out into the crown, where they end hidden.
  const mains = 3 + (rand() < 0.5 ? 1 : 0);
  const a0 = rand() * Math.PI * 2;
  for (let k = 0; k < mains; k++) {
    const az = a0 + (2 * Math.PI * k) / mains + (rand() - 0.5) * 0.6;
    const reach = 0.42 + rand() * 0.2;
    const tip: V = [center[0] + Math.cos(az) * rx * reach, center[1] + (rand() * 0.5 - 0.15) * ry, center[2] + Math.sin(az) * rz * reach];
    const span = sub(tip, fork);
    const bow: V = [-span[0] * 0.14, ry * 0.12, -span[2] * 0.14];
    const p1 = add(lerp(fork, tip, 0.33), bow);
    const p2 = add(lerp(fork, tip, 0.66), mul(bow, 0.5));
    tube(bark, [fork, p1, p2, tip], [0.7, 0.52, 0.36, 0.12].map((m) => m * trunkR), 6, rand());
    // Two side branches from the second bend, out toward the crown's edge.
    for (const s of [-1, 1]) {
      const az2 = az + s * (0.55 + rand() * 0.35);
      const out = 0.62 + rand() * 0.16;
      const end: V = [center[0] + Math.cos(az2) * rx * out, center[1] + (rand() * 0.6 - 0.05) * ry, center[2] + Math.sin(az2) * rz * out];
      const mid2 = add(lerp(p2, end, 0.5), [0, ry * 0.08, 0]);
      tube(bark, [p2, mid2, end], [0.3, 0.18, 0.05].map((m) => m * trunkR), 5, rand());
    }
  }

  // The crown: clusters over a wobbling dome, flatter underneath, with gaps.
  const fit: Fit = { hx: rx, hz: rz, top: H, bottom: crownBottom * 0.85 };
  const size = Math.min(rx, rz, ry);
  const q1 = rand() * 6.28;
  const q2 = rand() * 6.28;
  const q3 = rand() * 6.28;
  const shell = 62;
  const turn = rand() * 6.28;
  for (let i = 0; i < shell; i++) {
    const u = spherePoint(i, shell, -0.55, turn);
    const az = Math.atan2(u[2], u[0]);
    const el = Math.asin(clamp(u[1], -1, 1));
    const f = 1 + 0.13 * Math.sin(3 * az + q1) * Math.cos(2 * el + q2) + 0.07 * Math.sin(5 * az + q3) + (rand() - 0.5) * 0.1;
    if (rand() < 0.1) continue;
    const k = 0.66 * f;
    const at: V = [center[0] + u[0] * rx * k, center[1] + u[1] * ry * k * (u[1] < 0 ? 0.8 : 1), center[2] + u[2] * rz * k];
    const rc = (0.24 + rand() * 0.1) * size;
    const tone = u[1] > 0.25 ? (rand() < 0.75 ? light : mid) : rand() < 0.8 ? mid : dark;
    blob(rand, tone, dark, at, [rc * (1 + rand() * 0.25), rc * (0.72 + rand() * 0.2), rc * (1 + rand() * 0.25)], 0.28, fit);
  }
  // Inner clusters fill the gaps with shade.
  const inner = 16;
  for (let i = 0; i < inner; i++) {
    const u = spherePoint(i, inner, -0.4, turn + 1);
    const at: V = [center[0] + u[0] * rx * 0.4, center[1] + u[1] * ry * 0.4, center[2] + u[2] * rz * 0.4];
    const rc = (0.3 + rand() * 0.08) * size;
    blob(rand, dark, dark, at, [rc, rc * 0.8, rc], 0.25, fit);
  }
  P.finish();
}

// ----------------------------------------------------------------- hedge

/**
 * A clipped box hedge: a leafy block on bare stems. The block is a gridded
 * box, a touch narrower at the top as a clipped hedge is, with eased top
 * edges and every corner nudged, covered in leaf clusters slid back flush
 * with its faces, so the faces read flat but leafy. Two rows of woody stems
 * show under it, standing in a strip of soil.
 */
export function plantHedge(c: PlantCtx, seed: string): void {
  const rand = seededRandom(`hedge|${seed}`);
  const P = new Plant(c);
  const dark = P.soup("#2d5126", 0.95);
  const mid = P.soup("#3c6a30", 0.9);
  const light = P.soup("#4e7c39", 0.85);
  const stem = P.soup("#5a4632", 0.95);
  const soil = P.soup("#4a3b2d", 1);
  const hw = c.w / 2;
  const hd = c.d / 2;
  const H = c.h;
  const foot = clamp(H * 0.14, 0.05, 0.22);
  const area = c.w * c.d + 2 * (c.w + c.d) * (H - foot);

  // Stems first: they set the budget left for the leaves.
  const stemScale = clamp(H / 1.2, 0.6, 1.6);
  const rows = c.d > 0.35 ? [-hd * 0.35, hd * 0.35] : [0];
  const perRow = clamp(Math.round(c.w / 0.22), 2, 18);
  for (const [r, zr] of rows.entries()) {
    for (let i = 0; i < perRow; i++) {
      const x = -hw + ((i + 0.5 + r * 0.5) / (perRow + 0.5)) * c.w + (rand() - 0.5) * (c.w / perRow) * 0.4;
      const z = zr + (rand() - 0.5) * hd * 0.2;
      const jx = (rand() - 0.5) * 0.06;
      const jz = (rand() - 0.5) * 0.04;
      tube(stem, [[x, 0, z], [x + jx, foot * 0.55, z + jz], [x + jx * 2, foot + 0.08, z + jz * 2]], [0.014, 0.011, 0.008].map((m) => m * stemScale), 4, rand());
    }
  }
  // A strip of soil under it, a centimeter proud of the ground.
  const sw = hw * 0.98;
  const sd = hd * 0.92;
  const sh = 0.012;
  soil.tri([-sw, sh, -sd], [sw, sh, -sd], [sw, sh, sd], UP);
  soil.tri([-sw, sh, -sd], [sw, sh, sd], [-sw, sh, sd], UP);
  for (const [a, b, out] of [
    [[-sw, 0, sd], [sw, 0, sd], [0, 0, 1]],
    [[sw, 0, -sd], [-sw, 0, -sd], [0, 0, -1]],
    [[sw, 0, sd], [sw, 0, -sd], [1, 0, 0]],
    [[-sw, 0, -sd], [-sw, 0, sd], [-1, 0, 0]],
  ] as [V, V, V][]) {
    soil.tri(a, b, add(b, [0, sh, 0]), out);
    soil.tri(a, add(b, [0, sh, 0]), add(a, [0, sh, 0]), out);
  }

  // The leafy block: a grid box, inset so the clusters on it reach the faces.
  const bump0 = clamp(Math.min(c.d, H - foot) * 0.16, 0.04, 0.2);
  const inset = bump0 * 0.5;
  const x0 = hw - inset;
  const z0 = hd - inset;
  const yb = foot;
  const yt = H - inset;
  const bevel = Math.min(0.05, x0 * 0.3, z0 * 0.3, (yt - yb) * 0.2);
  const nx = clamp(Math.round(c.w / 0.3), 2, 24);
  const nz = clamp(Math.round(c.d / 0.3), 1, 8);
  const nyBody = clamp(Math.round((yt - yb - bevel * 1.5) / 0.32), 1, 7);
  const xs = Array.from({ length: nx + 1 }, (_, i) => -x0 + (2 * x0 * i) / nx);
  const zs = Array.from({ length: nz + 1 }, (_, k) => -z0 + (2 * z0 * k) / nz);
  const ys = [...Array.from({ length: nyBody + 1 }, (_, j) => yb + ((yt - bevel * 1.5 - yb) * j) / nyBody), yt];
  const ph = rand() * 100;
  const noise = (p: V, k: number) => {
    const s = Math.sin(p[0] * 12.9898 + p[1] * 78.233 + p[2] * 37.719 + ph + k * 19.19) * 43758.5453;
    return s - Math.floor(s) - 0.5;
  };
  // Every corner goes through this one function of its position, so the
  // faces that share an edge share its corners exactly: no cracks.
  const shape = (p: V): V => {
    let [x, y, z] = p;
    const batter = 1 - 0.05 * clamp((y - yb) / Math.max(yt - yb, 1e-6), 0, 1);
    if (y >= yt - 1e-9) {
      if (Math.abs(x) >= x0 - 1e-9) x -= Math.sign(x) * bevel;
      if (Math.abs(z) >= z0 - 1e-9) z -= Math.sign(z) * bevel;
    }
    if (Math.abs(x) >= x0 - 1e-9 && Math.abs(z) >= z0 - 1e-9) {
      x -= Math.sign(x) * bevel * 0.4;
      z -= Math.sign(z) * bevel * 0.4;
    }
    const amp = 0.012;
    return [x * batter + noise(p, 1) * amp, y + noise(p, 2) * amp * (y > yb + 1e-6 ? 1 : 0), z * batter + noise(p, 3) * amp];
  };
  const quad = (s: Soup, a: V, b: V, cc: V, d: V, out: V) => {
    const A = shape(a);
    const B = shape(b);
    const C = shape(cc);
    const D = shape(d);
    s.tri(A, B, C, out);
    s.tri(A, C, D, out);
  };
  let core = 0;
  for (let i = 0; i < nx; i++) {
    for (let k = 0; k < nz; k++) {
      quad(mid, [xs[i], yt, zs[k]], [xs[i + 1], yt, zs[k]], [xs[i + 1], yt, zs[k + 1]], [xs[i], yt, zs[k + 1]], UP);
      core += 2;
    }
  }
  for (let j = 0; j + 1 < ys.length; j++) {
    for (let i = 0; i < nx; i++) {
      for (const s of [-1, 1]) quad(mid, [xs[i], ys[j], s * z0], [xs[i + 1], ys[j], s * z0], [xs[i + 1], ys[j + 1], s * z0], [xs[i], ys[j + 1], s * z0], [0, 0, s]);
      core += 4;
    }
    for (let k = 0; k < nz; k++) {
      for (const s of [-1, 1]) quad(mid, [s * x0, ys[j], zs[k]], [s * x0, ys[j], zs[k + 1]], [s * x0, ys[j + 1], zs[k + 1]], [s * x0, ys[j + 1], zs[k]], [s, 0, 0]);
      core += 4;
    }
  }
  quad(dark, [-x0, yb, -z0], [x0, yb, -z0], [x0, yb, z0], [-x0, yb, z0], [0, -1, 0]);
  core += 2;

  // Leaf clusters over the faces, as many as the triangle budget allows.
  const used = core + rows.length * perRow * 16 + 10;
  const count = clamp(Math.floor((2850 - used) / 20), 8, 90);
  const bump = clamp(Math.max(bump0, Math.sqrt((area * 0.8) / (count * Math.PI))), 0.04, Math.min(c.d, H - foot) * 0.35);
  const fit: Fit = { hx: hw, hz: hd, top: H, bottom: foot - 0.02 };
  const faces: { w: number; at: () => V; n: V }[] = [
    { w: c.w * c.d, at: () => [(rand() * 2 - 1) * x0, yt, (rand() * 2 - 1) * z0], n: UP },
    ...[-1, 1].map((s) => ({ w: c.w * (H - foot), at: (): V => [(rand() * 2 - 1) * x0, yb + rand() * (yt - yb), s * z0], n: [0, 0, s] as V })),
    ...[-1, 1].map((s) => ({ w: c.d * (H - foot), at: (): V => [s * x0, yb + rand() * (yt - yb), (rand() * 2 - 1) * z0], n: [s, 0, 0] as V })),
  ];
  const total = faces.reduce((n, f) => n + f.w, 0);
  for (let i = 0; i < count; i++) {
    let pick = rand() * total;
    let face = faces[0];
    for (const f of faces) {
      face = f;
      pick -= f.w;
      if (pick <= 0) break;
    }
    const at = add(face.at(), mul(face.n, bump * 0.15));
    const r: V = [bump, bump, bump].map((v, k) => (face.n[k] !== 0 ? v * 0.6 : v * (0.85 + rand() * 0.3))) as V;
    const tone = face.n[1] > 0 ? (rand() < 0.6 ? light : mid) : rand() < 0.3 ? light : mid;
    blob(rand, tone, dark, at, r, 0.3, fit);
  }
  P.finish();
}

// ------------------------------------------------------------------ palm

/**
 * A coconut palm: a slender ringed trunk with a swollen foot that leans out
 * and curves back up, a green crownshaft with a cluster of coconuts, and a
 * crown of arching fronds with drooping leaflets on both sides of each
 * rachis; two old fronds hang brown along the trunk.
 */
export function plantPalm(c: PlantCtx, seed: string): void {
  const rand = seededRandom(`palm|${seed}`);
  const P = new Plant(c);
  const trunkS = P.soup("#8b7d6b", 0.95);
  const ringS = P.soup("#5e5346", 0.95);
  const shaft = P.soup("#6d7a3a", 0.85);
  const leafTop = P.soup("#5e8b2d", 0.8);
  const leafUnder = P.soup("#3e6420", 0.9);
  const rachisS = P.soup("#a49a55", 0.85);
  const deadTop = P.soup("#8c6c3c", 0.95);
  const deadUnder = P.soup("#6b5131", 0.95);
  const nut = P.soup("#6f8a2c", 0.6);
  const nutOld = P.soup("#8b6a34", 0.8);
  const rMin = Math.min(c.w, c.d) / 2;
  const H = c.h;
  const trunkTop = H * 0.78;
  const az0 = rand() * Math.PI * 2;
  const leanAmt = rMin * 0.2;
  const leanDir: V = [Math.cos(az0), 0, Math.sin(az0)];
  const rBase = clamp(rMin * 0.09, 0.06, 0.3);
  const rTop = rBase * 0.7;
  const at = (t: number): V => add(mul(leanDir, leanAmt * (2 * t - t * t)), [0, t * trunkTop, 0]);
  const rad = (t: number) => rTop + (rBase - rTop) * (1 - t) ** 2 + (t < 0.08 ? rBase * 0.4 * (1 - t / 0.08) : 0);

  // The ringed trunk: each leaf scar a short band a little proud of the trunk above it.
  const rings = 16;
  const path: V[] = [];
  const radii: number[] = [];
  for (let k = 0; k < rings; k++) {
    const t = k / rings;
    path.push(at(t));
    radii.push(rad(t) * 1.07);
    const t2 = t + 0.18 / rings;
    path.push(at(t2));
    radii.push(rad(t2));
  }
  path.push(at(1));
  radii.push(rTop);
  tube((i) => (i % 2 === 0 ? ringS : trunkS), path, radii, 7);

  // The crownshaft and coconuts under the fronds.
  const top = at(1);
  tube(shaft, [add(top, [0, -0.05, 0]), add(top, [0, 0.22, 0]), add(top, [0, 0.42, 0])], [rTop * 1.05, rTop * 1.25, rTop * 0.6], 7);
  const nutR = 0.1 * clamp(rMin / 2, 0.5, 1.3);
  for (let k = 0; k < 7; k++) {
    const a = (k / 7) * Math.PI * 2 + rand() * 0.5;
    const off = rTop * 1.2 + nutR * 0.8;
    const p = add(top, [Math.cos(a) * off, 0.02 + rand() * 0.16, Math.sin(a) * off]);
    blob(rand, k === 3 ? nutOld : nut, nutOld, p, [nutR, nutR * 1.1, nutR], 0.12);
  }

  // Fronds: arching, the leaflets hang on both sides, longest mid frond.
  const origin = add(top, [0, 0.36, 0]);
  const reach0 = rMin * 0.92 - leanAmt * 0.5;
  const fronds = 14;
  for (let i = 0; i < fronds; i++) {
    const dead = i >= fronds - 2;
    const az = i * GOLDEN + rand() * 0.3;
    const dir: V = [Math.cos(az), 0, Math.sin(az)];
    const reach = dead ? reach0 * 0.3 : reach0 * (0.85 + rand() * 0.15);
    const alpha = ((5 + ((i * 7) % 12) * 5 + rand() * 6) * Math.PI) / 180;
    const k1 = Math.tan(alpha);
    const k2 = k1 + 0.55;
    const nodes = 8;
    const rachis: V[] = [];
    for (let k = 0; k < nodes; k++) {
      const s = k / (nodes - 1);
      const p = dead ? add(origin, [dir[0] * reach * s * (1.2 - 0.2 * s), -reach0 * 0.9 * s, dir[2] * reach * s * (1.2 - 0.2 * s)]) : add(origin, add(mul(dir, reach * s), [0, reach * (k1 * s - k2 * s * s), 0]));
      rachis.push(p);
    }
    tube(dead ? deadUnder : rachisS, rachis, rachis.map((_, k) => (0.035 - 0.027 * (k / (nodes - 1))) * clamp(rMin / 2, 0.6, 1.4)), 3, rand());
    const top2 = dead ? deadTop : leafTop;
    const under = dead ? deadUnder : leafUnder;
    const lmax = (dead ? 0.3 : 0.42) * Math.max(reach, reach0 * 0.5);
    const beta = ((dead ? 70 : 25 + rand() * 12) * Math.PI) / 180;
    for (let k = 1; k < nodes; k++) {
      const s = k / (nodes - 1);
      const t = norm(sub(rachis[Math.min(k + 1, nodes - 1)], rachis[k - 1]));
      const side = norm(cross(t, UP), norm(cross(t, dir)));
      const up = norm(cross(side, t));
      const ll = lmax * Math.pow(Math.sin(Math.PI * Math.min(0.97, 0.15 + s * 0.85)), 0.5);
      for (const sg of [-1, 1]) {
        for (const m of [0, 0.33, 0.66]) {
          const b0 = lerp(rachis[k - 1], rachis[k], m);
          const b1 = lerp(rachis[k - 1], rachis[k], m + 0.22);
          const ld = norm(add(add(mul(side, sg * Math.cos(beta)), mul(up, -Math.sin(beta))), mul(t, 0.45)));
          Soup.blade(top2, under, b0, b1, add(b0, mul(ld, ll * (0.85 + rand() * 0.3))), up);
        }
      }
    }
  }
  P.finish();
}

// ---------------------------------------------------------------- banana

/**
 * A banana plant: a green pseudostem with two suckers at its foot, a crown of
 * long paddle leaves that arch and droop, their blades folded a little along
 * the midrib and torn here and there, one old leaf hanging brown, and a
 * bunch of green fingers under a purple bud on a curving stalk.
 */
export function plantBanana(c: PlantCtx, seed: string): void {
  const rand = seededRandom(`banana|${seed}`);
  const P = new Plant(c);
  const stemS = P.soup("#6e7b3e", 0.85);
  const leafTop = P.soup("#5b9a38", 0.65);
  const leafUnder = P.soup("#467a2e", 0.8);
  const midrib = P.soup("#a7b86c", 0.7);
  const deadTop = P.soup("#8f7b45", 0.95);
  const deadUnder = P.soup("#6f5f36", 0.95);
  const fruit = P.soup("#7c9a2e", 0.55);
  const bud = P.soup("#5e2340", 0.6);
  const rMin = Math.min(c.w, c.d) / 2;
  const H = c.h;
  const stemH = clamp(H - rMin * 1.25, H * 0.35, H * 0.7);
  const rB = clamp(rMin * 0.11, 0.04, 0.25);

  tube(stemS, [[0, 0, 0], [0, stemH * 0.35, 0], [0.01, stemH * 0.7, 0], [0, stemH, 0]], [rB * 1.2, rB, rB * 0.85, rB * 0.72], 8);

  /** One leaf from `o` toward azimuth `az`, rising at `alpha`. */
  const leaf = (o: V, az: number, alpha: number, reach: number, dead: boolean, tear: number) => {
    const dir: V = [Math.cos(az), 0, Math.sin(az)];
    const k1 = Math.tan(alpha);
    const k2 = k1 * 0.5 + 0.55;
    const nodes = 12;
    const rib: V[] = [];
    for (let k = 0; k < nodes; k++) {
      const s = k / (nodes - 1);
      rib.push(dead ? add(o, [dir[0] * reach * 0.3 * s, -reach * 0.85 * s, dir[2] * reach * 0.3 * s]) : add(o, add(mul(dir, reach * s), [0, reach * (k1 * s - k2 * s * s), 0])));
    }
    const scale = clamp(reach / 0.9, 0.3, 1.6);
    tube(dead ? deadUnder : midrib, rib, rib.map((_, k) => (0.028 - 0.022 * (k / (nodes - 1))) * scale), 3, rand());
    const top = dead ? deadTop : leafTop;
    const under = dead ? deadUnder : leafUnder;
    const half = reach * 0.15;
    const fold = ((dead ? 60 : 14) * Math.PI) / 180;
    const edges: [V[], V[]] = [[], []];
    const ups: V[] = [];
    for (let k = 0; k < nodes; k++) {
      const s = k / (nodes - 1);
      const t = norm(sub(rib[Math.min(k + 1, nodes - 1)], rib[Math.max(k - 1, 0)]));
      const side = norm(cross(t, UP), norm(cross(t, dir)));
      const up = norm(cross(side, t));
      ups.push(up);
      const hw = s < 0.2 ? 0 : half * Math.pow(Math.sin((Math.PI * (s - 0.2)) / 0.8), 0.6);
      for (const [n, sg] of [[0, -1], [1, 1]] as const) {
        edges[n].push(add(add(add(rib[k], mul(side, sg * hw * Math.cos(fold))), mul(up, -hw * Math.sin(fold))), mul(t, (rand() - 0.5) * 0.04 * scale)));
      }
    }
    for (let k = 2; k + 1 < nodes; k++) {
      for (const n of [0, 1]) {
        if (rand() < tear) continue;
        const up = norm(add(ups[k], ups[k + 1]));
        Soup.blade(top, under, rib[k], rib[k + 1], edges[n][k + 1], up);
        Soup.blade(top, under, rib[k], edges[n][k + 1], edges[n][k], up);
      }
    }
  };

  // The crown of leaves, the youngest standing up, the oldest hanging.
  const crown: V = [0.01, stemH * 0.97, 0];
  const leaves = 8;
  const a0 = rand() * Math.PI * 2;
  for (let i = 0; i < leaves; i++) {
    const dead = i === leaves - 1;
    const az = a0 + i * GOLDEN + (rand() - 0.5) * 0.3;
    const alpha = ((76 - (i / (leaves - 1)) * 58 + (rand() - 0.5) * 10) * Math.PI) / 180;
    leaf(crown, az, alpha, rMin * (0.82 + rand() * 0.16), dead, i < 3 ? 0.06 : 0.2);
  }
  // Suckers at the foot, each a short stem with two small leaves.
  for (let s = 0; s < 2; s++) {
    const az = a0 + Math.PI * (0.6 + s * 0.9) + rand() * 0.4;
    const base: V = [Math.cos(az) * rMin * 0.32, 0, Math.sin(az) * rMin * 0.32];
    const hh = H * (0.12 + rand() * 0.06);
    tube(stemS, [base, add(base, [0, hh, 0])], [rB * 0.5, rB * 0.35], 6);
    for (let k = 0; k < 2; k++) leaf(add(base, [0, hh, 0]), az + (k - 0.5) * 1.4, (55 * Math.PI) / 180, rMin * 0.3, false, 0);
  }
  // The bunch: a stalk bending out and down, hands of fingers, the bud at its end.
  const bAz = a0 + Math.PI * 0.35;
  const bd: V = [Math.cos(bAz), 0, Math.sin(bAz)];
  const s0 = add(crown, mul(bd, rB * 0.6));
  const stalk: V[] = [s0, add(s0, add(mul(bd, rMin * 0.18), [0, 0.08, 0])), add(s0, add(mul(bd, rMin * 0.28), [0, -0.12, 0])), add(s0, add(mul(bd, rMin * 0.3), [0, -H * 0.2, 0]))];
  tube(stemS, stalk, [0.025, 0.022, 0.02, 0.016], 4, rand());
  const fr = clamp(rMin * 0.035, 0.02, 0.06);
  for (let hnd = 0; hnd < 3; hnd++) {
    const p = lerp(stalk[2], stalk[3], 0.15 + hnd * 0.25);
    for (let f = 0; f < 4; f++) {
      const a = (f / 4) * Math.PI * 2 + hnd * 0.7;
      blob(rand, fruit, fruit, add(p, [Math.cos(a) * fr * 1.8, 0, Math.sin(a) * fr * 1.8]), [fr, fr * 2.2, fr], 0.1);
    }
  }
  blob(rand, bud, bud, add(stalk[3], [0, -fr * 2, 0]), [fr * 1.5, fr * 3, fr * 1.5], 0.08);
  P.finish();
}

// ---------------------------------------------------------- bougainvillea

/**
 * A bougainvillea: a mounded shrub on a few woody stems, a dome of dark and
 * mid green leaf clusters, and bracts in two magentas scattered over the top
 * and the outside, darker where they look down.
 */
export function plantShrub(c: PlantCtx, seed: string): void {
  const rand = seededRandom(`shrub|${seed}`);
  const P = new Plant(c);
  const stem = P.soup("#5d4934", 0.95);
  const dark = P.soup("#2b4f25", 0.9);
  const mid = P.soup("#3b6a2f", 0.85);
  const light = P.soup("#4f7f3a", 0.8);
  const bloom = P.soup("#c42a7c", 0.6);
  const bloom2 = P.soup("#de5aa2", 0.6);
  const bloomUnder = P.soup("#8e1f5a", 0.7);
  const rx = c.w / 2;
  const rz = c.d / 2;
  const H = c.h;
  const center: V = [0, H * 0.5, 0];
  const ex = rx * 0.62;
  const ey = H * 0.38;
  const ez = rz * 0.62;
  const size = Math.min(rx, rz, H / 2);
  const fit: Fit = { hx: rx, hz: rz, top: H, bottom: 0.03 };

  const ss = clamp(H / 1.5, 0.5, 1.6);
  const a0 = rand() * Math.PI * 2;
  for (let k = 0; k < 6; k++) {
    const a = a0 + (k / 6) * Math.PI * 2 + (rand() - 0.5) * 0.5;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    tube(stem, [[ca * 0.03, 0, sa * 0.03], [ca * ex * 0.3, H * 0.28, sa * ez * 0.3], [ca * ex * 0.55, H * 0.5, sa * ez * 0.55]], [0.025, 0.016, 0.008].map((m) => m * ss), 5, rand());
  }
  const p1 = rand() * 6.28;
  const p2 = rand() * 6.28;
  const shell = 38;
  const turn = rand() * 6.28;
  for (let i = 0; i < shell; i++) {
    const u = spherePoint(i, shell, -0.75, turn);
    const az = Math.atan2(u[2], u[0]);
    const f = 1 + 0.12 * Math.sin(3 * az + p1) * Math.cos(2 * u[1] + p2) + (rand() - 0.5) * 0.12;
    const at: V = [center[0] + u[0] * ex * f, center[1] + u[1] * ey * f, center[2] + u[2] * ez * f];
    const rc = (0.22 + rand() * 0.08) * size;
    blob(rand, u[1] > 0 ? (rand() < 0.6 ? mid : light) : rand() < 0.6 ? mid : dark, dark, at, [rc, rc * 0.8, rc], 0.3, fit);
  }
  for (let i = 0; i < 10; i++) {
    const u = spherePoint(i, 10, -0.3, turn + 2);
    const rc = 0.3 * size;
    blob(rand, dark, dark, [center[0] + u[0] * ex * 0.4, center[1] + u[1] * ey * 0.4, center[2] + u[2] * ez * 0.4], [rc, rc * 0.8, rc], 0.25, fit);
  }
  // Bracts sit on the outside, most of them on the top half.
  const blooms = 40;
  for (let i = 0; i < blooms; i++) {
    const u = spherePoint(i, blooms, -0.35, turn + 0.5);
    const f = 1.12 + (rand() - 0.5) * 0.12;
    const at: V = [center[0] + u[0] * ex * f, center[1] + u[1] * ey * f + 0.04 * H, center[2] + u[2] * ez * f];
    const fr = (0.1 + rand() * 0.05) * size;
    blob(rand, rand() < 0.6 ? bloom : bloom2, bloomUnder, at, [fr, fr * 0.6, fr], 0.35, fit);
  }
  P.finish();
}
