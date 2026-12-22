"""Original three-seat upholstered sofa. AGPL-3.0-only, see LICENSE/NOTICE.

Metres, +Y back, Z up. Cushions are welded rounded surface grids with
crowned filling, seat compression and localized sewn-edge puckering.
"""
import math
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from shared import (ROOT, FABRIC_TILE, reset_scene, material, woven_fabric, timber_material,
                    cylindrical_uv, mesh_object, pipe, cylinder_between, finish)
from mathutils import Matrix, Vector


def cushion(name, center, size, radius, mat, grid=14, sag=0.0, tilt=0.0,
            phase=0.0, roll=0.0, yaw=0.0, kind="body"):
    """Six welded surface patches, rounded by projecting onto an inset box.

    Edge proximity controls wrinkles, leaving the central seat calm. A broad
    depression at the seating position suggests compressed foam, not tufts.
    """
    half = Vector(size) / 2
    inset = Vector(tuple(max(0.001, h - radius) for h in half))
    vertices, faces, uvs = [], [], []
    weld = {}
    counts = (grid, grid, grid) if isinstance(grid, int) else grid
    rotation = (Matrix.Rotation(yaw, 3, 'Z') @ Matrix.Rotation(roll, 3, 'Y') @
                Matrix.Rotation(tilt, 3, 'X'))

    def surface(p):
        nearest = Vector(tuple(max(-inset[a], min(inset[a], p[a])) for a in range(3)))
        offset = p - nearest
        if offset.length:
            offset.normalize()
        q = nearest + offset * radius
        nx, ny, nz = (q[a] / half[a] for a in range(3))
        if kind == 'seat':
            top = max(0, nz) ** 5
            crown = 0.025 * max(0, 1 - nx * nx) * max(0, 1 - ny * ny)
            dent_x = 0.12 * math.sin(phase)
            dent_y = -0.10 + 0.08 * math.cos(phase)
            dent = sag * math.exp(-(((nx - dent_x) / 0.53) ** 2 +
                                    ((ny - dent_y) / 0.55) ** 2))
            folds = 0.0
            for sx, sy in ((-1, -1), (1, -1), (-1, 1), (1, 1)):
                u, v = 1 - sx * nx, 1 - sy * ny
                fade = math.exp(-(u * u + v * v) / 0.30)
                # Broad diagonal folds are resolved by the actual vertex grid.
                folds += 0.0045 * fade * math.sin(12 * (u - 0.75 * v) + phase * 0.4)
                pinch = 0.009 * fade * top
                q.x -= sx * pinch
                q.y -= sy * pinch
            q.z += top * (crown - dent + folds + 0.004 * nx * math.sin(phase))
            # Front boxing yields slightly under the seat filling.
            q.y -= max(0, -ny) ** 5 * (0.006 * (1 - nx * nx) * (1 - nz * nz))
        elif kind == 'back':
            front = max(0, -ny) ** 5
            belly = 0.023 * max(0, 1 - nx * nx) * max(0, 1 - nz * nz)
            lumbar = 0.009 * math.exp(-((nx + 0.15 * math.sin(phase)) / 0.55) ** 2 -
                                      ((nz + 0.34) / 0.37) ** 2)
            folds = 0.0045 * math.sin(14 * nx + 4 * nz + phase) * math.exp(-((nz + 0.72) / 0.27) ** 2)
            q.y -= front * (belly - lumbar + folds)
            # Settled filling makes a soft saddle across the upper edge.
            q.z -= 0.016 * max(0, nz) ** 4 * max(0, 1 - nx * nx)
            q.z += 0.006 * nx * math.sin(phase)
            q.x += 0.005 * math.sin(phase + nz * 2) * max(0, 1 - nx * nx)
        else:
            q.z += 0.005 * max(0, nz) ** 6 * max(0, 1 - nx * nx) * max(0, 1 - ny * ny)
        q.y += 0.0015 * math.sin(nx * 9 + nz * 4 + phase) * max(0, 1 - nx * nx) * max(0, 1 - nz * nz) * abs(ny) ** 5
        return q

    # The axis order is right handed for positive-facing patches.
    for axis, a, b in ((0, 1, 2), (1, 2, 0), (2, 0, 1)):
        for sign in (-1, 1):
            ids = {}
            ga, gb = counts[a], counts[b]
            for j in range(gb + 1):
                for i in range(ga + 1):
                    p = Vector((0, 0, 0))
                    p[axis] = sign * half[axis]
                    p[a] = (-1 + 2 * i / ga) * half[a]
                    p[b] = (-1 + 2 * j / gb) * half[b]
                    key = tuple(round(v, 7) for v in p)
                    if key not in weld:
                        weld[key] = len(vertices)
                        vertices.append(tuple(rotation @ surface(p) + Vector(center)))
                    ids[i, j] = weld[key]
            for j in range(gb):
                for i in range(ga):
                    corners = [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)]
                    if sign < 0:
                        corners.reverse()
                    faces.append(tuple(ids[c] for c in corners))
                    uvs.append([((-1 + 2 * c[0] / ga) * half[a] / FABRIC_TILE,
                                 (-1 + 2 * c[1] / gb) * half[b] / FABRIC_TILE) for c in corners])
    obj = mesh_object(name, vertices, faces, mat)
    uv = obj.data.uv_layers.new(name='Woven linen 96mm tile')
    for face, coords in zip(obj.data.polygons, uvs):
        for index, coord in zip(face.loop_indices, coords):
            uv.data[index].uv = coord
    return obj, surface, rotation


def welt(name, center, size, radius, z, surface, rotation, mat):
    """A sewn cord follows the same deformed surface as its cushion."""
    hx, hy = size[0] / 2, size[1] / 2
    points = []
    # Follow a rounded rectangle on the cushion, then project to its surface.
    for cx, cy, start in ((hx - radius, hy - radius, 0),
                          (-hx + radius, hy - radius, 90),
                          (-hx + radius, -hy + radius, 180),
                          (hx - radius, -hy + radius, 270)):
        for step in range(12):
            angle = math.radians(start + step * 90 / 11)
            p = Vector((cx + radius * math.cos(angle), cy + radius * math.sin(angle), z))
            # This line sits at the side/top transition rather than floating.
            q = surface(p)
            points.append(tuple(rotation @ q + Vector(center)))
    pipe(name, points, 0.0028, mat, cyclic=True, resolution=1)


def main():
    reset_scene()
    fabric = woven_fabric(ROOT / 'assets' / 'raw' / 'authored' / 'textures')
    thread = material('Oatmeal welt cord', (0.19, 0.142, 0.092), 0.92)
    underside = material('Black dust cover fabric', (0.022, 0.024, 0.023), 0.98)
    oak = timber_material(ROOT / 'assets' / 'raw' / 'authored' / 'textures')
    brass = material('Satin aged brass leg ferrules', (0.37, 0.23, 0.085), 0.27, 0.9)
    metal = material('Blackened steel brackets', (0.025, 0.027, 0.028), 0.32, 0.8)
    rubber = material('Rubber floor pads', (0.018, 0.019, 0.018), 0.92)

    # Continuous upholstered seat rail and back shell, with inset lower edge.
    cushion('Overhanging upholstered seat rail', (0, -0.008, 0.247), (2.055, 0.85, 0.172), 0.032, fabric, grid=(20, 12, 4))
    cushion('Recessed dark underframe', (0, 0.012, 0.150), (1.91, 0.72, 0.026), 0.008, underside, grid=(12, 8, 2))
    shell_center, shell_size = (0, 0.344, 0.515), (1.91, 0.19, 0.53)
    _, form, rotation = cushion('Upholstered back shell', shell_center, shell_size, 0.055, fabric, grid=(24, 4, 10), tilt=-0.045)
    # Back panel perimeter seam, visible in the back preview.
    points = []
    for step in range(65):
        angle = math.tau * step / 64
        x = 0.90 * math.copysign(abs(math.cos(angle)) ** 0.25, math.cos(angle))
        z = 0.23 * math.copysign(abs(math.sin(angle)) ** 0.25, math.sin(angle))
        points.append(tuple(rotation @ form(Vector((x, shell_size[1] / 2, z))) + Vector(shell_center)))
    pipe('Rear cover seam', points[:-1], 0.0021, thread, cyclic=True, resolution=1)

    for side in (-1, 1):
        center, size = (side * 0.96, 0.005, 0.405), (0.18, 0.89, 0.49)
        _, form, rotation = cushion(f'Padded arm {side}', center, size, 0.065, fabric, grid=(8, 18, 14), phase=side)
        welt(f'Arm top seam {side}', center, size, 0.065, size[2] / 2 - 0.028, form, rotation, thread)
        # Sewn end panel, with a raised cord partially embedded in the fabric.
        points = []
        for step in range(48):
            angle = math.tau * step / 48
            px = 0.071 * math.copysign(abs(math.cos(angle)) ** 0.45, math.cos(angle))
            pz = 0.213 * math.copysign(abs(math.sin(angle)) ** 0.28, math.sin(angle))
            q = form(Vector((px, -size[1] / 2, pz)))
            q.y -= 0.0012
            points.append(tuple(rotation @ q + Vector(center)))
        pipe(f'Raised arm front panel welt {side}', points, 0.0026, thread, cyclic=True, resolution=1)

    for index, x in enumerate((-0.58, 0, 0.58)):
        phase = (0.4, 1.8, 3.2)[index]
        center = (x + (0.002, -0.004, 0.001)[index], (-0.079, -0.069, -0.076)[index], (0.386, 0.380, 0.388)[index])
        size = ((0.553, 0.550, 0.554)[index], (0.657, 0.650, 0.660)[index], (0.171, 0.166, 0.173)[index])
        _, form, rotation = cushion(f'Seat cushion {index + 1}', center, size, 0.052, fabric,
                                    grid=(20, 20, 6), sag=(0.038, 0.044, 0.034)[index], phase=phase,
                                    roll=(0.006, -0.009, 0.004)[index], kind="seat")
        for level in (-1, 1):
            welt(f'Seat welt {index + 1} {level}', center, size, 0.052,
                 level * (size[2] / 2 - 0.028), form, rotation, thread)
        center = (x + (-0.004, 0.002, 0.005)[index], (0.242, 0.253, 0.238)[index], (0.617, 0.600, 0.610)[index])
        size = ((0.552, 0.548, 0.553)[index], 0.205, (0.350, 0.338, 0.346)[index])
        _, form, rotation = cushion(f'Loose back cushion {index + 1}', center, size, 0.065, fabric,
                                    grid=(20, 6, 14), tilt=(-0.15, -0.21, -0.11)[index], phase=phase,
                                    roll=(-0.018, 0.012, 0.025)[index], yaw=(0.008, -0.012, 0.009)[index], kind="back")
        # A narrow piped outline on the front of each pillow.
        points = []
        for step in range(64):
            angle = math.tau * step / 64
            px = (size[0] / 2 - 0.022) * math.copysign(abs(math.cos(angle)) ** 0.35, math.cos(angle))
            pz = (size[2] / 2 - 0.022) * math.copysign(abs(math.sin(angle)) ** 0.35, math.sin(angle))
            q = form(Vector((px, -size[1] / 2, pz)))
            q.y -= 0.0011
            points.append(tuple(rotation @ q + Vector(center)))
        pipe(f'Back cushion welt {index + 1}', points, 0.0028, thread, cyclic=True, resolution=1)

    for x in (-0.88, 0.88):
        for y in (-0.32, 0.32):
            foot = (x * 1.025, y * 1.04, 0.009)
            top = (x, y, 0.16)
            leg = cylinder_between('Tapered grained walnut leg', foot, top, 0.022, oak, vertices=20, radius_end=0.033)
            cylindrical_uv(leg)
            ferrule_top = tuple(Vector(foot).lerp(Vector(top), 0.22))
            cylinder_between('Brass foot ferrule', foot, ferrule_top, 0.023, brass, vertices=20, radius_end=0.0255)
            cylinder_between('Recessed leg mounting plate', (x, y, 0.144), (x, y, 0.153), 0.039, metal, vertices=16)
            cylinder_between('Floor protector', (foot[0], foot[1], 0), foot, 0.022, rubber, vertices=16)
    cylinder_between('Center support foot', (0, 0.17, 0.008), (0, 0.17, 0.143), 0.022, metal)
    finish('sofa-3')


if __name__ == '__main__':
    main()
