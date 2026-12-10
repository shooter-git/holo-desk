# A five-piece drum kit on a rug, modelled from primitives and rendered for the kit window's stage.
# blender -b -P drum_kit.py -- OUT.webp [samples]
import math
import sys

import bpy

sys.path.insert(0, __import__('os').path.dirname(__file__))
from common import (add_bump, area, box, camera, cone, cyl, floor_catcher, mat, render, reset, rod, sphere, srgb,
                    torus)

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
out = argv[0] if argv else 'drum-kit.webp'
samples = int(argv[1]) if len(argv) > 1 else None

reset()
R = math.radians

# ---- materials ----
lacquer = mat('lacquer', srgb('#3a0710'), metallic=0.25, rough=0.3, coat=1.0)
add_bump(lacquer, scale=900, strength=0.03)  # (a sparkle finish's fleck)
chrome = mat('chrome', srgb('#f2f4f6'), metallic=1.0, rough=0.07)
coated = mat('coated', srgb('#e8e2d2'), rough=0.65)
add_bump(coated, scale=400, strength=0.08)
black_head = mat('black head', srgb('#111111'), rough=0.35, coat=0.6)
bronze = mat('bronze', srgb('#c79a48'), metallic=1.0, rough=0.24)
add_bump(bronze, scale=60, strength=0.12, kind='rings')
rubber = mat('rubber', srgb('#151515'), rough=0.8)
logo = mat('logo', srgb('#e9e1cc'), rough=0.5)


def drum(r, depth, loc, rot=(0, 0, 0), shell=lacquer, top=coated, bottom=coated, lugs=8):
    """A drum along its local Z: its shell, hoops and heads, and its lugs round it."""
    obj = cyl(r, depth, loc, rot, shell)
    parts = [obj]
    for z in (-depth / 2, depth / 2):
        parts.append(torus(r + 0.004, 0.007, (0, 0, z), m=chrome))
        parts.append(cyl(r - 0.002, 0.004, (0, 0, z + (0.003 if z > 0 else -0.003)), m=top if z > 0 else bottom))
    for i in range(lugs):
        a = 2 * math.pi * i / lugs
        parts.append(cyl(0.007, depth * 0.62, (math.cos(a) * (r + 0.009), math.sin(a) * (r + 0.009), 0), m=chrome, verts=16))
    # (the parts after the shell were made at the origin: carry them to the drum)
    for p in parts[1:]:
        p.parent = obj
    return obj


def cymbal(r, loc, tilt=(0, 0, 0), stand_to=None):
    disc = cone(r, 0.03, r * 0.09, loc, tilt, bronze)
    s = disc.modifiers.new('solid', 'SOLIDIFY')
    s.thickness = 0.0025
    bell = sphere(0.055, (0, 0, r * 0.045), bronze, scale=(1, 1, 0.42))
    bell.parent = disc
    if stand_to:
        rod(loc, stand_to, 0.009, chrome)
    return disc


def tripod(x, y, top, spread=0.28):
    rod((x, y, 0.32), (x, y, top), 0.011, chrome)
    for i in range(3):
        a = R(90 + i * 120)
        rod((x, y, 0.32), (x + math.cos(a) * spread, y + math.sin(a) * spread, 0.01), 0.008, chrome)
        sphere(0.014, (x + math.cos(a) * spread, y + math.sin(a) * spread, 0.012), rubber)


# ---- the rug: deep red, a woven medallion pattern, a navy border with a gold line ----
rug = mat('rug', srgb('#4a1512'), rough=0.97)
nt = rug.node_tree
pat = nt.nodes.new('ShaderNodeTexNoise')
pat.inputs['Scale'].default_value = 7
pat.inputs['Detail'].default_value = 6
ramp = nt.nodes.new('ShaderNodeValToRGB')
ramp.color_ramp.elements[0].position = 0.35
ramp.color_ramp.elements[0].color = (*srgb('#36100e'), 1)
ramp.color_ramp.elements[1].position = 0.7
ramp.color_ramp.elements[1].color = (*srgb('#5a2218'), 1)
nt.links.new(pat.outputs['Fac'], ramp.inputs['Fac'])
nt.links.new(ramp.outputs['Color'], nt.nodes['Principled BSDF'].inputs['Base Color'])
add_bump(rug, scale=1400, strength=0.3)
RX, RY, CY = 2.5, 2.1, 0.45  # (the rug's size, and where its middle is: under the drummer's reach)
bpy.ops.mesh.primitive_plane_add(size=1, location=(0, CY, 0.004))
r = bpy.context.object
r.scale = (RX, RY, 1)
r.data.materials.append(rug)
bord = mat('rug border', srgb('#151a2c'), rough=0.97)
add_bump(bord, scale=1400, strength=0.3)
gold = mat('rug line', srgb('#8a6a32'), rough=0.9)
hx, hy = RX / 2, RY / 2
for sx, sy, lx, ly in ((RX, 0.1, 0, CY - hy + 0.05), (RX, 0.1, 0, CY + hy - 0.05), (0.1, RY, -hx + 0.05, CY), (0.1, RY, hx - 0.05, CY)):
    box((sx, sy, 0.002), (lx, ly, 0.006), m=bord)
for sx, sy, lx, ly in ((RX - 0.22, 0.012, 0, CY - hy + 0.115), (RX - 0.22, 0.012, 0, CY + hy - 0.115), (0.012, RY - 0.22, -hx + 0.115, CY), (0.012, RY - 0.22, hx - 0.115, CY)):
    box((sx, sy, 0.002), (lx, ly, 0.0065), m=gold)
floor_catcher()

# ---- the kit: a right-handed five-piece, seen from the front (the drummer's left is our right) ----
# The throne is the reference: the drummer sits at y=1.05 facing us; everything is placed where their
# hands and feet reach it. x>0 is the drummer's left, x<0 their right.
THRONE = (0.0, 1.05)
tripod(THRONE[0], THRONE[1], 0.5, 0.26)
cyl(0.18, 0.09, (THRONE[0], THRONE[1], 0.56), m=mat('seat', srgb('#1a1a1a'), rough=0.55))

# the kick, its front head to us and its batter head to the drummer's right foot, a port and the mark
KY = 0.22
kick = drum(0.28, 0.45, (0, KY, 0.28), (R(90), 0, 0), top=black_head, bottom=coated, lugs=10)
front = KY - 0.225
bpy.ops.object.text_add(location=(0, front - 0.008, 0.31), rotation=(R(90), 0, 0))
t = bpy.context.object
t.data.body = 'HO[LO]'
t.data.align_x = 'CENTER'
t.data.size = 0.11
t.data.extrude = 0.0006
t.data.materials.append(logo)
torus(0.05, 0.006, (0.12, front - 0.009, 0.17), (R(90), 0, 0), chrome)
cyl(0.05, 0.004, (0.12, front - 0.008, 0.17), (R(90), 0, 0), mat('port', srgb('#020202'), rough=0.9))
rod((-0.2, front + 0.08, 0.18), (-0.34, front - 0.06, 0.01), 0.008, chrome)
rod((0.2, front + 0.08, 0.18), (0.34, front - 0.06, 0.01), 0.008, chrome)
# its pedal at the batter head, under the drummer's right foot
box((0.09, 0.26, 0.02), (0, KY + 0.36, 0.03), (R(10), 0, 0), rubber, bevel=0.005)
rod((0, KY + 0.24, 0.05), (0, KY + 0.24, 0.3), 0.006, chrome)

# rack toms on the kick: the 10" to the drummer's left, the 12" to their right, each tilted to the
# drummer and angled in toward the middle
rod((0, KY + 0.12, 0.56), (0, KY + 0.12, 0.66), 0.014, chrome)
rod((0, KY + 0.12, 0.66), (0.15, KY + 0.1, 0.72), 0.011, chrome)
rod((0, KY + 0.12, 0.66), (-0.17, KY + 0.12, 0.72), 0.011, chrome)
drum(0.127, 0.2, (0.17, KY + 0.08, 0.8), (R(-16), R(-9), 0), lugs=6)
drum(0.152, 0.23, (-0.19, KY + 0.1, 0.81), (R(-16), R(9), 0), lugs=6)

# the floor tom at the drummer's right knee, its head level with the snare's
FT = (-0.5, 0.72)
drum(0.203, 0.4, (FT[0], FT[1], 0.43), lugs=8)
for a in (R(150), R(270), R(30)):
    rod((FT[0] + math.cos(a) * 0.21, FT[1] + math.sin(a) * 0.21, 0.48), (FT[0] + math.cos(a) * 0.3, FT[1] + math.sin(a) * 0.3, 0.01), 0.008, chrome)

# the snare between the drummer's knees, a little to their left, its head at 65 cm tipped toward them
SN = (0.2, 0.66)
tripod(SN[0], SN[1], 0.52, 0.24)
drum(0.178, 0.14, (SN[0], SN[1], 0.58), (R(-6), R(-3), 0), shell=chrome, lugs=10)

# the hi-hat at the drummer's left, by their left foot: the bottom cymbal bell down, the top bell up
HH = (0.58, 0.8)
tripod(HH[0], HH[1], 0.84, 0.26)
cymbal(0.178, (HH[0], HH[1], 0.86), (R(180), 0, 0))
cymbal(0.178, (HH[0], HH[1], 0.885))
rod((HH[0], HH[1], 0.885), (HH[0], HH[1], 0.98), 0.005, chrome)
box((0.09, 0.27, 0.02), (HH[0], HH[1] + 0.2, 0.03), (R(10), 0, 0), rubber, bevel=0.005)

# the crash over the hi-hat and the small tom, the ride over the floor tom, both on booms, tipped
# toward the drummer
tripod(0.86, 0.35, 1.05, 0.3)
cymbal(0.229, (0.46, 0.28, 1.3), (R(-18), R(-10), 0), stand_to=(0.86, 0.35, 1.05))
tripod(-0.95, 0.45, 0.92, 0.3)
cymbal(0.27, (-0.62, 0.42, 1.0), (R(-14), R(12), 0), stand_to=(-0.95, 0.45, 0.92))

# ---- light and camera ----
area('key', (-2.2, -2.6, 3.0), (0, 0.45, 0.6), 520, 2.5, (1.0, 0.95, 0.88))
area('fill', (2.8, -2.2, 1.6), (0, 0.45, 0.6), 140, 3.0, (0.85, 0.9, 1.0))
area('rim', (0.5, 3.6, 2.8), (0, 0.45, 0.8), 600, 2.0)
camera((0.35, -5.3, 2.2), (0.0, 0.5, 0.66), lens=50)
render(out, samples=samples)
