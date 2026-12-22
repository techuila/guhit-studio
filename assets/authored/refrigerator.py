"""Two-door Philippine-market top-freezer refrigerator, 700 x 700 x 1750mm.

Original geometry, AGPL-3.0-only. Metres, Z up, +Y back. Flat panels have
manufactured edge radii only; baked brushed metal is shared across the doors.
"""
import math
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
from shared import (ROOT, reset_scene, material, brushed_metal, panel_uv,
                    rounded_box, cylinder_between, pipe, finish)


def build():
    reset_scene()
    steel = brushed_metal(ROOT / 'assets/raw/authored/textures', 'fridge-champagne', (0.63, 0.59, 0.51))
    shell = material('Champagne painted steel sides', (0.33, 0.31, 0.27), 0.34, 0.35)
    trim = material('Satin aluminium trim', (0.57, 0.57, 0.54), 0.24, 0.85)
    gasket = material('Door magnetic gasket', (0.026, 0.030, 0.028), 0.83)
    black = material('Condenser and toe grille', (0.018, 0.021, 0.023), 0.48, 0.4)
    rubber = material('Levelling foot rubber', (0.018, 0.018, 0.018), 0.94)

    rounded_box('Insulated cabinet', (0, 0.012, 0.897), (0.700, 0.606, 1.646), 0.016, shell, segments=5)
    rounded_box('Cabinet top cap', (0, 0.010, 1.721), (0.691, 0.599, 0.018), 0.007, shell)
    # Two doors sit on separate gasket planes, leaving a real dark mullion.
    for label, bottom, top in [('Fresh food', 0.153, 1.188), ('Top freezer', 1.208, 1.731)]:
        h = top - bottom
        z = (top + bottom) / 2
        rounded_box(label + ' compressible gasket', (0, -0.295, z), (0.673, 0.014, h - 0.012), 0.007, gasket)
        door = rounded_box(label + ' brushed door skin', (0, -0.316, z), (0.690, 0.043, h), 0.011, steel, segments=6)
        panel_uv(door)
        # Slim recessed pulls meet the door split rather than protruding far.
        handle_z = top - 0.046 if label == 'Fresh food' else bottom + 0.046
        rounded_box(label + ' handle pocket', (-0.185, -0.338, handle_z), (0.240, 0.009, 0.038), 0.004, gasket)
        rounded_box(label + ' pull lip', (-0.185, -0.344, handle_z + (0.012 if label == 'Fresh food' else -0.012)),
                    (0.236, 0.012, 0.012), 0.005, trim)
    rounded_box('Inter-door cabinet mullion', (0, -0.293, 1.198), (0.670, 0.014, 0.014), 0.004, black)
    rounded_box('Blank inset maker badge', (0.210, -0.339, 1.604), (0.078, 0.004, 0.023), 0.0018, trim)
    for z in (0.143, 1.200, 1.739):
        rounded_box('Right hinge cover', (0.307, -0.275, z), (0.064, 0.061, 0.022), 0.006, shell)
    # Recessed toe panel and separated horizontal ventilation slots.
    rounded_box('Toe panel backing', (0, -0.280, 0.114), (0.643, 0.024, 0.070), 0.006, gasket)
    for z in (0.091, 0.104, 0.117, 0.130):
        rounded_box('Toe grille louvre', (0, -0.298, z), (0.617, 0.013, 0.006), 0.002, shell, segments=2)
    for x in (-0.275, 0.275):
        for y in (-0.243, 0.255):
            cylinder_between('Adjustable foot', (x, y, 0.012), (x, y, 0.080), 0.023, black, vertices=20)
            cylinder_between('Rubber foot pad', (x, y, 0), (x, y, 0.016), 0.027, rubber, vertices=20)
    # A stamped service back with condenser loops and a lower compressor cover.
    rounded_box('Rear service sheet', (0, 0.319, 0.922), (0.650, 0.009, 1.515), 0.004, black)
    rounded_box('Compressor housing', (0, 0.331, 0.211), (0.588, 0.038, 0.232), 0.018, black)
    for x in (-0.264, 0.264):
        cylinder_between('Condenser vertical rail', (x, 0.342, 0.398), (x, 0.342, 1.630), 0.004, black, vertices=12)
    for row in range(16):
        z = 0.430 + row * 0.073
        # Bends are sampled, not sharp pipe corners.
        points = []
        for i in range(8):
            a = math.pi * i / 7
            points.append((-0.247 - 0.015 * math.sin(a), 0.342, z + 0.015 * math.cos(a)))
        points += [(0.247, 0.342, z - 0.015)]
        for i in range(1, 8):
            a = math.pi + math.pi * i / 7
            points.append((0.247 - 0.015 * math.sin(a), 0.342, z + 0.015 * math.cos(a)))
        pipe('Condenser cooling loop', points, 0.003, black, cyclic=True, resolution=1)
    for x in (-0.298, 0.298):
        for z in (0.381, 1.662):
            cylinder_between('Rear sheet screw', (x, 0.324, z), (x, 0.330, z), 0.004, trim, vertices=12)
    finish('refrigerator')


if __name__ == '__main__':
    build()
