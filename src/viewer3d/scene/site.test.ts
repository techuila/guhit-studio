// The lot in the 3D view: edging round the boundary, and the street (sidewalk,
// curbs, asphalt, center line) along each road side, on the lawn's ground.

import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { DocState, Element, Lot, LotSide } from "../../contract/bindings";
import fixture from "../../../fixtures/sample-bungalow.docstate.json";
import type { MeshData } from "../geom/meshData";
import { buildScene, PLINTH_MM } from "./buildScene";
import { MaterialLibrary } from "./materials";
import { CURB_MM, EDGING_MM, ROAD_RUN_ON_MM, ROAD_TOP_MM, SIDEWALK_MM, siteParts } from "./site";

const G = -150;
const side = (role: LotSide["role"], road_width_mm: number | null = null): LotSide => ({ role, setback_mm: 0, road: role === "road" ? "Rizal St." : "", road_width_mm });
/** A 10 m by 20 m lot, counter-clockwise from the south-west corner: side 0 south, 1 east, 2 north, 3 west. */
const lot = (sides: LotSide[], cw = false): Lot => {
  const corners = [
    { x: 0, y: 0 },
    { x: 10000, y: 0 },
    { x: 10000, y: 20000 },
    { x: 0, y: 20000 },
  ];
  if (!cw) return { id: "lot1", corners, sides, grade_mm: 0 };
  // The same lot wound clockwise from the south-east corner: side 0 is still the south side.
  const order = [1, 0, 3, 2];
  return { id: "lot1", corners: order.map((i) => corners[i]), sides, grade_mm: 0 };
};

/** Bounds of a MeshData in plan mm and height mm. */
function planBounds(md: MeshData) {
  const b = md.bounds()!;
  return { minX: b.min[0] * 1000, maxX: b.max[0] * 1000, minY: -b.max[2] * 1000, maxY: -b.min[2] * 1000, minH: b.min[1] * 1000, maxH: b.max[1] * 1000 };
}

/** Area, m2, of the upward faces of a MeshData at height `h` mm. */
function topArea(md: MeshData, h: number): number {
  let a = 0;
  const p = md.positions;
  for (let i = 0; i < p.length; i += 9) {
    const u = [p[i + 3] - p[i], p[i + 4] - p[i + 1], p[i + 5] - p[i + 2]];
    const v = [p[i + 6] - p[i], p[i + 7] - p[i + 1], p[i + 8] - p[i + 2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(n[0], n[1], n[2]);
    if (n[1] / len > 0.99 && Math.abs(p[i + 1] * 1000 - h) < 0.5) a += len / 2;
  }
  return a;
}

const total = (parts: ReturnType<typeof siteParts>) => Object.values(parts).reduce((n, md) => n + md.triangleCount, 0);

describe("site parts", () => {
  it("edge the lot all round and draw no street without a road side", () => {
    const parts = siteParts(lot([side("side"), side("side"), side("rear"), side("side")]), G);
    expect(parts.road.triangleCount).toBe(0);
    expect(parts.sidewalk.triangleCount).toBe(0);
    expect(parts.curb.triangleCount).toBe(0);
    expect(parts.marking.triangleCount).toBe(0);
    // A prism per side: two on top, eight round the sides, none underneath.
    expect(parts.edging.triangleCount).toBe(4 * 10);
    const b = planBounds(parts.edging);
    // Inside the boundary, never outside it.
    expect(b.minX).toBeCloseTo(0, 3);
    expect(b.maxX).toBeCloseTo(10000, 3);
    expect(b.maxH).toBeCloseTo(G + EDGING_MM.top, 3);
    expect(topArea(parts.edging, G + EDGING_MM.top)).toBeCloseTo((10 * 20 - (10 - 0.24) * (20 - 0.24)), 4);
  });

  it("lay a road, its curbs and a sidewalk along a road side, outside the lot", () => {
    for (const cw of [false, true]) {
      const parts = siteParts(lot([side("road"), side("side"), side("rear"), side("side")], cw), G);
      const r = planBounds(parts.road);
      const r0 = SIDEWALK_MM + CURB_MM.width;
      // South of the lot, 6 m wide, running on past both corners.
      expect(r.maxY, `cw ${cw}`).toBeCloseTo(-r0, 3);
      expect(r.minY, `cw ${cw}`).toBeCloseTo(-r0 - 6000, 3);
      expect(r.minX).toBeCloseTo(-ROAD_RUN_ON_MM, 3);
      expect(r.maxX).toBeCloseTo(10000 + ROAD_RUN_ON_MM, 3);
      expect(r.maxH).toBeCloseTo(G + ROAD_TOP_MM, 3);
      const s = planBounds(parts.sidewalk);
      expect(s.maxY).toBeCloseTo(0, 3);
      expect(s.minY).toBeCloseTo(-SIDEWALK_MM, 3);
      // Two curbs: one between sidewalk and road, one on the far side.
      const c = planBounds(parts.curb);
      expect(c.maxY).toBeCloseTo(-SIDEWALK_MM, 3);
      expect(c.minY).toBeCloseTo(-r0 - 6000 - CURB_MM.width, 3);
      expect(c.maxH).toBeCloseTo(G + CURB_MM.top, 3);
      expect(parts.marking.triangleCount).toBeGreaterThan(0);
      expect(planBounds(parts.marking).minY).toBeCloseTo(-r0 - 3000 - 60, 3);
    }
  });

  it("follows the side's road width", () => {
    const parts = siteParts(lot([side("road", 10000), side("side"), side("rear"), side("side")]), G);
    const r = planBounds(parts.road);
    expect(r.maxY - r.minY).toBeCloseTo(10000, 3);
    // A lane too narrow for two gets no center line.
    expect(siteParts(lot([side("road", 4000), side("side"), side("rear"), side("side")]), G).marking.triangleCount).toBe(0);
  });

  it("miters the corner of a corner lot: the two roads meet without overlapping", () => {
    const parts = siteParts(lot([side("road"), side("road"), side("rear"), side("side")]), G);
    const r0 = (SIDEWALK_MM + CURB_MM.width) / 1000;
    const south = 6 * ((r0 + 10 + ROAD_RUN_ON_MM / 1000) + (r0 + 6 + 10 + ROAD_RUN_ON_MM / 1000)) / 2;
    const east = 6 * ((r0 + 20 + ROAD_RUN_ON_MM / 1000) + (r0 + 6 + 20 + ROAD_RUN_ON_MM / 1000)) / 2;
    expect(topArea(parts.road, G + ROAD_TOP_MM)).toBeCloseTo(south + east, 3);
  });

  it("sits above the lawn and its contact shadow, and starts under it", () => {
    const parts = siteParts(lot([side("road"), side("road"), side("rear"), side("side")]), G);
    for (const [name, md] of Object.entries(parts)) {
      const b = planBounds(md);
      expect(b.maxH - G, name).toBeGreaterThanOrEqual(10);
      // Solids reach under the lawn; the center line is paint on the road, top faces only.
      if (name === "marking") expect(b.minH - G).toBeCloseTo(b.maxH - G, 6);
      else expect(b.minH, name).toBeLessThanOrEqual(G);
    }
    expect(total(parts)).toBeLessThan(2000);
  });

  it("draws nothing for a degenerate lot", () => {
    const flat: Lot = { id: "l", corners: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 10000, y: 0 }], sides: [side("road"), side("road"), side("road")], grade_mm: 0 };
    expect(total(siteParts(flat, G))).toBe(0);
    expect(total(siteParts({ ...flat, corners: [] }, G))).toBe(0);
  });
});

describe("site in the scene", () => {
  const base = fixture as unknown as DocState;
  const lotEl = (sides: LotSide[]): Element => ({
    kind: "lot",
    id: "lot1",
    corners: [
      { x: -8000, y: -8000 },
      { x: 24000, y: -8000 },
      { x: 24000, y: 22000 },
      { x: -8000, y: 22000 },
    ],
    sides,
    grade_mm: 150,
  });
  const build = (doc: DocState) => {
    const lib = new MaterialLibrary();
    const built = buildScene(doc, lib, { cutaway: false, activeLevelId: null, packModels: false });
    const site = built.root.children.find((o) => o.name === "site") ?? null;
    let tris = 0;
    site?.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) tris += m.geometry.getAttribute("position").count / 3;
    });
    const box = site ? new THREE.Box3().setFromObject(site) : null;
    built.kit.dispose();
    lib.dispose();
    return { site, tris, box };
  };

  it("draws nothing without a lot", () => {
    expect(build(structuredClone(base)).site).toBeNull();
  });

  it("draws the lot and its road on the lawn, tagged as the lot", () => {
    const doc = structuredClone(base);
    doc.project.elements.push(lotEl([side("road", 8000), side("side"), side("rear"), side("side")]));
    const { site, tris, box } = build(doc);
    expect(site).not.toBeNull();
    expect(site!.userData.elementId).toBe("lot1");
    expect(site!.children.length).toBe(5);
    expect(tris).toBeLessThan(2000);
    const ground = -PLINTH_MM / 1000;
    expect(box!.min.y).toBeCloseTo(ground - 0.03, 4);
    expect(box!.max.y).toBeCloseTo(ground + CURB_MM.top / 1000, 4);
    // The road runs along the south side: world z is minus plan y.
    expect(box!.max.z).toBeCloseTo((8000 + SIDEWALK_MM + 2 * CURB_MM.width + 8000) / 1000, 3);
  });

  it("follows the Site layer", () => {
    const doc = structuredClone(base);
    doc.project.elements.push(lotEl([side("road"), side("side"), side("rear"), side("side")]));
    doc.project.layers = (doc.project.layers ?? []).map((l) => (l.key === "site" ? { ...l, visible: false } : l));
    expect(build(doc).site).toBeNull();
  });
});
