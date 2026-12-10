# The moving and switching parts the windows draw over their panels, rendered: tape reels (full and
# nearly empty) and the deck between them, a turntable (its platter and plinth, its record, its tonearm),
# a valve cold and lit, a bat-handle toggle in its three throws, a lamp button off and lit. The parts
# that move are pictures of their own, shot from straight above, so the window can turn them (a reel, a
# record) or swing them (the tonearm) without the picture going wrong; where each sits is in PLACES below,
# which the windows read too (plugin-art.tsx).
# blender -b -P parts.py -- OUT_DIR [samples]
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(__file__))
from common import add_bump, area, box, cone, cyl, floor_catcher, lathe, mat, reset, rod, sphere, srgb, torus, tube

R = math.radians
argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
out_dir = argv[0] if argv else '.'
samples = int(argv[1]) if len(argv) > 1 else 192


def setup(w_px, h_px, w_m, top=True, cam=None, target=(0, 0, 0), overhead=True):
    """A scene shot from straight above (orthographic, `w_m` wide), or from `cam` toward `target`."""
    scene = reset()
    scene.cycles.samples = samples
    floor_catcher(10)
    if top:
        bpy.ops.object.camera_add(location=(0, 0, 5))
        c = bpy.context.object
        c.data.type = 'ORTHO'
        c.data.ortho_scale = w_m
    else:
        bpy.ops.object.camera_add(location=cam)
        c = bpy.context.object
        c.data.lens = 50
        from mathutils import Vector
        c.rotation_euler = (Vector(target) - c.location).to_track_quat('-Z', 'Y').to_euler()
    # (small things up close: nothing nearer than a millimetre is cut away)
    c.data.clip_start = 0.001
    scene.camera = c
    scene.render.resolution_x = w_px
    scene.render.resolution_y = h_px
    scene.render.image_settings.file_format = 'WEBP'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.render.image_settings.quality = 88
    # light from the top left, as every knob's
    s = w_m
    area('key', (-1.4 * s, 1.6 * s, 2.6 * s), target, 120 * s * s, 1.2 * s, (1.0, 0.97, 0.93))
    area('fill', (1.6 * s, -1.0 * s, 1.8 * s), target, 40 * s * s, 1.8 * s, (0.85, 0.9, 1.0))
    # (a flat gloss thing, a record or a reel, mirrors a light straight over it whole: those go without)
    if overhead:
        area('top', (0, 0, 3.0 * s), target, 50 * s * s, 2.0 * s)
    return scene


def save(scene, name):
    scene.render.filepath = os.path.join(out_dir, f'{name}.webp')
    bpy.ops.render.render(write_still=True)


chrome = None


def materials():
    global chrome
    chrome = mat('chrome', srgb('#eef0f2'), metallic=1.0, rough=0.1)


# ---- tape reels: a 10.5-inch metal reel, its tape wound on it, seen from above ----
REEL = 0.267


def reel(pack):
    """A reel: its flange with three windows, the tape wound to `pack` of its radius showing through, its hub."""
    r = REEL / 2
    alu = mat('flange', srgb('#c9ced3'), metallic=1.0, rough=0.34)
    tape = mat('tape', srgb('#3a2414'), rough=0.35, coat=0.3)
    add_bump(tape, scale=200, strength=0.05, kind='rings')
    cyl(r * pack, 0.012, (0, 0, 0.008), m=tape, verts=128)
    # the flange: a disc with three windows cut through it (a boolean of three wedges)
    flange = cyl(r, 0.003, (0, 0, 0.016), m=alu, verts=160)
    for k in range(3):
        a = R(90 + k * 120)
        cutter = cyl(r * 0.3, 0.02, (math.cos(a) * r * 0.55, math.sin(a) * r * 0.55, 0.016), verts=64)
        cutter.scale = (1.0, 1.0, 1.0)
        mod = flange.modifiers.new(f'window{k}', 'BOOLEAN')
        mod.object = cutter
        mod.operation = 'DIFFERENCE'
        cutter.hide_render = True
    # (flat-shaded: the windows' cuts leave its smooth normals bent)
    for p in flange.data.polygons:
        p.use_smooth = False
    cyl(r * 0.2, 0.02, (0, 0, 0.018), m=alu, verts=96)
    cyl(r * 0.07, 0.024, (0, 0, 0.02), m=chrome, verts=48)
    for k in range(3):
        a = R(k * 120)
        box((0.008, 0.004, 0.006), (math.cos(a) * r * 0.06, math.sin(a) * r * 0.06, 0.033), (0, 0, a), mat('key', srgb('#1a1a1a'), rough=0.4))


# the deck between the reels: where each reel sits, and the tape's path round the heads
DECK_W, DECK_H = 0.96, 0.24
REEL_X = 0.3
REEL_Y = 0.02


def deck():
    """The tape's path between the reels: from a guide under each reel, across the heads under their
    cover and past the capstan and its pinch roller (the reels, drawn over it, hide where it winds on)."""
    tape = mat('tape path', srgb('#24160c'), rough=0.55, coat=0.0, spec=0.2)
    y = -0.062
    box((0.5, 0.008, 0.004), (0, y, 0.006), m=tape)
    for x in (-0.25, 0.25):
        cyl(0.013, 0.03, (x, y + 0.012, 0.015), m=chrome, verts=48)
        box((0.008, 0.06, 0.004), (x - 0.008 * (1 if x < 0 else -1), y + 0.04, 0.006), (0, 0, 0), tape)
    # the heads under their cover, its mark; the capstan and its pinch roller
    cover = mat('cover', srgb('#1c1d20'), rough=0.35, coat=0.4)
    box((0.22, 0.05, 0.032), (-0.02, y - 0.03, 0.016), m=cover, bevel=0.008)
    bpy.ops.object.text_add(location=(-0.02, y - 0.034, 0.0325))
    t = bpy.context.object
    t.data.body = 'HO[LO]'
    t.data.align_x = 'CENTER'
    t.data.align_y = 'CENTER'
    t.data.size = 0.016
    t.data.materials.append(mat('mark', srgb('#d9d4c8'), rough=0.5))
    for x in (-0.08, -0.02, 0.04):
        box((0.028, 0.012, 0.024), (x, y + 0.002, 0.013), m=chrome, bevel=0.003)
    cyl(0.004, 0.04, (0.13, y + 0.006, 0.02), m=chrome, verts=24)
    cyl(0.015, 0.02, (0.13, y + 0.026, 0.012), m=mat('roller', srgb('#141414'), rough=0.7), verts=48)


# ---- a turntable from above: its plinth and platter, its record, its tonearm ----
TT_W, TT_H = 0.66, 0.34
PLATTER = (-0.08, 0.0)
RECORD = 0.3
PIVOT = (0.165, 0.115)
ARM = 0.235


def plinth():
    alu = mat('plinth', srgb('#b8bcc0'), metallic=1.0, rough=0.32)
    cyl(0.158, 0.02, (PLATTER[0], PLATTER[1], 0.012), m=alu, verts=160)
    cyl(0.152, 0.004, (PLATTER[0], PLATTER[1], 0.024), m=mat('mat', srgb('#161616'), rough=0.85), verts=160)
    # the arm's base and rest, the speed knob and start key
    cyl(0.032, 0.02, (PIVOT[0], PIVOT[1], 0.012), m=mat('base', srgb('#1a1a1a'), rough=0.35, coat=0.4), verts=64)
    box((0.01, 0.03, 0.02), (PIVOT[0] + 0.02, PIVOT[1] - 0.17, 0.012), m=chrome, bevel=0.003)
    cyl(0.018, 0.012, (0.2, -0.12, 0.008), m=chrome, verts=48)
    box((0.04, 0.02, 0.006), (0.12, -0.13, 0.005), m=mat('key', srgb('#2a2a2a'), rough=0.4), bevel=0.003)


def record():
    """A record on its own, its label 'HO[LO] 33⅓' (the picture turns while it plays)."""
    vinyl = mat('vinyl', srgb('#070707'), rough=0.3, coat=0.25)
    add_bump(vinyl, scale=420, strength=0.06, kind='rings')
    cyl(RECORD / 2, 0.002, (0, 0, 0.002), m=vinyl, verts=192)
    label = mat('label', srgb('#e29a2c'), rough=0.5)
    cyl(0.046, 0.0022, (0, 0, 0.0025), m=label, verts=96)
    cyl(0.0036, 0.02, (0, 0, 0.004), m=chrome, verts=24)
    for body, size, y in (('HO[LO]', 0.018, 0.014), ('33 1/3', 0.009, -0.022)):
        bpy.ops.object.text_add(location=(0, y, 0.0037))
        t = bpy.context.object
        t.data.body = body
        t.data.align_x = 'CENTER'
        t.data.align_y = 'CENTER'
        t.data.size = size
        t.data.materials.append(mat('ink', srgb('#2a1606'), rough=0.6))


def tonearm():
    """The tonearm from its pivot, pointing straight down the picture (the window swings it)."""
    cyl(0.018, 0.03, (0, 0, 0.03), m=chrome, verts=48)
    rod((0, 0, 0.04), (0, -ARM + 0.04, 0.04), 0.0045, chrome)
    rod((0, -ARM + 0.04, 0.04), (-0.012, -ARM, 0.035), 0.0045, chrome)
    box((0.018, 0.03, 0.01), (-0.014, -ARM - 0.008, 0.032), (0, 0, R(-18)), mat('head', srgb('#1a1a1a'), rough=0.35, coat=0.4), bevel=0.003)
    cyl(0.016, 0.03, (0, 0.04, 0.04), (R(90), 0, 0), mat('weight', srgb('#2a2a2a'), metallic=0.8, rough=0.3), verts=48)


# ---- a valve, cold and lit ----

def valve(lit):
    glass = mat('glass', srgb('#ffffff'), rough=0.02)
    b = glass.node_tree.nodes['Principled BSDF']
    b.inputs['Transmission Weight'].default_value = 1.0
    b.inputs['IOR'].default_value = 1.45
    lathe([(0.0, 0.0), (0.022, 0.0), (0.024, 0.02), (0.024, 0.075), (0.02, 0.09), (0.008, 0.1), (0.0, 0.104)], glass, loc=(0, 0, 0.03), name='bulb')
    base = mat('base', srgb('#161412'), rough=0.6)
    cyl(0.022, 0.03, (0, 0, 0.015), m=base, verts=48)
    for k in range(4):
        a = R(45 + k * 90)
        rod((math.cos(a) * 0.012, math.sin(a) * 0.012, 0.0), (math.cos(a) * 0.012, math.sin(a) * 0.012, -0.012), 0.0012, chrome)
    plate = mat('plate', srgb('#4a4c50'), metallic=0.8, rough=0.5)
    box((0.026, 0.01, 0.045), (0, 0, 0.075), m=plate)
    rod((0, 0, 0.035), (0, 0, 0.125), 0.0006, chrome)
    fil = mat('filament', srgb('#ff8a3a'), emission=srgb('#ff7a2a') if lit else None, rough=0.4)
    if lit:
        fil.node_tree.nodes['Principled BSDF'].inputs['Emission Strength'].default_value = 80
    for dx in (-0.004, 0.004):
        rod((dx, 0.006, 0.055), (dx, 0.006, 0.1), 0.0008, fil)
    tube([(-0.009, 0.0, 0.13), (0.0, 0.0, 0.138), (0.009, 0.0, 0.13)], 0.0012, mat('getter', srgb('#8a8a8a'), metallic=1.0, rough=0.2))
    if lit:
        # (the warm light it throws on its own glass)
        bpy.ops.object.light_add(type='POINT', location=(0, 0.006, 0.078))
        l = bpy.context.object
        l.data.energy = 2.5
        l.data.color = (1.0, 0.55, 0.25)
        l.data.shadow_soft_size = 0.004
        l.data.use_shadow = False


# ---- a bat-handle toggle, in its throws ----

def bat(throw):
    """A chrome bat-handle on its hex nut, from above and a little in front: thrown up, to the middle, or down."""
    nut = mat('nut', srgb('#d8dbde'), metallic=1.0, rough=0.18)
    cyl(0.012, 0.004, (0, 0, 0.002), m=nut, verts=6)
    cyl(0.0085, 0.005, (0, 0, 0.0055), m=nut, verts=48)
    tilt = {'up': -28, 'mid': 0, 'down': 28}[throw]
    lever = cone(0.0028, 0.0042, 0.03, (0, 0, 0.0), (R(tilt), 0, 0), chrome, verts=32)
    lever.location = (0, -math.sin(R(tilt)) * 0.015, 0.008 + math.cos(R(tilt)) * 0.015)
    sphere(0.0046, (0, -math.sin(R(tilt)) * 0.031, 0.008 + math.cos(R(tilt)) * 0.031), chrome)


# ---- a lamp button: a chrome bezel, its lens off or lit (the window tints it) ----

def lamp(lit):
    cyl(0.011, 0.006, (0, 0, 0.003), m=mat('bezel', srgb('#e4e6e8'), metallic=1.0, rough=0.15), verts=64)
    lens = mat('lens', srgb('#f4ece0') if lit else srgb('#3a3632'), rough=0.15, coat=0.8, emission=srgb('#fff4e0') if lit else None)
    if lit:
        lens.node_tree.nodes['Principled BSDF'].inputs['Emission Strength'].default_value = 0.9
    l = cyl(0.0085, 0.006, (0, 0, 0.006), m=lens, verts=64)
    l.modifiers['bevel'].width = 0.0025
    l.modifiers['bevel'].segments = 5


# ---- an organ's drawbar cap, in its three colors ----

def drawbar_cap(color):
    """A drawbar's cap as the player sees it from in front: a rounded block of glossy plastic on its shaft."""
    plastic = mat('cap', srgb(color), rough=0.25, coat=0.7)
    box((0.022, 0.016, 0.018), (0, 0, 0.012), m=plastic, bevel=0.0065)
    box((0.012, 0.03, 0.006), (0, 0.022, 0.012), m=plastic, bevel=0.001)


PLACES = {
    'deck': {'w': DECK_W, 'h': DECK_H, 'reels': [(-REEL_X, REEL_Y), (REEL_X, REEL_Y)], 'reel': REEL},
    'turntable': {'w': TT_W, 'h': TT_H, 'platter': PLATTER, 'record': RECORD, 'pivot': PIVOT},
}

if __name__ == '__main__':
    os.makedirs(out_dir, exist_ok=True)
    for name, pack in (('reel-full', 0.86), ('reel-low', 0.58)):
        s = setup(320, 320, REEL * 1.12, overhead=False)
        materials()
        reel(pack)
        save(s, name)
    s = setup(1200, 300, DECK_W)
    materials()
    deck()
    save(s, 'tape-deck')
    s = setup(1320, 680, TT_W)
    materials()
    plinth()
    save(s, 'turntable')
    s = setup(640, 640, RECORD * 1.06, overhead=False)
    materials()
    record()
    save(s, 'record')
    s = setup(600, 600, ARM * 2.3)
    materials()
    tonearm()
    save(s, 'tonearm')
    for lit in (False, True):
        s = setup(300, 500, 0.2, top=False, cam=(0.0, -0.34, 0.1), target=(0, 0, 0.072))
        s.world.node_tree.nodes['Background'].inputs[1].default_value = 0.9
        materials()
        valve(lit)
        save(s, 'valve-lit' if lit else 'valve')
    for throw in ('up', 'mid', 'down'):
        s = setup(200, 200, 0.07, top=False, cam=(0.0, -0.045, 0.085), target=(0, 0, 0.014))
        materials()
        bat(throw)
        save(s, f'bat-{throw}')
    for name, color in (('brown', '#6b3b1c'), ('white', '#ece6d6'), ('black', '#161616')):
        s = setup(120, 100, 0.04, top=False, cam=(0.0, -0.05, 0.03), target=(0, 0.004, 0.011))
        # (lit from the player's side too: a cap's face is what's seen)
        area('front', (0.02, -0.1, 0.04), (0, 0, 0.011), 0.35, 0.05)
        materials()
        drawbar_cap(color)
        save(s, f'drawbar-{name}')
    for lit in (False, True):
        s = setup(160, 160, 0.03)
        materials()
        lamp(lit)
        save(s, 'lamp-lit' if lit else 'lamp')
    print('PLACES', PLACES)
