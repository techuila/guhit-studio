import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { Asset, AssetLight } from "../../contract/bindings";
import catalogSource from "../../../crates/guhit-model/src/catalog.rs?raw";
import { buildAssetForm, hasAssetForm, KNOWN_ASSET_KEYS, lampAnchor, lampMaterial, type LampInfo } from "./assets";
import { Kit } from "./kit";
import { MaterialLibrary } from "./materials";

interface Item {
  key: string;
  w: number;
  d: number;
  h: number;
  elevation: number;
  mount: "floor" | "wall" | "ceiling" | "opening";
  light: AssetLight | null;
}

/**
 * The catalog, read from the Rust source: key, size, elevation, mount and
 * light, so a new key without a form fails here.
 */
const CATALOG: Item[] = catalogSource
  .split("\n")
  .map((line) => {
    const m = line.match(/item\("([a-z0-9-]+)",\s*"[^"]*",\s*A::\w+,\s*([-\d.]+),\s*([-\d.]+),\s*([-\d.]+),\s*([-\d.]+)\)/);
    if (!m) return null;
    const mount = line.match(/M::(Wall|Ceiling|Opening|Floor)/)?.[1].toLowerCase() as Item["mount"] | undefined;
    const lit = line.match(/,\s*([\d.]+),\s*([\d.]+)\),?\s*$/);
    const light = line.trimStart().startsWith("lit(") && lit ? { lumens: Number(lit[1]), kelvin: Number(lit[2]), on: true } : null;
    return { key: m[1], w: Number(m[2]), d: Number(m[3]), h: Number(m[4]), elevation: Number(m[5]), mount: mount ?? "floor", light };
  })
  .filter((x): x is Item => x !== null);

/** The services and devices (Wave 1): from the floor drain up to catalog v2. */
const V2_START = CATALOG.findIndex((c) => c.key === "sofa-leather");
const NEW_KEYS = CATALOG.slice(CATALOG.findIndex((c) => c.key === "floor-drain"), V2_START).map((c) => c.key);
/** Catalog v2 (lane L5): furniture from the pack, built-ins and the site kit. */
const V2_KEYS = CATALOG.slice(V2_START).map((c) => c.key);

function asset(item: Item, patch: Partial<Asset> = {}): Asset {
  return {
    id: `a-${item.key}`,
    level_id: "L1",
    catalog_key: item.key,
    name: item.key,
    category: "furniture",
    position: { x: 0, y: 0 },
    rotation_deg: 0,
    width_mm: item.w,
    depth_mm: item.d,
    height_mm: item.h,
    elevation_mm: item.elevation,
    light: item.light,
    links: [],
    circuit: "",
    ...patch,
  };
}

function build(item: Item, patch: Partial<Asset> = {}, cutY: number | null = null) {
  const kit = new Kit();
  kit.cutY = cutY;
  const lib = new MaterialLibrary();
  const g = buildAssetForm(kit, lib, asset(item, patch), Math.max(item.elevation, 0) / 1000);
  g.updateMatrixWorld(true);
  return { g, kit, lib };
}

function meshes(g: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  g.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh);
  });
  return out;
}

function triangles(g: THREE.Object3D): number {
  let n = 0;
  for (const m of meshes(g)) {
    const geo = m.geometry;
    n += (geo.index ? geo.index.count : geo.getAttribute("position").count) / 3;
  }
  return n;
}

const item = (key: string) => {
  const it = CATALOG.find((c) => c.key === key);
  if (!it) throw new Error(`not in the catalog: ${key}`);
  return it;
};

describe("catalog forms", () => {
  it("reads the catalog, mounts and lights from catalog.rs", () => {
    expect(CATALOG.length).toBeGreaterThanOrEqual(57);
    expect(NEW_KEYS.length).toBe(33);
    expect(item("switch-1").mount).toBe("wall");
    expect(item("light-ceiling").mount).toBe("ceiling");
    expect(item("aircon-window").mount).toBe("opening");
    expect(item("light-tube").light).toEqual({ lumens: 1800, kelvin: 6500, on: true });
    expect(item("switch-1").light).toBeNull();
  });

  it("has a form for every catalog key", () => {
    for (const { key } of CATALOG) expect(hasAssetForm(key), key).toBe(true);
    for (const key of NEW_KEYS) expect(KNOWN_ASSET_KEYS, key).toContain(key);
  });

  it("builds every new key into more than the fallback box", () => {
    for (const key of NEW_KEYS) {
      const { g } = build(item(key));
      expect(meshes(g).length, key).toBeGreaterThan(0);
      expect(triangles(g), key).toBeGreaterThan(12);
    }
  });

  it("keeps triangle counts low: plates under 200, units under 3000", () => {
    const plates = ["switch-1", "switch-2", "switch-3", "outlet-duplex", "outlet-counter", "outlet-spo", "outlet-aircon", "outlet-outdoor", "doorbell-button"];
    for (const key of plates) expect(triangles(build(item(key)).g), key).toBeLessThan(200);
    for (const key of NEW_KEYS) expect(triangles(build(item(key)).g), key).toBeLessThan(3000);
  });

  it("stays inside its footprint and never reaches behind the wall", () => {
    for (const key of NEW_KEYS) {
      const it = item(key);
      const box = new THREE.Box3().setFromObject(build(it).g);
      const w = it.w / 1000;
      const d = it.d / 1000;
      if (it.mount === "wall") {
        // The back sits on the wall face and nothing goes behind it.
        expect(box.min.z, key).toBeGreaterThanOrEqual(-d / 2 - 1e-6);
        expect(box.min.z, key).toBeLessThan(-d / 2 + 0.002);
      }
      expect(box.min.x, key).toBeGreaterThan(-w / 2 - 0.03);
      expect(box.max.x, key).toBeLessThan(w / 2 + 0.03);
    }
  });

  it("hangs ceiling items from the ceiling", () => {
    for (const key of NEW_KEYS.filter((k) => item(k).mount === "ceiling" && k !== "light-pendant")) {
      const it = item(key);
      const box = new THREE.Box3().setFromObject(build(it).g);
      expect(box.max.y, key).toBeCloseTo(it.h / 1000, 3);
      expect(box.min.y, key).toBeGreaterThanOrEqual(-1e-6);
    }
    // The pendant's cord and canopy reach the 3000 mm ceiling from 2000 mm.
    const pendant = new THREE.Box3().setFromObject(build(item("light-pendant")).g);
    expect(pendant.max.y).toBeCloseTo(1.0, 3);
  });

  it("follows a given ceiling height for the pendant cord", () => {
    const it = item("light-pendant");
    const g = buildAssetForm(new Kit(), new MaterialLibrary(), asset(it), 2, false, { ceilingMm: 2700 });
    expect(new THREE.Box3().setFromObject(g).max.y).toBeCloseTo(0.7, 3);
  });

  it("puts the septic tank below the ground, faint, with solid covers at grade", () => {
    const it = item("septic-tank");
    const { g } = build(it);
    // The form's underside is at y = 0 (buildScene stands it at its real
    // elevation); the floor, the default grade, is -elevation above that.
    const grade = -it.elevation / 1000;
    const box = new THREE.Box3().setFromObject(g);
    expect(box.min.y).toBeCloseTo(0, 3);
    expect(box.max.y).toBeLessThan(grade + 0.02);
    expect(box.max.y).toBeGreaterThan(grade - 0.02);
    const faint = meshes(g).filter((m) => (m.material as THREE.Material).transparent);
    const solid = meshes(g).filter((m) => !(m.material as THREE.Material).transparent);
    expect(faint.length).toBeGreaterThan(0);
    expect(solid.length).toBeGreaterThan(0);
    for (const m of faint) expect((m.material as THREE.Material).opacity).toBeLessThan(0.5);
    for (const m of solid) expect(new THREE.Box3().setFromObject(m).min.y).toBeGreaterThan(grade - 0.1);
  });

  it("cuts devices above the cutaway like the furniture", () => {
    const it = item("light-ceiling");
    const { g } = build(it, {}, 1.2);
    expect(meshes(g)).toHaveLength(0);
    const sw = item("switch-1");
    const low = build(sw, {}, 1.2);
    // Tilted rockers overshoot the cut by a fraction of a millimeter, like any rotated part.
    expect(new THREE.Box3().setFromObject(low.g).max.y).toBeLessThanOrEqual(1.2 - sw.elevation / 1000 + 0.001);
  });

  it("builds any size the perf script throws at it", () => {
    for (const key of NEW_KEYS) {
      const { g } = build(item(key), { width_mm: 1000, depth_mm: 800, height_mm: 900, elevation_mm: 0, light: undefined as unknown as null });
      for (const m of meshes(g)) {
        const pos = m.geometry.getAttribute("position");
        for (let i = 0; i < pos.count; i++) expect(Number.isFinite(pos.getX(i)) && Number.isFinite(pos.getY(i)), key).toBe(true);
      }
    }
  });
});

describe("catalog v2 forms", () => {
  const BUILT_INS = ["kitchen-run", "wardrobe-builtin", "vanity", "counter", "shelf-wall"];

  it("reads about fifty new keys, each with its own form", () => {
    expect(V2_KEYS.length).toBeGreaterThanOrEqual(45);
    for (const key of V2_KEYS) expect(KNOWN_ASSET_KEYS, key).toContain(key);
    for (const key of BUILT_INS) expect(V2_KEYS).toContain(key);
  });

  it("builds every one into more than the fallback box, with few triangles", () => {
    for (const key of V2_KEYS) {
      const { g } = build(item(key));
      expect(meshes(g).length, key).toBeGreaterThan(0);
      expect(triangles(g), key).toBeGreaterThan(12);
      expect(triangles(g), key).toBeLessThan(3000);
    }
  });

  it("stays inside its footprint, wall items against the wall", () => {
    for (const key of V2_KEYS) {
      const it = item(key);
      const box = new THREE.Box3().setFromObject(build(it).g);
      const w = it.w / 1000;
      const d = it.d / 1000;
      expect(box.min.x, key).toBeGreaterThan(-w / 2 - 0.03);
      expect(box.max.x, key).toBeLessThan(w / 2 + 0.03);
      expect(box.min.z, key).toBeGreaterThan(-d / 2 - 0.03);
      // Handles stand a little proud of the front, as the oven door handle of the range does.
      expect(box.max.z, key).toBeLessThan(d / 2 + 0.04);
      expect(box.min.y, key).toBeGreaterThanOrEqual(-1e-6);
      if (it.mount === "wall") {
        expect(box.min.z, key).toBeGreaterThanOrEqual(-d / 2 - 1e-6);
        expect(box.min.z, key).toBeLessThan(-d / 2 + 0.002);
      }
    }
  });

  it("hangs the ceiling fan from the ceiling", () => {
    const it = item("ceiling-fan");
    const box = new THREE.Box3().setFromObject(build(it).g);
    expect(box.max.y).toBeCloseTo(it.h / 1000, 3);
    expect(box.max.x - box.min.x).toBeGreaterThan(it.w / 1000 * 0.75);
  });

  it("puts a kitchen run's sink and cooktop where its options say, and its wall cabinets only when asked", () => {
    const it = item("kitchen-run");
    const tall = (patch: Partial<Asset>) => new THREE.Box3().setFromObject(build(it, patch).g).max.y;
    // Upper cabinets reach 2150 mm by default; without them the run stops at the counter and faucet.
    expect(tall({})).toBeCloseTo(2.15, 2);
    expect(tall({ built_in: { upper: false, sink_at_mm: 700, cooktop_at_mm: 1800, doors: 5 } })).toBeLessThan(1.2);
    // The faucet stands at the sink: it is the tallest part over the counter.
    const faucetX = (sink: number) => {
      const g = build(it, { built_in: { upper: false, sink_at_mm: sink, cooktop_at_mm: null, doors: 5 } }).g;
      let best = { x: 0, y: -1 };
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        const pos = m.geometry.getAttribute("position");
        for (let i = 0; i < pos.count; i++) if (pos.getY(i) > best.y) best = { x: pos.getX(i), y: pos.getY(i) };
      });
      return best.x;
    };
    expect(faucetX(600)).toBeCloseTo(-1.2 + 0.6, 1);
    expect(faucetX(1800)).toBeCloseTo(-1.2 + 1.8, 1);
  });

  it("draws a door per option across a built-in wardrobe", () => {
    const it = item("wardrobe-builtin");
    const fronts = (doors: number) => triangles(build(it, { built_in: { upper: false, sink_at_mm: null, cooktop_at_mm: null, doors } }).g);
    expect(fronts(4)).toBeGreaterThan(fronts(2));
  });

  it("gives the lamp posts a glowing lantern and a light anchor inside it", () => {
    for (const key of ["lamp-post", "lamp-post-classic"]) {
      const it = item(key);
      expect(it.light, key).not.toBeNull();
      const { g } = build(it);
      const lamp = g.userData.lamp as LampInfo;
      expect(lamp, key).toBeDefined();
      const anchor = new THREE.Vector3(...lamp.anchor);
      const inGlow = meshes(g)
        .filter((m) => m.userData.lampPart === true)
        .some((m) => new THREE.Box3().setFromObject(m).containsPoint(anchor));
      expect(inGlow, key).toBe(true);
    }
  });

  it("cuts tall built-ins at the cutaway", () => {
    const { g } = build(item("wardrobe-builtin"), {}, 1.2);
    expect(new THREE.Box3().setFromObject(g).max.y).toBeLessThanOrEqual(1.2 + 0.03);
  });
});

describe("light fixtures", () => {
  const LIGHTS = NEW_KEYS.filter((k) => item(k).light !== null);

  it("are the eight light keys", () => {
    expect(LIGHTS.sort()).toEqual(
      ["light-ceiling", "light-downlight", "light-floor-lamp", "light-outdoor", "light-pendant", "light-table-lamp", "light-tube", "light-wall"].sort(),
    );
  });

  /** One glow material per fixture form, on the lampPart meshes only, off, casting no shadow. */
  function glowOf(g: THREE.Object3D, key: string): THREE.MeshStandardMaterial {
    const parts = meshes(g).filter((m) => m.userData.lampPart === true);
    expect(parts.length, key).toBeGreaterThan(0);
    const mats = new Set(parts.map((p) => p.material));
    expect(mats.size, key).toBe(1);
    const mat = [...mats][0] as THREE.MeshStandardMaterial;
    expect(mat.emissiveIntensity, key).toBe(0);
    for (const p of parts) expect(p.castShadow, key).toBe(false);
    for (const m of meshes(g).filter((m) => m.userData.lampPart !== true)) expect(m.material, key).not.toBe(mat);
    return mat;
  }

  it("tag their glowing part with the fixture's glow material", () => {
    const lib = new MaterialLibrary();
    const perFixture = typeof (lib as unknown as { lampGlow?: unknown }).lampGlow === "function";
    for (const key of LIGHTS) {
      const it = item(key);
      const mat = glowOf(buildAssetForm(new Kit(), lib, asset(it), 0), key);
      // The light rig's per-fixture material when the library has one, else the per-kelvin one.
      if (perFixture) expect(mat.userData.lampGlow, key).toBe(`a-${key}`);
      else expect(mat, key).toBe(lampMaterial(lib, it.light!.kelvin));
    }
  });

  it("fall back to one shared material per color temperature", () => {
    const lib = new MaterialLibrary();
    // A library without the per-fixture glow.
    (lib as unknown as { lampGlow?: unknown }).lampGlow = undefined;
    for (const key of LIGHTS) {
      const it = item(key);
      const mat = glowOf(buildAssetForm(new Kit(), lib, asset(it), 0), key);
      expect(mat, key).toBe(lampMaterial(lib, it.light!.kelvin));
      expect(mat.userData.lampKelvin).toBe(it.light!.kelvin);
    }
  });

  it("share one material per color temperature, a different one per temperature", () => {
    const lib = new MaterialLibrary();
    const warm = lampMaterial(lib, 2700);
    expect(lampMaterial(lib, 2700)).toBe(warm);
    expect(lampMaterial(lib, 3000)).not.toBe(warm);
    expect(lampMaterial(lib, 6500).emissive.b).toBeGreaterThan(warm.emissive.b);
    expect(warm.emissive.r).toBeGreaterThan(warm.emissive.b);
  });

  it("carry a light anchor inside or just under the fixture", () => {
    for (const key of LIGHTS) {
      const it = item(key);
      const { g } = build(it);
      const lamp = g.userData.lamp as LampInfo;
      expect(lamp, key).toBeDefined();
      expect(lamp.kelvin).toBe(it.light!.kelvin);
      expect(lamp.lumens).toBe(it.light!.lumens);
      expect(lamp.on).toBe(true);
      const w = it.w / 1000;
      const d = it.d / 1000;
      const h = it.h / 1000;
      expect(lampAnchor(key, w, d, h)?.anchor).toEqual(lamp.anchor);
      const [x, y, z] = lamp.anchor;
      expect(Math.abs(x), key).toBeLessThanOrEqual(w / 2);
      expect(Math.abs(z), key).toBeLessThanOrEqual(d / 2);
      expect(y, key).toBeGreaterThanOrEqual(-0.05);
      expect(y, key).toBeLessThanOrEqual(h);
      if (it.mount === "ceiling") expect(lamp.aim, key).toEqual([0, -1, 0]);
    }
  });

  it("puts the anchor of bulb fixtures at the bulb", () => {
    for (const key of ["light-pendant", "light-floor-lamp", "light-table-lamp"]) {
      const it = item(key);
      const { g } = build(it);
      const lamp = g.userData.lamp as LampInfo;
      const anchor = new THREE.Vector3(...lamp.anchor);
      const inGlow = meshes(g)
        .filter((m) => m.userData.lampPart === true)
        .some((m) => new THREE.Box3().setFromObject(m).containsPoint(anchor));
      expect(inGlow, key).toBe(true);
    }
  });

  it("leave a fixture with no light untagged", () => {
    const { g } = build(item("light-ceiling"), { light: null });
    expect(g.userData.lamp).toBeUndefined();
    expect(meshes(g).some((m) => m.userData.lampPart)).toBe(false);
  });

  it("tag a fixture that is switched off, with on false", () => {
    const it = item("light-wall");
    const { g } = build(it, { light: { ...it.light!, on: false } });
    expect((g.userData.lamp as LampInfo).on).toBe(false);
  });
});

describe("kit rounds", () => {
  it("shares one unit geometry per shape and keeps the triangle count down", () => {
    const kit = new Kit();
    const mat = new THREE.MeshStandardMaterial();
    const parent = new THREE.Group();
    const a = kit.round(parent, mat, 0.1, 0.2, 0, 0, 0, { segments: 12 })!;
    const b = kit.round(parent, mat, 0.3, 0.1, 1, 0, 0, { segments: 12 })!;
    expect(a.geometry).toBe(b.geometry);
    expect(a.geometry.index!.count / 3).toBe(48);
    const shade = kit.round(parent, mat, 0.2, 0.2, 0, 0, 0, { segments: 16, top: 0.5, open: true })!;
    // Open shade: both faces of the wall, no caps.
    expect(shade.geometry.getAttribute("position").count / 3).toBe(64);
    kit.dispose();
    expect(kit.geometries).toHaveLength(0);
  });

  it("cuts a round at the cutaway", () => {
    const kit = new Kit();
    kit.cutY = 1;
    const parent = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial();
    expect(kit.round(parent, mat, 0.1, 1, 0, 1.5, 0, { clip: { baseY: 0 } })).toBeNull();
    const m = kit.round(parent, mat, 0.1, 1, 0, 0.5, 0, { clip: { baseY: 0 } })!;
    expect(m.scale.y).toBeCloseTo(0.5, 6);
  });
});

describe("garden plants", () => {
  const PLANTS = ["tree", "tree-flowering", "tree-coconut", "tree-banana", "shrub-bougainvillea", "hedge"];
  /** Every mesh's color and vertices, in a stable order: two equal builds give equal strings. */
  const signature = (g: THREE.Object3D) =>
    meshes(g)
      .map((m) => `${(m.material as THREE.MeshStandardMaterial).color.getHexString()}:${Array.from(m.geometry.getAttribute("position").array, (v) => v.toFixed(5)).join(",")}`)
      .sort()
      .join("|");
  const colors = (g: THREE.Object3D) => new Set(meshes(g).map((m) => (m.material as THREE.MeshStandardMaterial).color.getHexString()));

  it("are catalog items with a form of their own", () => {
    for (const key of PLANTS) {
      expect(item(key).w, key).toBeGreaterThan(0);
      expect(KNOWN_ASSET_KEYS, key).toContain(key);
    }
    expect(item("tree-coconut")).toMatchObject({ w: 4000, d: 4000, h: 8000 });
    expect(item("tree-banana")).toMatchObject({ w: 2000, d: 2000, h: 3000 });
    expect(item("shrub-bougainvillea")).toMatchObject({ w: 1500, d: 1500, h: 1500 });
  });

  it("stay under the triangle cap, far richer than four balls", () => {
    const counts: Record<string, number> = {};
    for (const key of PLANTS) {
      const n = triangles(build(item(key)).g);
      counts[key] = n;
      expect(n, key).toBeLessThan(3000);
      expect(n, key).toBeGreaterThan(600);
    }
    // At other sizes too: a long hedge and a tall, narrow palm.
    expect(triangles(build(item("hedge"), { width_mm: 12000, depth_mm: 800, height_mm: 1800 }).g)).toBeLessThan(3000);
    expect(triangles(build(item("hedge"), { width_mm: 400, depth_mm: 300, height_mm: 400 }).g)).toBeLessThan(3000);
    expect(triangles(build(item("tree-coconut"), { width_mm: 2500, depth_mm: 2500, height_mm: 12000 }).g)).toBeLessThan(3000);
    console.info("garden plant triangles", counts);
  });

  it("draw the same plant on every build, and a different one for another asset", () => {
    for (const key of PLANTS) {
      const a = signature(build(item(key)).g);
      expect(signature(build(item(key)).g), key).toBe(a);
      expect(signature(build(item(key), { id: `other-${key}` }).g), key).not.toBe(a);
    }
  });

  it("stand on the ground inside their box at any size", () => {
    const sizes: Partial<Asset>[] = [{}, { width_mm: 1000, depth_mm: 800, height_mm: 900 }, { width_mm: 6000, depth_mm: 2500, height_mm: 9000 }];
    for (const key of PLANTS) {
      for (const patch of sizes) {
        const it = item(key);
        const { g } = build(it, patch);
        const w = (patch.width_mm ?? it.w) / 1000;
        const d = (patch.depth_mm ?? it.d) / 1000;
        const h = (patch.height_mm ?? it.h) / 1000;
        const box = new THREE.Box3().setFromObject(g);
        const label = `${key} ${w}x${d}x${h}`;
        expect(box.min.y, label).toBeGreaterThanOrEqual(-1e-6);
        // Something touches the ground: a trunk, stems, the hedge's soil.
        expect(box.min.y, label).toBeLessThan(0.01);
        expect(box.max.y, label).toBeLessThanOrEqual(h + 1e-4);
        expect(box.max.y, label).toBeGreaterThan(h * 0.85);
        expect(box.min.x, label).toBeGreaterThanOrEqual(-w / 2 - 1e-4);
        expect(box.max.x, label).toBeLessThanOrEqual(w / 2 + 1e-4);
        expect(box.min.z, label).toBeGreaterThanOrEqual(-d / 2 - 1e-4);
        expect(box.max.z, label).toBeLessThanOrEqual(d / 2 + 1e-4);
        // The crown fills most of the footprint (a round crown, its narrow side).
        expect(Math.min(box.max.x - box.min.x, box.max.z - box.min.z), label).toBeGreaterThan(Math.min(w, d) * 0.7);
        for (const m of meshes(g)) {
          const pos = m.geometry.getAttribute("position");
          for (let i = 0; i < pos.count; i++) expect(Number.isFinite(pos.getX(i) + pos.getY(i) + pos.getZ(i)), label).toBe(true);
        }
      }
    }
  });

  it("give every plant a bark or stem and at least three shades of its leaves", () => {
    expect(colors(build(item("tree")).g).size).toBeGreaterThanOrEqual(4);
    expect(colors(build(item("tree-coconut")).g).size).toBeGreaterThanOrEqual(6);
    expect(colors(build(item("tree-banana")).g).size).toBeGreaterThanOrEqual(5);
    expect(colors(build(item("hedge")).g).size).toBeGreaterThanOrEqual(5);
    // The bougainvillea flowers: magenta bracts over green.
    expect(colors(build(item("shrub-bougainvillea")).g)).toContain("c42a7c");
  });

  it("puts the hedge's leaves on stems, clear of the ground", () => {
    const { g } = build(item("hedge"));
    const stems = meshes(g).find((m) => (m.material as THREE.MeshStandardMaterial).color.getHexString() === "5a4632")!;
    expect(stems).toBeDefined();
    expect(new THREE.Box3().setFromObject(stems).min.y).toBeCloseTo(0, 4);
    for (const m of meshes(g)) {
      const hex = (m.material as THREE.MeshStandardMaterial).color.getHexString();
      if (hex === "5a4632" || hex === "4a3b2d") continue;
      expect(new THREE.Box3().setFromObject(m).min.y, hex).toBeGreaterThan(0.1);
    }
  });

  it("leaves out what is above the cutaway when a plant stands indoors", () => {
    const { g } = build(item("tree-banana"), {}, 1.2);
    expect(new THREE.Box3().setFromObject(g).max.y).toBeLessThanOrEqual(1.2 + 1e-4);
    expect(triangles(g)).toBeGreaterThan(12);
  });
});
