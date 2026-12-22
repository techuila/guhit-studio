import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { DocState, Element, Pipe, PipeNetwork } from "../../contract/bindings";
import { PIPE_COLOR_HEX, PIPE_COLOR_VAR, PIPE_SYSTEM_ORDER } from "../../contract/pipes";
import fixture from "../../../fixtures/sample-bungalow.docstate.json";
import { tracePipesOnce } from "../render/renderScene";
import { BuildCache } from "./buildCache";
import { buildScene, CUTAWAY_MM } from "./buildScene";
import { buildExportGroup } from "./exportScene";
import { MaterialLibrary } from "./materials";
import { buildPipeParts, cutRun, GeoBuf, PIPE_PICK_LAYER, pipeJoints, pipeTopMm, pipeWorldPoints } from "./pipes";

const base = fixture as unknown as DocState;
const LEVEL = base.project.levels[0].id;

const cold: Pipe = {
  id: "pipe-cold",
  level_id: LEVEL,
  system: "cold_water",
  material: "ppr",
  diameter_mm: 20,
  name: "Kitchen supply",
  points: [
    { x: 500, y: 3000, z: 300 },
    { x: 4500, y: 3000, z: 300 },
    { x: 4500, y: 3000, z: 1100 },
  ],
};
const branch: Pipe = {
  id: "pipe-branch",
  level_id: LEVEL,
  system: "cold_water",
  material: "ppr",
  diameter_mm: 20,
  name: "",
  points: [
    { x: 2000, y: 3000, z: 300 },
    { x: 2000, y: 4000, z: 300 },
  ],
};
const drain: Pipe = {
  id: "pipe-drain",
  level_id: LEVEL,
  system: "drainage",
  material: "upvc",
  diameter_mm: 100,
  name: "Building drain",
  points: [
    { x: 1000, y: 5000, z: 200 },
    { x: 1000, y: 5000, z: -300 },
    { x: 7000, y: 5000, z: -400 },
  ],
};

const network: PipeNetwork = {
  fittings: [
    { kind: "elbow", pipe_id: cold.id, branch_pipe_id: null, level_id: LEVEL, position: { x: 4500, y: 3000, z: 300 }, diameter_mm: 20, angle_deg: 90 },
    { kind: "tee", pipe_id: cold.id, branch_pipe_id: branch.id, level_id: LEVEL, position: { x: 2000, y: 3000, z: 300 }, diameter_mm: 20, angle_deg: 90 },
  ],
  penetrations: [
    { kind: "slab", pipe_id: drain.id, host_id: null, level_id: LEVEL, position: { x: 1000, y: 5000, z: -75 }, direction: { x: 0, y: 0, z: -1 }, diameter_mm: 100 },
  ],
  takeoff: [],
  total_length_m: 0,
  elbow_count: 1,
  tee_count: 1,
  sleeve_count: 1,
};

function withPipes(patch?: (d: DocState) => void): DocState {
  const d = structuredClone(base);
  d.project.elements.push(...([cold, branch, drain].map((p) => ({ kind: "pipe", ...p })) as Element[]));
  d.derived.pipes = structuredClone(network);
  patch?.(d);
  return d;
}

function tris(g: { triangleCount: number }): number {
  return g.triangleCount;
}

describe("pipe colors", () => {
  it("mirror the four pipe tokens in tokens.css", async () => {
    // Read from disk: vitest hands CSS imports back empty. No `@types/node`
    // in this project, so Node's fs comes in untyped.
    const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as { readFileSync(path: URL, encoding: string): string };
    const tokens = fs.readFileSync(new URL("../../styles/tokens.css", import.meta.url), "utf8");
    for (const system of PIPE_SYSTEM_ORDER) {
      const m = new RegExp(`${PIPE_COLOR_VAR[system]}:\\s*(#[0-9a-fA-F]{6})`).exec(tokens);
      expect(m, PIPE_COLOR_VAR[system]).not.toBeNull();
      expect(PIPE_COLOR_HEX[system].toLowerCase()).toBe(m![1].toLowerCase());
    }
  });
});

/** Triangles whose winding faces away from their vertex normals: inside out. */
function insideOut(b: GeoBuf): number {
  let bad = 0;
  const p = b.positions;
  const n = b.normals;
  for (let t = 0; t < b.indices.length; t += 3) {
    const [i, j, k] = [b.indices[t] * 3, b.indices[t + 1] * 3, b.indices[t + 2] * 3];
    const e1 = [p[j] - p[i], p[j + 1] - p[i + 1], p[j + 2] - p[i + 2]];
    const e2 = [p[k] - p[i], p[k + 1] - p[i + 1], p[k + 2] - p[i + 2]];
    const f = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    if (Math.hypot(f[0], f[1], f[2]) < 1e-14) continue;
    const s = [0, 1, 2].map((a) => n[i + a] + n[j + a] + n[k + a]);
    if (f[0] * s[0] + f[1] * s[1] + f[2] * s[2] <= 0) bad++;
  }
  return bad;
}

/** World vertices of a buffer, as [x, y, z]. */
function verts(b: GeoBuf): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = 0; i < b.positions.length; i += 3) out.push([b.positions[i], b.positions[i + 1], b.positions[i + 2]]);
  return out;
}

/** Centers of the clamps, in order: each clamp is a tube and two rings, 6 x 12 vertices. */
function clampCenters(b: GeoBuf, per = 72): [number, number, number][] {
  const v = verts(b);
  const out: [number, number, number][] = [];
  for (let i = 0; i < v.length; i += per) {
    const c = [0, 0, 0];
    for (let k = i; k < i + per; k++) for (let a = 0; a < 3; a++) c[a] += v[k][a] / per;
    out.push(c as [number, number, number]);
  }
  return out;
}

describe("buildPipeParts", () => {
  const none = () => undefined;
  const straight = { ...cold, points: cold.points.slice(0, 2) };

  it("draws a straight run as a tube with a cap on each free end, flush with the end points", () => {
    const { body, sleeves } = buildPipeParts(straight, 0, [], [], () => 0, none);
    // 12 sides: 24 triangles of tube; a cap is a ring onto the pipe, a
    // collar, a chamfer and a top: 24 + 24 + 24 + 12.
    expect(body.count("cap")).toBe(2);
    expect(tris(body)).toBe(24 + 2 * 84);
    expect(tris(sleeves)).toBe(0);
    const xs = body.positions.filter((_, i) => i % 3 === 0);
    expect(Math.min(...xs)).toBeCloseTo(0.5, 9);
    expect(Math.max(...xs)).toBeCloseTo(4.5, 9);
  });

  it("sits at the level elevation plus the height above the floor", () => {
    const { body } = buildPipeParts(straight, 3000, [], [], () => 0, none);
    const ys = body.positions.filter((_, i) => i % 3 === 1);
    // The caps are the widest part: a socket of 1.22 x the pipe radius plus 0.8 mm.
    const rc = 0.01 * 1.22 + 0.0008;
    expect(Math.min(...ys)).toBeCloseTo(3.3 - rc, 6);
    expect(Math.max(...ys)).toBeCloseTo(3.3 + rc, 6);
  });

  it("sweeps a bend as an elbow with a socket hub at each end, and no ball", () => {
    const flat = buildPipeParts(straight, 0, [], [], () => 0, none);
    const bent = buildPipeParts(cold, 0, [], [], () => 0, none);
    expect(bent.body.count("elbow")).toBe(1);
    expect(bent.body.count("hub")).toBe(2);
    expect(bent.body.count("sphere")).toBe(0);
    // One more tube; the elbow is 4 swept steps (96) and two hubs (2 x 48).
    const elbow = tris(bent.body) - tris(flat.body) - 24;
    expect(elbow).toBe(96 + 96);
    expect(elbow).toBeLessThan(200);
    // Swept, not mitred or balled: the outside of the corner is rounded off.
    // Along the outer bisector nothing reaches past the corner by half a
    // radius; a ball would by 1.12 radii.
    const corner = [4.5, 0.3, -3.0];
    const o = [Math.SQRT1_2, -Math.SQRT1_2, 0];
    const reach = Math.max(...verts(bent.body).map((v) => (v[0] - corner[0]) * o[0] + (v[1] - corner[1]) * o[1] + (v[2] - corner[2]) * o[2]));
    expect(reach).toBeGreaterThan(0);
    expect(reach).toBeLessThan(0.005);
  });

  it("meets each hub ring on ring with the elbow body, so no slit shows", () => {
    const bent = buildPipeParts(cold, 0, [], [], () => 0, none);
    const rh = 0.01 * 1.22 + 0.0008;
    // A 90 degree bend of a 20 mm pipe at 1 x the diameter reaches 20 mm along each leg.
    const rings = [
      verts(bent.body).filter((v) => Math.abs(v[0] - 4.48) < 1e-9 && Math.abs(Math.hypot(v[1] - 0.3, v[2] + 3) - rh) < 1e-9),
      verts(bent.body).filter((v) => Math.abs(v[1] - 0.32) < 1e-9 && Math.abs(Math.hypot(v[0] - 4.5, v[2] + 3) - rh) < 1e-9),
    ];
    for (const ring of rings) {
      // The body's end ring and the hub's ring: 12 points each, the same 12.
      expect(ring).toHaveLength(24);
      const distinct = ring.filter((v, i) => ring.findIndex((u) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]) < 1e-9) === i);
      expect(distinct).toHaveLength(12);
    }
  });

  it("bends coiled pipe smoothly, with no hubs", () => {
    const copper: Pipe = { ...cold, id: "line", system: "refrigerant", material: "copper", diameter_mm: 9.52 };
    const bent = buildPipeParts(copper, 0, [], [], () => 0, none);
    expect(bent.body.count("elbow")).toBe(1);
    expect(bent.body.count("hub")).toBe(0);
    expect(bent.body.count("coupling")).toBe(0);
    expect(insideOut(bent.body)).toBe(0);
  });

  it("joins a tee with a socket hub on each of its three ports", () => {
    const plain = buildPipeParts(cold, 0, [], [], () => 0, none);
    const withTee = buildPipeParts(cold, 0, [network.fittings[1]], [], () => 0, (id) => (id === branch.id ? branch : undefined));
    expect(withTee.body.count("tee")).toBe(1);
    expect(withTee.body.count("hub") - plain.body.count("hub")).toBe(3);
    expect(withTee.body.count("sphere")).toBe(0);
    // A body through the run and an arm to the branch (24 each), three hubs
    // with their shoulders (3 x 72).
    expect(tris(withTee.body) - tris(plain.body)).toBe(24 + 24 + 3 * 72);
  });

  it("makes two branches at one point a cross", () => {
    const south: Pipe = { ...branch, id: "pipe-south", points: [{ x: 2000, y: 3000, z: 300 }, { x: 2000, y: 2000, z: 300 }] };
    const tees = [network.fittings[1], { ...network.fittings[1], branch_pipe_id: south.id }];
    const parts = buildPipeParts(cold, 0, tees, [], () => 0, (id) => (id === branch.id ? branch : id === south.id ? south : undefined));
    expect(parts.body.count("cross")).toBe(1);
    expect(parts.body.count("tee")).toBe(0);
    // Two hubs at the bend, four on the cross.
    expect(parts.body.count("hub")).toBe(2 + 4);
  });

  it("puts a sleeve at a penetration", () => {
    const sleeved = buildPipeParts(drain, 0, [], network.penetrations, () => 210, none);
    // 16 sides for a 100 mm pipe: a tube and two end rings.
    expect(tris(sleeved.sleeves)).toBe(32 + 32 + 32);
    const ys = sleeved.sleeves.positions.filter((_, i) => i % 3 === 1);
    // The sleeve is 210 mm long, centered on the crossing.
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(0.21, 4);
  });

  it("clamps a straight about every 1.2 m and couples it at the stock length", () => {
    const vent: Pipe = { ...cold, id: "vent", system: "vent", material: "upvc", diameter_mm: 50, points: [{ x: 0, y: 0, z: 2400 }, { x: 7000, y: 0, z: 2400 }] };
    const { body, clamps } = buildPipeParts(vent, 0, [], [], () => 0, none);
    // uPVC comes in 3 m lengths: couplings at 3 m and 6 m.
    expect(body.count("coupling")).toBe(2);
    expect(clamps.count("clamp")).toBe(5);
    expect(tris(clamps)).toBe(5 * 72);
    const xs = clampCenters(clamps).map((c) => c[0]);
    for (let i = 1; i < xs.length; i++) {
      expect(xs[i] - xs[i - 1]).toBeGreaterThan(0.9);
      expect(xs[i] - xs[i - 1]).toBeLessThanOrEqual(1.2 + 1e-6);
    }
    expect(xs[0]).toBeLessThanOrEqual(1.2);
    expect(7 - xs[xs.length - 1]).toBeLessThanOrEqual(1.2);
    // The 4 m cold run: PPR comes in 4 m lengths, so no coupling; 3 clamps.
    const c = buildPipeParts(straight, 0, [], [], () => 0, none);
    expect(c.body.count("coupling")).toBe(0);
    expect(clampCenters(c.clamps).map((p) => Math.round(p[0] * 100) / 100)).toEqual([1.5, 2.5, 3.5]);
    // Coiled copper has no couplings.
    const line: Pipe = { ...vent, system: "refrigerant", material: "copper", diameter_mm: 9.52 };
    expect(buildPipeParts(line, 0, [], [], () => 0, none).body.count("coupling")).toBe(0);
  });

  it("puts no clamps on a run buried under the floor", () => {
    // The drain's long leg runs 300 to 400 mm under the slab; its riser is under 1.2 m.
    expect(tris(buildPipeParts(drain, 0, [], [], () => 0, none).clamps)).toBe(0);
  });

  it("never turns a face inside out", () => {
    const south: Pipe = { ...branch, id: "pipe-south", points: [{ x: 2000, y: 3000, z: 300 }, { x: 2000, y: 2000, z: 300 }] };
    const builds = [
      buildPipeParts(cold, 0, [network.fittings[1], { ...network.fittings[1], branch_pipe_id: south.id }], [], () => 0, (id) => (id === branch.id ? branch : south)),
      buildPipeParts(drain, 0, [], network.penetrations, () => 210, none),
      buildPipeParts({ ...cold, points: [...cold.points, { x: 3000, y: 4500, z: 1100 }] }, 0, [], [], () => 0, none),
      buildPipeParts({ ...cold, system: "refrigerant", material: "copper", diameter_mm: 9.52 }, 0, [], [], () => 0, none),
    ];
    for (const b of builds) {
      expect(insideOut(b.body)).toBe(0);
      expect(insideOut(b.sleeves)).toBe(0);
      expect(insideOut(b.clamps)).toBe(0);
    }
  });
});

describe("pipe joints", () => {
  const none = () => undefined;
  const floor0 = () => 0;
  const a: Pipe = { ...cold, id: "a", points: [{ x: 0, y: 0, z: 300 }, { x: 2000, y: 0, z: 300 }] };
  const b: Pipe = { ...cold, id: "b", points: [{ x: 2000, y: 0, z: 300 }, { x: 2000, y: 2000, z: 300 }] };

  it("finds what meets each end and the branches at each tee", () => {
    const fittings = (id: string) => network.fittings.filter((f) => f.pipe_id === id);
    const joints = pipeJoints([cold, branch, drain], floor0, fittings);
    // The branch rests on the cold run's body at the tee; its other end is free.
    expect(joints.get(branch.id)!.start).toMatchObject({ dir: null });
    expect(joints.get(branch.id)!.end).toBeNull();
    expect(joints.get(cold.id)!.start).toBeNull();
    expect(joints.get(cold.id)!.end).toBeNull();
    // Drainage never joins cold water.
    expect(joints.get(drain.id)!.start).toBeNull();
    // By fitting: the elbow has no ports, the tee has the branch, leaving north.
    expect(joints.get(cold.id)!.ports).toEqual([null, [{ dir: { x: 0, y: 1, z: 0 }, diameterMm: 20 }]]);
    // Two ends meeting: each sees the other leaving the shared point.
    const ab = pipeJoints([a, b], floor0, () => []);
    expect(ab.get("a")!.end).toMatchObject({ dir: { x: 0, y: 1, z: 0 }, segmentMm: 2000, system: "cold_water" });
    expect(ab.get("b")!.start).toMatchObject({ dir: { x: -1, y: 0, z: 0 }, segmentMm: 2000 });
  });

  it("draws one elbow over two runs meeting at an angle, halves meeting with no crack", () => {
    const ab = pipeJoints([a, b], floor0, () => []);
    const pa = buildPipeParts(a, 0, [], [], () => 0, none, null, ab.get("a")!);
    const pb = buildPipeParts(b, 0, [], [], () => 0, none, null, ab.get("b")!);
    for (const p of [pa, pb]) {
      expect(p.body.count("elbow-half")).toBe(1);
      expect(p.body.count("hub")).toBe(1);
      // Only the far end is free.
      expect(p.body.count("cap")).toBe(1);
      expect(p.body.count("sphere")).toBe(0);
      expect(insideOut(p.body)).toBe(0);
    }
    // The halves end on the plane square to the middle of the turn, on the same points.
    const corner = [2, 0.3, 0];
    const mid = [Math.SQRT1_2, 0, -Math.SQRT1_2];
    const onMid = (v: [number, number, number]) => Math.abs((v[0] - corner[0]) * mid[0] + (v[1] - corner[1]) * mid[1] + (v[2] - corner[2]) * mid[2]) < 1e-9;
    const ringA = verts(pa.body).filter(onMid);
    const ringB = verts(pb.body).filter(onMid);
    expect(ringA).toHaveLength(12);
    expect(ringB).toHaveLength(12);
    for (const v of ringA) expect(Math.min(...ringB.map((u) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2])))).toBeLessThan(1e-9);
  });

  it("draws half a coupling on each of two runs meeting straight on", () => {
    const c: Pipe = { ...cold, id: "c", points: [{ x: 2000, y: 0, z: 300 }, { x: 5000, y: 0, z: 300 }] };
    const ac = pipeJoints([a, c], floor0, () => []);
    const pa = buildPipeParts(a, 0, [], [], () => 0, none, null, ac.get("a")!);
    const pc = buildPipeParts(c, 0, [], [], () => 0, none, null, ac.get("c")!);
    for (const p of [pa, pc]) {
      expect(p.body.count("coupling")).toBe(1);
      expect(p.body.count("elbow-half")).toBe(0);
      expect(p.body.count("cap")).toBe(1);
    }
    // The two halves meet on the same 12 points.
    const rh = 0.01 * 1.22 + 0.0008;
    const at = (b: GeoBuf) => verts(b).filter((v) => Math.abs(v[0] - 2) < 1e-9 && Math.abs(Math.hypot(v[1] - 0.3, v[2]) - rh) < 1e-9);
    const [ra, rc] = [at(pa.body), at(pc.body)];
    expect(ra).toHaveLength(12);
    for (const v of ra) expect(Math.min(...rc.map((u) => Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2])))).toBeLessThan(1e-9);
  });

  it("caps an end whose partner is not drawn", () => {
    const alone = pipeJoints([a], floor0, () => []);
    expect(buildPipeParts(a, 0, [], [], () => 0, none, null, alone.get("a")!).body.count("cap")).toBe(2);
  });
});

describe("pipes in buildScene", () => {
  it("builds one solo per pipe and one batch per system plus one for sleeves", () => {
    const lib = new MaterialLibrary();
    const built = buildScene(withPipes(), lib, { cutaway: false, activeLevelId: null });
    try {
      expect([...built.pipes.solos.keys()].sort()).toEqual([branch.id, cold.id, drain.id].sort());
      expect(built.pipes.batches).toHaveLength(3);
      for (const id of [cold.id, branch.id, drain.id]) expect(built.byElement.get(id)?.length).toBeGreaterThan(0);
      for (const solo of built.pipes.solos.values()) {
        expect(solo.parent).toBe(built.root);
        solo.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) expect(o.layers.mask).toBe(1 << PIPE_PICK_LAYER);
        });
      }
      for (const b of built.pipes.batches) {
        expect(b.mesh.userData.batch).toBe(true);
        expect(b.mesh.userData.elementId).toBeUndefined();
        expect(b.mesh.layers.mask).toBe(1);
      }
    } finally {
      built.kit.dispose();
      lib.dispose();
    }
  });

  it("leaves out pipes on a hidden layer", () => {
    const lib = new MaterialLibrary();
    const d = withPipes((x) => {
      x.project.layers = [...x.project.layers.filter((l) => l.key !== "cold_water"), { key: "cold_water", visible: false, locked: false }];
    });
    const built = buildScene(d, lib, { cutaway: false, activeLevelId: null });
    try {
      expect([...built.pipes.solos.keys()]).toEqual([drain.id]);
      expect(built.pipes.batches).toHaveLength(2);
    } finally {
      built.kit.dispose();
      lib.dispose();
    }
  });

  it("uses the pipe token colors and never the shell categories", () => {
    const lib = new MaterialLibrary();
    const built = buildScene(withPipes(), lib, { cutaway: false, activeLevelId: null });
    try {
      const mesh = built.byElement.get(drain.id)!.find((m) => m.userData.part === "body")!;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      expect(`#${mat.color.getHexString(THREE.SRGBColorSpace)}`).toBe(PIPE_COLOR_HEX.drainage);
      expect(mat.userData.shellCat).toBe("pipe");
    } finally {
      built.kit.dispose();
      lib.dispose();
    }
  });

  it("draws clamps with the sleeves, and tags materials for the render", () => {
    const lib = new MaterialLibrary();
    const built = buildScene(withPipes(), lib, { cutaway: false, activeLevelId: null });
    try {
      // The cold run has no penetration: its sleeve mesh is its clamps.
      const meshes = built.pipes.meshesOf(cold.id);
      const clampMesh = meshes.find((m) => m.userData.part === "sleeve")!;
      expect(clampMesh).toBeTruthy();
      expect((clampMesh.material as THREE.Material).userData.pipeSleeve).toBe(true);
      const body = meshes.find((m) => m.userData.part === "body")!;
      expect((body.material as THREE.Material).userData.pipeSystem).toBe("cold_water");
      // Still one batch per system plus one for sleeves and clamps.
      expect(built.pipes.batches).toHaveLength(3);
      for (const b of built.pipes.batches.filter((x) => !(x.mesh.material as THREE.Material).userData.pipeSleeve)) {
        expect((b.mesh.material as THREE.Material).userData.pipeSystem).toBeTruthy();
      }
    } finally {
      built.kit.dispose();
      lib.dispose();
    }
  });

  it("rebuilds a run when the run it meets end to end moves", () => {
    const lib = new MaterialLibrary();
    const cache = new BuildCache();
    const a: Pipe = { ...cold, id: "ja", points: [{ x: 0, y: 0, z: 300 }, { x: 2000, y: 0, z: 300 }] };
    const b: Pipe = { ...cold, id: "jb", points: [{ x: 2000, y: 0, z: 300 }, { x: 2000, y: 2000, z: 300 }] };
    const doc = (bb: Pipe) => {
      const d = structuredClone(base);
      d.project.elements.push(...([a, bb].map((p) => ({ kind: "pipe", ...p })) as Element[]));
      return d;
    };
    const first = buildScene(doc(b), lib, { cutaway: false, activeLevelId: null, cache });
    const soloA = first.pipes.solos.get("ja");
    for (const o of [...first.root.children]) o.removeFromParent();
    // Swung the other way: a's half of the elbow turns too.
    const second = buildScene(doc({ ...b, points: [b.points[0], { x: 2000, y: -2000, z: 300 }] }), lib, { cutaway: false, activeLevelId: null, cache });
    try {
      expect(second.pipes.solos.get("ja")).not.toBe(soloA);
    } finally {
      first.kit.dispose();
      second.kit.dispose();
      cache.dispose();
      lib.dispose();
    }
  });

  it("hands unchanged pipes back from the build cache", () => {
    const lib = new MaterialLibrary();
    const cache = new BuildCache();
    const d = withPipes();
    const a = buildScene(d, lib, { cutaway: false, activeLevelId: null, cache });
    const soloA = a.pipes.solos.get(drain.id);
    for (const o of [...a.root.children]) o.removeFromParent();
    const d2 = structuredClone(d);
    const moved = d2.project.elements.find((e) => e.id === cold.id);
    if (moved?.kind === "pipe") moved.points[0].x += 100;
    const b = buildScene(d2, lib, { cutaway: false, activeLevelId: null, cache });
    try {
      expect(b.pipes.solos.get(drain.id)).toBe(soloA);
      expect(b.pipes.solos.get(cold.id)).not.toBe(a.pipes.solos.get(cold.id));
    } finally {
      a.kit.dispose();
      b.kit.dispose();
      cache.dispose();
      lib.dispose();
    }
  });

  it("promotes a pipe out of its batch and back", () => {
    const lib = new MaterialLibrary();
    const built = buildScene(withPipes(), lib, { cutaway: false, activeLevelId: null });
    try {
      const batch = built.pipes.batches.find((b) => b.has(cold.id))!;
      const index = batch.mesh.geometry.getIndex()!;
      const before = Array.from(index.array as Uint32Array);
      built.pipes.promote([cold.id]);
      const during = Array.from(index.array as Uint32Array);
      const changed = during.filter((v, i) => v !== before[i]).length;
      expect(changed).toBeGreaterThan(0);
      // The cold run draws itself now.
      built.pipes.meshesOf(cold.id).forEach((m) => expect(m.layers.mask).toBe(1));
      // Every triangle of the hidden range collapsed to one vertex.
      for (let i = 0; i < during.length; i += 3) {
        if (during[i] !== before[i] || during[i + 1] !== before[i + 1] || during[i + 2] !== before[i + 2]) {
          expect(during[i]).toBe(during[i + 1]);
          expect(during[i + 1]).toBe(during[i + 2]);
        }
      }
      built.pipes.promote([]);
      expect(Array.from(index.array as Uint32Array)).toEqual(before);
      built.pipes.meshesOf(cold.id).forEach((m) => expect(m.layers.mask).toBe(1 << PIPE_PICK_LAYER));
    } finally {
      built.kit.dispose();
      lib.dispose();
    }
  });
});

describe("pipes in the cutaway", () => {
  const none = () => undefined;
  const ys = (b: { positions: number[] }) => b.positions.filter((_, i) => i % 3 === 1);

  it("cuts a run at the cut height and drops the parts above it", () => {
    const pts = [
      { x: 0, y: 0, z: 300 },
      { x: 1000, y: 0, z: 300 },
      { x: 1000, y: 0, z: 2400 },
      { x: 3000, y: 0, z: 2400 },
      { x: 3000, y: 0, z: 600 },
      { x: 4000, y: 0, z: 600 },
    ];
    const pieces = cutRun(pts, 1200);
    expect(pieces).toEqual([
      [pts[0], pts[1], { x: 1000, y: 0, z: 1200 }],
      [{ x: 3000, y: 0, z: 1200 }, pts[4], pts[5]],
    ]);
    // Wholly above or wholly below.
    expect(cutRun([{ x: 0, y: 0, z: 2450 }, { x: 3000, y: 0, z: 2450 }], 1200)).toEqual([]);
    expect(cutRun(pts.slice(0, 2), 1200)).toEqual([pts.slice(0, 2)]);
    // A point exactly at the cut stays; a run that only touches the cut leaves nothing.
    expect(cutRun([{ x: 0, y: 0, z: 1200 }, { x: 0, y: 0, z: 2000 }], 1200)).toEqual([]);
  });

  it("caps a riser at the cut, flush with the cut walls", () => {
    const riser: Pipe = { ...cold, id: "riser", points: [{ x: 0, y: 0, z: 300 }, { x: 0, y: 0, z: 2600 }] };
    const whole = buildPipeParts(riser, 0, [], [], () => 0, none);
    const cut = buildPipeParts(riser, 0, [], [], () => 0, none, 1200);
    // Same tube and bottom cap; the top cap is now a flat section at the cut.
    expect(whole.body.count("cap")).toBe(2);
    expect(cut.body.count("cap")).toBe(1);
    expect(tris(cut.body)).toBe(tris(whole.body) - 84 + 12);
    expect(Math.max(...ys(cut.body))).toBeCloseTo(1.2, 6);
    expect(Math.max(...ys(whole.body))).toBeCloseTo(2.6, 6);
    // Counted from the level floor.
    expect(Math.max(...ys(buildPipeParts(riser, 3000, [], [], () => 0, none, 1200).body))).toBeCloseTo(4.2, 6);
  });

  it("leaves out fittings and sleeves above the cut", () => {
    const high = { ...network.fittings[0], position: { x: 4500, y: 3000, z: 1100 } };
    const low = network.fittings[1];
    const tee = buildPipeParts(cold, 0, [low], [], () => 0, (id) => (id === branch.id ? branch : undefined), 700);
    const plain = buildPipeParts(cold, 0, [], [], () => 0, none, 700);
    expect(tris(tee.body)).toBeGreaterThan(tris(plain.body));
    const elbow = buildPipeParts(cold, 0, [high], [], () => 0, none, 700);
    expect(tris(elbow.body)).toBe(tris(plain.body));
    const wallSleeve = { ...network.penetrations[0], kind: "wall" as const, position: { x: 1000, y: 5000, z: 1500 } };
    expect(tris(buildPipeParts(drain, 0, [], [wallSleeve], () => 210, none, 1200).sleeves)).toBe(0);
    expect(tris(buildPipeParts(drain, 0, [], network.penetrations, () => 210, none, 1200).sleeves)).toBeGreaterThan(0);
  });

  const tall: Pipe = {
    id: "pipe-vent",
    level_id: LEVEL,
    system: "vent",
    material: "upvc",
    diameter_mm: 50,
    name: "Vent stack",
    points: [
      { x: 1000, y: 5000, z: 200 },
      { x: 1000, y: 5000, z: 3450 },
    ],
  };
  const hot: Pipe = {
    id: "pipe-hot",
    level_id: LEVEL,
    system: "hot_water",
    material: "ppr",
    diameter_mm: 20,
    name: "Hot water",
    points: [
      { x: 0, y: 2000, z: 2450 },
      { x: 3000, y: 2000, z: 2450 },
    ],
  };
  const topOf = (built: ReturnType<typeof buildScene>, id: string): number => {
    let top = -Infinity;
    built.pipes.solos.get(id)?.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.computeBoundingBox();
      top = Math.max(top, mesh.geometry.boundingBox!.max.y);
    });
    return top;
  };
  const withTall = (patch?: (d: DocState) => void) =>
    withPipes((d) => {
      d.project.elements.push({ kind: "pipe", ...tall } as Element, { kind: "pipe", ...hot } as Element);
      patch?.(d);
    });

  it("cuts runs on the active level with the walls, and keeps them whole without the cutaway", () => {
    const lib = new MaterialLibrary();
    const open = buildScene(withTall(), lib, { cutaway: false, activeLevelId: LEVEL });
    const cut = buildScene(withTall(), lib, { cutaway: true, activeLevelId: LEVEL });
    try {
      expect(topOf(open, tall.id)).toBeCloseTo(3.45, 4);
      expect(topOf(cut, tall.id)).toBeCloseTo(CUTAWAY_MM / 1000, 4);
      // A run wholly above the cut keeps an empty solo, so the engine still counts it as shown.
      expect(cut.pipes.solos.has(hot.id)).toBe(true);
      expect(cut.byElement.get(hot.id)).toBeUndefined();
      // Batches draw the cut geometry too.
      const vents = cut.pipes.batches.find((b) => b.has(tall.id))!;
      vents.mesh.geometry.computeBoundingBox();
      expect(vents.mesh.geometry.boundingBox!.max.y).toBeLessThanOrEqual(CUTAWAY_MM / 1000 + 1e-6);
    } finally {
      open.kit.dispose();
      cut.kit.dispose();
      lib.dispose();
    }
  });

  it("keeps runs whole for X-ray and hidden, and on the levels below the active one", () => {
    const lib = new MaterialLibrary();
    const whole = buildScene(withTall(), lib, { cutaway: true, activeLevelId: LEVEL, pipesWhole: true });
    const upper = withTall((d) => {
      d.project.levels.push({ id: "level-2", name: "Second Floor", elevation_mm: 3000, height_mm: 2800 });
    });
    const fromAbove = buildScene(upper, lib, { cutaway: true, activeLevelId: "level-2" });
    try {
      expect(topOf(whole, tall.id)).toBeCloseTo(3.45, 4);
      expect(topOf(fromAbove, tall.id)).toBeCloseTo(3.45, 4);
    } finally {
      whole.kit.dispose();
      fromAbove.kit.dispose();
      lib.dispose();
    }
  });

  it("cuts a run from a lower level at the active level's cut height", () => {
    const lib = new MaterialLibrary();
    const two = withTall((d) => {
      d.project.levels.push({ id: "level-2", name: "Second Floor", elevation_mm: 2800, height_mm: 2800 });
      const stack = d.project.elements.find((e) => e.id === tall.id);
      // New points: the test runs share theirs.
      if (stack?.kind === "pipe") stack.points = [stack.points[0], { ...stack.points[1], z: 6500 }];
    });
    const built = buildScene(two, lib, { cutaway: true, activeLevelId: "level-2" });
    try {
      // The upper level's cut: 2800 + 1200 mm, in world meters.
      expect(topOf(built, tall.id)).toBeCloseTo(4.0, 4);
      // A ground floor run under that height is not touched.
      expect(topOf(built, cold.id)).toBeCloseTo(1.1, 4);
    } finally {
      built.kit.dispose();
      lib.dispose();
    }
  });

  it("keeps runs wholly under the cut as they are, cache included", () => {
    const lib = new MaterialLibrary();
    const cache = new BuildCache();
    const d = withTall();
    const a = buildScene(d, lib, { cutaway: false, activeLevelId: LEVEL, cache });
    const coldA = a.pipes.solos.get(cold.id);
    for (const o of [...a.root.children]) o.removeFromParent();
    const b = buildScene(d, lib, { cutaway: true, activeLevelId: LEVEL, cache });
    try {
      expect(b.pipes.solos.get(cold.id)).toBe(coldA);
    } finally {
      a.kit.dispose();
      b.kit.dispose();
      cache.dispose();
      lib.dispose();
    }
  });

  it("finds a run's points in world meters, for a focus with nothing drawn", () => {
    const pts = pipeWorldPoints(withTall(), tall.id);
    expect(pts.map((p) => [p.x, p.y, p.z])).toEqual([
      [1, 0.2, -5],
      [1, 3.45, -5],
    ]);
    expect(pipeWorldPoints(base, "nope")).toEqual([]);
  });

  it("caches cut and whole runs apart", () => {
    const lib = new MaterialLibrary();
    const cache = new BuildCache();
    const d = withTall();
    const a = buildScene(d, lib, { cutaway: false, activeLevelId: LEVEL, cache });
    const soloA = a.pipes.solos.get(tall.id);
    for (const o of [...a.root.children]) o.removeFromParent();
    const b = buildScene(d, lib, { cutaway: true, activeLevelId: LEVEL, cache });
    try {
      expect(b.pipes.solos.get(tall.id)).not.toBe(soloA);
      expect(topOf(b, tall.id)).toBeCloseTo(CUTAWAY_MM / 1000, 4);
    } finally {
      a.kit.dispose();
      b.kit.dispose();
      cache.dispose();
      lib.dispose();
    }
  });

  it("knows the highest pipe point, for the cutaway sweep", () => {
    expect(pipeTopMm(withTall())).toBe(3450);
    expect(pipeTopMm(base)).toBeNull();
  });
});

describe("pipes in the path traced render", () => {
  it("go into the render once: solos hidden, batches drawn", () => {
    const lib = new MaterialLibrary();
    const built = buildScene(withPipes(), lib, { cutaway: false, activeLevelId: null });
    try {
      tracePipesOnce(built);
      const seen = new Map<string, number>();
      let batches = 0;
      // What the tracer gathers: every visible mesh, layers ignored.
      built.root.traverseVisible((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        if (mesh.userData.batch) batches++;
        if (mesh.userData.pipe) seen.set(mesh.userData.elementId, (seen.get(mesh.userData.elementId) ?? 0) + 1);
      });
      expect(seen.size).toBe(0);
      expect(batches).toBe(built.pipes.batches.length);
      for (const id of [cold.id, branch.id, drain.id]) expect(built.pipes.batches.some((b) => b.has(id))).toBe(true);
    } finally {
      built.kit.dispose();
      lib.dispose();
    }
  });
});

describe("pipes in the export", () => {
  it("exports every run once, named pipe-<id> under Pipes, without the batches", () => {
    const { group, dispose } = buildExportGroup(withPipes());
    try {
      expect(group.getObjectByName("Pipes")).toBeTruthy();
      for (const p of [cold, branch, drain]) expect(group.getObjectByName(`pipe-${p.id}`)).toBeTruthy();
      let batches = 0;
      group.traverse((o) => {
        if (o.userData.batch) batches++;
      });
      expect(batches).toBe(0);
    } finally {
      dispose();
    }
  });
});
