// Small door and window hardware: rods, plates, lever sets, butt hinges.
//
// Every part here is a few millimeters to a few centimeters across, so the
// parts are plain (no eased edge) and low-sided to keep an opening inside its
// triangle budget. Local frame as in openings.ts: +x along the wall, +y up,
// +z to the right of the wall direction. Meters.
//
// Cutaway: a part that lies across the wall plane is never cut in half. A rod
// standing upright is cut like a box; anything else is left out whole once
// its top reaches above the cutaway height.

import * as THREE from "three";
import type { Kit } from "./kit";

/** What every hardware call needs: the kit, and the world y of the opening's base (for the cutaway). */
export interface Parts {
  kit: Kit;
  baseY: number;
}

/** Lever rose: 52 mm across, 9 mm thick. */
export const ROSE_R = 0.026;
export const ROSE_T = 0.009;
/** Lever neck from the rose to the arm, and the arm itself. */
const NECK_R = 0.0075;
const NECK_L = 0.045;
const ARM_L = 0.125;
const ARM_RY = 0.0095;
const ARM_RZ = 0.007;
/** How far the lever arm's center stands off the leaf face. */
export const LEVER_REACH = ROSE_T + NECK_L - ARM_RZ;
/** A butt hinge knuckle. */
export const KNUCKLE_R = 0.0065;

function above(p: Parts, top: number): boolean {
  return p.kit.cutY !== null && p.baseY + top > p.kit.cutY + 1e-6;
}

/**
 * A round rod along `axis`, centered at (x, y, z). Lying along x or z, `ry`
 * is its half size up and down and `rh` its other half size. Upright, `rh`
 * is its half size along x and `ry` along z.
 */
export function rod(
  p: Parts,
  parent: THREE.Object3D,
  mat: THREE.Material,
  ry: number,
  rh: number,
  length: number,
  axis: "x" | "y" | "z",
  x: number,
  y: number,
  z: number,
  segments = 12,
): THREE.Mesh | null {
  if (axis === "y") {
    return p.kit.round(parent, mat, rh, length, x, y - length / 2, z, { segments, radiusZ: ry, clip: { baseY: p.baseY } });
  }
  if (above(p, y + ry)) return null;
  // The unit cylinder stands on y. Turned about z its x scale becomes the
  // height; turned about x its z scale does.
  const m = p.kit.round(parent, mat, axis === "x" ? ry : rh, length, x, y - length / 2, z, {
    segments,
    radiusZ: axis === "x" ? rh : ry,
  });
  if (!m) return null;
  m.position.set(x, y, z);
  if (axis === "x") m.rotation.z = Math.PI / 2;
  else m.rotation.x = Math.PI / 2;
  return m;
}

/** A plain box centered at (x, yc, z), cut at the cutaway height like any box. */
export function plate(
  p: Parts,
  parent: THREE.Object3D,
  mat: THREE.Material,
  sx: number,
  sy: number,
  sz: number,
  x: number,
  yc: number,
  z: number,
): THREE.Mesh | null {
  return p.kit.box(parent, mat, sx, sy, sz, x, yc - sy / 2, z, { baseY: p.baseY }, false, 0);
}

/**
 * A lever handle on a round rose, on each face in `sides` (-1, 1: the -z and
 * +z face). `face` is the distance from the leaf's mid plane to its faces,
 * `point` the way the arm runs along x from the spindle (toward the hinge).
 */
export function leverSet(
  p: Parts,
  parent: THREE.Object3D,
  mat: THREE.Material,
  x: number,
  y: number,
  zMid: number,
  face: number,
  point: number,
  sides: readonly number[],
): void {
  for (const s of sides) {
    const zf = zMid + s * face;
    rod(p, parent, mat, ROSE_R, ROSE_R, ROSE_T, "z", x, y, zf + (s * ROSE_T) / 2, 14);
    rod(p, parent, mat, NECK_R, NECK_R, NECK_L, "z", x, y, zf + s * (ROSE_T + NECK_L / 2), 8);
    // The arm starts just behind the neck and runs toward the hinge.
    rod(p, parent, mat, ARM_RY, ARM_RZ, ARM_L, "x", x + point * (ARM_L / 2 - NECK_R), y, zf + s * LEVER_REACH, 10);
  }
}

/** The knuckle of a butt hinge, standing at (x, z) with its middle at y. */
export function knuckle(p: Parts, parent: THREE.Object3D, mat: THREE.Material, x: number, y: number, z: number, length: number): void {
  rod(p, parent, mat, KNUCKLE_R, KNUCKLE_R, length, "y", x, y, z, 8);
}
