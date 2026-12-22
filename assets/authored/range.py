"""600 x 600 x 900mm freestanding four-burner gas range. AGPL-3.0-only.

Metres, Z up, +Y back. Separate burner caps, cast grates, glass oven panel,
working-scale handles and controls. No subdivision on appliance panels.
"""
import math
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
from shared import (ROOT, reset_scene, material, brushed_metal, panel_uv,
                    rounded_box, cylinder_between, profile_ring, pipe, finish)


def build():
    reset_scene()
    steel = brushed_metal(ROOT / 'assets/raw/authored/textures', 'range-steel', (0.60, 0.61, 0.61))
    enamel = material('Charcoal enamel cabinet', (0.043, 0.049, 0.052), 0.30, 0.25)
    cast = material('Seasoned cast iron', (0.016, 0.018, 0.020), 0.80, 0.65)
    chrome = material('Satin metal handle', (0.56, 0.59, 0.60), 0.24, 0.95)
    black = material('Black controls and door seal', (0.012, 0.015, 0.017), 0.40)
    glass = material('Smoked oven glass', (0.021, 0.030, 0.034), 0.13)
    glass.node_tree.nodes['Principled BSDF'].inputs['Transmission Weight'].default_value = 0.20
    glass.node_tree.nodes['Principled BSDF'].inputs['IOR'].default_value = 1.5
    indicator = material('Ivory knob index marks', (0.73, 0.70, 0.62), 0.56)
    burner = material('Brass burner crowns', (0.29, 0.19, 0.068), 0.46, 0.85)

    rounded_box('Oven chassis', (0, 0.033, 0.428), (0.588, 0.500, 0.722), 0.009, enamel)
    for x in (-0.240, 0.240):
        for y in (-0.210, 0.235):
            cylinder_between('Levelling range foot', (x, y, 0), (x, y, 0.086), 0.023, black, vertices=20)
    for x in (-0.293, 0.293):
        side = rounded_box('Folded stainless side skin', (x, 0.030, 0.434), (0.014, 0.510, 0.724), 0.005, steel)
        panel_uv(side)
    rounded_box('Oven door perimeter gasket', (0, -0.223, 0.443), (0.550, 0.013, 0.520), 0.006, black)
    # Separate door border rails make a genuine inset glass opening.
    for x in (-0.244, 0.244):
        rail = rounded_box('Door side rail', (x, -0.240, 0.448), (0.070, 0.036, 0.488), 0.008, steel)
        panel_uv(rail)
    for label, z, height in [('Door upper rail', 0.655, 0.078), ('Door lower rail', 0.242, 0.076)]:
        rail = rounded_box(label, (0, -0.240, z), (0.490, 0.036, height), 0.008, steel)
        panel_uv(rail)
    rounded_box('Oven cavity behind glass', (0, -0.217, 0.448), (0.432, 0.010, 0.345), 0.004, black)
    rounded_box('Dark double glazed oven window', (0, -0.249, 0.448), (0.430, 0.012, 0.354), 0.005, glass)
    # A faint rack behind the glazing gives the window depth instead of paint.
    for z in (0.360, 0.470, 0.570):
        cylinder_between('Oven rack front edge', (-0.188, -0.232, z), (0.188, -0.232, z), 0.002, chrome, vertices=12)
    for x in (-0.200, 0.200):
        cylinder_between('Oven handle standoff', (x, -0.246, 0.646), (x, -0.287, 0.646), 0.011, chrome, vertices=20)
    cylinder_between('Oven handle bar', (-0.226, -0.287, 0.646), (0.226, -0.287, 0.646), 0.013, chrome, vertices=20)
    rounded_box('Lower warming drawer seam', (0, -0.229, 0.142), (0.550, 0.015, 0.094), 0.005, black)
    lower = rounded_box('Lower drawer skin', (0, -0.242, 0.142), (0.541, 0.015, 0.083), 0.005, steel)
    panel_uv(lower)
    rounded_box('Drawer recessed grip', (0, -0.252, 0.163), (0.146, 0.006, 0.016), 0.0025, black)
    fascia = rounded_box('Control fascia', (0, -0.231, 0.746), (0.584, 0.032, 0.095), 0.008, steel)
    panel_uv(fascia)
    for index, x in enumerate((-0.220, -0.110, 0, 0.110, 0.220)):
        cylinder_between('Control knob bezel', (x, -0.248, 0.746), (x, -0.253, 0.746), 0.031, chrome, vertices=20)
        cylinder_between('Gas valve knob', (x, -0.253, 0.746), (x, -0.277, 0.746), 0.025, black, vertices=20, radius_end=0.024)
        rounded_box('Knob pointer ridge', (x, -0.278, 0.755), (0.009, 0.004, 0.026), 0.0018, black, segments=3)
        rounded_box('Knob off index', (x, -0.281, 0.765), (0.0025, 0.001, 0.009), 0.0004, indicator, segments=2)
    # A pressed tray with a raised rolled perimeter; all burners sit above it.
    deck = rounded_box('Pressed stainless hob', (0, 0.023, 0.804), (0.600, 0.534, 0.021), 0.009, steel, segments=3)
    panel_uv(deck)
    for x in (-0.285, 0.285):
        rounded_box('Hob rolled side rim', (x, 0.015, 0.821), (0.013, 0.510, 0.018), 0.006, steel)
    rounded_box('Hob rolled front rim', (0, -0.244, 0.821), (0.575, 0.013, 0.018), 0.006, steel)
    rounded_box('Rear splash upstand', (0, 0.282, 0.858), (0.596, 0.026, 0.084), 0.009, steel)
    for x in (-0.150, 0.150):
        for y in (-0.125, 0.130):
            large = (x < 0 and y < 0)
            radius = 0.049 if large else 0.040
            cylinder_between('Burner drip well', (x, y, 0.813), (x, y, 0.819), radius + 0.025, black, vertices=24)
            cylinder_between('Brass burner crown', (x, y, 0.819), (x, y, 0.840), radius, burner, vertices=24)
            cylinder_between('Burner enamel cap', (x, y, 0.839), (x, y, 0.846), radius + 0.003, cast, vertices=24)
            # Short dark slots around each crown suggest actual gas outlets.
            for i in range(12):
                a = math.tau * i / 12
                p0 = (x + radius * math.cos(a), y + radius * math.sin(a), 0.827)
                p1 = (p0[0], p0[1], 0.837)
                cylinder_between('Burner flame port', p0, p1, 0.0017, black, vertices=4)
            cylinder_between('Porcelain ignition pin', (x + radius + 0.009, y, 0.817),
                             (x + radius + 0.009, y, 0.843), 0.003, indicator, vertices=12)
            # Four raised pot supports on each removable cast frame.
            profile_ring('Cast burner support frame', [
                (0.113, 0.108, 0, 0.842), (0.115, 0.110, 0, 0.844),
                (0.115, 0.110, 0, 0.850), (0.113, 0.108, 0, 0.852),
                (0.107, 0.102, 0, 0.852), (0.105, 0.100, 0, 0.850),
                (0.105, 0.100, 0, 0.844), (0.107, 0.102, 0, 0.842),
            ], cast, segments=24, exponent=8).location = (x, y, 0)
            for sign in (-1, 1):
                rounded_box('Pot support east west', (x + sign * 0.071, y, 0.855), (0.086, 0.012, 0.017), 0.004, cast, segments=3)
                rounded_box('Pot support north south', (x, y + sign * 0.067, 0.855), (0.012, 0.079, 0.017), 0.004, cast, segments=3)
    # Rear vents and gas inlet are useful in the rear preview.
    rounded_box('Rear oven service cover', (0, 0.283, 0.443), (0.539, 0.011, 0.604), 0.005, enamel)
    for z in (0.640, 0.660, 0.680, 0.700):
        rounded_box('Rear cooling slot', (0, 0.290, z), (0.375, 0.003, 0.007), 0.0012, black, segments=2)
    cylinder_between('Gas hose inlet', (-0.213, 0.283, 0.201), (-0.213, 0.300, 0.201), 0.011, burner, vertices=20)
    finish('range')


if __name__ == '__main__':
    build()
