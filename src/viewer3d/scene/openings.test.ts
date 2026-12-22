import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { Opening, OpeningStyle, Wall } from "../../contract/bindings";
import { Kit } from "./kit";
import { MaterialLibrary } from "./materials";
import { buildOpening, DOOR_SWING_OPEN_RAD, setLeafOpen, type DoorLeafTag } from "./openings";

/** A wall along plan +x from the origin, 150 mm thick: the opening frame is the world frame. */
const WALL: Wall = { id: "w1", level_id: "L1", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thickness_mm: 150, height_mm: null, material_id: null };
const T = 0.15;
const FRAME = 0.045;

function opening(type: "door" | "window", style: OpeningStyle, patch: Partial<Opening> = {}): Opening {
  const door = type === "door";
  return {
    id: `o-${type}-${style}`,
    wall_id: WALL.id,
    opening_type: type,
    style,
    offset_mm: 2000,
    width_mm: door ? (style === "swing_single" ? 900 : 1600) : 1200,
    height_mm: door ? 2100 : 1200,
    sill_mm: door ? 0 : 900,
    flip_side: false,
    flip_hinge: false,
    material_id: null,
    ...patch,
  };
}

function build(o: Opening, cutY: number | null = null, exteriorSide: -1 | 0 | 1 = 1): THREE.Group {
  const kit = new Kit();
  kit.cutY = cutY;
  const g = buildOpening(kit, new MaterialLibrary(), o, WALL, 0, { exteriorSide });
  if (!g) throw new Error("no opening");
  g.updateMatrixWorld(true);
  return g;
}

function triangles(root: THREE.Object3D): number {
  let n = 0;
  root.traverse((obj) => {
    const m = obj as THREE.Mesh;
    if (!m.isMesh) return;
    const g = m.geometry;
    n += (g.index ? g.index.count : g.attributes.position.count) / 3;
  });
  return n;
}

function leaves(root: THREE.Object3D): { obj: THREE.Object3D; tag: DoorLeafTag }[] {
  const out: { obj: THREE.Object3D; tag: DoorLeafTag }[] = [];
  root.traverse((o) => {
    const tag = o.userData.doorLeaf as DoorLeafTag | undefined;
    if (tag) out.push({ obj: o, tag });
  });
  return out;
}

function bounds(root: THREE.Object3D): THREE.Box3 {
  root.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(root);
}

const KINDS: [string, Opening][] = [
  ["single swing door", opening("door", "swing_single")],
  ["double swing door", opening("door", "swing_double")],
  ["sliding door", opening("door", "sliding", { width_mm: 1800 })],
  ["cased opening", opening("door", "fixed")],
  ["fixed window", opening("window", "fixed")],
  ["sliding window", opening("window", "sliding", { width_mm: 1500 })],
  ["casement window, two sashes", opening("window", "casement")],
  ["casement window, one sash", opening("window", "casement", { width_mm: 600 })],
  ["jalousie window, two bays", opening("window", "jalousie")],
  ["jalousie window, one bay", opening("window", "jalousie", { width_mm: 800 })],
  ["jalousie window, full height", opening("window", "jalousie", { width_mm: 1500, height_mm: 2000, sill_mm: 300 })],
];

describe("opening triangle budget", () => {
  for (const [name, o] of KINDS) {
    it(`${name} stays under 3000 triangles`, () => {
      const n = triangles(build(o));
      console.log(`[budget] ${name}: ${n} triangles`);
      expect(n).toBeGreaterThan(0);
      expect(n).toBeLessThan(3000);
    });
  }
});

describe("door leaves", () => {
  it("a single swing door yields one tagged leaf, ajar as before", () => {
    const found = leaves(build(opening("door", "swing_single")));
    expect(found).toHaveLength(1);
    const { obj, tag } = found[0];
    expect(tag.kind).toBe("swing");
    // flip_side false (swings to -z) and hinge at the wall start: +1.
    expect(tag.sign).toBe(1);
    expect(tag.rest).toBeCloseTo(32 / 90, 6);
    expect(obj.rotation.y).toBeCloseTo(tag.sign * tag.rest * DOOR_SWING_OPEN_RAD, 6);
    // Pivot on the hinge jamb face, mid leaf on the swing side.
    expect(obj.position.x).toBeCloseTo(2 - 0.45 + FRAME, 6);
    expect(obj.position.z).toBeCloseTo(-(T / 2 - 0.02), 6);
    // The leaf carries the wood and the hardware with it.
    const mats = new Set<string>();
    obj.traverse((m) => {
      if ((m as THREE.Mesh).isMesh) mats.add(((m as THREE.Mesh).material as THREE.Material).uuid);
    });
    expect(mats.size).toBeGreaterThanOrEqual(2);
  });

  it("keeps the tag sign for every hinge and swing side", () => {
    for (const flip_side of [false, true]) {
      for (const flip_hinge of [false, true]) {
        const [{ tag }] = leaves(build(opening("door", "swing_single", { flip_side, flip_hinge })));
        expect(tag.sign).toBe((flip_hinge ? -1 : 1) * (flip_side ? -1 : 1));
      }
    }
  });

  it("a double door yields two tagged leaves, a sliding door one sliding panel", () => {
    expect(leaves(build(opening("door", "swing_double"))).map((l) => l.tag.kind)).toEqual(["swing", "swing"]);
    const slide = leaves(build(opening("door", "sliding", { width_mm: 1800 })));
    expect(slide).toHaveLength(1);
    expect(slide[0].tag.kind).toBe("slide");
    expect(slide[0].obj.position.x).toBeCloseTo(slide[0].tag.closedX + slide[0].tag.rest * (slide[0].tag.openX - slide[0].tag.closedX), 6);
  });

  it("a closed leaf fills the clear opening without running into the jambs", () => {
    for (const flip_hinge of [false, true]) {
      for (const flip_side of [false, true]) {
        const g = build(opening("door", "swing_single", { flip_hinge, flip_side }));
        const [{ obj, tag }] = leaves(g);
        setLeafOpen(obj, tag, 0);
        const b = bounds(obj);
        // Clear opening 2 +- (0.45 - FRAME); the hinge knuckles may sit a
        // few mm into the hinge jamb, nothing else does.
        expect(b.min.x).toBeGreaterThan(2 - 0.45 + FRAME - 0.008);
        expect(b.max.x).toBeLessThan(2 + 0.45 - FRAME + 0.008);
        expect(b.max.x - b.min.x).toBeGreaterThan(0.9 - 2 * FRAME - 0.02);
        // Standing on the floor, under the head.
        expect(b.min.y).toBeGreaterThanOrEqual(0);
        expect(b.max.y).toBeLessThanOrEqual(2.1 - FRAME + 1e-6);
        // The leaf body is on the swing side of the wall's middle: its far
        // face is flush with the wall face there, levers stand beyond.
        const s = flip_side ? 1 : -1;
        const far = s > 0 ? b.max.z : -b.min.z;
        expect(far).toBeGreaterThan(T / 2);
        expect(far).toBeLessThan(T / 2 + 0.08);
      }
    }
  });
});

describe("cutaway", () => {
  const CUT = 1.0;
  for (const [name, o] of KINDS) {
    if (name.startsWith("jalousie")) continue; // slats turn about their middle and may lean a few cm over
    it(`${name} is cut at the cutaway height`, () => {
      const whole = bounds(build(o));
      const cut = bounds(build(o, CUT));
      expect(whole.max.y).toBeGreaterThan(CUT);
      expect(cut.max.y).toBeLessThanOrEqual(CUT + 1e-4);
    });
  }

  it("leaves jalousie slats above the cut out", () => {
    const o = opening("window", "jalousie");
    const whole = build(o);
    const cut = build(o, 1.5);
    expect(triangles(cut)).toBeLessThan(triangles(whole));
    expect(bounds(cut).max.y).toBeLessThan(1.5 + 0.05);
  });

  it("drops a door leaf's upper hardware and keeps the lever under a high cut", () => {
    const o = opening("door", "swing_single");
    const low = build(o, 0.5);
    const high = build(o, 1.2);
    expect(triangles(low)).toBeLessThan(triangles(high));
    expect(leaves(low)).toHaveLength(1);
  });
});
