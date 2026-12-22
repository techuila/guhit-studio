// Roofs and stairs in the 3D view from the engine's geometry (lane L2,
// DECISIONS D54): a hip roof's covering and soffit close up with no faces
// along its hips and ridge, trim hangs on the eaves, roof decks drop under
// a roof, an L and a U stair build every flight and landing and stop at the
// cutaway, and the carport deck reads as paving. Ridge and hip caps sit
// over the planes, valleys get flashing, gutters are troughs with
// downspouts to the ground, and treads carry a stone finish with a nosing.

import { describe, expect, it } from "vitest";
import type { RoofGeometry, Slab, StairGeometry } from "../../contract/bindings";
import { MeshData } from "../geom/meshData";
import { buildDerivedInfill, buildDerivedRoof, buildDownspouts, buildRoofCaps, buildRoofTrim, CAP, DOWNSPOUT, fitPlane } from "../geom/roofMesh";
import { pointInPolygon, signedArea } from "../geom/polygon";
import fixture from "../../editor2d/roofsStairs.fixture.json";
import { deckPieces, uncovered } from "./roofDeck";
import { roofCover } from "./roofs";
import { deckFinish } from "./slabs";
import { flightProfile, pushStairGeometry, stairPieces, STAIR_FINISH } from "./stairs";

const roofs = (fixture as unknown as { roofs: RoofGeometry[] }).roofs;
const stairs = (fixture as unknown as { stairs: StairGeometry[] }).stairs;
const hip = roofs.find((g) => g.planes.length === 4)!;
const shed = roofs.find((g) => g.planes.length === 1)!;

/** Heights in mm of every vertex of a mesh, from its three.js positions. */
function heights(md: MeshData): number[] {
  const out: number[] = [];
  for (let i = 1; i < md.positions.length; i += 3) out.push(md.positions[i] * 1000);
  return out;
}

describe("roofs from Derived.roofs", () => {
  it("fit each plane: the top of every corner is on it", () => {
    for (const plane of hip.planes) {
      const f = fitPlane(plane)!;
      for (const p of plane) expect(f.z0 + f.gx * p.x + f.gy * p.y).toBeCloseTo(p.z, 6);
    }
  });

  it("build a closed hip: covering on top, soffit and eave edges below, nothing along the hips", () => {
    const md = new MeshData();
    const trim = new MeshData();
    const made = buildDerivedRoof(hip, 3000, md, trim);
    // Covering: one triangle per triangle of each plane.
    expect(md.triangleCount).toBe(hip.planes.reduce((n, p) => n + p.length - 2, 0));
    // Soffit triangles plus two per eave edge (four eave edges, no hip or ridge sides).
    const soffit = hip.planes.reduce((n, p) => n + p.length - 2, 0);
    expect(trim.triangleCount).toBe(soffit + 4 * 2);
    const top = Math.max(...hip.planes.flat().map((p) => p.z));
    expect(made.peak).toBeCloseTo(3000 + top, 6);
    expect(made.low).toBeCloseTo(3000 + Math.min(...hip.planes.flat().map((p) => p.z)) - hip.vertical_mm, 6);
    // Together a closed solid of the roof's volume, outward facing.
    const both = new MeshData();
    buildDerivedRoof(hip, 3000, both, both);
    expect(both.signedVolume()).toBeGreaterThan(0);
  });

  it("hang the fascia on every eave and the gutter under it", () => {
    const fascia = new MeshData();
    const gutter = new MeshData();
    buildRoofTrim(hip, 3000, 200, 125, fascia, gutter);
    // A prism per eave edge: 12 triangles each.
    expect(fascia.triangleCount).toBe(4 * 12);
    // A trough per eave edge (floor, back, front lip), mitered round the corners, so no stop ends.
    expect(gutter.triangleCount).toBe(4 * 3 * 12);
    const eave = hip.eaves[0][0].z + 3000;
    expect(Math.max(...heights(fascia))).toBeCloseTo(eave, 3);
    expect(Math.min(...heights(gutter))).toBeLessThan(eave - hip.vertical_mm);
    // A shed's high side is no eave: fascia on its eave and two rakes, and a gutter only on the eave.
    const f2 = new MeshData();
    const g2 = new MeshData();
    buildRoofTrim(shed, 0, 150, 125, f2, g2);
    expect(f2.triangleCount).toBe(3 * 12);
    // One trough and a stop end at each end, where the gutter meets a rake.
    expect(g2.triangleCount).toBe(3 * 12 + 2 * 12);
  });

  it("give a gable end a wall's thickness", () => {
    const g: RoofGeometry = {
      ...hip,
      infill: [
        [
          { x: 0, y: 0, z: 3000 },
          { x: 6000, y: 0, z: 3000 },
          { x: 3000, y: 0, z: 4500 },
        ],
      ],
    };
    const md = new MeshData();
    buildDerivedInfill(g, 0, 150, md);
    // Two faces of one triangle each, and the two sloped tops; it sits on
    // the wall, so no face underneath.
    expect(md.triangleCount).toBe(2 + 2 * 2);
    expect(Math.max(...heights(md))).toBeCloseTo(4500, 6);
    // The outer face on the wall line (plan y 0), the inner one 150 mm in.
    const ys = new Set<number>();
    for (let i = 2; i < md.positions.length; i += 3) ys.add(Math.round(-md.positions[i] * 1000));
    expect([...ys].sort((a, b) => a - b)).toEqual([0, 150]);
  });

  it("drop the roof deck where a roof covers the level", () => {
    const lower = [[{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 8000 }, { x: 0, y: 8000 }]];
    const upper = [[{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 8000 }, { x: 0, y: 8000 }]];
    const open = deckPieces(lower, upper);
    const area = (ps: { x: number; y: number }[][]) => ps.reduce((n, p) => n + Math.abs(signedArea(p)), 0);
    expect(area(open)).toBeGreaterThan(30e6);
    const cover = [[{ x: 7900, y: -600 }, { x: 12600, y: -600 }, { x: 12600, y: 8600 }, { x: 7900, y: 8600 }]];
    expect(uncovered(open, cover)).toEqual([]);
    // Half covered, half a deck.
    const half = uncovered(open, [[{ x: 7900, y: -600 }, { x: 12600, y: -600 }, { x: 12600, y: 4000 }, { x: 7900, y: 4000 }]]);
    expect(area(half)).toBeCloseTo(area(open) / 2, -4);
    expect(roofCover(roofs, hip.level_id)).toHaveLength(hip.planes.length + (shed.level_id === hip.level_id ? 1 : 0));
  });
});

/** Plan x, plan y and height, mm, of every vertex of a mesh. */
function points(md: MeshData): { x: number; y: number; h: number }[] {
  const out: { x: number; y: number; h: number }[] = [];
  for (let i = 0; i < md.positions.length; i += 3) out.push({ x: md.positions[i] * 1000, y: -md.positions[i + 2] * 1000, h: md.positions[i + 1] * 1000 });
  return out;
}

/** The covering's top at plan p: the lowest plane for a roof that folds down (ridges, hips), the highest for one that folds up (valleys). */
function surface(g: RoofGeometry, floorMm: number, p: { x: number; y: number }, fold: "down" | "up"): number {
  const zs = g.planes.map((pl) => {
    const f = fitPlane(pl)!;
    return floorMm + f.z0 + f.gx * p.x + f.gy * p.y;
  });
  return fold === "down" ? Math.min(...zs) : Math.max(...zs);
}

const v = (x: number, y: number, z: number) => ({ x, y, z });
/** A 30 degree-ish gable over 8 x 6 m with 600 mm overhangs, the ridge along x. */
const gable: RoofGeometry = {
  roof_id: "gable",
  level_id: "L0",
  planes: [
    [v(-600, -600, 3000), v(8600, -600, 3000), v(8600, 3000, 4800), v(-600, 3000, 4800)],
    [v(-600, 3000, 4800), v(8600, 3000, 4800), v(8600, 6600, 3000), v(-600, 6600, 3000)],
  ],
  vertical_mm: 150,
  lines: [
    { kind: "ridge", a: v(-600, 3000, 4800), b: v(8600, 3000, 4800) },
    { kind: "eave", a: v(-600, -600, 3000), b: v(8600, -600, 3000) },
    { kind: "eave", a: v(8600, 6600, 3000), b: v(-600, 6600, 3000) },
    { kind: "rake", a: v(8600, -600, 3000), b: v(8600, 3000, 4800) },
    { kind: "rake", a: v(8600, 3000, 4800), b: v(8600, 6600, 3000) },
    { kind: "rake", a: v(-600, 6600, 3000), b: v(-600, 3000, 4800) },
    { kind: "rake", a: v(-600, 3000, 4800), b: v(-600, -600, 3000) },
  ],
  infill: [],
  eaves: [
    [v(-600, -600, 3000), v(8600, -600, 3000)],
    [v(8600, 6600, 3000), v(-600, 6600, 3000)],
  ],
  plan_area_m2: 0,
  surface_area_m2: 0,
};
/** A butterfly roof: two planes falling to a valley along y 3000. */
const butterfly: RoofGeometry = {
  ...gable,
  roof_id: "butterfly",
  planes: [
    [v(0, 0, 4000), v(8000, 0, 4000), v(8000, 3000, 3000), v(0, 3000, 3000)],
    [v(0, 3000, 3000), v(8000, 3000, 3000), v(8000, 6000, 4000), v(0, 6000, 4000)],
  ],
  lines: [{ kind: "valley", a: v(0, 3000, 3000), b: v(8000, 3000, 3000) }],
  eaves: [],
};

describe("roof caps, flashing and downspouts", () => {
  it("cap a gable's ridge with a wing on each side, above both planes", () => {
    const caps = new MeshData();
    const flashing = new MeshData();
    expect(buildRoofCaps(gable, 0, caps, flashing)).toBe(1);
    expect(flashing.triangleCount).toBe(0);
    const pts = points(caps);
    expect(pts.some((p) => p.y < 2900)).toBe(true);
    expect(pts.some((p) => p.y > 3100)).toBe(true);
    for (const p of pts) {
      const s = surface(gable, 0, p, "down");
      expect(p.h).toBeGreaterThan(s + CAP.edge - 0.5);
      expect(p.h).toBeLessThan(s + 80);
    }
    // Raised at the fold, over the ridge.
    expect(Math.max(...pts.map((p) => p.h))).toBeGreaterThan(4800 + CAP.lift);
    // Never past the eaves or the rakes.
    for (const p of pts) {
      expect(p.x).toBeGreaterThanOrEqual(-600 - 1e-6);
      expect(p.x).toBeLessThanOrEqual(8600 + 1e-6);
    }
  });

  it("cap a hip roof's ridge and all four hips, above the planes and trimmed at the eaves", () => {
    const caps = new MeshData();
    const flashing = new MeshData();
    expect(buildRoofCaps(hip, 3000, caps, flashing)).toBe(5);
    const pts = points(caps);
    expect(pts.length).toBeGreaterThan(0);
    const outline = [
      { x: -675, y: -675 },
      { x: 8675, y: -675 },
      { x: 8675, y: 6675 },
      { x: -675, y: 6675 },
    ];
    for (const p of pts) {
      const s = surface(hip, 3000, p, "down");
      expect(p.h).toBeGreaterThan(s + CAP.edge - 0.5);
      expect(p.h).toBeLessThan(s + 80);
      // Inside the eaves (on them at most).
      const inside = pointInPolygon(p, outline) || Math.min(Math.abs(p.x + 675), Math.abs(p.x - 8675), Math.abs(p.y + 675), Math.abs(p.y - 6675)) < 1e-3;
      expect(inside).toBe(true);
    }
    // Every hip has a cap near its foot: something within 400 mm of each corner.
    for (const c of outline) expect(pts.some((p) => Math.hypot(p.x - c.x, p.y - c.y) < 400)).toBe(true);
    // Outward facing: the wings are closed solids.
    expect(caps.signedVolume()).toBeGreaterThan(0);
  });

  it("fold a shed's one-sided top over its edge as an apron down past the soffit", () => {
    const caps = new MeshData();
    buildRoofCaps(shed, 0, caps, new MeshData());
    const ridge = shed.lines.find((l) => l.kind === "ridge")!;
    expect(Math.min(...points(caps).map((p) => p.h))).toBeLessThan(ridge.a.z - shed.vertical_mm);
  });

  it("lay galvanized flashing in a valley, just over both planes", () => {
    const caps = new MeshData();
    const flashing = new MeshData();
    expect(buildRoofCaps(butterfly, 0, caps, flashing)).toBe(1);
    expect(caps.triangleCount).toBe(0);
    const pts = points(flashing);
    expect(pts.some((p) => p.y < 2900) && pts.some((p) => p.y > 3100)).toBe(true);
    for (const p of pts) {
      const s = surface(butterfly, 0, p, "up");
      expect(p.h).toBeGreaterThan(s + 1);
      expect(p.h).toBeLessThan(s + 20);
    }
  });

  const walls = [
    [
      { x: -75, y: -75 },
      { x: 8075, y: -75 },
      { x: 8075, y: 6075 },
      { x: -75, y: 6075 },
    ],
  ];

  it("take each gutter run down a wall to the ground", () => {
    const md = new MeshData();
    const ground = -150;
    // A closed run round a hip roof: two downspouts, at opposite corners.
    expect(buildDownspouts(hip, 0, 200, 125, ground, walls, md)).toBe(2);
    const pts = points(md);
    expect(Math.min(...pts.map((p) => p.h))).toBeGreaterThanOrEqual(ground - 1e-6);
    expect(Math.min(...pts.map((p) => p.h))).toBeLessThan(ground + 10);
    // Down the wall: the low part of each pipe stands just off the wall,
    // outside it; only the clips' tabs reach the wall face.
    const low = pts.filter((p) => p.h < 1500 && p.h > ground + DOWNSPOUT.shoe + 100);
    expect(low.length).toBeGreaterThan(0);
    for (const p of low) {
      const d = Math.min(Math.abs(p.x + 75), Math.abs(p.x - 8075), Math.abs(p.y + 75), Math.abs(p.y - 6075));
      if (pointInPolygon(p, walls[0])) expect(d).toBeLessThan(1);
      expect(d).toBeLessThan(2 * DOWNSPOUT.radius + DOWNSPOUT.standoff + 10);
    }
    expect(low.some((p) => Math.min(Math.abs(p.x + 75), Math.abs(p.x - 8075), Math.abs(p.y + 75), Math.abs(p.y - 6075)) < 1)).toBe(true);
    // At the top it leaves the gutter, beyond the fascia.
    const top = Math.max(...pts.map((p) => p.h));
    expect(top).toBeLessThan(hip.eaves[0][0].z - hip.vertical_mm);
    expect(md.signedVolume()).toBeGreaterThan(0);
    // Two separated corners.
    const corners = pts.filter((p) => p.h > top - 1);
    const xs = corners.map((p) => p.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(8000);
  });

  it("drop straight to the ground with no wall in reach, and draw nothing without a gutter", () => {
    const md = new MeshData();
    expect(buildDownspouts(shed, 0, 150, 125, 0, [], md)).toBe(1);
    expect(Math.min(...points(md).map((p) => p.h))).toBeCloseTo(0, 6);
    expect(buildDownspouts(shed, 0, 150, null, 0, [], new MeshData())).toBe(0);
  });

  it("keep a roof's added detail modest", () => {
    const caps = new MeshData();
    const flashing = new MeshData();
    const gutter = new MeshData();
    buildRoofCaps(hip, 0, caps, flashing);
    buildRoofTrim(hip, 0, 200, 125, new MeshData(), gutter);
    const before = gutter.triangleCount;
    buildDownspouts(hip, 0, 200, 125, -150, walls, gutter);
    const added = caps.triangleCount + flashing.triangleCount + gutter.triangleCount - 4 * 2 * 12;
    console.info(`hip roof detail: caps ${caps.triangleCount}, gutters ${before}, downspouts ${gutter.triangleCount - before}, added ${added} triangles`);
    expect(added).toBeLessThan(3000);
  });
});

describe("stairs from Derived.stairs", () => {
  it("build every flight and the landing of an L and a U", () => {
    for (const g of stairs) {
      const md = new MeshData();
      pushStairGeometry(md, g, 0, null);
      expect(md.triangleCount).toBeGreaterThan(0);
      const top = Math.max(...heights(md));
      // The last tread is one riser under the floor above.
      const nosings = g.flights[g.flights.length - 1].nosings;
      const lastNosing = nosings[nosings.length - 1].z;
      expect(top).toBeCloseTo(lastNosing, 1);
      expect(Math.min(...heights(md))).toBeGreaterThanOrEqual(-1e-6);
      expect(stairPieces(g)).toHaveLength(3);
      expect(md.signedVolume()).toBeGreaterThan(0);
    }
  });

  it("stop at the cutaway", () => {
    const g = stairs[0];
    const md = new MeshData();
    pushStairGeometry(md, g, 0, 1200);
    expect(Math.max(...heights(md))).toBeLessThanOrEqual(1200 + 1e-6);
  });

  it("clad the treads and risers in stone, the walking surface where the engine put it", () => {
    const T = STAIR_FINISH.tread;
    for (const g of stairs) {
      const md = new MeshData();
      const finish = new MeshData();
      pushStairGeometry(md, g, 0, null, finish);
      expect(finish.triangleCount).toBeGreaterThan(0);
      const nosings = g.flights[g.flights.length - 1].nosings;
      const lastNosing = nosings[nosings.length - 1].z;
      expect(Math.max(...heights(finish))).toBeCloseTo(lastNosing, 1);
      expect(Math.max(...heights(md))).toBeCloseTo(lastNosing - T, 1);
      expect(md.signedVolume()).toBeGreaterThan(0);
      expect(finish.signedVolume()).toBeGreaterThan(0);
      console.info(`stair ${g.stair_id.slice(0, 8)}: concrete ${md.triangleCount}, finish ${finish.triangleCount} triangles`);
      expect(md.triangleCount + finish.triangleCount).toBeLessThan(4000);
    }
  });

  it("stand each tread's nosing out past the riser under it", () => {
    const { tread: T, riser: R, nosing: N } = STAIR_FINISH;
    const g = stairs[0];
    const f = g.flights[0];
    // The first flight rises along +y from y 800, x 1000 to 2000.
    expect(Math.abs(f.up.x)).toBe(0);
    expect(f.up.y).toBe(1);
    const y0 = f.outline[0].y;
    const md = new MeshData();
    const finish = new MeshData();
    pushStairGeometry(md, g, 0, null, finish);
    const inFlight = (p: { x: number; y: number }) => p.x > 1000 - 1 && p.x < 2000 + 1 && p.y < f.outline[2].y;
    const rise = g.riser_mm;
    // At the first nosing line the finish is only the tread, rise - T to rise: open under it.
    const atNose = points(finish).filter((p) => inFlight(p) && Math.abs(p.y - y0) < 0.5);
    expect(atNose.length).toBeGreaterThan(0);
    expect(Math.min(...atNose.map((p) => p.h))).toBeCloseTo(rise - T, 3);
    expect(Math.max(...atNose.map((p) => p.h))).toBeCloseTo(rise, 3);
    // The riser skin stands N back, from the floor up under the tread.
    const atRiser = points(finish).filter((p) => inFlight(p) && Math.abs(p.y - (y0 + N)) < 0.5);
    expect(Math.min(...atRiser.map((p) => p.h))).toBeCloseTo(0, 3);
    // And the concrete is behind the riser skin.
    const concrete = points(md).filter(inFlight);
    expect(Math.min(...concrete.map((p) => p.y))).toBeGreaterThanOrEqual(y0 + N + R - 1e-3);
  });

  it("stop the finish at the cutaway too", () => {
    const md = new MeshData();
    const finish = new MeshData();
    pushStairGeometry(md, stairs[0], 0, 1200, finish);
    expect(Math.max(...heights(finish))).toBeLessThanOrEqual(1200 + 1e-6);
    expect(Math.max(...heights(md))).toBeLessThanOrEqual(1200 + 1e-6);
  });

  it("draw a flight as risers, treads and a soffit", () => {
    const prof = flightProfile(3, 250, 180);
    expect(prof[0]).toEqual({ x: 0, y: 0 });
    expect(prof[1]).toEqual({ x: 0, y: 180 });
    expect(prof[6]).toEqual({ x: 750, y: 540 });
  });
});

describe("decks", () => {
  const deck = (top: number, levelId = "g"): Slab =>
    ({ id: "d", level_id: levelId, slab_kind: "deck", polygon: [], thickness_mm: 100, top_offset_mm: top, material_id: null, railing: null }) as Slab;
  it("read as paving on the ground (a carport, a driveway) and timber when raised (G4 problem 11)", () => {
    expect(deckFinish(deck(0), true)).toBe("mat-paving-stone");
    expect(deckFinish(deck(-150), true)).toBe("mat-paving-stone");
    expect(deckFinish(deck(600), true)).toBe("mat-wood-cladding");
    expect(deckFinish(deck(0), false)).toBe("mat-wood-cladding");
  });
});
