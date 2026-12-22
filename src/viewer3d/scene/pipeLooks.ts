// What pipes are really made of, for the path traced render. The live view
// colors every system by its token so a designer can check systems at a
// glance (src/contract/pipes.ts); a render should look like the house as
// built, so each system gets the pipe a Philippine plumber or electrician
// would put in: blue PVC for cold water, green PPR for hot water, orange PVC
// for sanitary drains and electrical conduit, white or grey PVC for vents,
// storm and condensate lines, copper for aircon line sets, and galvanized
// steel for sleeves and clamps.
//
// Colors are sRGB hex, like every other material color in the app.

import * as THREE from "three";
import type { PipeSystem } from "../../contract/bindings";
import { PIPE_COLOR_HEX } from "../../contract/pipes";

export interface PipeLook {
  /** What it is, for the docs and the dev readout. */
  label: string;
  color: string;
  roughness: number;
  metalness: number;
}

export const PIPE_RENDER_LOOK: Record<PipeSystem, PipeLook> = {
  cold_water: { label: "Blue PVC pressure pipe", color: "#2160ad", roughness: 0.36, metalness: 0 },
  hot_water: { label: "Green PPR pipe", color: "#3e8048", roughness: 0.42, metalness: 0 },
  drainage: { label: "Orange PVC sanitary pipe", color: "#d0642a", roughness: 0.4, metalness: 0 },
  vent: { label: "White PVC vent pipe", color: "#dcddd8", roughness: 0.42, metalness: 0 },
  storm: { label: "Grey uPVC storm pipe", color: "#8b9095", roughness: 0.45, metalness: 0 },
  conduit: { label: "Orange PVC electrical conduit", color: "#e07b25", roughness: 0.5, metalness: 0 },
  refrigerant: { label: "Copper line set", color: "#d08a62", roughness: 0.32, metalness: 1 },
  condensate: { label: "White PVC condensate pipe", color: "#ebebe6", roughness: 0.42, metalness: 0 },
};

/** Sleeves at penetrations and strap clamps on the straights. */
export const SLEEVE_RENDER_LOOK: PipeLook = { label: "Galvanized steel", color: "#a9adb1", roughness: 0.45, metalness: 0.7 };

const SYSTEM_BY_COLOR = new Map<string, PipeSystem>(
  (Object.entries(PIPE_COLOR_HEX) as [PipeSystem, string][]).map(([system, hex]) => [hex.toLowerCase(), system]),
);

/**
 * The real look for a material the pipe layer made, or null for any other
 * material. A pipe material carries its system (`MaterialLibrary.pipe`); an
 * older one without it is known by its token color.
 */
export function pipeRenderLook(mat: THREE.Material): PipeLook | null {
  const ud = mat.userData ?? {};
  if (ud.pipeSleeve === true) return SLEEVE_RENDER_LOOK;
  if (typeof ud.libKey !== "string" || !ud.libKey.startsWith("pipe|")) return null;
  const system = (ud.pipeSystem as PipeSystem | undefined) ?? SYSTEM_BY_COLOR.get(ud.libKey.split("|")[1]?.toLowerCase() ?? "");
  return system ? (PIPE_RENDER_LOOK[system] ?? null) : null;
}

/** Puts a look on a material: color, roughness, metalness, and no glow. */
export function applyPipeLook(mat: THREE.MeshStandardMaterial, look: PipeLook): void {
  mat.color.set(look.color);
  mat.roughness = look.roughness;
  mat.metalness = look.metalness;
  mat.emissive.setRGB(0, 0, 0);
  mat.needsUpdate = true;
}
