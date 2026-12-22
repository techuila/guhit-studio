import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { MaterialLibrary } from "../scene/materials";
import { PIPE_RENDER_LOOK, SLEEVE_RENDER_LOOK } from "../scene/pipeLooks";
import { floatGeometry, needsFloat, tracePipesReal } from "./renderScene";

/** A triangle stored the way the pack's meshopt models are: normalized Int16 positions and Int8 normals, interleaved. */
function quantized(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const pos = new THREE.InterleavedBuffer(new Int16Array([32767, 0, 0, 0, 0, 0, 32767, 0, 0, 16384, 0, 0]), 4);
  g.setAttribute("position", new THREE.InterleavedBufferAttribute(pos, 3, 0, true));
  const nor = new THREE.InterleavedBuffer(new Int8Array([0, 127, 0, 0, 0, 127, 0, 0, 0, 127, 0, 0]), 4);
  g.setAttribute("normal", new THREE.InterleavedBufferAttribute(nor, 3, 0, true));
  g.setIndex([0, 1, 2]);
  return g;
}

describe("float copies for the path tracer", () => {
  it("spots quantized, normalized or interleaved geometry and leaves plain floats alone", () => {
    expect(needsFloat(quantized())).toBe(true);
    expect(needsFloat(new THREE.BoxGeometry(1, 1, 1))).toBe(false);
  });

  it("scales quantized values back to what the raster view draws", () => {
    const src = quantized();
    const out = floatGeometry(src);
    expect(needsFloat(out)).toBe(false);
    const p = out.getAttribute("position");
    expect(p.array).toBeInstanceOf(Float32Array);
    expect(p.getX(0)).toBeCloseTo(1, 4);
    expect(p.getZ(1)).toBeCloseTo(1, 4);
    expect(p.getY(2)).toBeCloseTo(0.5, 3);
    expect(out.getAttribute("normal").getY(0)).toBeCloseTo(1, 4);
    expect(Array.from(out.getIndex()!.array)).toEqual([0, 1, 2]);
    // The source, shared with the live view, is untouched.
    expect(src.getAttribute("position").array).toBeInstanceOf(Int16Array);
  });
});

describe("pipes in the path tracer", () => {
  const hex = (c: THREE.Color) => `#${c.getHexString(THREE.SRGBColorSpace)}`;

  it("get their real pipe material, give off no light, and other materials keep theirs", () => {
    const lib = new MaterialLibrary();
    lib.category = "pipe";
    const cold = lib.pipe("#2b7bd0", "cold_water");
    const drain = lib.pipe("#9b6a35", "drainage");
    const copper = lib.pipe("#b0428f", "refrigerant");
    // Made before materials carried their system: known by its token color.
    const hot = lib.pipe("#e0563a");
    const sleeve = lib.plain("#a4a8ad", 0.6);
    sleeve.userData.pipeSleeve = true;
    lib.category = "";
    const wall = lib.get("mat-chb-painted");
    wall.emissive.setRGB(0.2, 0.2, 0.2);
    const wallColor = hex(wall.color);
    expect(cold.emissive.getHex()).not.toBe(0);
    expect(tracePipesReal(lib)).toBe(5);
    for (const [mat, look] of [
      [cold, PIPE_RENDER_LOOK.cold_water],
      [drain, PIPE_RENDER_LOOK.drainage],
      [copper, PIPE_RENDER_LOOK.refrigerant],
      [hot, PIPE_RENDER_LOOK.hot_water],
      [sleeve, SLEEVE_RENDER_LOOK],
    ] as const) {
      expect(hex(mat.color)).toBe(look.color);
      expect(mat.roughness).toBeCloseTo(look.roughness);
      expect(mat.metalness).toBeCloseTo(look.metalness);
      expect(mat.emissive.getHex()).toBe(0);
    }
    expect(copper.metalness).toBe(1);
    expect(wall.emissive.r).toBeCloseTo(0.2);
    expect(hex(wall.color)).toBe(wallColor);
  });

  it("leave the live view's library alone", () => {
    const live = new MaterialLibrary();
    const render = new MaterialLibrary();
    const livePipe = live.pipe("#2b7bd0", "cold_water");
    render.pipe("#2b7bd0", "cold_water");
    tracePipesReal(render);
    expect(hex(livePipe.color)).toBe("#2b7bd0");
    expect(livePipe.emissive.getHex()).not.toBe(0);
  });
});
