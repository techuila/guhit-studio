"""Reusable GUHIT modelling, image-texture and studio-export helpers.

AGPL-3.0-only, see LICENSE and NOTICE. Metres, Z up, +Y back.
All textures are rasterized locally; no shader-only procedural graphs ship.
"""
import argparse
import json
import math
from pathlib import Path
import random
import sys

import bpy
from mathutils import Vector

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
FABRIC_TILE = 0.096
MODEL_DIMENSIONS = {
    'sofa-3': (2.1, 0.9, 0.8), 'wc': (0.4, 0.7, 0.78),
    'refrigerator': (0.7, 0.7, 1.75),
    'washing-machine': (0.6, 0.6, 0.85),
    'range': (0.6, 0.6, 0.9), 'lavatory': (0.5, 0.42, 0.2),
}



def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    random.seed(3107)
    bpy.context.scene.unit_settings.system = 'METRIC'
    bpy.context.scene.unit_settings.scale_length = 1.0


def material(name, color, roughness=0.5, metallic=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    bsdf.inputs['Base Color'].default_value = (*color[:3], 1.0)
    bsdf.inputs['Roughness'].default_value = roughness
    bsdf.inputs['Metallic'].default_value = metallic
    mat.diffuse_color = (*color[:3], 1.0)
    return mat


def mesh_object(name, vertices, faces, mat, subdivision=0):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    if mat:
        mesh.materials.append(mat)
    for poly in mesh.polygons:
        poly.use_smooth = True
    if subdivision:
        sub = obj.modifiers.new('Surface refinement', 'SUBSURF')
        sub.subdivision_type = 'CATMULL_CLARK'
        sub.levels = subdivision
        sub.render_levels = subdivision
    return obj


def apply_modifiers(obj):
    bpy.ops.object.select_all(action='DESELECT')
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    if obj.type == 'CURVE':
        bpy.ops.object.convert(target='MESH')
    for mod in list(obj.modifiers):
        bpy.ops.object.modifier_apply(modifier=mod.name)


def rounded_box(name, location, dimensions, radius, mat, segments=4, subdivision=0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dimensions
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    obj.data.materials.append(mat)
    bevel = obj.modifiers.new('Manufactured edge radius', 'BEVEL')
    bevel.width = radius
    bevel.segments = segments
    if subdivision:
        sub = obj.modifiers.new('Soft surface', 'SUBSURF')
        sub.levels = subdivision
        sub.render_levels = subdivision
    else:
        normal = obj.modifiers.new('Weighted corner normals', 'WEIGHTED_NORMAL')
        normal.keep_sharp = True
    for face in obj.data.polygons:
        face.use_smooth = True
    return obj


def pipe(name, points, radius, mat, cyclic=False, resolution=3):
    curve = bpy.data.curves.new(name, 'CURVE')
    curve.dimensions = '3D'
    curve.resolution_u = 1
    curve.bevel_depth = radius
    curve.bevel_resolution = resolution
    curve.use_fill_caps = True
    spline = curve.splines.new('POLY')
    spline.points.add(len(points) - 1)
    for dst, point in zip(spline.points, points):
        dst.co = (*point, 1)
    spline.use_cyclic_u = cyclic
    obj = bpy.data.objects.new(name, curve)
    bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    return obj


def cylinder_between(name, start, end, radius, mat, vertices=24, radius_end=None):
    start, end = Vector(start), Vector(end)
    direction = end - start
    bpy.ops.mesh.primitive_cone_add(vertices=vertices, radius1=radius,
                                   radius2=radius if radius_end is None else radius_end,
                                   depth=direction.length, location=(start + end) / 2)
    obj = bpy.context.object
    obj.name = name
    obj.rotation_euler = direction.to_track_quat('Z', 'Y').to_euler()
    obj.data.materials.append(mat)
    bevel = obj.modifiers.new('Turned edge', 'BEVEL')
    bevel.width = min(radius * 0.12, 0.002)
    bevel.segments = 3
    normal = obj.modifiers.new('Weighted normals', 'WEIGHTED_NORMAL')
    normal.keep_sharp = True
    for face in obj.data.polygons:
        face.use_smooth = True
    return obj


def image_texture(name, rgb, folder, non_color=False, jpeg=True):
    """Write encoded pixels explicitly, avoiding generated-image gamma ambiguity.

    Color arrays are sRGB, data maps are linear. Load the PNG before optional
    JPEG conversion so Blender receives a file with unambiguous pixel values.
    """
    import numpy as np
    import struct
    import zlib
    height, width, _ = rgb.shape
    pixels = np.rint(np.clip(rgb, 0, 1) * 255).astype(np.uint8)
    def chunk(kind, data):
        return (struct.pack('>I', len(data)) + kind + data +
                struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff))
    rows = b''.join(b'\x00' + row.tobytes() for row in pixels)
    payload = (b'\x89PNG\r\n\x1a\n' +
               chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)) +
               chunk(b'IDAT', zlib.compress(rows, 9)) + chunk(b'IEND', b''))
    folder.mkdir(parents=True, exist_ok=True)
    png_path = folder / (name + '.png')
    png_path.write_bytes(payload)
    image = bpy.data.images.load(str(png_path), check_existing=False)
    image.colorspace_settings.name = 'Non-Color' if non_color else 'sRGB'
    image.pixels[0]  # force the lazy load, save() needs image data
    if jpeg:
        image.file_format = 'JPEG'
        image.filepath_raw = str(folder / (name + '.jpg'))
        image.save()
        saved = bpy.data.images.load(image.filepath_raw, check_existing=False)
        saved.colorspace_settings.name = image.colorspace_settings.name
        bpy.data.images.remove(image)
        png_path.unlink()
        return saved
    return image


def mapped_material(name, color, roughness, normal, folder, prefix):
    """Only image textures, a tangent normal node and glTF Principled inputs."""
    import numpy as np
    mat = material(name, (0.3, 0.26, 0.2), 0.8)
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = nodes.get('Principled BSDF')
    for suffix, pixels, channel, data in (
        ('color', color, 'Base Color', False),
        ('roughness', np.repeat(roughness[:, :, None], 3, 2), 'Roughness', True),
        ('normal', normal * 0.5 + 0.5, 'Normal', True),
    ):
        node = nodes.new('ShaderNodeTexImage')
        node.image = image_texture(prefix + '-' + suffix, pixels, folder, data,
                                   jpeg=channel != 'Normal')
        node.interpolation = 'Linear'
        node.extension = 'REPEAT'
        if channel == 'Normal':
            nm = nodes.new('ShaderNodeNormalMap')
            links.new(node.outputs['Color'], nm.inputs['Color'])
            links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
        else:
            links.new(node.outputs['Color'], bsdf.inputs[channel])
    return mat


def height_normal(height, tile, strength=1.0):
    import numpy as np
    step = tile / height.shape[0]
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) / (2 * step)
    dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) / (2 * step)
    normal = np.stack((-dx * strength, -dy * strength, np.ones_like(dx)), axis=2)
    return normal / np.linalg.norm(normal, axis=2, keepdims=True)


def woven_fabric(folder):
    """Warm oatmeal linen with 3mm yarns, slubs and low-frequency mottling.

    One 96mm tile contains 32 yarns. A 0.16mm height field has physically
    meaningful tangent slopes, unlike the former very fine 1mm weave.
    """
    import numpy as np
    size = 512
    y, x = np.mgrid[0:size, 0:size].astype(float) / size
    warp = np.cos(math.tau * (32 * x + 0.08 * np.sin(math.tau * 3 * y)))
    weft = np.cos(math.tau * (32 * y + 0.07 * np.sin(math.tau * 2 * x)))
    interlace = np.sin(math.tau * 16 * x) * np.sin(math.tau * 16 * y)
    mottle = (0.50 * np.sin(math.tau * (2 * x + y) + 0.4) +
              0.30 * np.cos(math.tau * (x - 3 * y) + 1.3) +
              0.20 * np.sin(math.tau * (5 * x + 2 * y)))
    slub = np.sin(math.tau * 7 * x) * np.sin(math.tau * 11 * y)
    weave = 0.40 * warp + 0.40 * weft + 0.20 * interlace
    shade = 1 + 0.10 * weave + 0.055 * mottle + 0.025 * slub
    color = shade[:, :, None] * np.array([0.53, 0.465, 0.375])
    roughness = np.clip(0.86 - weave * 0.07 + mottle * 0.025, 0.72, 0.96)
    height = 0.00016 * weave * (1 + 0.22 * slub)
    return mapped_material('Warm oatmeal woven linen', color, roughness,
                           height_normal(height, FABRIC_TILE, 1.25), folder, 'fabric')


def timber_material(folder):
    """Longitudinal walnut grain; cylinder UV V follows the leg axis."""
    import numpy as np
    size = 512
    y, x = np.mgrid[0:size, 0:size].astype(float) / size
    wandering = 0.7 * np.sin(math.tau * y) + 0.2 * np.sin(math.tau * (3 * y + x))
    grain = np.sin(math.tau * 18 * x + wandering)
    pores = np.maximum(0, np.sin(math.tau * 53 * x + wandering * 1.7)) ** 12
    shade = 1 + 0.17 * grain - 0.16 * pores + 0.04 * np.cos(math.tau * 5 * x)
    color = shade[:, :, None] * np.array([0.32, 0.205, 0.12])
    roughness = 0.34 + 0.035 * grain + 0.05 * pores
    normal = height_normal(0.000025 * grain - 0.000014 * pores, 0.15)
    return mapped_material('Oiled walnut with longitudinal grain', color,
                           roughness, normal, folder, 'walnut')


def brushed_metal(folder, prefix='brushed-steel', color=(0.61, 0.60, 0.57)):
    """512px directional brushed metal. Front panel UV V follows height."""
    import numpy as np
    y, x = np.mgrid[0:512, 0:512].astype(float) / 512
    grain = (0.65 * np.sin(math.tau * 173 * y + 0.18 * np.sin(math.tau * x)) +
             0.35 * np.sin(math.tau * (71 * y + x)))
    base = np.array(color)[None, None, :] * (1 + 0.035 * grain[:, :, None])
    rough = 0.32 + grain * 0.045
    normal = height_normal(grain * 0.000003, 0.5)
    mat = mapped_material('Fine brushed metal', base, rough, normal, folder, prefix)
    mat.node_tree.nodes['Principled BSDF'].inputs['Metallic'].default_value = 0.92
    return mat


def panel_uv(obj):
    """Replace primitive cube islands with metre-based planar UVs for grain."""
    uv = obj.data.uv_layers.active or obj.data.uv_layers.new(name='Panel grain')
    for face in obj.data.polygons:
        axis = max(range(3), key=lambda a: abs(face.normal[a]))
        axes = [a for a in range(3) if a != axis]
        for index in face.loop_indices:
            p = obj.data.vertices[obj.data.loops[index].vertex_index].co
            uv.data[index].uv = (p[axes[0]] / 0.5, p[axes[1]] / 0.5)


def profile_ring(name, sections, mat, segments=64, exponent=2.0):
    """Closed-section hollow ring: (rx, ry, center_y, z) in traversal order.

    Connect outer wall through lip, inner wall and underside. No subdivision
    is needed when enough explicit curved profile sections are supplied.
    """
    vertices = []
    for rx, ry, cy, z in sections:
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
    return mesh_object(name, vertices, faces, mat)


def cylindrical_uv(obj):
    """Cone side maps: one grain repeat around, one along the timber leg."""
    uv = obj.data.uv_layers.active or obj.data.uv_layers.new(name='Longitudinal grain')
    low = min(v.co.z for v in obj.data.vertices)
    height = max(v.co.z for v in obj.data.vertices) - low
    for face in obj.data.polygons:
        us = [(math.atan2(obj.data.vertices[obj.data.loops[i].vertex_index].co.y,
                         obj.data.vertices[obj.data.loops[i].vertex_index].co.x) / math.tau) % 1
              for i in face.loop_indices]
        seam = max(us) - min(us) > 0.5
        for index, u in zip(face.loop_indices, us):
            p = obj.data.vertices[obj.data.loops[index].vertex_index].co
            uv.data[index].uv = (u + (1 if seam and u < 0.5 else 0), (p.z - low) / height)


def glazed_ceramic(folder):
    """Glossy off-white vitreous glaze; faint ripple preserves crisp highlights."""
    import numpy as np
    size = 512
    y, x = np.mgrid[0:size, 0:size].astype(float) / size
    ripple = np.sin(math.tau * (11 * x + 3 * y)) * np.sin(math.tau * (5 * x - 13 * y))
    color = np.ones((size, size, 3)) * np.array([0.93, 0.94, 0.93])
    color += ripple[:, :, None] * 0.0006
    roughness = 0.095 + ripple * 0.006
    normal = height_normal(ripple * 0.0000005, 0.064)
    return mapped_material('Glossy vitreous china', color, roughness, normal, folder, 'china')


def uv_project(obj, tile=0.064):
    """Per-face physical projection; custom cushion UVs take precedence."""
    if obj.data.uv_layers:
        return
    uv = obj.data.uv_layers.new(name='Physical metres')
    for face in obj.data.polygons:
        axis = max(range(3), key=lambda a: abs(face.normal[a]))
        axes = [a for a in range(3) if a != axis]
        for index in face.loop_indices:
            p = obj.data.vertices[obj.data.loops[index].vertex_index].co
            uv.data[index].uv = (p[axes[0]] / tile, p[axes[1]] / tile)


def bounds(objects):
    points = [obj.matrix_world @ Vector(p) for obj in objects for p in obj.bound_box]
    return (Vector(tuple(min(p[i] for p in points) for i in range(3))),
            Vector(tuple(max(p[i] for p in points) for i in range(3))))


def normalize(objects, dimensions):
    bpy.context.view_layer.update()
    low, high = bounds(objects)
    origin = Vector(((low.x + high.x) / 2, (low.y + high.y) / 2, low.z))
    scale = Vector(tuple(dimensions[i] / (high[i] - low[i]) for i in range(3)))
    # Apply in world space to retain slight cushion rotations and sloped feet.
    for obj in objects:
        world = obj.matrix_world.copy()
        for vertex in obj.data.vertices:
            p = world @ vertex.co - origin
            vertex.co = Vector(tuple(p[i] * scale[i] for i in range(3)))
        obj.matrix_world.identity()
        obj.data.update()
    bpy.context.view_layer.update()


def look_at(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat('-Z', 'Y').to_euler()


def preview(key, folder, samples=96):
    """AgX grey studio, standing-height full views and a material close-up."""
    objects = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
    bpy.context.view_layer.update()
    low, high = bounds(objects)
    span = max(high.x - low.x, high.y - low.y, high.z - low.z)
    center = (low + high) / 2
    corners = [obj.matrix_world @ Vector(p) for obj in objects for p in obj.bound_box]
    scene = bpy.context.scene

    def use_eevee():
        for engine in ('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT'):
            try:
                scene.render.engine = engine
                return
            except TypeError:
                continue
        raise RuntimeError('Neither Cycles nor Eevee is available')

    try:
        scene.render.engine = 'CYCLES'
        scene.cycles.device = 'CPU'
        scene.cycles.samples = samples
        scene.cycles.use_denoising = True
        scene.cycles.seed = 3107
    except (TypeError, AttributeError, RuntimeError):
        use_eevee()
    scene.render.resolution_x = 1400
    scene.render.resolution_y = 1050
    scene.render.resolution_percentage = 100
    scene.render.pixel_aspect_x = 1
    scene.render.pixel_aspect_y = 1
    scene.render.image_settings.file_format = 'PNG'
    scene.render.film_transparent = False
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.look = 'AgX - Medium High Contrast'
    scene.view_settings.exposure = -0.35
    scene.view_settings.gamma = 1.0
    scene.world = bpy.data.worlds.new('Grey studio background')
    scene.world.use_nodes = True
    background = scene.world.node_tree.nodes['Background']
    background.inputs['Color'].default_value = (0.35, 0.35, 0.35, 1)
    background.inputs['Strength'].default_value = 0.18
    # The large floor fills the camera background as a seamless grey studio.
    bpy.ops.mesh.primitive_plane_add(size=200, location=(0, 0, low.z - 0.001))
    floor = bpy.context.object
    floor.name = 'Preview floor only'
    floor.data.materials.append(material('Mid grey studio floor', (0.35, 0.35, 0.35), 0.82))
    lights = []
    # Fixed room-scale wattages prevent the sofa and toilet receiving different
    # illuminance simply because their catalog widths differ.
    for name, position, power, size in (
        ('Soft key', (-2.4, -3.2, 3.8), 650, 2.0),
        ('Weak fill', (2.6, -1.4, 2.6), 100, 2.6),
        ('Rear reflection card', (0.2, 2.8, 3.3), 220, 1.5),
    ):
        data = bpy.data.lights.new(name, 'AREA')
        data.energy = power
        data.shape = 'RECTANGLE'
        data.size = size
        data.size_y = size * 1.3
        obj = bpy.data.objects.new(name, data)
        scene.collection.objects.link(obj)
        obj.location = Vector(position)
        look_at(obj, center)
        lights.append(obj)
    camera_data = bpy.data.cameras.new('Studio camera')
    camera = bpy.data.objects.new('Studio camera', camera_data)
    scene.collection.objects.link(camera)
    scene.camera = camera
    camera_data.type = 'PERSP'
    camera_data.sensor_fit = 'HORIZONTAL'
    camera_data.sensor_width = 36
    camera_data.clip_start = 0.01
    camera_data.clip_end = 250
    camera_data.dof.use_dof = False
    folder.mkdir(parents=True, exist_ok=True)

    def render(label):
        bpy.context.view_layer.update()
        scene.render.filepath = str(folder / f'{key}-{label}.png')
        try:
            bpy.ops.render.render(write_still=True)
        except RuntimeError as error:
            if scene.render.engine != 'CYCLES':
                raise
            print(f'Cycles render failed: {error}. Retrying with Eevee.')
            use_eevee()
            bpy.ops.render.render(write_still=True)

    for side, xy in [('front', (0.62, -0.78)), ('back', (-0.62, 0.78))]:
        distance = max(2.1, span * 1.8)
        camera.location = (center.x + xy[0] * distance,
                           center.y + xy[1] * distance, low.z + 1.55)
        look_at(camera, center)
        bpy.context.view_layer.update()
        view = camera.matrix_world.inverted()
        local = [view @ p for p in corners]
        if any(p.z >= 0 for p in local):
            raise ValueError('Preview camera is inside the object bounds')
        # Fit every transformed bounding-box corner in BOTH image axes. The
        # previous longest-axis orthographic rule cropped the tall toilet.
        aspect = scene.render.resolution_x / scene.render.resolution_y
        extent = max(max(abs(p.x / p.z) for p in local),
                     aspect * max(abs(p.y / p.z) for p in local))
        camera_data.lens = camera_data.sensor_width * 0.5 * 0.76 / extent
        render(side)

    # Real detail crops, with no depth blur masking the exported texture maps.
    # Targets use the same Blender +Y-back frame after glTF re-import.
    details = {
        'sofa-3': ((-0.54, -0.24, 0.45), (0.38, -0.64, 0.47), 58),
        'wc': ((0.055, 0.12, 0.47), (0.50, -0.58, 0.40), 70),
        'refrigerator': ((-0.13, -0.32, 1.20), (0.35, -0.65, 0.24), 60),
        'washing-machine': ((-0.05, 0.04, 0.77), (0.35, -0.50, 0.55), 52),
        'range': ((-0.09, -0.07, 0.81), (0.36, -0.54, 0.47), 55),
        'lavatory': ((0, 0.08, 0.12), (0.25, -0.36, 0.27), 60),
    }
    target, offset, lens = details[key]
    detail = Vector(target)
    camera.location = detail + Vector(offset)
    camera_data.lens = lens
    look_at(camera, detail)
    render('detail')
    for obj in [floor, camera, *lights]:
        bpy.data.objects.remove(obj, do_unlink=True)


def arguments():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', type=Path)
    parser.add_argument('--preview-dir', type=Path)
    parser.add_argument('--import-glb', type=Path)
    parser.add_argument('--key', choices=list(MODEL_DIMENSIONS))
    parser.add_argument('--samples', type=int, default=96)
    return parser.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])


def finish(key):
    args = arguments()
    objects = [obj for obj in bpy.context.scene.objects if obj.type in {'MESH', 'CURVE'}]
    for obj in objects:
        apply_modifiers(obj)
        uv_project(obj)
    dims = MODEL_DIMENSIONS[key]
    normalize(objects, dims)
    triangles = 0
    for obj in objects:
        obj.data.calc_loop_triangles()
        triangles += len(obj.data.loop_triangles)
        for vertex in obj.data.vertices:
            if not all(math.isfinite(v) for v in vertex.co):
                raise ValueError(f'{obj.name}: non-finite vertex')
    minimum, maximum = (15000, 40000) if key in {'sofa-3', 'wc'} else (1, 35000)
    if not minimum <= triangles <= maximum:
        raise ValueError(f'{key}: {triangles} triangles outside {minimum}..{maximum}')
    output = args.output or ROOT / 'assets' / 'raw' / 'authored' / f'{key}.glb'
    output.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.object.select_all(action='DESELECT')
    for obj in objects:
        obj.select_set(True)
    bpy.ops.export_scene.gltf(filepath=str(output), export_format='GLB', use_selection=True,
                              export_yup=True, export_apply=True, export_texcoords=True,
                              export_normals=True, export_image_format='AUTO',
                              export_cameras=False, export_lights=False)
    print(json.dumps({'key': key, 'triangles': triangles, 'bytes': output.stat().st_size,
                      'bbox_mm': [int(v * 1000) for v in dims], 'back_axis': '-z'}))
    if args.preview_dir:
        preview(key, args.preview_dir, args.samples)


if __name__ == '__main__':
    args = arguments()
    if not args.import_glb or not args.key or not args.preview_dir:
        raise SystemExit('Use --import-glb decoded.glb --key MODEL --preview-dir DIR')
    reset_scene()
    bpy.ops.import_scene.gltf(filepath=str(args.import_glb))
    preview(args.key, args.preview_dir, args.samples)
