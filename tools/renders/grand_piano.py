# A concert grand with its lid up on its prop, seen from the treble side: its case, its gold plate and
# strings inside, 88 keys, three legs and its pedal lyre.
# blender -b -P grand_piano.py -- OUT.webp [samples]
import math
import sys

import bmesh
import bpy

sys.path.insert(0, __import__('os').path.dirname(__file__))
from common import area, box, camera, cyl, floor_catcher, mat, render, reset, rod, sphere, srgb

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
out = argv[0] if argv else 'grand-piano.webp'
samples = int(argv[1]) if len(argv) > 1 else None

reset()
R = math.radians

gloss = mat('ebony', srgb('#050505'), rough=0.12, coat=1.0)
gold = mat('plate', srgb('#b8883c'), metallic=0.85, rough=0.35)
brass = mat('brass', srgb('#d4a64a'), metallic=1.0, rough=0.2)
ivory = mat('keys', srgb('#f4efe4'), rough=0.35, coat=0.3)
ebony_keys = mat('sharps', srgb('#0b0b0b'), rough=0.3, coat=0.4)
steel = mat('strings', srgb('#d9dcdf'), metallic=1.0, rough=0.25)
felt = mat('felt', srgb('#7a1420'), rough=0.9)
spruce = mat('soundboard', srgb('#c9a36a'), rough=0.6)


def outline():
    """The case seen from above: the straight bass side at x=0, the bentside curving in, the tail."""
    pts = [(0, 0), (1.48, 0), (1.48, 0.3)]
    # the bentside: from the treble cheek in toward the tail
    for i in range(1, 13):
        t = i / 12
        x = 1.48 - 0.62 * (1 - math.cos(t * math.pi / 2)) ** 0.85 - 0.02 * t
        y = 0.3 + 1.25 * t
        pts.append((x, y))
    # the tail, round to the bass side
    cx, cy, r = 0.44, 1.55, 0.44
    for i in range(1, 16):
        a = math.radians(0 + i * 12)
        pts.append((cx + r * math.cos(a) * 0.98, cy + r * math.sin(a) * 0.82))
    pts.append((0, 1.62))
    return pts


def prism(pts, z0, z1, m, name='prism', inset=0.0):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    if inset:
        cx = sum(p[0] for p in pts) / len(pts)
        cy = sum(p[1] for p in pts) / len(pts)
        pts = [(cx + (x - cx) * (1 - inset), cy + (y - cy) * (1 - inset)) for x, y in pts]
    vs = [bm.verts.new((x, y, z0)) for x, y in pts]
    face = bm.faces.new(vs)
    ext = bmesh.ops.extrude_face_region(bm, geom=[face])
    for v in ext['geom']:
        if isinstance(v, bmesh.types.BMVert):
            v.co.z = z1
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.data.materials.append(m)
    b = o.modifiers.new('bevel', 'BEVEL')
    b.width = 0.006
    b.segments = 3
    b.limit_method = 'ANGLE'
    return o


def wall(pts, z0, z1, thick, m):
    """The rim: the outline's edges raised into a wall, thickened inward."""
    me = bpy.data.meshes.new('rim')
    bm = bmesh.new()
    lo = [bm.verts.new((x, y, z0)) for x, y in pts]
    hi = [bm.verts.new((x, y, z1)) for x, y in pts]
    n = len(pts)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((lo[i], lo[j], hi[j], hi[i]))
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new('rim', me)
    bpy.context.collection.objects.link(o)
    o.data.materials.append(m)
    s = o.modifiers.new('solid', 'SOLIDIFY')
    s.thickness = thick
    s.offset = 1
    b = o.modifiers.new('bevel', 'BEVEL')
    b.width = 0.006
    b.segments = 3
    b.limit_method = 'ANGLE'
    return o


pts = outline()
floor_catcher()
# the case: its body, its rim, and inside it the soundboard, the plate and the strings
prism(pts, 0.6, 0.82, gloss, 'body')
wall(pts, 0.82, 0.99, 0.04, gloss)
prism(pts, 0.82, 0.83, spruce, 'soundboard', inset=0.05)
plate = prism(pts, 0.83, 0.86, gold, 'plate', inset=0.1)
for i in range(7):
    cyl(0.05 - i * 0.004, 0.02, (0.35 + i * 0.13, 0.75 + i * 0.05, 0.865), m=spruce, verts=32)
for i in range(64):
    x = 0.12 + i * 0.019
    length = 1.45 - i * 0.0155 if i < 40 else 0.83 - (i - 40) * 0.012
    rod((x, 0.24, 0.875), (x + 0.02, 0.24 + max(0.2, length), 0.875), 0.0011 if i > 20 else 0.0022, steel)
for i in range(64):
    sphere(0.0035, (0.12 + i * 0.019, 0.2, 0.88), steel)
box((1.34, 0.04, 0.02), (0.74, 0.215, 0.88), m=felt)

# the lid, hinged on the bass side, up on its prop
lid = prism(pts, 0.0, 0.022, gloss, 'lid')
lid.location = (0.0, 0.0, 0.99)
lid.rotation_euler = (0, R(-38), 0)
lid.location.x = 0.0
rod((1.18, 0.9, 0.99), (0.95, 0.9, 1.69), 0.009, gloss)

# the keyboard: key slip, 52 naturals and 36 sharps, the cheek blocks, the fallboard and music desk
box((1.5, 0.2, 0.06), (0.74, -0.08, 0.69), m=gloss, bevel=0.004)
W = 1.24 / 52
for i in range(52):
    box((W * 0.94, 0.15, 0.02), (0.12 + W / 2 + i * W, -0.1, 0.731), m=ivory, bevel=0.001)
pattern = [1, 1, 0, 1, 1, 1, 0]
for i in range(51):
    if pattern[(i + 5) % 7]:
        box((W * 0.55, 0.09, 0.022), (0.12 + (i + 1) * W, -0.07, 0.749), m=ebony_keys, bevel=0.002)
box((0.09, 0.24, 0.14), (0.055, -0.05, 0.73), m=gloss, bevel=0.01)
box((0.09, 0.24, 0.14), (1.425, -0.05, 0.73), m=gloss, bevel=0.01)
box((1.24, 0.05, 0.1), (0.74, 0.05, 0.79), m=gloss, bevel=0.006)
desk = box((0.8, 0.02, 0.26), (0.74, 0.16, 1.04), (R(-12), 0, 0), gloss, bevel=0.006)

# legs on brass castors, the lyre and its three pedals
for x, y in ((0.1, 0.12), (1.38, 0.12), (0.42, 1.55)):
    leg = cyl(0.055, 0.56, (x, y, 0.32), m=gloss)
    cyl(0.07, 0.05, (x, y, 0.59), m=gloss)
    sphere(0.035, (x, y, 0.035), brass)
box((0.22, 0.06, 0.48), (0.74, 0.05, 0.34), m=gloss, bevel=0.02)
box((0.3, 0.12, 0.05), (0.74, 0.0, 0.08), m=gloss, bevel=0.01)
for dx in (-0.07, 0, 0.07):
    box((0.035, 0.12, 0.012), (0.74 + dx, -0.08, 0.095), (R(-6), 0, 0), brass, bevel=0.004)

# (a black lacquer case wants dark surroundings and narrow lights: its highlights draw its shape)
bpy.context.scene.world.node_tree.nodes['Background'].inputs[1].default_value = 0.08
area('key', (3.2, -2.0, 3.6), (0.74, 0.8, 0.8), 260, 1.2, (1.0, 0.96, 0.9))
area('strip', (2.6, 1.4, 2.2), (0.9, 0.8, 0.9), 220, 0.6, (1.0, 1.0, 1.0))
area('fill', (-2.5, -2.8, 1.8), (0.74, 0.8, 0.8), 60, 2.0, (0.85, 0.9, 1.0))
area('top', (0.8, 0.9, 4.0), (0.74, 0.9, 0.8), 160, 1.5)
area('rim', (-1.2, 3.6, 2.2), (0.74, 0.9, 0.9), 260, 1.5)
camera((4.3, -3.5, 2.35), (0.72, 0.72, 0.78), lens=45)
render(out, samples=samples)
