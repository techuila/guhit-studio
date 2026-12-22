// Builds the whole three.js model from a DocState. A full rebuild per
// revision is cheap at this model size. Derived data may be missing while the
// engine is catching up (no rooms, empty footprint, a wall without outline):
// every builder falls back instead of throwing.

import * as THREE from "three";
import type { Asset, AssetCategory, DocState, Footprint, LayerKey, Level, Opening, Project, Wall } from "../../contract/bindings";
import { planRotationToWorld, planToWorld, type Pt } from "../geom/coords";
import { EMPTY_BOUNDS, type ModelBounds } from "../geom/cameraMath";
import { MeshData, pushPrism, roomUv } from "../geom/meshData";
import { boundsOf, clipHalfPlane, ensureCCW, offsetPolygon, orientedRect, pointInPolygon, signedArea } from "../geom/polygon";
import { buildWallMesh } from "../geom/wallMesh";
import { buildAssetForm, lampAnchor, type LampInfo } from "./assets";
import { buildBuiltIns } from "./builtins";
import { modelPack } from "./pack";
import type { BuildCache } from "./buildCache";
import { Kit, tagElement } from "./kit";
import type { MaterialLibrary } from "./materials";
import { buildOpening } from "./openings";
import { buildPipeGhost, buildPipes, PipeScene } from "./pipes";
import { buildRoofs } from "./roofs";
import { buildSiteKit } from "./siteKit";
import { buildSite, lotOf } from "./site";
import { buildStair, buildStairs } from "./stairs";
import { defaultAnchor, fixtureSize, lampOptics, type LampSpec, type RoomSpec } from "../light/fixtures";
import { buildTourPreview } from "../tour/pathPreview";
import { stairsOf, stairWells } from "../walk/stairs";
import { ceilingHeightMm } from "../../editor2d/mount";
import { deckFinish, slabsOf } from "./slabs";
import { convexPieces, pushRailing, pushSkirting, type DoorSpan, type RailingMeshes } from "./trim";
import { CEILING_THICK_MM, pushBaseBand, pushCeiling, pushCoping, pushCornice, pushLining, pushThreshold, type OpeningSpan } from "./shell";

/**
 * The layer a placed object is on, by category: lighting and electrical
 * objects share `electrical`, aircon units `aircon`, the rest `assets`. The
 * same rule as `assetLayer` in src/editor2d/model.ts (docs/CONTRACT.md).
 */
export function assetLayerKey(category: AssetCategory): LayerKey {
  if (category === "lighting" || category === "electrical") return "electrical";
  if (category === "aircon") return "aircon";
  return "assets";
}

/** Depth of the plinth: the ground sits this far below the lowest floor. */
export const PLINTH_MM = 150;
export const CUTAWAY_MM = 1200;
const FLOOR_FINISH_MM = 12;
/** A ceiling with no finish of its own: flat white paint, a touch warm. */
const CEILING_COLOR = "#f4f2ec";

/**
 * `Derived.footprints` holds every closed building on `levelId`, largest
 * first, plus one entry with an empty polygon when there is none. Picks the
 * ones for this level, fixes winding and drops the empty/degenerate entry, so
 * callers (slabs, roof, indoor/outdoor tests) can build one thing per
 * building without special-casing "none" or "several".
 */
export function groupFootprints(footprints: Footprint[] | undefined | null, levelId: string): Pt[][] {
  return (footprints ?? [])
    .filter((f) => f.level_id === levelId)
    .map((f) => ensureCCW(f.polygon))
    .filter((p) => p.length >= 3);
}

/**
 * Which levels a build draws. Everything, or with the cutaway on only the
 * active level and the ones below it.
 */
export function levelFilter(project: Project, opts: { cutaway: boolean; activeLevelId: string | null }): (l: Level) => boolean {
  const levels = project.levels ?? [];
  const lowest = [...levels].sort((a, b) => a.elevation_mm - b.elevation_mm)[0] ?? null;
  const active = (opts.activeLevelId && levels.find((l) => l.id === opts.activeLevelId)) || lowest;
  return (l) => !opts.cutaway || !active || l.elevation_mm <= active.elevation_mm + 1;
}

export interface BuildOptions {
  cutaway: boolean;
  activeLevelId: string | null;
  /**
   * While an AI proposal is live, the elements it would remove: the
   * committed project they still exist in, plus their ids. Drawn as faint
   * red ghosts since `doc` here is the hypothetical post-proposal state and
   * no longer has them.
   */
  ghostsRemoved?: { project: Project; ids: string[] } | null;
  /**
   * Reuses the built form of elements whose inputs did not change. The engine
   * owns one; `buildExportGroup` leaves it out and builds everything fresh.
   */
  cache?: BuildCache;
  /**
   * Uses the CC0 pack's GLB for catalog keys that have one and are loaded.
   * Default on. This function does no I/O: it reads `modelPack`, which the
   * engine fills, so an unloaded model simply falls back to its low-poly form.
   */
  packModels?: boolean;
  /**
   * Keeps pipe runs whole with the cutaway on. The X-ray and hidden shells
   * use it: they are for seeing pipes. Default off, so the cutaway cuts runs
   * on the active level at the wall cut height (DECISIONS D40).
   */
  pipesWhole?: boolean;
}

export interface BuiltScene {
  root: THREE.Group;
  /** Roof covering, gable infill and ceiling. Toggled without a rebuild. */
  roofGroup: THREE.Group;
  bounds: ModelBounds;
  /** True when there is nothing to show. */
  empty: boolean;
  /** Ground height in world meters. */
  groundY: number;
  /** Plan bounds of the building on the ground (mm), for the soft contact shadow. Null when there is none. */
  contact: { minX: number; minY: number; maxX: number; maxY: number } | null;
  /** Plan bounds of everything built, the lot and its street included (mm): the plain backdrop's slab covers it. Null when empty. */
  extent: { minX: number; minY: number; maxX: number; maxY: number } | null;
  kit: Kit;
  /** Meshes by element id, for highlighting. */
  byElement: Map<string, THREE.Mesh[]>;
  /** Pipe runs: one solo per pipe (picking, highlights, fades) and one merged batch per system (drawing). */
  pipes: PipeScene;
  /** Lit fixtures (`Asset::light`) on shown levels and visible layers, for the light rig. */
  lamps: LampSpec[];
  /** Rooms on shown levels: the light rig adds their bounce light and, without a fixture, a ghost light. View only. */
  lightRooms: RoomSpec[];
}

/**
 * What `buildScene` hands the builders that live in other files (stairs,
 * roofs, built-ins, the site kit, a tour's path): the document, the shared
 * kit and materials, the groups to add to, and the level, layer and cutaway
 * rules. Read only, except `root`, `roofGroup` and `addBounds`.
 */
export interface SceneHost {
  doc: DocState;
  lib: MaterialLibrary;
  kit: Kit;
  opts: BuildOptions;
  /** The model. */
  root: THREE.Group;
  /** Roof covering, gable infill, ceilings and roof decks: hidden with the roof without a rebuild. */
  roofGroup: THREE.Group;
  levels: Map<string, Level>;
  /** Bottom to top. */
  sortedLevels: Level[];
  lowest: Level | null;
  /** The ground, mm: the lowest floor less the plinth. */
  groundMm: number;
  /** False for a level the cutaway hides. */
  levelShown: (l: Level) => boolean;
  /** The cutaway height above this level's floor, mm; null when it is not cut. */
  levelCut: (l: Level) => number | null;
  visible: (key: LayerKey) => boolean;
  locked: (key: LayerKey) => boolean;
  /** Every closed building on a level (`groupFootprints`). */
  footprintsOf: (levelId: string) => Pt[][];
  /** Walls by id. */
  walls: Map<string, Wall>;
  /** Plan points of each level's building walls (fences left out): a roof's fallback without a closed footprint. */
  wallOutlinesByLevel: Map<string, Pt[]>;
  /** Stairwells and voids cut out of each level's floor, as convex pieces. */
  wells: Map<string, Pt[][]>;
  /** Grows the model bounds (plan mm, heights mm). */
  addBounds: (points: Pt[], z0: number, z1: number) => void;
}

class BoundsAcc {
  b: ModelBounds | null = null;
  add(points: Pt[], z0: number, z1: number) {
    const pb = boundsOf(points);
    if (!pb) return;
    if (!this.b) {
      this.b = { ...pb, minZ: z0, maxZ: z1 };
      return;
    }
    const b = this.b;
    b.minX = Math.min(b.minX, pb.minX);
    b.minY = Math.min(b.minY, pb.minY);
    b.maxX = Math.max(b.maxX, pb.maxX);
    b.maxY = Math.max(b.maxY, pb.maxY);
    b.minZ = Math.min(b.minZ, z0);
    b.maxZ = Math.max(b.maxZ, z1);
  }
}

/** Small stable string for a blob of JSON. Not a checksum, just a cache key. */
function hash32(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/** Past everything built, to the edge of the plain backdrop's slab, mm: with a lot (it draws its own edge) and without. */
const EXTENT_PAD_MM = { lot: 50, open: 2500 };

export function buildScene(doc: DocState, lib: MaterialLibrary, opts: BuildOptions): BuiltScene {
  const { project, derived } = doc;
  const kit = new Kit();
  const root = new THREE.Group();
  root.name = "model";
  const roofGroup = new THREE.Group();
  roofGroup.name = "roof";
  const acc = new BoundsAcc();

  lib.begin(project.materials ?? []);
  opts.cache?.begin();
  // Assets are cached across rebuilds; a material edit has to invalidate them.
  const matKey = hash32(JSON.stringify(project.materials ?? []));

  const levels = new Map<string, Level>((project.levels ?? []).map((l) => [l.id, l]));
  const sortedLevels = [...levels.values()].sort((a, b) => a.elevation_mm - b.elevation_mm);
  const lowest = sortedLevels[0] ?? null;
  const groundMm = (lowest?.elevation_mm ?? 0) - PLINTH_MM;
  const activeLevel = (opts.activeLevelId && levels.get(opts.activeLevelId)) || lowest;

  const layer = (key: LayerKey) => project.layers?.find((l) => l.key === key);
  const visible = (key: LayerKey) => layer(key)?.visible !== false;
  const locked = (key: LayerKey) => layer(key)?.locked === true;

  /** Cutaway hides the levels above the active one and cuts the active one. */
  const levelShown = levelFilter(project, opts);
  const levelCut = (l: Level) => (opts.cutaway && activeLevel && l.id === activeLevel.id ? CUTAWAY_MM : null);

  // `Derived.footprints` can hold several detached buildings on one level,
  // largest first, plus one empty-polygon entry when there is none. Every
  // consumer here (slabs, roof, indoor/outdoor test) must handle all of them.
  const footprintsOf = (levelId: string): Pt[][] => groupFootprints(derived.footprints, levelId);

  const walls = new Map<string, Wall>();
  const openingsByWall = new Map<string, Opening[]>();
  for (const e of project.elements) {
    if (e.kind === "wall") walls.set(e.id, e);
    else if (e.kind === "opening") {
      const list = openingsByWall.get(e.wall_id) ?? [];
      list.push(e);
      openingsByWall.set(e.wall_id, list);
    }
  }
  const derivedWalls = new Map((derived.walls ?? []).map((g) => [g.wall_id, g]));
  const outlines = new Map((derived.walls ?? []).map((g) => [g.wall_id, g.outline]));
  const slabs = slabsOf(project.elements);
  const slabsOn = visible("slabs");
  // Doors per level on their walls' centerlines: the gaps in the skirting.
  // Walls are only cut for doors while the openings layer is shown.
  const openingSpans = new Map<string, OpeningSpan[]>();
  /** Every opening on a level, on its wall's centerline: what a room's wall finish is cut around. */
  const openingSpansOn = (levelId: string): OpeningSpan[] => {
    let list = openingSpans.get(levelId);
    if (list) return list;
    list = [];
    if (visible("openings")) {
      for (const [wallId, ops] of openingsByWall) {
        const wall = walls.get(wallId);
        if (!wall || wall.role === "site" || (levels.get(wall.level_id) ?? lowest)?.id !== levelId) continue;
        const len = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
        if (!(len > 1)) continue;
        const ux = (wall.end.x - wall.start.x) / len;
        const uy = (wall.end.y - wall.start.y) / len;
        for (const o of ops) {
          const at = (u: number): Pt => ({ x: wall.start.x + ux * u, y: wall.start.y + uy * u });
          const door = o.opening_type === "door";
          const bottom = door ? 0 : Math.max(o.sill_mm, 0);
          list.push({ a: at(o.offset_mm - o.width_mm / 2), b: at(o.offset_mm + o.width_mm / 2), halfThick: wall.thickness_mm / 2, bottom, top: Math.max(o.sill_mm, 0) + o.height_mm });
        }
      }
    }
    openingSpans.set(levelId, list);
    return list;
  };
  const doorSpans = new Map<string, DoorSpan[]>();
  const doorSpansOn = (levelId: string): DoorSpan[] => {
    let list = doorSpans.get(levelId);
    if (list) return list;
    list = [];
    if (visible("openings")) {
      for (const [wallId, ops] of openingsByWall) {
        const wall = walls.get(wallId);
        if (!wall || (levels.get(wall.level_id) ?? lowest)?.id !== levelId) continue;
        const len = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
        if (!(len > 1)) continue;
        const ux = (wall.end.x - wall.start.x) / len;
        const uy = (wall.end.y - wall.start.y) / len;
        for (const o of ops) {
          if (o.opening_type !== "door") continue;
          const at = (u: number): Pt => ({ x: wall.start.x + ux * u, y: wall.start.y + uy * u });
          list.push({ a: at(o.offset_mm - o.width_mm / 2), b: at(o.offset_mm + o.width_mm / 2), halfThick: wall.thickness_mm / 2 });
        }
      }
    }
    doorSpans.set(levelId, list);
    return list;
  };

  // ------------------------------------------------------------------ walls
  lib.category = "wall";
  const wallOutlinesByLevel = new Map<string, Pt[]>();
  {
    for (const wall of walls.values()) {
      // Building walls follow the walls layer, a lot fence or boundary wall
      // the site layer.
      const site = wall.role === "site";
      const wallLayer: LayerKey = site ? "site" : "walls";
      if (!visible(wallLayer)) continue;
      const level = levels.get(wall.level_id) ?? lowest;
      if (!level || !levelShown(level)) continue;
      const height = wall.height_mm ?? level.height_mm;
      if (!(height > 0)) continue;
      // Walls on the lowest level run down to the ground so nothing floats
      // when there is no slab under them.
      const drop = level === lowest ? PLINTH_MM : 0;
      const cut = levelCut(level);
      const hosted = visible("openings") ? (openingsByWall.get(wall.id) ?? []) : [];
      const md = new MeshData();
      const ok = buildWallMesh(
        {
          start: wall.start,
          end: wall.end,
          thickness: wall.thickness_mm,
          height: height + drop,
          elevation: level.elevation_mm - drop,
          outline: outlines.get(wall.id),
          maxHeight: cut === null ? null : cut + drop,
          openings: hosted.map((o) => ({
            offset: o.offset_mm,
            width: o.width_mm,
            height: o.height_mm,
            sill: o.sill_mm + drop,
          })),
        },
        md,
      );
      if (!ok) continue;
      const mesh = kit.mesh(kit.fromMeshData(md), lib.get(wall.material_id, "mat-chb-painted"), wall.id);
      if (locked(wallLayer)) mesh.userData.locked = true;
      root.add(mesh);
      const outline = outlines.get(wall.id);
      const pts = outline && outline.length >= 3 ? outline : [wall.start, wall.end];
      acc.add(pts, level.elevation_mm - drop, level.elevation_mm + (cut ?? height));
      // A fence never sizes the roof, and it ends in a coping.
      if (site) {
        if (cut === null && outline && outline.length >= 3) {
          const cap = new MeshData();
          pushCoping(cap, outline, level.elevation_mm + height);
          if (cap.triangleCount > 0) {
            const m = kit.mesh(kit.fromMeshData(cap), lib.get("mat-concrete-fairface"), wall.id);
            if (locked(wallLayer)) m.userData.locked = true;
            root.add(m);
          }
        }
        continue;
      }
      const list = wallOutlinesByLevel.get(level.id) ?? [];
      list.push(...pts);
      wallOutlinesByLevel.set(level.id, list);
    }
  }

  // --------------------------------------------------------------- openings
  lib.category = "opening";
  if (visible("openings") && visible("walls")) {
    for (const [wallId, list] of openingsByWall) {
      const wall = walls.get(wallId);
      const level = wall ? (levels.get(wall.level_id) ?? lowest) : null;
      if (!wall || !level || !levelShown(level)) continue;
      const cut = levelCut(level);
      kit.cutY = cut === null ? null : (level.elevation_mm + cut) / 1000;
      const trim = { exteriorSide: exteriorSide(wall, derivedWalls.get(wall.id)?.exterior === true, footprintsOf(level.id)) };
      for (const o of list) {
        const g = buildOpening(kit, lib, o, wall, level.elevation_mm, trim);
        if (!g) continue;
        tagElement(g, o.id, locked("openings"));
        root.add(g);
      }
    }
    kit.cutY = null;
  }

  // ----------------------------------------------------------------- floors
  lib.category = "floor";
  // Stairwells: every stair's hole (both flights, the landing and a U's well,
  // in convex pieces) is cut out of the slab and the room floors of the level
  // at its top, so the stair is open above and a walk up it never passes
  // through the floor (walk/stairs.ts).
  const wells = stairWells(stairsOf(doc));
  // A void (DECISIONS D50) cuts its level's floor the same way, in convex
  // pieces: the space below is double height. A hidden Slabs layer leaves
  // the floor whole, as the walker finds it (walk/worlds.ts).
  if (slabsOn) {
    for (const s of slabs) {
      if (s.slab_kind !== "void") continue;
      const level = levels.get(s.level_id) ?? lowest;
      if (!level) continue;
      const list = wells.get(level.id) ?? [];
      list.push(...convexPieces(s.polygon));
      wells.set(level.id, list);
    }
  }
  for (const level of sortedLevels) {
    if (!levelShown(level)) continue;
    // A slab per detached building on this level.
    for (const fp of footprintsOf(level.id)) {
      const md = new MeshData();
      const depth = level === lowest ? PLINTH_MM : 200;
      // Slightly inside the outer wall faces, so the slab edge never fights
      // with the wall surfaces that run down to the ground.
      const inner = offsetPolygon(fp, -8);
      for (const piece of subtractWells(inner.length >= 3 ? inner : fp, wells.get(level.id))) {
        pushPrism(md, piece, {
          bottom: () => level.elevation_mm - depth,
          top: () => level.elevation_mm,
        });
      }
      root.add(kit.mesh(kit.fromMeshData(md), lib.get("mat-floor-concrete")));
      acc.add(fp, level.elevation_mm - depth, level.elevation_mm);
      // The foot of the outside walls, proud of them between ground and
      // floor. A hair under the floor, so its top never fights the slab's.
      if (level === lowest && visible("walls")) {
        const band = new MeshData();
        pushBaseBand(band, fp, level.elevation_mm - depth, level.elevation_mm - 2);
        if (band.triangleCount > 0) root.add(kit.mesh(kit.fromMeshData(band), lib.get("mat-concrete-fairface")));
      }
    }
  }
  // A stone threshold in every doorway, flush with the floor finish.
  if (visible("walls")) {
    for (const level of sortedLevels) {
      if (!levelShown(level)) continue;
      const sills = new MeshData();
      for (const span of openingSpansOn(level.id)) if (span.bottom === 0) pushThreshold(sills, span, level.elevation_mm, FLOOR_FINISH_MM);
      if (sills.triangleCount === 0) continue;
      const m = kit.mesh(kit.fromMeshData(sills), lib.get("mat-tile-granite"));
      m.castShadow = false;
      root.add(m);
    }
  }
  const roomGeo = new Map((derived.rooms ?? []).map((r) => [r.room_id, r]));
  for (const e of project.elements) {
    if (e.kind !== "room") continue;
    const level = levels.get(e.level_id) ?? lowest;
    const poly = ensureCCW(roomGeo.get(e.id)?.polygon ?? []);
    if (!level || !levelShown(level) || poly.length < 3) continue;
    const md = new MeshData();
    const topUv = roomUv(poly);
    for (const piece of subtractWells(poly, wells.get(level.id))) {
      pushPrism(md, piece, {
        bottom: () => level.elevation_mm,
        top: () => level.elevation_mm + FLOOR_FINISH_MM,
        skipBottom: true,
        topUv,
      });
    }
    if (md.triangleCount === 0) continue;
    const floorMat = lib.get(e.floor_material_id, "mat-tile-ceramic");
    const mesh = kit.mesh(kit.fromMeshData(md), floorMat);
    mesh.castShadow = false;
    mesh.userData.soft = true;
    if (visible("rooms")) {
      mesh.userData.elementId = e.id;
      if (locked("rooms")) mesh.userData.locked = true;
    }
    root.add(mesh);
    acc.add(poly, level.elevation_mm, level.elevation_mm + FLOOR_FINISH_MM);
    // Skirting in the floor's own finish (tile skirting is the PH norm),
    // along the walls and open at the doors.
    if (visible("walls")) {
      const skirt = new MeshData();
      pushSkirting(skirt, poly, doorSpansOn(level.id), level.elevation_mm + FLOOR_FINISH_MM);
      if (skirt.triangleCount > 0) {
        // The room's base finish when it names one, else the floor's.
        const baseId = e.finishes?.base_material_id;
        const m = kit.mesh(kit.fromMeshData(skirt), baseId ? lib.get(baseId, "mat-tile-ceramic") : floorMat);
        m.castShadow = false;
        root.add(m);
      }
      // The clear height of this room: its own ceiling, else the level's.
      const levelCeiling = ceilingHeightMm(level, sortedLevels);
      const own = e.ceiling_height_mm;
      const clear = own != null && own > 500 ? Math.min(own, levelCeiling) : levelCeiling;
      const cut = levelCut(level);
      const wallTop = cut === null ? clear : Math.min(cut, clear);
      // A wall finish of the room's own goes on as a skin over the wall
      // faces; without one the walls show their own material, as before.
      const wallId = e.finishes?.wall_material_id;
      if (wallId && wallTop > FLOOR_FINISH_MM + 1) {
        const lining = new MeshData();
        pushLining(lining, poly, openingSpansOn(level.id), level.elevation_mm, wallTop);
        if (lining.triangleCount > 0) {
          const m = kit.mesh(kit.fromMeshData(lining), lib.get(wallId, "mat-chb-painted"));
          m.castShadow = false;
          root.add(m);
        }
      }
      // The ceiling and its cornice. A cut level has none: the cutaway looks in from above.
      if (cut === null && clear > 500) {
        const under = level.elevation_mm + clear - CEILING_THICK_MM;
        const board = new MeshData();
        // Dropped below the structure, it is a board seen from both sides.
        // A stairwell or void in the floor above is a hole in this ceiling.
        const above = sortedLevels[sortedLevels.indexOf(level) + 1];
        pushCeiling(board, subtractWells(poly, above ? wells.get(above.id) : undefined), under, clear >= levelCeiling - 1);
        pushCornice(board, poly, under);
        if (board.triangleCount > 0) {
          const ceilId = e.finishes?.ceiling_material_id;
          const m = kit.mesh(kit.fromMeshData(board), ceilId ? lib.get(ceilId, "mat-paint-warm-white") : lib.plain(CEILING_COLOR, 0.95));
          m.castShadow = false;
          m.userData.soft = true;
          root.add(m);
        }
      }
    }
  }

  // ----------------------------------------------------------------- slabs
  // Floors, balconies and decks (DECISIONS D50): a solid of the slab's
  // thickness under its top, `top_offset_mm` above the level's floor, in a
  // concrete body with the slab's finish on top. A deck is its finish all
  // through (timber decking). Voids were cut out of the floors above.
  if (slabsOn) {
    for (const s of slabs) {
      if (s.slab_kind === "void") continue;
      const level = levels.get(s.level_id) ?? lowest;
      const poly = ensureCCW(s.polygon);
      if (!level || !levelShown(level) || poly.length < 3) continue;
      const top = level.elevation_mm + s.top_offset_mm;
      const thick = Math.min(Math.max(s.thickness_mm, 20), 2000);
      const deck = s.slab_kind === "deck";
      // A deck on the ground is paving, raised or upstairs it is timber (G4 problem 11).
      const finish = lib.get(s.material_id, deck ? deckFinish(s, level === lowest) : "mat-tile-ceramic");
      const body = new MeshData();
      const skin = new MeshData();
      const finishMm = deck ? 0 : Math.min(FLOOR_FINISH_MM, thick / 2);
      // A void or a stairwell on the level cuts the slab too.
      for (const piece of subtractWells(poly, wells.get(level.id))) {
        pushPrism(body, piece, { bottom: () => top - thick, top: () => top - finishMm, skipTop: finishMm > 0 });
        if (finishMm > 0) pushPrism(skin, piece, { bottom: () => top - finishMm, top: () => top, skipBottom: true });
      }
      if (body.triangleCount === 0) continue;
      const parts: THREE.Mesh[] = [kit.mesh(kit.fromMeshData(body), deck ? finish : lib.get("mat-concrete-fairface"))];
      if (skin.triangleCount > 0) parts.push(kit.mesh(kit.fromMeshData(skin), finish));
      for (const m of parts) {
        m.userData.elementId = s.id;
        if (locked("slabs")) m.userData.locked = true;
        root.add(m);
      }
      acc.add(poly, top - thick, top);
    }
  }

  // Rooms per level, for fixtures (which room a lamp lights) and ghost lights.
  const roomsByLevel = new Map<string, { id: string; polygon: Pt[]; label: Pt; areaM2: number }[]>();
  for (const e of project.elements) {
    if (e.kind !== "room") continue;
    const geo = roomGeo.get(e.id);
    if (!geo || geo.polygon.length < 3) continue;
    const level = levels.get(e.level_id) ?? lowest;
    if (!level) continue;
    const list = roomsByLevel.get(level.id) ?? [];
    list.push({ id: e.id, polygon: geo.polygon, label: geo.label_point, areaM2: Math.abs(geo.area_mm2) / 1e6 });
    roomsByLevel.set(level.id, list);
  }
  const roomAt = (levelId: string, p: Pt): string | null =>
    roomsByLevel.get(levelId)?.find((r) => pointInPolygon(p, r.polygon))?.id ?? null;

  // ---------------------------------------------------------------- columns
  lib.category = "column";
  if (visible("columns")) {
    for (const e of project.elements) {
      if (e.kind !== "column") continue;
      const level = levels.get(e.level_id) ?? lowest;
      if (!level || !levelShown(level)) continue;
      const drop = level === lowest ? PLINTH_MM : 0;
      const h = ((levelCut(level) ?? level.height_mm) + drop) / 1000;
      const w = Math.max(e.width_mm, 10) / 1000;
      const d = Math.max(e.shape === "round" ? e.width_mm : e.depth_mm, 10) / 1000;
      const g = new THREE.Group();
      const [x, y, z] = planToWorld(e.center.x, e.center.y, level.elevation_mm - drop);
      g.position.set(x, y, z);
      g.rotation.y = planRotationToWorld(e.rotation_deg);
      const mat = lib.get(e.material_id, "mat-concrete-fairface", false);
      if (e.shape === "round") kit.cylinder(g, mat, w / 2, h, 0, 0, 0);
      else kit.box(g, mat, w, h, d, 0, 0, 0);
      tagElement(g, e.id, locked("columns"));
      root.add(g);
      acc.add(orientedRect(e.center, e.width_mm, d * 1000, e.rotation_deg), level.elevation_mm, level.elevation_mm + h * 1000);
    }
  }

  // ----------------------------------------------------------------- stairs
  // Everything the build has so far, for the lanes' builders (SceneHost).
  const host: SceneHost = {
    doc,
    lib,
    kit,
    opts,
    root,
    roofGroup,
    levels,
    sortedLevels,
    lowest,
    groundMm,
    levelShown,
    levelCut,
    visible,
    locked,
    footprintsOf,
    walls,
    wallOutlinesByLevel,
    wells,
    addBounds: (points, z0, z1) => acc.add(points, z0, z1),
  };
  buildStairs(host);

  // --------------------------------------------------------------- railings
  // The engine's rail runs (`Derived.railings`, DECISIONS D50): slab edges on
  // the Slabs layer, stair sides and stairwell guards on the Stairs layer.
  // One mesh per material per run, picked as the slab or stair that carries it.
  lib.category = "stair";
  for (const run of derived.railings ?? []) {
    const slabRun = run.kind === "slab_edge";
    const layerKey: LayerKey = slabRun ? "slabs" : "stairs";
    if (!visible(layerKey) || run.points.length < 2) continue;
    const level = levels.get(run.level_id) ?? lowest;
    if (!level || !levelShown(level)) continue;
    const cut = levelCut(level);
    const out: RailingMeshes = { steel: new MeshData(), glass: new MeshData(), solid: new MeshData() };
    pushRailing(out, run, level.elevation_mm, cut === null ? null : level.elevation_mm + cut);
    const mats: [MeshData, THREE.Material][] = [
      [out.steel, lib.get("mat-steel", undefined, false)],
      [out.glass, lib.get("mat-glass-clear", undefined, false)],
      [out.solid, lib.get(null, "mat-chb-painted")],
    ];
    for (const [md, mat] of mats) {
      if (md.triangleCount === 0) continue;
      const m = kit.mesh(kit.fromMeshData(md), mat, run.host_id);
      if (locked(layerKey)) m.userData.locked = true;
      root.add(m);
    }
    const foot = run.points.map((p) => ({ x: p.x, y: p.y }));
    const zs = run.points.map((p) => p.z);
    acc.add(foot, level.elevation_mm + Math.min(...zs), level.elevation_mm + Math.max(...zs) + run.height_mm);
  }

  // ----------------------------------------------------------------- assets
  lib.category = "asset";
  const lamps: LampSpec[] = [];
  {
    for (const e of project.elements) {
      if (e.kind !== "asset") continue;
      const assetLayer = assetLayerKey(e.category);
      if (!visible(assetLayer)) continue;
      const assetsLocked = locked(assetLayer);
      const level = levels.get(e.level_id) ?? lowest;
      if (!level || !levelShown(level)) continue;
      // Outdoor items on the lowest level stand on the ground, not on the plinth height.
      const fps = footprintsOf(level.id);
      const outdoors = level === lowest && !fps.some((fp) => pointInPolygon(e.position, fp));
      // Below grade (a septic tank, a meter box) an object sits at its real
      // elevation from the level floor, the datum its pipes use, so a tank's
      // inlet meets its pipe. It is buried like the drains: in a solid shell
      // the ground covers it (a septic tank's faint form reads through it on
      // purpose), X-ray and hidden fade the ground. Buried means really under
      // the ground: under the lawn outdoors, under the floor indoors. An
      // outdoor object between the floor datum and the lawn stands on the lawn.
      const buried = outdoors ? level.elevation_mm + e.elevation_mm < groundMm : e.elevation_mm < 0;
      const floorMm = outdoors && !buried ? groundMm : level.elevation_mm;
      const baseYMm = floorMm + (buried ? e.elevation_mm : Math.max(e.elevation_mm, 0));
      // Only indoor assets on the cut level are trimmed. Outdoor items (trees,
      // cars, plants) are not part of the building and stay full height.
      const cut = outdoors ? null : levelCut(level);
      const cutY = cut === null ? null : (level.elevation_mm + cut) / 1000;
      // A pack model is finished geometry: it cannot be trimmed at the cutaway
      // height the way the procedural boxes are, so anything that would be cut
      // (a wardrobe, a fridge) keeps its low-poly form while the cut is on.
      const topY = (baseYMm + Math.max(e.height_mm, 0)) / 1000;
      const usePack = opts.packModels !== false && (cutY === null || topY <= cutY) && modelPack.has(e.catalog_key);
      // An asset's form depends on nothing but these values, so an unchanged
      // one is handed straight back by the cache: a wall edit in a scene with
      // three hundred assets rebuilds one wall, not three hundred chairs.
      // A fixture's diffuser takes its lamp's color (MaterialLibrary.lampGlow).
      const lightKey = e.light ? `${Math.round(e.light.kelvin)}` : "";
      // A pendant's cord ends at the ceiling: the level height, or the
      // underside of the slab above (docs/CONTRACT.md, "Devices, fixtures and links").
      const ceilingMm = ceilingHeightMm(level, sortedLevels);
      // A buried object reaches up to the ground: the lawn outdoors, the floor indoors.
      const gradeMm = buried ? (outdoors ? groundMm : level.elevation_mm) - baseYMm : undefined;
      const cacheKey = `${e.id}|${e.catalog_key}|${e.width_mm}|${e.depth_mm}|${e.height_mm}|${e.elevation_mm}|${baseYMm}|${cutY ?? "-"}|${assetsLocked}|${matKey}|${usePack ? "glb" : "proc"}|${lightKey}|${ceilingMm}|${gradeMm ?? "-"}|${e.built_in ? JSON.stringify(e.built_in) : "-"}`;
      let g = opts.cache?.take(cacheKey) ?? null;
      if (!g) {
        const own = new Kit();
        own.cutY = cutY;
        g = buildAssetForm(own, lib, e, baseYMm / 1000, usePack, { ceilingMm, gradeMm });
        own.cutY = null;
        // A pack model arrives with the pack's shared materials: dress it in
        // this library's copies, which the shell modes may fade.
        if (usePack) {
          g.traverse((o) => {
            const mesh = o as THREE.Mesh;
            if (mesh.isMesh && !Array.isArray(mesh.material) && !mesh.material.userData.libKey) mesh.material = lib.adopt(mesh.material);
          });
        }
        tagElement(g, e.id, assetsLocked);
        if (opts.cache) opts.cache.put(cacheKey, g, [...own.geometries]);
        else kit.adopt(own);
      }
      const [x, y, z] = planToWorld(e.position.x, e.position.y, baseYMm);
      g.position.set(x, y, z);
      g.rotation.y = planRotationToWorld(e.rotation_deg);
      root.add(g);
      if (e.light) {
        // A fixture never shades its own lamp: the light sits inside its form.
        g.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) o.castShadow = false;
        });
        const lamp = addLamp(kit, lib, e, g, level.id, roomAt(level.id, e.position), cutY, assetsLocked, root);
        if (lamp) lamps.push(lamp);
      }
      // Framing stays above ground, as it does for buried drains.
      const above = (mm: number) => Math.max(mm, groundMm);
      acc.add(orientedRect(e.position, e.width_mm, e.depth_mm, e.rotation_deg), above(baseYMm), above(baseYMm + e.height_mm));
    }
  }

  // Built-ins (kitchen counters, wardrobes) and the site kit (gates, paving,
  // planting), after the placed objects.
  buildBuiltIns(host);
  buildSiteKit(host);
  buildSite(host);

  // Rooms get the light their lamps bounce, or a soft ghost light when they
  // have no fixture (light/lamps.ts).
  const lightRooms: RoomSpec[] = [];
  for (const level of sortedLevels) {
    if (!levelShown(level)) continue;
    const heightM = ceilingHeightMm(level, sortedLevels) / 1000;
    for (const r of roomsByLevel.get(level.id) ?? []) {
      const floor = planToWorld(r.label.x, r.label.y, level.elevation_mm + FLOOR_FINISH_MM);
      lightRooms.push({ roomId: r.id, levelId: level.id, floor, heightM, areaM2: r.areaM2 });
    }
  }

  // ------------------------------------------------------------------ pipes
  // After the assets, so the category switch below cannot leak into them.
  const pipes = buildPipes({
    doc,
    lib,
    kit,
    cache: opts.cache,
    levelOf: (id) => levels.get(id) ?? lowest,
    levelShown,
    layerVisible: visible,
    layerLocked: locked,
    slabDepth: (l) => (l === lowest ? PLINTH_MM : 200),
    // Cut with the walls of the active level, at that world height on every
    // shown level: a vent rising from below through the active level stops
    // at the cut walls too.
    cutOf: (l) => (opts.pipesWhole || !opts.cutaway || !activeLevel ? null : activeLevel.elevation_mm + CUTAWAY_MM - l.elevation_mm),
    addBounds: (pts, z0, z1) => acc.add(pts, z0, z1),
  });
  for (const solo of pipes.solos.values()) root.add(solo);
  for (const batch of pipes.batches) root.add(batch.mesh);

  // ------------------------------------------------------------------- roof
  // The roof over the top floor and the roof decks, into `roofGroup`.
  buildRoofs(host);
  // A tour's camera path, when one is shown.
  const tourPath = buildTourPreview(host);
  if (tourPath) root.add(tourPath);
  roofGroup.visible = !opts.cutaway;
  root.add(roofGroup);

  // ---------------------------------------------------------- removed ghosts
  lib.category = "ghost";
  if (opts.ghostsRemoved && opts.ghostsRemoved.ids.length > 0) {
    root.add(buildGhosts(opts.ghostsRemoved.project, opts.ghostsRemoved.ids, lib, kit));
  }
  // Materials asked for outside a build (reference model placeholders) belong to no part of the model.
  lib.category = "";

  opts.cache?.end();
  // Materials of reused groups were never requested during this build: hold
  // on to them so `lib.end` does not dispose a material still on screen.
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && !Array.isArray(mesh.material)) lib.keep(mesh.material);
  });
  lib.end();

  const byElement = new Map<string, THREE.Mesh[]>();
  root.traverse((o) => {
    const id = o.userData.elementId as string | undefined;
    if (!id || !(o as THREE.Mesh).isMesh) return;
    const list = byElement.get(id) ?? [];
    list.push(o as THREE.Mesh);
    byElement.set(id, list);
  });

  const empty = acc.b === null;
  const bounds = acc.b ?? { ...EMPTY_BOUNDS, minZ: groundMm, maxZ: groundMm + 3000 };
  bounds.minZ = Math.min(bounds.minZ, groundMm);
  const contact = lowest ? boundsOf(footprintsOf(lowest.id).flat()) : null;
  // A lot draws its own edge, so the slab stops just past it; a house alone gets a lawn around it.
  const box = empty ? null : new THREE.Box3().setFromObject(root);
  const pad = lotOf(doc.project.elements) ? EXTENT_PAD_MM.lot : EXTENT_PAD_MM.open;
  const extent =
    box && !box.isEmpty()
      ? { minX: box.min.x * 1000 - pad, maxX: box.max.x * 1000 + pad, minY: -box.max.z * 1000 - pad, maxY: -box.min.z * 1000 + pad }
      : null;
  return { root, roofGroup, bounds, empty, groundY: groundMm / 1000, contact, extent, kit, byElement, pipes, lamps, lightRooms };
}

/**
 * Which face of a wall is outdoors, in the frame of its openings (+1 the
 * right of the wall direction, -1 the left), from a point just past each
 * face: the face whose point is outside every building on the level. 0 for
 * a wall the engine says is not exterior, or when both or neither are.
 */
export function exteriorSide(wall: Wall, exterior: boolean, footprints: Pt[][]): -1 | 0 | 1 {
  if (!exterior || footprints.length === 0) return 0;
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 1)) return 0;
  const mid = { x: (wall.start.x + wall.end.x) / 2, y: (wall.start.y + wall.end.y) / 2 };
  const reach = wall.thickness_mm / 2 + 150;
  const right = { x: mid.x + (dy / len) * reach, y: mid.y - (dx / len) * reach };
  const left = { x: mid.x - (dy / len) * reach, y: mid.y + (dx / len) * reach };
  const inside = (p: Pt) => footprints.some((fp) => pointInPolygon(p, fp));
  const r = inside(right);
  const l = inside(left);
  if (r === l) return 0;
  return r ? -1 : 1;
}

/**
 * A plan polygon minus convex holes (stairwells), as pieces to extrude one by
 * one: for each edge of a hole, the part of what is left outside that edge is
 * a piece, and the rest carries on to the next edge. What is inside every
 * edge is the hole, and is dropped. A hole that misses the polygon leaves it
 * whole.
 */
export function subtractWells(poly: Pt[], holes: Pt[][] | undefined): Pt[][] {
  let pieces = [poly];
  for (const hole of holes ?? []) {
    const r = ensureCCW(hole);
    if (r.length < 3) continue;
    const next: Pt[][] = [];
    for (const piece of pieces) {
      let rest = piece;
      for (let i = 0; i < r.length && rest.length >= 3; i++) {
        const a = r[i];
        const b = r[(i + 1) % r.length];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (len < 1e-6) continue;
        // Outward normal of a counter-clockwise edge.
        const nx = (b.y - a.y) / len;
        const ny = -(b.x - a.x) / len;
        const c = nx * a.x + ny * a.y;
        const outside = clipHalfPlane(rest, -nx, -ny, -c);
        if (outside.length >= 3 && Math.abs(signedArea(outside)) > 1) next.push(outside);
        rest = clipHalfPlane(rest, nx, ny, c);
      }
    }
    pieces = next;
  }
  return pieces;
}

const tmpLamp = new THREE.Vector3();

/**
 * The lamp of a lit fixture, for the light rig (light/lamps.ts). The catalog
 * form says where its light comes from and which way it shines
 * (`group.userData.lamp`, scene/assets.ts) and draws its glowing parts
 * (`mesh.userData.lampPart`); light/fixtures.ts picks the kind of light. A
 * form that has no glowing part (a model the catalog does not know) gets a
 * small glowing bulb at the anchor, so a lit object still shows its lamp;
 * above the cutaway height it is left out, the light is not: rooms stay lit
 * when cut.
 */
function addLamp(
  kit: Kit,
  lib: MaterialLibrary,
  e: Asset,
  form: THREE.Object3D,
  levelId: string,
  roomId: string | null,
  cutY: number | null,
  locked: boolean,
  root: THREE.Group,
): LampSpec | null {
  const light = e.light;
  if (!light || !(light.lumens > 0)) return null;
  const size = fixtureSize(e);
  const info = form.userData.lamp as LampInfo | undefined;
  const known = info ?? lampAnchor(e.catalog_key, size.w, size.d, size.h);
  const anchor: [number, number, number] = known ? [...known.anchor] : defaultAnchor(size.h);
  const aim = known?.aim ?? null;
  form.updateMatrix();
  form.updateMatrixWorld(true);
  // The glowing parts the form drew, and how much surface they have.
  let glowAreaM2 = glowArea(form, (mesh) => {
    const mat = mesh.material as THREE.Material | THREE.Material[];
    return mesh.userData.lampPart === true || (!Array.isArray(mat) && mat.userData?.lampGlow === e.id);
  });
  if (glowAreaM2 === 0) {
    const bulb = 0.035;
    const at = tmpLamp.set(...anchor).applyMatrix4(form.matrix);
    if (cutY === null || at.y < cutY) {
      const g = new THREE.Group();
      g.name = "lamp";
      g.position.copy(form.position);
      g.rotation.copy(form.rotation);
      const mesh = kit.ball(g, lib.lampGlow(e.id, light.kelvin), bulb, bulb, bulb, anchor[0], anchor[1], anchor[2]);
      if (mesh) {
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.userData.lampPart = true;
      }
      tagElement(g, e.id, locked);
      root.add(g);
      glowAreaM2 = 4 * Math.PI * bulb * bulb;
    }
  }
  const optics = lampOptics(e.catalog_key, aim, size, anchor);
  const pos = tmpLamp.set(...anchor).applyMatrix4(form.matrix);
  const position: [number, number, number] = [pos.x, pos.y, pos.z];
  let direction: [number, number, number] | null = null;
  if (optics.kind === "spot") {
    const d = new THREE.Vector3(...(aim ?? [0, -1, 0])).normalize().applyQuaternion(form.quaternion);
    direction = [d.x, d.y, d.z];
  }
  return {
    id: e.id,
    key: e.catalog_key,
    kind: optics.kind,
    position,
    direction,
    coneDeg: optics.coneDeg,
    penumbra: optics.penumbra,
    radius: optics.radius,
    lumens: light.lumens,
    kelvin: light.kelvin,
    on: light.on,
    levelId,
    roomId,
    glowAreaM2: glowAreaM2 > 0 ? glowAreaM2 : null,
  };
}

const triA = new THREE.Vector3();
const triB = new THREE.Vector3();
const triC = new THREE.Vector3();

/** Surface area, m2, of the meshes under `root` that `pick` accepts, in `root`'s own frame. */
export function glowArea(root: THREE.Object3D, pick: (mesh: THREE.Mesh) => boolean): number {
  const toRoot = root.matrixWorld.clone().invert();
  const m = new THREE.Matrix4();
  let area = 0;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !pick(mesh)) return;
    const pos = mesh.geometry.getAttribute("position");
    if (!pos) return;
    m.multiplyMatrices(toRoot, mesh.matrixWorld);
    const index = mesh.geometry.getIndex();
    const count = index ? index.count : pos.count;
    for (let i = 0; i + 2 < count; i += 3) {
      const a = index ? index.getX(i) : i;
      const b = index ? index.getX(i + 1) : i + 1;
      const c = index ? index.getX(i + 2) : i + 2;
      triA.fromBufferAttribute(pos, a).applyMatrix4(m);
      triB.fromBufferAttribute(pos, b).applyMatrix4(m);
      triC.fromBufferAttribute(pos, c).applyMatrix4(m);
      area += triB.sub(triA).cross(triC.sub(triA)).length() / 2;
    }
  });
  return area;
}

/**
 * Faint red-tinted forms for elements an AI proposal would remove. Built from
 * the committed project (the elements are already gone from the preview
 * state), so it does not touch `Derived` at all: walls fall back to a plain
 * rectangle and stairs and columns are not clipped by the cutaway. Cheap and
 * approximate on purpose, since this is only shown while a proposal is live.
 */
export function buildGhosts(project: Project, ids: string[], lib: MaterialLibrary, kit: Kit): THREE.Group {
  const group = new THREE.Group();
  group.name = "ghosts";
  if (ids.length === 0) return group;
  const idSet = new Set(ids);
  const levels = new Map<string, Level>((project.levels ?? []).map((l) => [l.id, l]));
  const lowest = [...levels.values()].sort((a, b) => a.elevation_mm - b.elevation_mm)[0] ?? null;
  const walls = new Map<string, Wall>();
  for (const e of project.elements) if (e.kind === "wall") walls.set(e.id, e);
  const ghostMat = lib.ghost("#c23b3b");

  const tint = (obj: THREE.Object3D) => {
    obj.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.material = ghostMat;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.renderOrder = 3;
    });
  };

  for (const e of project.elements) {
    if (!idSet.has(e.id)) continue;
    if (e.kind === "wall") {
      const level = levels.get(e.level_id) ?? lowest;
      if (!level) continue;
      const drop = level === lowest ? PLINTH_MM : 0;
      const md = new MeshData();
      const ok = buildWallMesh(
        {
          start: e.start,
          end: e.end,
          thickness: e.thickness_mm,
          height: (e.height_mm ?? level.height_mm) + drop,
          elevation: level.elevation_mm - drop,
          outline: null,
          openings: [],
          maxHeight: null,
        },
        md,
      );
      if (!ok) continue;
      const mesh = kit.mesh(kit.fromMeshData(md), ghostMat);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.renderOrder = 3;
      group.add(mesh);
    } else if (e.kind === "opening") {
      const wall = walls.get(e.wall_id);
      const level = wall ? (levels.get(wall.level_id) ?? lowest) : null;
      if (!wall || !level) continue;
      const g = buildOpening(kit, lib, e, wall, level.elevation_mm);
      if (!g) continue;
      tint(g);
      group.add(g);
    } else if (e.kind === "column") {
      const level = levels.get(e.level_id) ?? lowest;
      if (!level) continue;
      const drop = level === lowest ? PLINTH_MM : 0;
      const h = (level.height_mm + drop) / 1000;
      const w = Math.max(e.width_mm, 10) / 1000;
      const d = Math.max(e.shape === "round" ? e.width_mm : e.depth_mm, 10) / 1000;
      const g = new THREE.Group();
      const [x, y, z] = planToWorld(e.center.x, e.center.y, level.elevation_mm - drop);
      g.position.set(x, y, z);
      g.rotation.y = planRotationToWorld(e.rotation_deg);
      if (e.shape === "round") kit.cylinder(g, ghostMat, w / 2, h, 0, 0, 0);
      else kit.box(g, ghostMat, w, h, d, 0, 0, 0);
      tint(g);
      group.add(g);
    } else if (e.kind === "stair") {
      const level = levels.get(e.level_id) ?? lowest;
      if (!level) continue;
      const mesh = buildStair(kit, lib, e, level, null);
      if (!mesh) continue;
      tint(mesh);
      group.add(mesh);
    } else if (e.kind === "pipe") {
      const level = levels.get(e.level_id) ?? lowest;
      if (!level) continue;
      const mesh = buildPipeGhost(e, level.elevation_mm, ghostMat, kit);
      if (mesh) group.add(mesh);
    } else if (e.kind === "asset") {
      const level = levels.get(e.level_id) ?? lowest;
      if (!level) continue;
      // A buried object's ghost sits where it is, like its form.
      const floorMm = level.elevation_mm + e.elevation_mm;
      const g = buildAssetForm(kit, lib, e, floorMm / 1000, false, { ceilingMm: ceilingHeightMm(level, project.levels ?? []) });
      const [x, y, z] = planToWorld(e.position.x, e.position.y, floorMm);
      g.position.set(x, y, z);
      g.rotation.y = planRotationToWorld(e.rotation_deg);
      tint(g);
      group.add(g);
    }
  }
  return group;
}
