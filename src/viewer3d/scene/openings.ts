// Doors and windows: frames, panel door leaves with their hardware,
// aluminum sashes with gaskets and tracks, jalousie channels and clips.
//
// Everything is built inside a group that sits in the host wall's frame:
// local +x runs along the wall from its start, +y is up, +z is the RIGHT side
// of the wall direction (so the left side, where a door with flip_side false
// swings, is -z). Units are meters.
//
// Shared conventions with the 2D plan and the exports:
// flip_side false = leaf swings to the left of the wall direction,
// flip_hinge false = hinge on the jamb nearer to the wall start.
//
// Door leaves (a swing leaf on its hinge, the moving panel of a sliding door)
// keep a group of their own, tagged `userData.doorLeaf`, so walk mode can
// open and close them in the view (walk/doors.ts). Everywhere else they rest
// ajar, as drawn here; exports and captures outside walk mode show that.

import * as THREE from "three";
import type { Opening, Wall } from "../../contract/bindings";
import { planToWorld } from "../geom/coords";
import { knuckle, leverSet, plate, type Parts } from "./hardware";
import type { Kit } from "./kit";
import type { MaterialLibrary } from "./materials";

/** Eased edge on frames, leaves, casings and sills, meters. */
const EDGE_BEVEL = 0.003;
const FRAME = 0.045;
const AJAR = (32 * Math.PI) / 180;

/** A swing leaf fully open, about its hinge. */
export const DOOR_SWING_OPEN_RAD = Math.PI / 2;

/** On a door leaf's group (`userData.doorLeaf`): how to open it. `open` runs from 0 (closed) to 1 (fully open). */
export interface DoorLeafTag {
  /** swing: turns about its hinge. slide: moves along the wall over the fixed panel. */
  kind: "swing" | "slide";
  /** swing: rotation.y = sign * open * DOOR_SWING_OPEN_RAD. */
  sign: number;
  /** slide: position.x closed and fully open, meters along the wall. */
  closedX: number;
  openX: number;
  /** How open the leaf is drawn outside walk mode. */
  rest: number;
}

/** Puts a tagged leaf at `open` (0 closed, 1 fully open). */
export function setLeafOpen(obj: THREE.Object3D, tag: DoorLeafTag, open: number): void {
  if (tag.kind === "swing") obj.rotation.y = tag.sign * open * DOOR_SWING_OPEN_RAD;
  else obj.position.x = tag.closedX + open * (tag.openX - tag.closedX);
}

/** Door casings (architraves): 70 mm wide, 18 mm proud of the wall face. */
const CASING_W = 0.07;
const CASING_T = 0.018;
/** Window surround on the outside face: 70 mm wide, 20 mm proud. */
const SURROUND_W = 0.07;
const SURROUND_T = 0.02;
/** Outside sill: 35 mm thick, 50 mm past the wall face, 60 mm past each jamb. */
const SILL_T = 0.035;
const SILL_OUT = 0.05;
const SILL_EAR = 0.06;
/** Inside stool: 25 mm thick, 30 mm into the room. */
const STOOL_T = 0.025;
const STOOL_OUT = 0.03;

/**
 * Panel door leaf, 40 mm thick: stiles, rails and a center muntin at full
 * thickness, the panels between them 7 mm back on each face, and a raised
 * field in each panel 3 mm proud of it, 22 mm in from its edges.
 */
const LEAF_T = 0.04;
const CORE_T = 0.026;
const FIELD_T = 0.032;
const FIELD_INSET = 0.022;
const STILE = 0.11;
const RAIL_TOP = 0.11;
const RAIL_LOCK = 0.15;
const RAIL_BOTTOM = 0.2;
const MUNTIN = 0.1;
/** Lever height above the floor, and its backset from the lock edge. */
const HANDLE_Y = 1.0;
const BACKSET = 0.06;
/** Butt hinges, 100 mm long: the top one 180 mm under the leaf top, the bottom one 250 mm over its foot. */
const HINGE_L = 0.1;
const HINGE_TOP = 0.18;
const HINGE_FOOT = 0.25;
/** Door stop bead on the jambs and head, on the side away from the swing: 12 mm proud, up to 35 mm deep. */
const STOP_W = 0.012;
const STOP_D = 0.035;
/** A sliding sash's meeting stile (the interlock) stands this much proud of its outer face. */
const MEET_PROUD = 0.006;
/** Gasket: a dark line 5 mm wide round each pane, 2 mm proud of the glass on both faces. */
const GASKET_W = 0.005;
const GASKET_D = 0.012;
/** Track fins at the sill and head of a sliding window or door. */
const FIN_H = 0.01;
const FIN_T = 0.002;
/** Jalousie side channels, 12 mm wide and 50 mm deep, and the clip on each slat end. */
const CHANNEL_W = 0.012;
const CHANNEL_D = 0.05;
const CLIP_W = 0.014;

/** An aluminum sash: stiles, rails, a gasket and the pane. */
interface SashSpec {
  stile: number;
  top: number;
  bottom: number;
  depth: number;
  /** Edge with the meeting stile: -1 the -x edge, 1 the +x edge, 0 none. */
  meet: -1 | 0 | 1;
  meetW: number;
}

export interface OpeningTrim {
  /**
   * Which side of the wall is outdoors, in the opening's frame: 1 the right
   * of the wall direction (+z), -1 the left, 0 neither or not known (both
   * faces are treated as inside). Windows get their sill and surround there.
   */
  exteriorSide: -1 | 0 | 1;
}

/**
 * Everything but the leaves and sashes, which stay their own groups. With
 * `trim`, the trim of a finished opening goes on too: casings on both faces
 * of a door; a projecting sill and a plaster surround outside a window and
 * a stool inside it. Ghosts and other quick forms leave it out.
 */
export function buildOpening(
  kit: Kit,
  lib: MaterialLibrary,
  o: Opening,
  wall: Wall,
  elevationMm: number,
  trim: OpeningTrim | null = null,
): THREE.Group | null {
  const dx = wall.end.x - wall.start.x;
  const dy = wall.end.y - wall.start.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 1) || !(o.width_mm > 1) || !(o.height_mm > 1)) return null;

  const group = new THREE.Group();
  const [px, py, pz] = planToWorld(wall.start.x, wall.start.y, elevationMm);
  group.position.set(px, py, pz);
  group.rotation.y = Math.atan2(dy, dx);

  const t = Math.max(wall.thickness_mm, 20) / 1000;
  const w = o.width_mm / 1000;
  const h = o.height_mm / 1000;
  const sill = Math.max(o.sill_mm, 0) / 1000;
  const u0 = o.offset_mm / 1000;
  const clip = { baseY: py };
  const parts: Parts = { kit, baseY: py };

  const isDoor = o.opening_type === "door";
  // A door is timber with a grain, so its boxes carry UVs in meters and take
  // the material's texture. Window frames are plain metal.
  const frameMat = lib.get(o.material_id, isDoor ? "mat-wood-door" : "mat-aluminum-frame", isDoor);
  const leafMat = frameMat;
  const glass = lib.get("mat-glass-clear", undefined, false);
  const metal = lib.get("mat-aluminum-frame", undefined, false);
  /** Satin nickel: lever sets, hinges, latches, pulls. */
  const steel = lib.plain("#b4b2ac", 0.3, 1);
  /** Black EPDM rubber round the panes. */
  const seal = lib.plain("#1c1d1f", 0.7, 0);
  /** The room side of the wall: window latches and the jalousie operator go there. */
  const roomSide = trim && trim.exteriorSide !== 0 ? -trim.exteriorSide : 1;

  const box = (
    parent: THREE.Object3D,
    mat: THREE.Material,
    sx: number,
    sy: number,
    sz: number,
    x: number,
    y: number,
    z: number,
    bevel = mat === glass || mat === seal ? 0 : EDGE_BEVEL,
  ) => kit.box(parent, mat, sx, sy, sz, x, y, z, clip, isDoor && mat === frameMat, bevel);

  /**
   * A horizontal timber member (a rail, a head): the same box, laid on its
   * side so the wood grain runs along it rather than up it. Where the
   * cutaway crosses it, it is drawn upright instead, which cuts correctly.
   */
  const across = (
    parent: THREE.Object3D,
    mat: THREE.Material,
    sx: number,
    sy: number,
    sz: number,
    x: number,
    y: number,
    z: number,
    bevel = EDGE_BEVEL,
  ) => {
    const grain = isDoor && mat === frameMat;
    if (!grain || (kit.cutY !== null && py + y + sy > kit.cutY)) return box(parent, mat, sx, sy, sz, x, y, z, bevel);
    const m = kit.box(parent, mat, sy, sx, sz, x, y, z, undefined, true, bevel);
    if (m) {
      m.rotation.z = Math.PI / 2;
      m.position.set(x, y + sy / 2, z);
    }
    return m;
  };

  // Outer frame. Doors line the full reveal, windows sit in the middle of it.
  const depth = isDoor ? t + 0.02 : Math.min(0.09, t);
  const x0 = u0 - w / 2;
  const x1 = u0 + w / 2;
  box(group, frameMat, FRAME, h, depth, x0 + FRAME / 2, sill, 0);
  box(group, frameMat, FRAME, h, depth, x1 - FRAME / 2, sill, 0);
  across(group, frameMat, w - 2 * FRAME, FRAME, depth, u0, sill + h - FRAME, 0);
  if (!isDoor) box(group, frameMat, w - 2 * FRAME, FRAME, depth + 0.04, u0, sill, 0);

  if (trim) {
    if (isDoor) {
      for (const s of [-1, 1]) {
        const z = s * (t / 2 + CASING_T / 2);
        box(group, frameMat, CASING_W, h + CASING_W, CASING_T, x0 - CASING_W / 2, sill, z);
        box(group, frameMat, CASING_W, h + CASING_W, CASING_T, x1 + CASING_W / 2, sill, z);
        across(group, frameMat, w, CASING_W, CASING_T, u0, sill + h, z);
      }
    } else {
      const plaster = lib.plain("#efece5", 0.85);
      const stone = lib.get("mat-tile-granite", undefined, false);
      const outside = trim.exteriorSide === 0 ? [] : [trim.exteriorSide];
      const inside = trim.exteriorSide === 0 ? [-1, 1] : [-trim.exteriorSide];
      for (const s of outside) {
        const reach = t / 2 + SILL_OUT;
        if (sill > SILL_T + 0.01) box(group, plaster, w + 2 * SILL_EAR, SILL_T, reach, u0, sill - SILL_T, (s * reach) / 2);
        const z = s * (t / 2 + SURROUND_T / 2);
        box(group, plaster, SURROUND_W, h + SURROUND_W, SURROUND_T, x0 - SURROUND_W / 2, sill, z);
        box(group, plaster, SURROUND_W, h + SURROUND_W, SURROUND_T, x1 + SURROUND_W / 2, sill, z);
        box(group, plaster, w, SURROUND_W, SURROUND_T, u0, sill + h, z);
      }
      if (sill > STOOL_T + 0.01) {
        for (const s of inside) {
          const reach = t / 2 + STOOL_OUT;
          box(group, stone, w + 2 * STOOL_OUT, STOOL_T, reach, u0, sill - STOOL_T, (s * reach) / 2);
        }
      }
    }
  }

  const clearW = w - 2 * FRAME;
  const clearH = isDoor ? h - FRAME : h - 2 * FRAME;
  const clearY = isDoor ? sill : sill + FRAME;
  const side = o.flip_side ? 1 : -1; // local z of the swing side

  let style = o.style;
  if (isDoor && (style === "casement" || style === "jalousie")) style = "swing_single";
  if (!isDoor && (style === "swing_single" || style === "swing_double")) style = "casement";

  /** Four dark strips round a pane whose underside is at y. */
  const gasket = (parent: THREE.Object3D, pw: number, ph: number, cx: number, y: number, z: number) => {
    if (pw <= 2 * GASKET_W || ph <= 2 * GASKET_W) return;
    box(parent, seal, GASKET_W, ph, GASKET_D, cx - pw / 2 + GASKET_W / 2, y, z);
    box(parent, seal, GASKET_W, ph, GASKET_D, cx + pw / 2 - GASKET_W / 2, y, z);
    box(parent, seal, pw - 2 * GASKET_W, GASKET_W, GASKET_D, cx, y, z);
    box(parent, seal, pw - 2 * GASKET_W, GASKET_W, GASKET_D, cx, y + ph - GASKET_W, z);
  };

  /**
   * An aluminum sash centered on (cx, z), underside at y. A meeting stile
   * is wider and stands proud of the face away from the other sash (the
   * side of z's sign), which is what reads as the interlock.
   */
  const sash = (parent: THREE.Object3D, mat: THREE.Material, pw: number, ph: number, cx: number, y: number, z: number, s: SashSpec) => {
    const d = s.depth;
    const away = Math.sign(z) || 1;
    const stile = (edge: -1 | 1) => {
      const meet = s.meet === edge;
      const sw = meet ? s.meetW : s.stile;
      const sd = meet ? d + MEET_PROUD : d;
      const sz = meet ? z + (away * MEET_PROUD) / 2 : z;
      box(parent, mat, sw, ph, sd, cx + edge * (pw / 2 - sw / 2), y, sz);
      return sw;
    };
    const left = stile(-1);
    const right = stile(1);
    const iw = pw - left - right;
    const ix = cx - pw / 2 + left + iw / 2;
    box(parent, mat, iw, s.bottom, d, ix, y, z);
    box(parent, mat, iw, s.top, d, ix, y + ph - s.top, z);
    const gh = ph - s.top - s.bottom;
    box(parent, glass, iw, gh, 0.008, ix, y + s.bottom, z);
    gasket(parent, iw, gh, ix, y + s.bottom, z);
  };

  /** Fins along the sill and under the head that the sashes of a slider run on. */
  const tracks = (mat: THREE.Material, yFoot: number, yHead: number, room: number) => {
    const outer = room / 2 >= 0.044 ? 0.04 : 0;
    for (const zf of outer ? [0, -outer, outer] : [0]) {
      box(group, mat, clearW, FIN_H, FIN_T, u0, yFoot, zf, 0);
      box(group, mat, clearW, FIN_H, FIN_T, u0, yHead - FIN_H, zf, 0);
    }
  };

  /** A hinged child group. `hingeAtStart` picks the jamb, `angle` opens toward `side`. */
  const hinged = (hingeAtStart: boolean, angle: number, z: number): THREE.Group => {
    const pivot = new THREE.Group();
    pivot.position.set(hingeAtStart ? x0 + FRAME : x1 - FRAME, 0, z);
    // +angle about y turns local +x toward -z.
    pivot.rotation.y = angle * (hingeAtStart ? 1 : -1) * (side < 0 ? 1 : -1);
    group.add(pivot);
    return pivot;
  };

  /**
   * A panel door leaf in its pivot group, running `dir` along x from the
   * hinge edge at x 0, underside at ly. Returns the lever height: the middle
   * of the lock rail.
   */
  const panelLeaf = (parent: THREE.Object3D, dir: number, lw: number, ly: number, lh: number, pair: boolean): number => {
    const at = (a: number) => dir * a;
    if (lw < 0.3 || lh < 1.0) {
      box(parent, leafMat, lw, lh, LEAF_T, at(lw / 2), ly, 0);
      return ly + lh * 0.5;
    }
    const stile = Math.min(STILE, lw * 0.18);
    const railTop = Math.min(RAIL_TOP, lh * 0.06);
    const railBottom = Math.min(RAIL_BOTTOM, lh * 0.1);
    const railLock = Math.min(RAIL_LOCK, lh * 0.075);
    const low = ly + railBottom; // top of the bottom rail
    const high = ly + lh - railTop; // underside of the top rail
    // The lock rail carries the lever at its middle.
    const lockY = Math.min(Math.max(clearY + HANDLE_Y - railLock / 2, low + 0.15), high - 0.25 - railLock);
    const iw = lw - 2 * stile;
    box(parent, leafMat, stile, lh, LEAF_T, at(stile / 2), ly, 0);
    box(parent, leafMat, stile, lh, LEAF_T, at(lw - stile / 2), ly, 0);
    across(parent, leafMat, iw, railBottom, LEAF_T, at(lw / 2), ly, 0);
    across(parent, leafMat, iw, railLock, LEAF_T, at(lw / 2), lockY, 0);
    across(parent, leafMat, iw, railTop, LEAF_T, at(lw / 2), high, 0);
    // The panels: one thinner board behind the frame of the leaf.
    box(parent, leafMat, iw + 0.02, high - low + 0.02, CORE_T, at(lw / 2), low - 0.01, 0, 0);
    // Two columns of panels on a single leaf; a leaf of a pair is narrow
    // and carries one.
    const split = !pair && iw >= 0.4;
    const cols: [number, number][] = split
      ? [
          [stile, stile + (iw - MUNTIN) / 2],
          [stile + (iw + MUNTIN) / 2, lw - stile],
        ]
      : [[stile, lw - stile]];
    const rows: [number, number][] = [
      [low, lockY],
      [lockY + railLock, high],
    ];
    for (const [y0, y1] of rows) {
      if (split) box(parent, leafMat, MUNTIN, y1 - y0, LEAF_T, at(lw / 2), y0, 0);
      for (const [a0, a1] of cols) {
        const fw = a1 - a0 - 2 * FIELD_INSET;
        const fh = y1 - y0 - 2 * FIELD_INSET;
        if (fw > 0.04 && fh > 0.04) box(parent, leafMat, fw, fh, FIELD_T, at((a0 + a1) / 2), y0 + FIELD_INSET, 0, 0);
      }
    }
    return lockY + railLock / 2;
  };

  /** Door leaves and sliding panels: merged apart from the frame, so they can move. */
  const leaves: THREE.Object3D[] = [];

  const doorLeaf = (hingeAtStart: boolean, lw: number, pair: boolean) => {
    const z = side * (t / 2 - 0.02);
    const pivot = hinged(hingeAtStart, AJAR, z);
    const dir = hingeAtStart ? 1 : -1;
    const ly = clearY + 0.005;
    const lh = clearH - 0.01;
    const hy = panelLeaf(pivot, dir, lw, ly, lh, pair);
    // Lever on a rose on both faces, the arm toward the hinge, and the
    // latch faceplate on the lock edge.
    leverSet(parts, pivot, steel, dir * (lw - BACKSET), hy, 0, LEAF_T / 2, -dir, [-1, 1]);
    plate(parts, pivot, steel, 0.0015, 0.065, 0.022, dir * (lw + 0.00075), hy, 0);
    if (!pair) plate(parts, group, steel, 0.0015, 0.07, 0.024, (hingeAtStart ? x1 - FRAME : x0 + FRAME) - dir * 0.00075, hy, z);
    // Butt hinges: the knuckle stands proud on the swing face at the hinge
    // edge; the hinge leaf let flush into the jamb shows while it is open.
    const top = ly + lh - HINGE_TOP - HINGE_L / 2;
    const foot = ly + Math.min(HINGE_FOOT, lh * 0.15) + HINGE_L / 2;
    const hinges = lh >= 1.5 ? [foot, (foot + top) / 2, top] : [foot, top];
    for (const y of hinges) {
      knuckle(parts, pivot, steel, 0, y, side * (LEAF_T / 2 + 0.003), HINGE_L);
      plate(parts, group, steel, 0.0008, HINGE_L, 0.026, pivot.position.x + dir * 0.0004, y, z + side * (LEAF_T / 2 - 0.013));
    }
    const tag: DoorLeafTag = {
      kind: "swing",
      sign: (hingeAtStart ? 1 : -1) * (side < 0 ? 1 : -1),
      closedX: pivot.position.x,
      openX: pivot.position.x,
      rest: AJAR / DOOR_SWING_OPEN_RAD,
    };
    pivot.userData.doorLeaf = tag;
    leaves.push(pivot);
  };

  /** Hinge knuckles and a cam handle on a casement sash hinged at hx, its lock stile `dir` along x. */
  const casementHardware = (parent: THREE.Object3D, hx: number, dir: number, pw: number) => {
    if (clearH < 0.35 || pw < 0.15) return;
    const half = 0.015;
    for (const y of [clearY + 0.12, clearY + clearH - 0.12]) knuckle(parts, parent, steel, hx, y, side * (half + 0.003), 0.06);
    const lx = hx + dir * (pw - 0.0175);
    const yc = clearY + clearH / 2;
    plate(parts, parent, steel, 0.024, 0.07, 0.008, lx, yc, -side * (half + 0.004));
    plate(parts, parent, steel, 0.012, 0.1, 0.01, lx, yc - 0.04, -side * (half + 0.013));
  };

  if (isDoor) {
    if (style === "swing_single" || style === "swing_double") {
      // Stop bead on the jambs and head, against the face of the closed leaf.
      const d = Math.min(STOP_D, t - 0.04);
      if (d > 0.005) {
        const zs = side * (t / 2 - LEAF_T - d / 2);
        box(group, frameMat, STOP_W, h - FRAME, d, x0 + FRAME + STOP_W / 2, sill, zs, 0);
        box(group, frameMat, STOP_W, h - FRAME, d, x1 - FRAME - STOP_W / 2, sill, zs, 0);
        across(group, frameMat, clearW - 2 * STOP_W, STOP_W, d, u0, sill + h - FRAME - STOP_W, zs, 0);
      }
    }
    if (style === "swing_single") doorLeaf(!o.flip_hinge, clearW - 0.006, false);
    else if (style === "swing_double") {
      doorLeaf(true, clearW / 2 - 0.004, true);
      doorLeaf(false, clearW / 2 - 0.004, true);
    } else if (style === "sliding") {
      const pw = clearW / 2 + 0.03;
      const startFixed = !o.flip_hinge;
      const fixedX = startFixed ? x0 + FRAME + pw / 2 : x1 - FRAME - pw / 2;
      // The moving panel closes over the other half and opens over the fixed one; drawn a fifth open.
      const closedX = startFixed ? x1 - FRAME - pw / 2 : x0 + FRAME + pw / 2;
      const slideX = startFixed ? closedX - clearW * 0.22 : closedX + clearW * 0.22;
      const meet = startFixed ? 1 : -1; // the fixed panel's meeting edge
      const spec = (m: -1 | 1): SashSpec => ({ stile: 0.05, top: 0.05, bottom: 0.09, depth: 0.03, meet: m, meetW: 2 * (pw - clearW / 2) });
      sash(group, metal, pw, clearH - 0.01, fixedX, clearY + 0.005, -0.018, spec(meet));
      // Aluminum track: a sill plate and a head channel, with fins.
      const room = Math.min(0.1, t);
      box(group, metal, clearW, 0.005, room, u0, sill, 0, 0);
      box(group, metal, clearW, 0.005, room, u0, sill + h - FRAME - 0.005, 0, 0);
      tracks(metal, sill + 0.005, sill + h - FRAME - 0.005, room);
      const panel = new THREE.Group();
      group.add(panel);
      sash(panel, metal, pw, clearH - 0.01, 0, clearY + 0.005, 0.018, spec(meet === 1 ? -1 : 1));
      // A D pull on the free face of the lock stile, the edge that closes
      // against the jamb, and a flush pull on the face that passes over the
      // fixed panel.
      const lx = meet * (pw / 2 - 0.025);
      const hy = clearY + Math.min(HANDLE_Y, (clearH - 0.01) * 0.5);
      const face = 0.018 + 0.015;
      plate(parts, panel, steel, 0.012, 0.012, 0.03, lx, hy - 0.09, face + 0.015);
      plate(parts, panel, steel, 0.012, 0.012, 0.03, lx, hy + 0.09, face + 0.015);
      plate(parts, panel, steel, 0.016, 0.24, 0.012, lx, hy, face + 0.036);
      plate(parts, panel, steel, 0.014, 0.12, 0.0015, lx, hy, 0.003 - 0.00075);
      const tag: DoorLeafTag = { kind: "slide", sign: 1, closedX, openX: fixedX, rest: (slideX - closedX) / (fixedX - closedX) };
      panel.userData.doorLeaf = tag;
      setLeafOpen(panel, tag, tag.rest);
      leaves.push(panel);
    }
    // "fixed" door style: a cased opening, frame only.
  } else if (style === "fixed") {
    // The pane in a 20 mm glazing bead, with its gasket.
    sash(group, frameMat, clearW, clearH, u0, clearY, 0, { stile: 0.02, top: 0.02, bottom: 0.02, depth: 0.025, meet: 0, meetW: 0 });
  } else if (style === "sliding") {
    const pw = clearW / 2 + 0.02;
    const spec = (m: -1 | 1): SashSpec => ({ stile: 0.035, top: 0.035, bottom: 0.045, depth: 0.03, meet: m, meetW: 0.04 });
    sash(group, frameMat, pw, clearH, x0 + FRAME + pw / 2, clearY, -0.016, spec(1));
    sash(group, frameMat, pw, clearH, x1 - FRAME - pw / 2, clearY, 0.016, spec(-1));
    tracks(frameMat, clearY, clearY + clearH, depth);
    // Crescent latch on the room side sash's meeting stile, at mid height.
    if (clearH > 0.2) {
      const zf = roomSide * (0.016 + 0.015 + MEET_PROUD);
      const yc = clearY + clearH / 2;
      plate(parts, group, steel, 0.016, 0.05, 0.01, u0, yc, zf + roomSide * 0.005);
      plate(parts, group, steel, 0.03, 0.008, 0.006, u0 + roomSide * 0.008, yc + 0.01, zf + roomSide * 0.013);
    }
  } else if (style === "casement") {
    const spec: SashSpec = { stile: 0.035, top: 0.035, bottom: 0.035, depth: 0.03, meet: 0, meetW: 0 };
    const two = clearW > 0.75;
    if (two) {
      box(group, frameMat, 0.04, clearH, depth, u0, clearY, 0);
      const pw = (clearW - 0.04) / 2;
      // one sash stands slightly open so it reads as a casement
      const openSash = hinged(!o.flip_hinge, (18 * Math.PI) / 180, 0);
      const dir = !o.flip_hinge ? 1 : -1;
      sash(openSash, frameMat, pw, clearH, (dir * pw) / 2, clearY, 0, spec);
      casementHardware(openSash, 0, dir, pw);
      const closedX = !o.flip_hinge ? x1 - FRAME - pw / 2 : x0 + FRAME + pw / 2;
      sash(group, frameMat, pw, clearH, closedX, clearY, 0, spec);
      casementHardware(group, !o.flip_hinge ? x1 - FRAME : x0 + FRAME, -dir, pw);
    } else {
      sash(group, frameMat, clearW, clearH, u0, clearY, 0, spec);
      casementHardware(group, !o.flip_hinge ? x0 + FRAME : x1 - FRAME, !o.flip_hinge ? 1 : -1, clearW);
    }
  } else if (style === "jalousie") {
    const bays = clearW > 0.95 ? 2 : 1;
    if (bays === 2) box(group, frameMat, 0.04, clearH, depth, u0, clearY, 0);
    const bayW = (clearW - (bays - 1) * 0.04) / bays;
    const pitch = 0.1;
    const count = Math.max(1, Math.floor(clearH / pitch));
    const gap = clearH / count;
    const tilt = (side < 0 ? 1 : -1) * ((40 * Math.PI) / 180);
    for (let b = 0; b < bays; b++) {
      const xl = x0 + FRAME + b * (bayW + 0.04);
      const xr = xl + bayW;
      const cx = (xl + xr) / 2;
      // Side channels the slat clips turn in; the slat ends run into them.
      // Thin sections, so plain: the slats spend the budget.
      box(group, frameMat, CHANNEL_W, clearH, CHANNEL_D, xl + CHANNEL_W / 2, clearY, 0, 0);
      box(group, frameMat, CHANNEL_W, clearH, CHANNEL_D, xr - CHANNEL_W / 2, clearY, 0, 0);
      for (let k = 0; k < count; k++) {
        const cy = clearY + gap * (k + 0.5);
        if (kit.cutY !== null && py + cy > kit.cutY) continue;
        const slat = kit.box(group, glass, bayW - 0.01, 0.006, 0.105, cx, cy - 0.003, 0);
        if (slat) slat.rotation.x = tilt;
        // A clip over each slat end, turning with it.
        for (const xc of [xl + CHANNEL_W + CLIP_W / 2 - 0.002, xr - CHANNEL_W - CLIP_W / 2 + 0.002]) {
          const holder = kit.box(group, frameMat, CLIP_W, 0.01, 0.11, xc, cy - 0.005, 0);
          if (holder) holder.rotation.x = tilt;
        }
      }
    }
    // Operator lever on the room face of the far jamb, low down, clear of the slats.
    if (clearH > 0.3) {
      const ox = x1 - FRAME / 2;
      const oy = clearY + Math.min(0.4, clearH * 0.35);
      const zf = (roomSide * depth) / 2;
      plate(parts, group, steel, 0.022, 0.07, 0.012, ox, oy, zf + roomSide * 0.006);
      plate(parts, group, steel, 0.012, 0.11, 0.01, ox, oy - 0.045, zf + roomSide * 0.017);
    }
  }

  // Frame, rails and glass collapse to one mesh per material, and so does
  // each leaf inside its own group.
  for (const leaf of leaves) {
    kit.mergeByMaterial(leaf);
    leaf.removeFromParent();
  }
  kit.mergeByMaterial(group);
  for (const leaf of leaves) group.add(leaf);
  return group;
}
