import { describe, expect, it } from "vitest";
import { MeshData } from "../geom/meshData";
import { BASE_BAND_PROUD_MM, CEILING_THICK_MM, COPING_OVERHANG_MM, COPING_THICK_MM, facePieces, pushBaseBand, pushCeiling, pushCoping, pushCornice, pushLining, pushThreshold, type OpeningSpan } from "./shell";

/** A 4 x 3 m room, counter-clockwise, inner wall faces. */
const ROOM = [
  { x: 0, y: 0 },
  { x: 4000, y: 0 },
  { x: 4000, y: 3000 },
  { x: 0, y: 3000 },
];
/** On the wall under the room's first edge (centerline 75 mm outside the face). */
const DOOR: OpeningSpan = { a: { x: 500, y: -75 }, b: { x: 1400, y: -75 }, halfThick: 75, bottom: 0, top: 2100 };
const WINDOW: OpeningSpan = { a: { x: 2000, y: -75 }, b: { x: 3200, y: -75 }, halfThick: 75, bottom: 900, top: 2100 };

/** Bounds of a mesh: positions are world meters, x east, y up, z south. */
function extent(md: MeshData) {
  const p = md.positions;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], p[i + k]);
      hi[k] = Math.max(hi[k], p[i + k]);
    }
  }
  return { lo, hi };
}

describe("a room's wall faces", () => {
  it("are whole on a wall with no opening", () => {
    const pieces = facePieces(ROOM, [], 2700);
    expect(pieces).toHaveLength(4);
    expect(pieces.every((p) => p.bottom === 0 && p.top === 2700)).toBe(true);
  });

  it("keep the wall over a door and around a window", () => {
    const first = facePieces(ROOM, [DOOR, WINDOW], 2700).filter((p) => p.a.y === 0 && p.b.y === 0);
    const at = (x0: number) => first.filter((p) => p.a.x === x0).map((p) => [p.bottom, p.top]);
    expect(at(0)).toEqual([[0, 2700]]);
    // Over the door only.
    expect(at(500)).toEqual([[2100, 2700]]);
    expect(at(1400)).toEqual([[0, 2700]]);
    // Under and over the window.
    expect(at(2000)).toEqual([
      [0, 900],
      [2100, 2700],
    ]);
    expect(at(3200)).toEqual([[0, 2700]]);
  });

  it("ignore an opening in a wall the room does not touch", () => {
    const far: OpeningSpan = { ...DOOR, a: { x: 500, y: -900 }, b: { x: 1400, y: -900 } };
    expect(facePieces(ROOM, [far], 2700)).toHaveLength(4);
  });

  it("stop at a cut height below the heads", () => {
    const pieces = facePieces(ROOM, [DOOR], 1200).filter((p) => p.a.y === 0 && p.b.y === 0);
    expect(pieces.map((p) => [p.a.x, p.bottom, p.top])).toEqual([
      [0, 0, 1200],
      [1400, 0, 1200],
    ]);
  });
});

describe("shell parts", () => {
  it("line the walls between the floor and the ceiling", () => {
    const md = new MeshData();
    pushLining(md, ROOM, [DOOR], 3000, 2700);
    const { lo, hi } = extent(md);
    expect(lo[1]).toBeCloseTo(3);
    expect(hi[1]).toBeCloseTo(5.7);
  });

  it("hang the ceiling board at its underside, with a cornice under it", () => {
    const board = new MeshData();
    pushCeiling(board, [ROOM], 2688, true);
    const b = extent(board);
    expect(b.lo[1]).toBeCloseTo(2.688);
    expect(b.hi[1]).toBeCloseTo(2.688);
    const closed = new MeshData();
    pushCeiling(closed, [ROOM], 2388, false);
    expect(extent(closed).hi[1]).toBeCloseTo((2388 + CEILING_THICK_MM) / 1000);
    const cornice = new MeshData();
    pushCornice(cornice, ROOM, 2688);
    const c = extent(cornice);
    expect(c.hi[1]).toBeCloseTo(2.688);
    expect(c.lo[1]).toBeCloseTo(2.638);
  });

  it("lay a threshold the width of the door and the depth of its wall", () => {
    const md = new MeshData();
    pushThreshold(md, DOOR, 0, 12);
    const { lo, hi } = extent(md);
    expect(hi[0] - lo[0]).toBeCloseTo(0.9);
    expect(hi[2] - lo[2]).toBeCloseTo(0.15);
    expect(hi[1]).toBeCloseTo(0.012);
  });

  it("stand the base band proud of the footprint, below the floor", () => {
    const md = new MeshData();
    pushBaseBand(md, ROOM, -150, -2);
    const { lo, hi } = extent(md);
    expect(hi[0] - lo[0]).toBeCloseTo((4000 + 2 * BASE_BAND_PROUD_MM) / 1000);
    expect(hi[1]).toBeCloseTo(-0.002);
    expect(lo[1]).toBeCloseTo(-0.15);
  });

  it("cap a fence past both faces", () => {
    const fence = [
      { x: 0, y: -50 },
      { x: 6000, y: -50 },
      { x: 6000, y: 50 },
      { x: 0, y: 50 },
    ];
    const md = new MeshData();
    pushCoping(md, fence, 1800);
    const { lo, hi } = extent(md);
    expect(hi[2] - lo[2]).toBeCloseTo((100 + 2 * COPING_OVERHANG_MM) / 1000);
    expect(hi[1]).toBeCloseTo((1800 + COPING_THICK_MM) / 1000);
  });
});
