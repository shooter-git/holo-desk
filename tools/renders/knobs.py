# The plugin windows' knobs, each rendered once from straight above with its shadow: a console's knurled
# knob with a white cap insert (the window tints the cap), a modern channel's matte knob, and a
# hardware knob's black cap on its chrome skirt. The pointer, the scale and the lit track are drawn
# over the picture by the window, so one picture serves every position.
# blender -b -P knobs.py -- OUT_DIR [samples]
import math
import os
import sys

import bmesh
import bpy

sys.path.insert(0, os.path.dirname(__file__))
from common import area, cyl, floor_catcher, mat, reset, srgb

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
out_dir = argv[0] if argv else '.'
samples = int(argv[1]) if len(argv) > 1 else 256
os.makedirs(out_dir, exist_ok=True)

# the knob is 1 unit across; at the floor the frame is FRAME units, leaving room for its shadow
FRAME = 1.3
CAM_Z = FRAME * 50 / 36


def frac(r, z):
    """How much of the picture's width a radius `r` at height `z` takes (the window draws over it)."""
    return r / ((CAM_Z - z) * 36 / 50)


def fluted(r, depth, z, flutes, inner, m, name):
    """A cylinder whose side is fluted: `flutes` ridges, cut `inner` of the radius deep."""
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    n = flutes * 4
    pts = []
    for i in range(n):
        a = 2 * math.pi * i / n
        k = i % 4
        rr = r if k in (0, 1) else r * (1 - inner)
        pts.append((rr * math.cos(a), rr * math.sin(a)))
    vs = [bm.verts.new((x, y, z)) for x, y in pts]
    face = bm.faces.new(vs)
    ext = bmesh.ops.extrude_face_region(bm, geom=[face])
    for v in ext['geom']:
        if isinstance(v, bmesh.types.BMVert):
            v.co.z = z + depth
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.data.materials.append(m)
    b = o.modifiers.new('bevel', 'BEVEL')
    b.width = r * 0.012
    b.segments = 2
    return o


def setup():
    scene = reset()
    scene.cycles.samples = samples
    floor_catcher(10)
    # (a little perspective from close above: the knob's sides show round it, as a photo's do)
    bpy.ops.object.camera_add(location=(0, 0, CAM_Z))
    cam = bpy.context.object
    cam.data.lens = 50
    cam.data.sensor_width = 36
    scene.camera = cam
    # light from the top left, as the windows' other shading has it
    area('key', (-2.2, 2.6, 4.0), (0, 0, 0), 90, 1.6, (1.0, 0.97, 0.93))
    area('fill', (2.5, -1.5, 3.0), (0, 0, 0), 22, 2.5, (0.85, 0.9, 1.0))
    area('top', (0, 0, 5.0), (0, 0, 0), 30, 3.0)
    scene.render.resolution_x = 320
    scene.render.resolution_y = 320
    scene.render.image_settings.file_format = 'WEBP'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.render.image_settings.quality = 90
    return scene


def save(scene, name, **radii):
    scene.render.filepath = os.path.join(out_dir, f'{name}.webp')
    bpy.ops.render.render(write_still=True)
    print('RADII', name, {k: round(frac(r, z), 4) for k, (r, z) in radii.items()})


def brushed(m, aniso=0.85):
    """Machined metal: brushed round its center, its highlights cones."""
    nt = m.node_tree
    b = nt.nodes['Principled BSDF']
    b.inputs['Anisotropic'].default_value = aniso
    t = nt.nodes.new('ShaderNodeTangent')
    t.direction_type = 'RADIAL'
    t.axis = 'Z'
    nt.links.new(t.outputs['Tangent'], b.inputs['Tangent'])
    return m


# a console's knob: a knurled dark body, a domed white cap insert set into its top
scene = setup()
body = mat('body', srgb('#2a2b2e'), rough=0.4, coat=0.25)
fluted(0.5, 0.3, 0.0, 64, 0.02, body, 'body')
cyl(0.375, 0.02, (0, 0, 0.31), m=mat('collar', srgb('#141517'), rough=0.5))
cap = cyl(0.355, 0.05, (0, 0, 0.33), m=mat('cap', srgb('#eeeeec'), rough=0.28, coat=0.6))
cap.modifiers['bevel'].width = 0.03
cap.modifiers['bevel'].segments = 6
save(scene, 'knob-console', cap=(0.355, 0.355), body=(0.5, 0.3))

# a modern channel's knob: matte black, a soft chamfer, a dished top
scene = setup()
m = mat('matte', srgb('#1a1b1d'), rough=0.55, coat=0.15)
k = cyl(0.5, 0.3, (0, 0, 0.15), m=m)
k.modifiers['bevel'].width = 0.05
k.modifiers['bevel'].segments = 6
cyl(0.43, 0.012, (0, 0, 0.302), m=mat('top', srgb('#26272a'), rough=0.45))
save(scene, 'knob-modern', top=(0.43, 0.31), body=(0.5, 0.3))

# a hardware knob: a black knurled cap on a machined chrome skirt
scene = setup()
skirt = cyl(0.5, 0.05, (0, 0, 0.025), m=brushed(mat('skirt', srgb('#dfe2e5'), metallic=1.0, rough=0.22)))
skirt.modifiers['bevel'].width = 0.02
fluted(0.24, 0.28, 0.05, 36, 0.035, mat('cap', srgb('#121314'), rough=0.36, coat=0.4), 'cap')
top = cyl(0.205, 0.02, (0, 0, 0.335), m=mat('top', srgb('#1b1c1e'), rough=0.3, coat=0.6))
top.modifiers['bevel'].width = 0.008
save(scene, 'knob-hardware', skirt=(0.5, 0.05), cap=(0.24, 0.33))

# a machined faceplate's knob: a big black knob with a knurled skirt and a domed top, as a vintage
# leveling amplifier's
scene = setup()
black = mat('black', srgb('#141416'), rough=0.3, coat=0.5)
fluted(0.5, 0.12, 0.0, 48, 0.025, black, 'skirt')
k = cyl(0.42, 0.22, (0, 0, 0.23), m=black)
k.modifiers['bevel'].width = 0.06
k.modifiers['bevel'].segments = 8
save(scene, 'knob-plate', body=(0.5, 0.12), cap=(0.36, 0.34))

# an amp's chicken-head: a cream pointer shaped over a black skirt (the window turns the whole picture)
scene = setup()
skirt = cyl(0.38, 0.08, (0, 0, 0.04), m=mat('skirt', srgb('#121212'), rough=0.35, coat=0.4))
skirt.modifiers['bevel'].width = 0.02
cream = mat('cream', srgb('#efe6d0'), rough=0.3, coat=0.5)
import bmesh
me = bpy.data.meshes.new('head')
bm = bmesh.new()
outline_pts = [(0.0, 0.5), (0.07, 0.38), (0.13, 0.12), (0.16, -0.08), (0.14, -0.22), (0.0, -0.3), (-0.14, -0.22), (-0.16, -0.08), (-0.13, 0.12), (-0.07, 0.38)]
vs = [bm.verts.new((x, y, 0.08)) for x, y in outline_pts]
f = bm.faces.new(vs)
ext = bmesh.ops.extrude_face_region(bm, geom=[f])
for v in ext['geom']:
    if isinstance(v, bmesh.types.BMVert):
        v.co.z = 0.26
bm.to_mesh(me)
bm.free()
head = bpy.data.objects.new('head', me)
bpy.context.collection.objects.link(head)
head.data.materials.append(cream)
bv = head.modifiers.new('bevel', 'BEVEL')
bv.width = 0.05
bv.segments = 6
save(scene, 'knob-chicken', body=(0.38, 0.08))

# a deck's knob: brushed aluminum, brushed round its center, a fine knurl on its side
scene = setup()
alu = brushed(mat('alu', srgb('#c9cdd1'), metallic=1.0, rough=0.36), aniso=0.55)
fluted(0.5, 0.26, 0.0, 70, 0.015, mat('alu side', srgb('#b8bcc0'), metallic=1.0, rough=0.3), 'side')
top = cyl(0.47, 0.02, (0, 0, 0.27), m=alu)
top.modifiers['bevel'].width = 0.012
save(scene, 'knob-alu', body=(0.5, 0.26), cap=(0.47, 0.28))

# an instrument page's knob: soft white, a gentle dome, a fine grey ring at its foot (shown as it is,
# without AgX's highlight roll-off: white plastic would otherwise read grey on the cream page)
scene = setup()
# (AgX keeps a white from reaching white: plain sRGB for this one)
scene.view_settings.view_transform = 'Standard'
scene.view_settings.look = 'None'
scene.view_settings.exposure = 0.6
white = mat('white', srgb('#f4f2ee'), rough=0.42, coat=0.2)
k = cyl(0.5, 0.26, (0, 0, 0.13), m=white)
k.modifiers['bevel'].width = 0.12
k.modifiers['bevel'].segments = 10
cyl(0.505, 0.015, (0, 0, 0.0075), m=mat('foot', srgb('#9a968e'), rough=0.5))
save(scene, 'knob-stage', body=(0.5, 0.26), cap=(0.38, 0.26))
