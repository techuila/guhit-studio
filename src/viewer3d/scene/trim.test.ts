import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { DocState, RailingRun } from "../../contract/bindings";
import { MeshData } from "../geom/meshData";
import { walkFov, WALK_VFOV_MAX, WALK_VFOV_MIN } from "../engine/walker";
import { tameHdri } from "../engine/environment";
import { traceGlass } from "../render/renderScene";
import { signedArea } from "../geom/polygon";
import { BALCONY, slabDoc, STAIR, twoLevelDoc, VOID } from "../walk/testModel";
import { buildScene, exteriorSide } from "./buildScene";
import { MaterialLibrary } from "./materials";
import { Highlight } from "../engine/highlights";
import { MeshFade } from "../engine/meshFade";
import { convexPieces, pushRailing, pushRoundRail, pushSkirting, pushWallRail, RAIL, skirtingRuns, SKIRTING_HEIGHT_MM, type RailingMeshes } from "./trim";
import { pushTube } from "../geom/tube";
import { pushStairWallRails, STAIR_FINISH } from "./stairs";
import type { StairGeometry, Wall } from "../../contract/bindings";

const rect = (x0: number, y0: number, x1: number, y1: number) => [
  { x: x0, y: y0 },
  { x: x1, y: y0 },
  { x: x1, y: y1 },
  { x: x0, y: y1 },
];

/** Plan heights (mm) of a MeshData: world y is up, in meters. */
function heights(md: MeshData): { min: number; max: number } {
  const b = md.bounds();
  return b ? { min: b.min[1] * 1000, max: b.max[1] * 1000 } : { min: NaN, max: NaN };
}

const meshes = (): RailingMeshes => ({ steel: new MeshData(), glass: new MeshData(), solid: new MeshData() });

describe("skirting", () => {
  const door = { a: { x: 1000, y: 0 }, b: { x: 1900, y: 0 }, halfThick: 75 };

  it("runs along every wall and opens at the doors", () => {
    const runs = skirtingRuns(rect(75, 75, 3925, 2925), [door]);
    // The south edge splits round the door; the other three are whole.
    expect(runs).toHaveLength(5);
    const south = runs.filter(([a, b]) => Math.abs(a.y - 75) < 1 && Math.abs(b.y - 75) < 1);
    expect(south).toHaveLength(2);
    expect(south.map(([a, b]) => [Math.round(Math.min(a.x, b.x)), Math.round(Math.max(a.x, b.x))])).toEqual([
      [75, 1000],
      [1900, 3925],
    ]);
  });

  it("ignores a door in a wall it does not follow", () => {
    const far = { a: { x: 1000, y: 3000 + 400 }, b: { x: 1900, y: 3400 }, halfThick: 75 };
    expect(skirtingRuns(rect(75, 75, 3925, 2925), [far])).toHaveLength(4);
  });

  it("stands on the floor, 100 mm tall, inside the room", () => {
    const md = new MeshData();
    pushSkirting(md, rect(0, 0, 3000, 3000), [], 12);
    const h = heights(md);
    expect(h.min).toBeCloseTo(12, 3);
    expect(h.max).toBeCloseTo(12 + SKIRTING_HEIGHT_MM, 3);
    const b = md.bounds()!;
    // Plan x stays inside the room: the strip is on the room side of the wall face.
    expect(b.min[0]).toBeGreaterThanOrEqual(-1e-6);
    expect(b.max[0]).toBeLessThanOrEqual(3 + 1e-6);
  });
});

describe("railings", () => {
  const straight: Pick<RailingRun, "points" | "height_mm" | "style"> = {
    points: [
      { x: 0, y: 0, z: 0 },
      { x: 3000, y: 0, z: 0 },
    ],
    height_mm: 1000,
    style: "bars",
  };

  it("draws bars as posts, a top and a bottom rail and upright bars", () => {
    const out = meshes();
    pushRailing(out, straight, 3000);
    const h = heights(out.steel);
    expect(h.min).toBeCloseTo(3000, 3);
    expect(h.max).toBeCloseTo(4000, 3);
    // 3 posts, 2 rails and about 25 round bars, 16 triangles or more each.
    expect(out.steel.triangleCount).toBeGreaterThan(25 * 16);
    console.info(`3 m bars railing: ${out.steel.triangleCount} triangles`);
    expect(out.glass.triangleCount).toBe(0);
  });

  it("draws glass as a panel under a handrail", () => {
    const out = meshes();
    pushRailing(out, { ...straight, style: "glass" }, 0);
    const g = heights(out.glass);
    expect(g.min).toBeCloseTo(RAIL.glassFoot, 3);
    expect(g.max).toBeCloseTo(1000 - RAIL.topD, 3);
    expect(heights(out.steel).max).toBeCloseTo(1000, 3);
  });

  it("draws solid as a parapet with a cap", () => {
    const out = meshes();
    pushRailing(out, { ...straight, style: "solid" }, 0);
    expect(heights(out.solid).max).toBeCloseTo(1000, 3);
    expect(out.steel.triangleCount).toBe(0);
  });

  it("follows a flight's slope", () => {
    const out = meshes();
    pushRailing(out, { points: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 3000, z: 1500 }], height_mm: 900, style: "bars" }, 0);
    expect(heights(out.steel).max).toBeCloseTo(2400, 3);
  });

  it("is cut at the cutaway height", () => {
    const out = meshes();
    pushRailing(out, { points: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 3000, z: 1500 }], height_mm: 900, style: "bars" }, 0, 1200);
    expect(heights(out.steel).max).toBeLessThanOrEqual(1200 + 1e-6);
  });

  it("has a round handrail, 45 mm across, smooth shaded", () => {
    const md = new MeshData();
    pushRoundRail(md, [{ x: 0, y: 0, h: 1000 }, { x: 3000, y: 0, h: 1000 }], RAIL.rail, Infinity, true);
    const r = RAIL.rail / 2;
    const angles = new Set<number>();
    for (let i = 0; i < md.positions.length; i += 3) {
      const y = -md.positions[i + 2] * 1000;
      const h = md.positions[i + 1] * 1000 - (1000 - r);
      // Every vertex on the circle round the axis, whose top is the rail's top.
      expect(Math.hypot(y, h)).toBeCloseTo(r, 6);
      angles.add(Math.round((Math.atan2(h, y) * 180) / Math.PI));
    }
    expect(angles.size).toBeGreaterThanOrEqual(8);
    expect(angles.size).toBeLessThanOrEqual(12);
    expect(heights(md).max).toBeCloseTo(1000, 6);
    // Normals differ round a facet: the rail is shaded round, not as a prism.
    const n = md.normals;
    expect(Math.hypot(n[0] - n[3], n[1] - n[4], n[2] - n[5])).toBeGreaterThan(0.1);
    expect(md.signedVolume()).toBeGreaterThan(0);
  });

  it("runs one mitered handrail round a closed run, with round posts on plates", () => {
    const out = meshes();
    const ring = [
      { x: 0, y: 0, z: 0 },
      { x: 2000, y: 0, z: 0 },
      { x: 2000, y: 2000, z: 0 },
      { x: 0, y: 2000, z: 0 },
      { x: 0, y: 0, z: 0 },
    ];
    pushRailing(out, { points: ring, height_mm: 1000, style: "glass" }, 0);
    // A closed tube is closed: its volume is the same wherever it sits.
    const v0 = out.steel.signedVolume();
    expect(v0).toBeGreaterThan(0);
    for (let i = 0; i < out.steel.positions.length; i += 3) out.steel.positions[i] += 0.007;
    expect(out.steel.signedVolume()).toBeCloseTo(v0, 9);
    // Post base plates, wider than the posts (a 10-sided round), at the foot.
    const b = out.steel.bounds()!;
    expect(b.min[0] * 1000 - 7).toBeLessThan(-RAIL.post / 2 - 10);
    expect(b.min[0] * 1000 - 7).toBeGreaterThanOrEqual(-RAIL.plate / 2 - 1e-6);
  });

  it("puts a wall handrail on brackets, returned into the wall at its ends", () => {
    const md = new MeshData();
    // A rail along +y, its axis 75 mm off a wall face at x 0 (the wall to -x).
    const x = RAIL.wallGap;
    const n = pushWallRail(md, { x, y: 0, h: 1076 }, { x, y: 3000, h: 2576 }, { x: -1, y: 0 });
    expect(n).toBeGreaterThanOrEqual(3);
    const b = md.bounds()!;
    // It reaches the wall face (the returns and the roses), and no further than 2 mm in.
    expect(b.min[0] * 1000).toBeLessThan(0.5);
    expect(b.min[0] * 1000).toBeGreaterThan(-2.5);
    // Nothing above the rail's top.
    expect(heights(md).max).toBeLessThanOrEqual(2576 + 1e-6);
    expect(md.signedVolume()).toBeGreaterThan(0);
    // Cut by the cutaway, it stops there with no return at the cut end.
    const cut = new MeshData();
    pushWallRail(cut, { x, y: 0, h: 1076 }, { x, y: 3000, h: 2576 }, { x: -1, y: 0 }, 1800);
    expect(heights(cut).max).toBeLessThanOrEqual(1800 + 1e-6);
  });

  it("gives a flight a wall handrail only on a side a wall runs along", () => {
    const g: StairGeometry = {
      stair_id: "s",
      level_id: "L0",
      arrives_at: "L1",
      tread_mm: 250,
      riser_mm: 187.5,
      flights: [
        {
          outline: [
            { x: 0, y: 0 },
            { x: 1000, y: 0 },
            { x: 1000, y: 3750 },
            { x: 0, y: 3750 },
          ],
          nosings: Array.from({ length: 15 }, (_, i) => ({ a: { x: 0, y: i * 250 }, b: { x: 1000, y: i * 250 }, z: (i + 1) * 187.5 })),
          up: { x: 0, y: 1 },
        },
      ],
      landings: [],
      opening: [],
      walk_line: [],
    };
    // A 150 mm wall whose face is the flight's west side.
    const wall = { id: "w", level_id: "L0", start: { x: -75, y: -500 }, end: { x: -75, y: 5000 }, thickness_mm: 150, height_mm: null, material_id: null } as Wall;
    const md = new MeshData();
    expect(pushStairWallRails(md, g, 0, null, [wall], [])).toBe(1);
    const b = md.bounds()!;
    expect(b.min[0] * 1000).toBeGreaterThan(-2.5);
    expect(b.max[0] * 1000).toBeLessThan(RAIL.wallGap + RAIL.rail);
    // 900 over the nosing line (a few mm under it where the end turns into the wall).
    expect(heights(md).max).toBeLessThanOrEqual(15 * 187.5 + RAIL.wallHeight + 1e-6);
    expect(heights(md).max).toBeGreaterThan(15 * 187.5 + RAIL.wallHeight - 10);
    expect(heights(md).min).toBeGreaterThan(187.5 + RAIL.wallHeight - 150);
    // No wall, or a guard rail on that side already: none.
    expect(pushStairWallRails(new MeshData(), g, 0, null, [], [])).toBe(0);
    const guard: RailingRun = { host_id: "s", level_id: "L0", kind: "stair_side", points: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 3750, z: 2812.5 }], height_mm: 900, style: "bars" };
    expect(pushStairWallRails(new MeshData(), g, 0, null, [wall], [guard])).toBe(0);
  });

  it("sweeps tubes that face outward through every bend", () => {
    const md = new MeshData();
    // Down, in toward a wall, down, and kicked back out at the foot.
    pushTube(md, [
      { x: 0, y: 0, h: 3000 },
      { x: 0, y: 0, h: 2900 },
      { x: 300, y: 300, h: 2476 },
      { x: 300, y: 300, h: 200 },
      { x: 200, y: 200, h: 59 },
    ], 38, { sides: 10 });
    const len = 100 + Math.hypot(424, 424) + 2276 + Math.hypot(141, 141);
    const ideal = Math.PI * 0.038 * 0.038 * (len / 1000);
    expect(md.signedVolume()).toBeGreaterThan(ideal * 0.85);
    expect(md.signedVolume()).toBeLessThan(ideal * 1.05);
  });
});

describe("voids and fascia", () => {
  it("splits a void into convex pieces", () => {
    expect(convexPieces(rect(0, 0, 2000, 2000))).toHaveLength(1);
    const ell = [
      { x: 0, y: 0 },
      { x: 2000, y: 0 },
      { x: 2000, y: 1000 },
      { x: 1000, y: 1000 },
      { x: 1000, y: 2000 },
      { x: 0, y: 2000 },
    ];
    const parts = convexPieces(ell);
    expect(parts).toHaveLength(4);
    const area = parts.reduce((sum, p) => sum + Math.abs(signedArea(p)), 0);
    expect(area).toBeCloseTo(3_000_000, 0);
  });
});

/** The first thing a ray straight down from high above hits, world meters. */
function firstHitY(root: THREE.Object3D, xMm: number, yMm: number): number | null {
  root.updateMatrixWorld(true);
  const ray = new THREE.Raycaster(new THREE.Vector3(xMm / 1000, 50, -yMm / 1000), new THREE.Vector3(0, -1, 0));
  const hits = ray.intersectObject(root, true).filter((h) => (h.object as THREE.Mesh).isMesh && h.object.visible);
  return hits[0]?.point.y ?? null;
}

/** No roof over the top floor: since schema 6 it is an element (D54). */
function noRoof(doc: DocState) {
  doc.project.roof = { ...doc.project.roof, kind: "none" };
  doc.project.elements = doc.project.elements.filter((e) => e.kind !== "roof");
}

function build(doc: DocState) {
  noRoof(doc);
  return buildScene(doc, new MaterialLibrary(), { cutaway: false, activeLevelId: null, packModels: false });
}

describe("slabs in 3D", () => {
  it("cuts a void out of the upper floor, so the room below is double height", () => {
    const withVoid = build(slabDoc());
    expect(firstHitY(withVoid.root, 3000, 3000)).toBeLessThan(0.1);
    const without = slabDoc();
    without.project.elements = without.project.elements.filter((e) => e.id !== VOID);
    expect(firstHitY(build(without).root, 3000, 3000)).toBeCloseTo(3, 2);
  });

  it("draws a balcony at its level, with its rail picked as the balcony", () => {
    const built = build(slabDoc());
    const parts = built.byElement.get(BALCONY) ?? [];
    // Body, finish, rail steel and rail glass.
    expect(parts.length).toBeGreaterThanOrEqual(4);
    expect(firstHitY(built.root, 2500, -800)).toBeCloseTo(3, 2);
    const box = new THREE.Box3();
    for (const m of parts) box.expandByObject(m);
    expect(box.max.y).toBeCloseTo(4, 2);
    expect(built.byElement.get(VOID)?.length ?? 0).toBeGreaterThan(0);
  });

  it("draws a sunk deck below the floor", () => {
    const built = build(slabDoc());
    expect(firstHitY(built.root, 9000, 2000)).toBeCloseTo(-0.15, 3);
  });

  it("leaves slabs out and the floor whole when the Slabs layer is hidden", () => {
    const d = slabDoc();
    // Projects from schema 5 on already list the Slabs layer (DECISIONS D50).
    const slabs = d.project.layers.find((l) => l.key === "slabs");
    if (slabs) slabs.visible = false;
    else d.project.layers.push({ key: "slabs", visible: false, locked: false });
    const built = build(d);
    expect(built.byElement.get(BALCONY)).toBeUndefined();
    expect(firstHitY(built.root, 3000, 3000)).toBeCloseTo(3, 2);
  });

  it("draws a flight of n risers with n - 1 treads, the last one a riser short of the floor above", () => {
    const built = build(twoLevelDoc());
    const [stair, finish] = built.byElement.get(STAIR) ?? [];
    expect(stair).toBeDefined();
    expect(finish).toBeDefined();
    stair.geometry.computeBoundingBox();
    finish.geometry.computeBoundingBox();
    // 16 risers of 187.5 mm: the 15th tread at 2812.5, the floor above at
    // 3000. The stone finish is the walking surface, the concrete under it.
    expect(finish.geometry.boundingBox!.max.y).toBeCloseTo(2.8125, 4);
    expect(stair.geometry.boundingBox!.max.y).toBeCloseTo(2.8125 - STAIR_FINISH.tread / 1000, 4);
  });

  it("knows which face of an outer wall is outdoors", () => {
    const fp = [rect(-75, -75, 8075, 6075)];
    const south = { kind: "wall", id: "w", level_id: "l", start: { x: 0, y: 0 }, end: { x: 8000, y: 0 }, thickness_mm: 150, height_mm: null, material_id: null } as const;
    // Walking east along the south wall, the right side (+z) is south: outdoors.
    expect(exteriorSide({ ...south }, true, fp)).toBe(1);
    expect(exteriorSide({ ...south, start: { x: 8000, y: 0 }, end: { x: 0, y: 0 } }, true, fp)).toBe(-1);
    expect(exteriorSide({ ...south }, false, fp)).toBe(0);
  });
});

/** Two levels: a 12 m ground floor and an 8 m upper floor, so the ground floor has a roof deck east of x 8000 (the reviewer's case). */
function deckDoc(extra: DocState["project"]["elements"], groundWidth = 12000): DocState {
  const d = twoLevelDoc();
  d.project.elements = d.project.elements.filter((e) => e.kind !== "stair");
  noRoof(d);
  d.derived.footprints = [
    { level_id: d.project.levels[0].id, polygon: rect(0, 0, groundWidth, 8000), area_mm2: groundWidth * 8000 },
    { level_id: "test-level-2", polygon: rect(0, 0, 8000, 8000), area_mm2: 64e6 },
  ];
  d.derived.rooms = [];
  d.project.elements.push(...extra);
  return d;
}

const voidAt = (id: string, poly: { x: number; y: number }[]) =>
  ({ kind: "slab", id, level_id: "test-level-2", slab_kind: "void", polygon: poly, thickness_mm: 0, top_offset_mm: 0, material_id: null, railing: null }) as const;

describe("voids cut every floor under them", () => {
  const lib = () => new MaterialLibrary();
  const opts = { cutaway: false, activeLevelId: null, packModels: false };

  it("cut the roof deck of the level below", () => {
    const open = buildScene(deckDoc([voidAt("v", rect(9000, 2000, 11000, 4000))]), lib(), opts);
    const closed = buildScene(deckDoc([]), lib(), opts);
    expect(firstHitY(closed.root, 10000, 3000)).toBeGreaterThan(2.9);
    expect(firstHitY(open.root, 10000, 3000)).toBeLessThan(0.1);
  });

  it("cut a floor slab on their level", () => {
    const slab = { kind: "slab", id: "f", level_id: "test-level-2", slab_kind: "floor", polygon: rect(8000, 0, 12000, 8000), thickness_mm: 200, top_offset_mm: 0, material_id: null, railing: null } as const;
    const closed = buildScene(deckDoc([slab], 8000), lib(), opts);
    const open = buildScene(deckDoc([slab, voidAt("v", rect(9000, 2000, 11000, 4000))], 8000), lib(), opts);
    expect(firstHitY(closed.root, 10000, 3000)).toBeCloseTo(3, 2);
    // Open down to the lawn: nothing of the model under the void.
    expect(firstHitY(open.root, 10000, 3000)).toBeNull();
    // The rest of the slab is still there.
    expect(firstHitY(open.root, 8500, 6000)).toBeCloseTo(3, 2);
  });

  it("and a stairwell cuts a slab it rises through", () => {
    const d = twoLevelDoc();
    noRoof(d);
    d.project.elements.push({ kind: "slab", id: "f", level_id: "test-level-2", slab_kind: "floor", polygon: rect(100, 1000, 1200, 5200), thickness_mm: 200, top_offset_mm: 0, material_id: null, railing: null });
    const built = buildScene(d, lib(), opts);
    // Over the middle of the flight the first thing below is the stair, well under the upper floor.
    expect(firstHitY(built.root, 600, 3000)).toBeLessThan(2.5);
  });
});

describe("lens, sky and glass", () => {
  it("walks with an 80 degree wide lens, kept within a vertical range", () => {
    const hfov = (v: number, a: number) => (2 * Math.atan(Math.tan((v * Math.PI) / 360) * a) * 180) / Math.PI;
    expect(hfov(walkFov(16 / 9), 16 / 9)).toBeCloseTo(80, 3);
    expect(walkFov(16 / 9)).toBeCloseTo(50.5, 1);
    expect(walkFov(4)).toBe(WALK_VFOV_MIN);
    expect(walkFov(0.6)).toBe(WALK_VFOV_MAX);
  });

  it("takes the sun out of a photo sky and measures what is left", () => {
    const w = 64;
    const h = 32;
    const data = new Float32Array(w * h * 4).fill(1);
    // A small, very bright sun high in the sky.
    for (const [x, y] of [
      [20, 4],
      [21, 4],
      [20, 5],
      [21, 5],
    ]) {
      const i = (y * w + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = 50000;
    }
    const mean = tameHdri({ data, width: w, height: h });
    let peak = 0;
    for (let i = 0; i < data.length; i += 4) peak = Math.max(peak, data[i]);
    expect(peak).toBeLessThan(10);
    expect(mean).toBeGreaterThan(0.9);
    expect(mean).toBeLessThan(1.5);
  });

  it("keeps glass and occlusion on a highlighted copy", () => {
    const lib = new MaterialLibrary();
    for (const base of [lib.get("mat-glass-clear", undefined, false), lib.get("mat-chb-painted")]) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(), base);
      new Highlight("x", "hover", [mesh]);
      const copy = mesh.material as THREE.MeshStandardMaterial;
      expect(copy).not.toBe(base);
      expect(copy.customProgramCacheKey()).toBe(base.customProgramCacheKey());
      expect(copy.onBeforeCompile).toBe(base.onBeforeCompile);
      expect(copy.premultipliedAlpha).toBe(base.premultipliedAlpha);
    }
    const wall = lib.get("mat-chb-painted");
    const faded = new THREE.Mesh(new THREE.BoxGeometry(), wall);
    new MeshFade([faded]).setOpacity(0.5);
    expect(faded.material).not.toBe(wall);
    expect((faded.material as THREE.Material).customProgramCacheKey()).toBe(wall.customProgramCacheKey());
  });

  it("gives the path tracer real transmissive glass", () => {
    const lib = new MaterialLibrary();
    const pane = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.008), lib.get("mat-glass-clear", undefined, false));
    const wall = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), lib.get("mat-chb-painted"));
    const root = new THREE.Group().add(pane, wall);
    const owned: { dispose(): void }[] = [];
    expect(traceGlass(root, owned)).toBe(1);
    const glass = pane.material as THREE.MeshPhysicalMaterial;
    expect(glass.isMeshPhysicalMaterial).toBe(true);
    expect(glass.transmission).toBe(1);
    expect(glass.transparent).toBe(false);
    expect(wall.material).not.toBeInstanceOf(THREE.MeshPhysicalMaterial);
  });
});
