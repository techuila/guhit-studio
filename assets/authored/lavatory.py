"""500 x 420 x 200mm compact wall-hung lavatory. AGPL-3.0-only.

Metres, Z up, +Y back. The complete assembly fits the existing 200mm catalog
envelope: shallow china bowl, low mixer and compact exposed P-trap. The app
applies the catalog elevation; the lowest fitting is at source Z=0.
"""
import math
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
from shared import (ROOT, reset_scene, material, glazed_ceramic, mesh_object,
                    rounded_box, cylinder_between, profile_ring, pipe, finish)


def basin(china):
    # One watertight shell with a through-drain. Outer underside travels up
    # through the rolled lip and broad rear tap deck, then down the bowl.
    # Exponent changes blend a rounded rectangular exterior into an oval bowl.
    sections = [
        (0.021, 0.021, -0.038, 0.045, 2),
        (0.060, 0.055, -0.038, 0.046, 2),
        (0.125, 0.105, -0.030, 0.054, 2.4),
        (0.200, 0.160, -0.010, 0.067, 3.2),
        (0.238, 0.198, 0, 0.089, 4),
        (0.248, 0.208, 0, 0.111, 4),
        (0.250, 0.210, 0, 0.119, 4),
        (0.249, 0.209, 0, 0.123, 4),
        (0.242, 0.201, 0, 0.126, 4),
        (0.224, 0.164, -0.024, 0.126, 3),
        (0.214, 0.151, -0.033, 0.123, 2.5),
        (0.207, 0.143, -0.035, 0.115, 2.4),
        (0.188, 0.126, -0.037, 0.097, 2.3),
        (0.152, 0.102, -0.038, 0.076, 2.2),
        (0.108, 0.077, -0.038, 0.061, 2),
        (0.061, 0.048, -0.038, 0.055, 2),
        (0.026, 0.026, -0.038, 0.053, 2),
        (0.021, 0.021, -0.038, 0.051, 2),
    ]
    segments = 96
    vertices = []
    for rx, ry, cy, z, exponent in sections:
        for i in range(segments):
            angle = math.tau * i / segments
            c, s = math.cos(angle), math.sin(angle)
            vertices.append((rx * math.copysign(abs(c) ** (2 / exponent), c),
                             cy + ry * math.copysign(abs(s) ** (2 / exponent), s), z))
    faces = []
    for row in range(len(sections)):
        nxt = (row + 1) % len(sections)
        for i in range(segments):
            j = (i + 1) % segments
            faces.append((row * segments + i, row * segments + j,
                          nxt * segments + j, nxt * segments + i))
    return mesh_object('Continuous vitreous china bowl and rolled rim', vertices, faces, china)


def build():
    reset_scene()
    china = glazed_ceramic(ROOT / 'assets/raw/authored/textures')
    chrome = material('Polished chrome fittings', (0.70, 0.73, 0.75), 0.12, 1.0)
    satin = material('Brushed drain and aerator', (0.45, 0.48, 0.49), 0.30, 0.95)
    dark = material('Drain apertures and EPDM washers', (0.016, 0.019, 0.020), 0.60)
    hose = material('Braided supply hose', (0.25, 0.27, 0.28), 0.43, 0.75)
    red = material('Warm mixer index', (0.42, 0.024, 0.019), 0.42)
    blue = material('Cold mixer index', (0.025, 0.10, 0.30), 0.42)
    basin(china)

    # A flange surrounds the real drain opening. The pop-up cap is slightly
    # raised, leaving a dark annular water-entry line below its edge.
    profile_ring('Drain flange', [
        (0.026, 0.026, -0.038, 0.053), (0.025, 0.025, -0.038, 0.055),
        (0.020, 0.020, -0.038, 0.055), (0.020, 0.020, -0.038, 0.049),
        (0.023, 0.023, -0.038, 0.049),
    ], chrome, segments=64)
    cylinder_between('Dark recess below pop-up', (0, -0.038, 0.050), (0, -0.038, 0.056), 0.0195, dark, vertices=48)
    cylinder_between('Pop-up stem', (0, -0.038, 0.052), (0, -0.038, 0.059), 0.005, chrome, vertices=20)
    cylinder_between('Raised pop-up drain cap', (0, -0.038, 0.058), (0, -0.038, 0.062), 0.018, chrome, vertices=64)
    # The overflow is a recessed dark opening on the rear inner wall, with a
    # small chrome bezel oriented along Y rather than pasted onto the deck.
    cylinder_between('Overflow chrome bezel', (0, 0.083, 0.100), (0, 0.088, 0.100), 0.009, chrome, vertices=40)
    cylinder_between('Overflow opening', (0, 0.081, 0.100), (0, 0.084, 0.100), 0.0065, dark, vertices=32)

    cylinder_between('Mixer base gasket', (0, 0.160, 0.125), (0, 0.160, 0.128), 0.025, dark, vertices=48)
    cylinder_between('Mixer mounting escutcheon', (0, 0.160, 0.128), (0, 0.160, 0.133), 0.026, chrome, vertices=48)
    cylinder_between('Single lever mixer body', (0, 0.160, 0.132), (0, 0.160, 0.185), 0.0205, chrome, vertices=48, radius_end=0.019)
    rounded_box('Rounded mixer spout', (0, 0.111, 0.173), (0.037, 0.112, 0.019), 0.008, chrome, segments=5)
    cylinder_between('Aerator under spout', (0, 0.065, 0.159), (0, 0.065, 0.165), 0.012, satin, vertices=40)
    cylinder_between('Aerator inset mesh', (0, 0.065, 0.158), (0, 0.065, 0.159), 0.0095, dark, vertices=32)
    cylinder_between('Lever cartridge seam', (0, 0.160, 0.185), (0, 0.160, 0.187), 0.018, dark, vertices=40)
    cylinder_between('Lever pivot stem', (0, 0.160, 0.184), (0, 0.160, 0.192), 0.006, chrome, vertices=16)
    rounded_box('Single lever paddle', (0, 0.138, 0.194), (0.038, 0.084, 0.012), 0.005, chrome, segments=5)
    for x, mat in [(-0.005, red), (0.005, blue)]:
        rounded_box('Temperature index', (x, 0.099, 0.195), (0.003, 0.001, 0.002), 0.0004, mat, segments=2)

    # Compact swept tubular P-trap: a real U bend with a rear horizontal wall
    # outlet. An 18mm tube fits below this catalog's unusually shallow basin.
    cylinder_between('Drain tailpiece', (0, -0.038, 0.032), (0, -0.038, 0.050), 0.012, chrome, vertices=32)
    cylinder_between('Tailpiece compression nut', (0, -0.038, 0.037), (0, -0.038, 0.046), 0.016, chrome, vertices=32)
    points = [(0, -0.038, 0.042), (0, -0.038, 0.025)]
    for i in range(1, 17):
        a = math.pi + math.pi * i / 16
        points.append((0, -0.022 + 0.016 * math.cos(a), 0.025 + 0.016 * math.sin(a)))
    points += [(0, -0.006, 0.026)]
    for i in range(1, 10):
        a = math.pi - (math.pi / 2) * i / 9
        points.append((0, 0.004 + 0.010 * math.cos(a), 0.026 + 0.010 * math.sin(a)))
    points += [(0, 0.200, 0.036)]
    pipe('Swept compact P-trap and wall outlet', points, 0.009, chrome, resolution=3)
    cylinder_between('Trap wall escutcheon', (0, 0.198, 0.036), (0, 0.207, 0.036), 0.025, chrome, vertices=48)
    cylinder_between('Trap outlet slip nut', (0, 0.174, 0.036), (0, 0.188, 0.036), 0.014, chrome, vertices=32)

    for side in (-1, 1):
        x = side * 0.112
        cylinder_between('Supply wall escutcheon', (x, 0.201, 0.047), (x, 0.208, 0.047), 0.019, chrome, vertices=40)
        cylinder_between('Angle stop inlet', (x, 0.163, 0.047), (x, 0.203, 0.047), 0.008, chrome, vertices=24)
        cylinder_between('Supply valve body', (x, 0.166, 0.036), (x, 0.166, 0.061), 0.010, chrome, vertices=32)
        rounded_box('Quarter turn stop lever', (x, 0.151, 0.050), (0.032, 0.009, 0.009), 0.004, chrome, segments=3)
        pipe('Flexible mixer supply', [
            (x, 0.166, 0.061), (x, 0.159, 0.070), (x * 0.70, 0.149, 0.076),
            (x * 0.32, 0.150, 0.086), (side * 0.008, 0.160, 0.100),
        ], 0.004, hose, resolution=2)
        cylinder_between('Supply union nut', (x, 0.166, 0.057), (x, 0.166, 0.065), 0.0105, satin, vertices=6)
        rounded_box('Concealed wall mounting bracket', (side * 0.161, 0.187, 0.093), (0.043, 0.036, 0.014), 0.003, satin)
    finish('lavatory')


if __name__ == '__main__':
    build()
