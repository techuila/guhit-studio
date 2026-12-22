"""Close-coupled vitreous-china toilet, modelled in metres.

Blender +Y is the back. The continuous ceramic section includes the pedestal,
outer bowl, rolled rim, inner bowl and sump rather than overlapping primitives.
The seat and lid have separate moulded sections and real hinge clearances.
Run with Blender -b --python assets/authored/wc.py -- --output <file.glb>.
"""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from shared import (  # noqa: E402
    ROOT,
    cylinder_between,
    finish,
    glazed_ceramic,
    material,
    mesh_object,
    reset_scene,
    pipe,
)


def signed_power(value, power):
    return math.copysign(abs(value) ** power, value)


def loft(name, sections, mat, segments=40, subdivision=1, caps=True, pan=False):
    """Loft (radius X, radius Y, centre Y, height, superellipse exponent).

    Following the section round an outer wall and back through its inner wall
    makes a hollow vessel. Following it around a rounded closed profile with
    caps=False makes a continuous seat ring.
    """
    vertices = []
    # The rear half of the outer pan is squared and extended to make a real
    # full-width cistern shelf, continuous with the skirt rather than a wedge.
    rear_edges = (0.286, 0.296, 0.304, 0.307, 0.312, 0.316, 0.320, 0.326,
                  0.333, 0.338, 0.344, 0.348, 0.350, 0.350, 0.348, 0.345)
    for row, (radius_x, radius_y, centre_y, height, exponent) in enumerate(sections):
        for index in range(segments):
            angle = math.tau * index / segments
            sine, cosine = math.sin(angle), math.cos(angle)
            rear = pan and row < len(rear_edges) and sine > 0
            power = (0.25 if row >= 9 else 0.5) if rear else 2.0 / exponent
            x = radius_x * signed_power(cosine, power)
            y = (centre_y + (rear_edges[row] - centre_y) * sine ** power if rear else
                 centre_y + radius_y * signed_power(sine, 2.0 / exponent))
            if pan and row < 11:
                # Moulded trapway cover on both flanks, with a gentle S profile.
                path_y = 0.065 + 0.032 * math.sin((height - 0.10) * 19)
                bulge = 0.014 * math.exp(-((y - path_y) / 0.105) ** 2 -
                                         ((height - 0.185) / 0.092) ** 2)
                x += math.copysign(bulge * abs(cosine) ** 3, cosine)
            vertices.append((x, y, height))
    faces = []
    count = len(sections)
    joins = count - 1 if caps else count
    for row in range(joins):
        next_row = (row + 1) % count
        for index in range(segments):
            after = (index + 1) % segments
            faces.append((
                row * segments + index,
                row * segments + after,
                next_row * segments + after,
                next_row * segments + index,
            ))
    if caps:
        # Small coplanar end discs support subdivision without an open shell.
        bottom = len(vertices)
        vertices.append((0, sections[0][2], sections[0][3]))
        top = len(vertices)
        vertices.append((0, sections[-1][2], sections[-1][3]))
        for index in range(segments):
            after = (index + 1) % segments
            faces.append((bottom, after, index))
            start = (count - 1) * segments
            faces.append((top, start + index, start + after))
    return mesh_object(name, vertices, faces, mat, subdivision=subdivision)


def section(rx, ry, cy, z, exponent=2.15):
    return (rx, ry, cy, z, exponent)


def build():
    reset_scene()
    china = glazed_ceramic(ROOT / 'assets' / 'raw' / 'authored' / 'textures')
    seat_mat = material("Satin warm white thermoset seat", (0.75, 0.755, 0.715), roughness=0.31)
    silicone = material("Floor silicone bead", (0.59, 0.59, 0.56), roughness=0.48)
    rubber = material("Soft grey rubber gaskets", (0.17, 0.19, 0.18), roughness=0.78)
    chrome = material("Polished stainless fittings", (0.66, 0.69, 0.71), roughness=0.19, metallic=1.0)
    recess = material("Flush separation recess", (0.12, 0.135, 0.14), roughness=0.33, metallic=0.6)

    # A section through a cast ceramic shell: skirt, waist, bowl, rolled rim,
    # washing surface and small sump. Closely spaced rings define the lip.
    loft("Continuous china pedestal and bowl", [
        section(0.139, 0.188, 0.025, 0.0015),
        section(0.146, 0.196, 0.025, 0.005),
        section(0.151, 0.200, 0.025, 0.014),
        section(0.153, 0.201, 0.024, 0.029),
        section(0.153, 0.200, 0.022, 0.057),
        section(0.148, 0.194, 0.018, 0.105),
        section(0.144, 0.186, 0.010, 0.160),
        section(0.146, 0.191, -0.008, 0.205),
        section(0.155, 0.205, -0.030, 0.242),
        section(0.169, 0.230, -0.055, 0.279),
        section(0.182, 0.251, -0.074, 0.311),
        section(0.196, 0.266, -0.080, 0.353),
        section(0.200, 0.270, -0.080, 0.381),
        section(0.200, 0.270, -0.080, 0.394),
        section(0.198, 0.268, -0.080, 0.402),
        section(0.192, 0.262, -0.080, 0.407),
        section(0.182, 0.251, -0.080, 0.408),
        section(0.172, 0.239, -0.080, 0.405),
        section(0.166, 0.231, -0.080, 0.398),
        section(0.164, 0.227, -0.079, 0.388),
        section(0.163, 0.225, -0.077, 0.376),
        section(0.159, 0.216, -0.073, 0.361),
        section(0.147, 0.195, -0.062, 0.334),
        section(0.128, 0.166, -0.045, 0.304),
        section(0.100, 0.128, -0.022, 0.276),
        section(0.074, 0.095, -0.001, 0.255),
        section(0.060, 0.078, 0.010, 0.245),
        section(0.055, 0.069, 0.015, 0.227),
        section(0.047, 0.054, 0.020, 0.207),
        section(0.028, 0.031, 0.023, 0.198),
        section(0.010, 0.012, 0.023, 0.197),
    ], china, pan=True)

    # A 2mm contact line on the broad, flat ceramic shelf beneath the tank.
    loft("Cistern to pan compression gasket", [
        section(0.150, 0.069, 0.266, 0.408, 4),
        section(0.155, 0.073, 0.266, 0.409, 4),
        section(0.155, 0.073, 0.266, 0.412, 4),
        section(0.150, 0.069, 0.266, 0.414, 4),
    ], rubber, segments=32)

    # The compact cistern has softened rectangular corners and a gentle taper.
    loft("Tapered cistern", [
        section(0.148, 0.066, 0.266, 0.413, 4),
        section(0.157, 0.074, 0.266, 0.416, 4),
        section(0.163, 0.078, 0.266, 0.419, 4),
        section(0.165, 0.079, 0.266, 0.437, 4),
        section(0.168, 0.081, 0.266, 0.490, 4),
        section(0.175, 0.082, 0.266, 0.620, 4),
        section(0.180, 0.083, 0.266, 0.716, 4),
        section(0.181, 0.083, 0.266, 0.739, 4),
        section(0.178, 0.080, 0.266, 0.748, 4),
        section(0.171, 0.074, 0.266, 0.751, 4),
    ], china, segments=40)

    loft("Cistern lid dark gasket", [
        section(0.176, 0.079, 0.266, 0.746, 4),
        section(0.181, 0.082, 0.266, 0.748, 4),
        section(0.181, 0.082, 0.266, 0.752, 4),
        section(0.176, 0.079, 0.266, 0.753, 4),
    ], rubber, segments=32)

    loft("Removable cistern cap", [
        section(0.177, 0.079, 0.266, 0.751, 4),
        section(0.184, 0.084, 0.266, 0.752, 4),
        section(0.188, 0.085, 0.265, 0.758, 4),
        section(0.188, 0.085, 0.265, 0.763, 4),
        section(0.184, 0.082, 0.265, 0.769, 4),
        section(0.177, 0.075, 0.265, 0.772, 4),
        section(0.155, 0.060, 0.265, 0.773, 4),
    ], china, segments=40)

    # The closed-loop seat section gives separate rounded inner and outer lips.
    loft("Moulded oval seat ring", [
        section(0.178, 0.245, -0.078, 0.416),
        section(0.187, 0.251, -0.078, 0.418),
        section(0.191, 0.254, -0.078, 0.425),
        section(0.190, 0.254, -0.078, 0.433),
        section(0.184, 0.248, -0.078, 0.439),
        section(0.175, 0.239, -0.078, 0.441),
        section(0.146, 0.201, -0.075, 0.440),
        section(0.135, 0.191, -0.075, 0.436),
        section(0.131, 0.187, -0.075, 0.430),
        section(0.132, 0.188, -0.075, 0.423),
        section(0.139, 0.196, -0.075, 0.417),
        section(0.151, 0.210, -0.075, 0.416),
    ], seat_mat, caps=False)

    # Lid and seat ship closed. The lid underside sits 5mm above the seat
    # surface, supported by rubber bumpers rather than floating or intersecting.
    loft("Closed softly domed seat lid", [
        section(0.158, 0.210, -0.075, 0.446),
        section(0.177, 0.236, -0.075, 0.447),
        section(0.188, 0.248, -0.075, 0.451),
        section(0.194, 0.255, -0.075, 0.456),
        section(0.194, 0.255, -0.075, 0.462),
        section(0.188, 0.248, -0.075, 0.467),
        section(0.165, 0.221, -0.075, 0.472),
        section(0.100, 0.140, -0.075, 0.475),
    ], seat_mat, segments=40)

    # Hinge barrels, fastening escutcheons and small seat buffers.
    for side in (-1, 1):
        x = side * 0.102
        cylinder_between("Hinge mounting washer", (x, 0.139, 0.406), (x, 0.139, 0.413), 0.021, chrome, vertices=24)
        cylinder_between("Hinge support pin", (x, 0.139, 0.411), (x, 0.157, 0.446), 0.007, chrome)
        cylinder_between("Soft close hinge barrel", (x - 0.023, 0.157, 0.446), (x + 0.023, 0.157, 0.446), 0.012, chrome, vertices=24)
        cylinder_between("Hinge end cap", (x + 0.023, 0.157, 0.446), (x + 0.025, 0.157, 0.446), 0.010, seat_mat)
        cylinder_between("Seat buffer front", (side * 0.119, -0.247, 0.407), (side * 0.119, -0.247, 0.419), 0.011, rubber, vertices=12)
        cylinder_between("Seat buffer rear", (side * 0.162, 0.012, 0.407), (side * 0.162, 0.012, 0.419), 0.011, rubber, vertices=12)
        cylinder_between("Lid rubber bumper", (side * 0.149, -0.194, 0.439),
                         (side * 0.149, -0.194, 0.448), 0.009, rubber, vertices=12)
        # Horizontal capped bolts sit on the real side wall of the full skirt.
        cylinder_between("Floor fixing cap", (side * 0.149, 0.020, 0.048),
                         (side * 0.159, 0.020, 0.048), 0.016, seat_mat, vertices=20)

    # Two physically separate flush buttons sit in a recessed metal surround.
    cylinder_between("Flush bezel", (0, 0.264, 0.771), (0, 0.264, 0.777), 0.026, chrome, vertices=32)
    cylinder_between("Flush recess", (0, 0.264, 0.776), (0, 0.264, 0.7775), 0.0225, recess, vertices=32)
    for side in (-1, 1):
        vertices = []
        faces = []
        # Two half discs with a 1 mm dividing gap, supported by bevelled edges.
        arc = 20
        for height, radius in ((0.777, 0.021), (0.779, 0.021), (0.780, 0.020)):
            for index in range(arc + 1):
                theta = -math.pi / 2 + math.pi * index / arc
                vertices.append((side * (0.0005 + radius * math.cos(theta)), 0.264 + radius * math.sin(theta), height))
        stride = arc + 1
        for row in range(2):
            for index in range(arc):
                a = row * stride + index
                faces.append((a, a + 1, a + 1 + stride, a + stride))
            faces.append((row * stride, (row + 1) * stride, (row + 2) * stride - 1, (row + 1) * stride - 1))
        faces.append(tuple(range(stride - 1, -1, -1)))
        faces.append(tuple(range(2 * stride, 3 * stride)))
        if side < 0:
            faces = [tuple(reversed(face)) for face in faces]
        mesh_object("Half flush button", vertices, faces, chrome)

    # Rear lower-left angle valve and supply line, all inside the catalog box.
    # The L outlet and shutoff handle remain visible from the back view.
    cylinder_between("Supply wall stub", (-0.177, 0.347, 0.177),
                     (-0.177, 0.305, 0.177), 0.009, chrome, vertices=16)
    cylinder_between("Supply valve body", (-0.177, 0.305, 0.161),
                     (-0.177, 0.305, 0.204), 0.012, chrome, vertices=16)
    cylinder_between("Angle valve spindle", (-0.177, 0.305, 0.183),
                     (-0.195, 0.305, 0.183), 0.005, chrome, vertices=12)
    cylinder_between("Angle valve handle", (-0.194, 0.294, 0.183),
                     (-0.194, 0.316, 0.183), 0.004, chrome, vertices=12)
    pipe("Flexible supply line", [(-0.177, 0.305, 0.201), (-0.179, 0.312, 0.235),
                                  (-0.180, 0.324, 0.280), (-0.176, 0.330, 0.325),
                                  (-0.164, 0.328, 0.366), (-0.145, 0.315, 0.397),
                                  (-0.136, 0.300, 0.420)], 0.005, chrome, resolution=1)
    # A fine seal follows the actual asymmetric floor footprint.
    points = []
    for index in range(64):
        angle = math.tau * index / 64
        sine, cosine = math.sin(angle), math.cos(angle)
        x = 0.139 * signed_power(cosine, 0.5 if sine > 0 else 2 / 2.15)
        y = (0.025 + (0.286 - 0.025) * sine ** 0.5 if sine > 0 else
             0.025 + 0.188 * signed_power(sine, 2 / 2.15))
        points.append((x, y, 0.0015))
    pipe("Silicone floor contact line", points, 0.0015, silicone, cyclic=True, resolution=1)

    finish("wc")


if __name__ == "__main__":
    build()
