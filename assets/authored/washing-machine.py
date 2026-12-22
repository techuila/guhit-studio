"""600 x 600 x 850mm top-loading automatic washer. AGPL-3.0-only.

Metres, Z up, +Y back. The cabinet is an open panel assembly so the real
inset drum can be seen through the closed tinted lid.
"""
import math
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
from shared import (ROOT, reset_scene, material, brushed_metal, rounded_box,
                    cylinder_between, profile_ring, pipe, finish)


def build():
    reset_scene()
    enamel = material('Pearl white appliance enamel', (0.69, 0.71, 0.70), 0.27, 0.12)
    plastic = material('Warm grey moulded top', (0.49, 0.52, 0.51), 0.32)
    black = material('Graphite control panel', (0.024, 0.031, 0.033), 0.31)
    rubber = material('Black elastomer seals', (0.018, 0.021, 0.021), 0.88)
    steel = brushed_metal(ROOT / 'assets/raw/authored/textures', 'washer-drum', (0.57, 0.60, 0.61))
    chrome = material('Satin dial rim', (0.56, 0.59, 0.60), 0.22, 0.95)
    hole = material('Dark recessed drum perforations', (0.023, 0.026, 0.028), 0.65)
    marking = material('Control markings', (0.68, 0.72, 0.70), 0.7)
    glass = material('Smoke grey lid glass', (0.55, 0.63, 0.61), 0.10)
    glass.node_tree.nodes['Principled BSDF'].inputs['Transmission Weight'].default_value = 0.78
    glass.node_tree.nodes['Principled BSDF'].inputs['IOR'].default_value = 1.46

    rounded_box('Front enamel skin', (0, -0.284, 0.411), (0.588, 0.022, 0.724), 0.009, enamel)
    for x in (-0.285, 0.285):
        rounded_box('Folded side panel', (x, 0, 0.411), (0.024, 0.557, 0.724), 0.009, enamel)
    rounded_box('Rear service panel', (0, 0.272, 0.402), (0.553, 0.018, 0.702), 0.008, enamel)
    rounded_box('Inset base tray', (0, 0, 0.060), (0.555, 0.541, 0.045), 0.012, black)
    for x in (-0.237, 0.237):
        for y in (-0.230, 0.230):
            cylinder_between('Adjustable levelling foot', (x, y, 0), (x, y, 0.052), 0.026, rubber, vertices=20)
    # Rounded deck with an actual circular opening, not a disc painted on top.
    profile_ring('Moulded upper deck', [
        (0.292, 0.263, -0.030, 0.752), (0.300, 0.270, -0.030, 0.761),
        (0.298, 0.268, -0.030, 0.775), (0.289, 0.260, -0.030, 0.781),
        (0.224, 0.224, -0.030, 0.781), (0.218, 0.218, -0.030, 0.771),
        (0.218, 0.218, -0.030, 0.752),
    ], plastic, segments=48, exponent=4)
    # Circular inner suspension ring under the lid, with a proper rolled rim.
    profile_ring('Circular drum mouth and rolled lip', [
        (0.210, 0.210, -0.034, 0.737), (0.218, 0.218, -0.034, 0.753),
        (0.216, 0.216, -0.034, 0.763), (0.208, 0.208, -0.034, 0.766),
        (0.199, 0.199, -0.034, 0.759), (0.197, 0.197, -0.034, 0.743),
    ], steel, segments=48)
    profile_ring('Open stainless wash basket', [
        (0.198, 0.198, -0.034, 0.359), (0.201, 0.201, -0.034, 0.741),
        (0.195, 0.195, -0.034, 0.741), (0.185, 0.185, -0.034, 0.368),
        (0.010, 0.010, -0.034, 0.368), (0.010, 0.010, -0.034, 0.359),
    ], steel, segments=48)
    # Individual shallow dark recesses, small enough to read as perforations.
    # These sit inside the steel wall, without subdividing any cabinet panel.
    for row in range(5):
        z = 0.425 + row * 0.054
        for index in range(12):
            angle = math.tau * (index + 0.5 * (row % 2)) / 12
            radius = 0.1855 + (z - 0.368) / (0.741 - 0.368) * 0.010
            c, s = math.cos(angle), math.sin(angle)
            # Flat six-sided dots are enough at a 5mm diameter.
            cylinder_between('Basket perforation recess', (c * (radius - 0.001), -0.034 + s * (radius - 0.001), z),
                             (c * (radius + 0.0005), -0.034 + s * (radius + 0.0005), z), 0.0025, hole, vertices=6)
    cylinder_between('Low impeller', (0, -0.034, 0.364), (0, -0.034, 0.393), 0.138, plastic, vertices=32)
    for i in range(6):
        a = math.tau * i / 6
        points = [(r * math.cos(a + 0.25 * r / 0.13), -0.034 + r * math.sin(a + 0.25 * r / 0.13), 0.397)
                  for r in (0.025, 0.050, 0.075, 0.100, 0.125)]
        pipe('Impeller wash vane', points, 0.005, plastic, resolution=1)
    profile_ring('Closed lid perimeter frame', [
        (0.271, 0.220, -0.039, 0.783), (0.274, 0.223, -0.039, 0.789),
        (0.271, 0.220, -0.039, 0.798), (0.235, 0.184, -0.039, 0.798),
        (0.232, 0.181, -0.039, 0.790), (0.235, 0.184, -0.039, 0.783),
    ], black, segments=48, exponent=6)
    rounded_box('Tinted closed lid window', (0, -0.039, 0.790), (0.474, 0.371, 0.004), 0.0018, glass, segments=3)
    rounded_box('Lid finger recess', (0, -0.261, 0.786), (0.132, 0.018, 0.017), 0.007, rubber)
    for x in (-0.210, 0.210):
        cylinder_between('Lid rear hinge', (x - 0.023, 0.191, 0.788), (x + 0.023, 0.191, 0.788), 0.010, chrome, vertices=20)
    rounded_box('Rear control console', (0, 0.243, 0.788), (0.586, 0.104, 0.080), 0.014, plastic, segments=5)
    rounded_box('Console dark top insert', (0, 0.237, 0.827), (0.546, 0.078, 0.006), 0.002, black)
    cylinder_between('Program dial silver surround', (-0.168, 0.235, 0.830), (-0.168, 0.235, 0.834), 0.031, chrome, vertices=24)
    cylinder_between('Program dial cap', (-0.168, 0.235, 0.833), (-0.168, 0.235, 0.850), 0.026, black, vertices=24)
    rounded_box('Dial index notch', (-0.168, 0.217, 0.8495), (0.003, 0.010, 0.001), 0.0004, marking, segments=2)
    for x in (-0.055, 0.015, 0.085, 0.155):
        rounded_box('Cycle selection button', (x, 0.233, 0.834), (0.043, 0.023, 0.009), 0.0009, black, segments=3)
        rounded_box('Button tick mark', (x, 0.255, 0.831), (0.021, 0.002, 0.001), 0.0004, marking, segments=2)
    rounded_box('Unlit status screen', (0.214, 0.235, 0.831), (0.046, 0.028, 0.001), 0.0004, rubber, segments=2)
    for x in (-0.170, -0.100):
        cylinder_between('Rear inlet threaded stub', (x, 0.278, 0.703), (x, 0.300, 0.703), 0.013, chrome, vertices=20)
        cylinder_between('Inlet threaded collar', (x, 0.288, 0.703), (x, 0.297, 0.703), 0.017, plastic, vertices=20)
    cylinder_between('Rear drain hose stub', (0.191, 0.278, 0.140), (0.191, 0.300, 0.140), 0.019, rubber, vertices=24)
    finish('washing-machine')


if __name__ == '__main__':
    build()
