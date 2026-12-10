# The built-in synths' pictures for their windows' stage: an analog polysynth in four colourways, an analog
# mono synth in a sloping metal case, a digital keyboard on an X stand and a drum machine. Each was laid out
# from measured photos of real ones (the sizes in metres: a white key 23.5 mm wide, its case as deep and as
# high as theirs, the controls where players find them), but every panel is our own: no maker's layout,
# colours, names or marks. Each is placed as a player would find it, its low notes to the player's left.
# blender -b -P synths.py -- NAME OUT.webp [samples]   (NAME: one of SCENES below)
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(__file__))
from common import (add_bump, area, box, camera, cyl, floor_catcher, lathe, mat, outline, render, reset, sphere,
                    srgb, tube)
import instruments as I

R = math.radians
W = 0.0235          # a white key's width
SHARPS = {'C': 0.9, 'D': 2.1, 'F': 3.857, 'G': 5.0, 'A': 6.143}   # a black key's centre from its octave's C, in whites
NAMES = 'CDEFGAB'


# ---- helpers ----

def side_shape(points, x0, x1, m, name='side', bevel=0.003):
    """A flat outline drawn in (y, z), a part's depth and height seen from its side, raised along x from x0 to x1."""
    o = outline(points, x0, x1, m, name, bevel=bevel)
    # (the outline's own x, y and z become the world's y, z and x)
    o.rotation_euler = Matrix(((0, 0, 1), (1, 0, 0), (0, 1, 0))).to_euler()
    return o


def arc(cy, cz, r, a0, a1, n=8):
    """Points round an arc in a side outline's (y, z), its angles in degrees."""
    return [(cy + r * math.cos(R(a0 + (a1 - a0) * k / n)), cz + r * math.sin(R(a0 + (a1 - a0) * k / n))) for k in range(n + 1)]


def frame(loc, rot, build):
    """Builds a part in its own coordinates (x across, y back, z up off its face), then sets it at `loc`, turned by `rot`."""
    before = set(bpy.data.objects)
    build()
    e = bpy.data.objects.new('frame', None)
    bpy.context.collection.objects.link(e)
    e.location = loc
    e.rotation_euler = rot
    for o in set(bpy.data.objects) - before:
        if o.parent is None and o is not e:
            o.parent = e
    return e


def prints(shapes, z, m, name='print'):
    """Flat printing on a face at height z: each shape a list of (x, y) points round it, all in one mesh."""
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    for pts in shapes:
        bm.faces.new([bm.verts.new((x, y, z)) for x, y in pts])
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.data.materials.append(m)
    return o


def rect(x0, y0, x1, y1):
    return [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]


def dot(x, y, r, n=10):
    return [(x + r * math.cos(2 * math.pi * k / n), y + r * math.sin(2 * math.pi * k / n)) for k in range(n)]


def line(x0, y0, x1, y1, w):
    """A printed rule from one point to another, `w` wide."""
    dx, dy = x1 - x0, y1 - y0
    L = math.hypot(dx, dy)
    nx, ny = -dy / L * w / 2, dx / L * w / 2
    return [(x0 + nx, y0 + ny), (x1 + nx, y1 + ny), (x1 - nx, y1 - ny), (x0 - nx, y0 - ny)]


def box_outline(x0, y0, x1, y1, w):
    """A printed rectangle's four sides."""
    return [rect(x0, y0, x1, y0 + w), rect(x0, y1 - w, x1, y1), rect(x0, y0, x0 + w, y1), rect(x1 - w, y0, x1, y1)]


def scale_dots(x, y, r, n=11, size=0.00045):
    """The printed dots round a knob, from 7 to 5 o'clock."""
    return [dot(x + r * math.sin(R(-150 + 300 * k / (n - 1))), y + r * math.cos(R(-150 + 300 * k / (n - 1))), size, 6) for k in range(n)]


def keyboard(x0, y0, z, whites, start, white_m, black_m, L=0.15, BL=0.095, lift=0.0115):
    """Keys along +x from x0, their fronts at y0 and the naturals' tops at z: `whites` naturals from `start`
    up, each octave's sharps where a keyboard has them (the C-D-E group's two and the F-G-A-B group's three
    spread evenly over their naturals), standing `lift` over the naturals, their fronts sloped."""
    first = NAMES.index(start)
    for i in range(whites):
        x = x0 + (i + 0.5) * W
        box((W - 0.0011, L, 0.02), (x, y0 + L / 2, z - 0.01), m=white_m, bevel=0.0011)
    yb, zb, zt = y0 + L - BL, z - 0.004, z + lift
    prof = [(yb, zb), (y0 + L, zb), (y0 + L, zt), (yb + 0.0075, zt), (yb + 0.0015, zt - 0.006)]
    for i in range(whites - 1):
        n = NAMES[(first + i) % 7]
        if n in SHARPS:
            c = x0 + (i - NAMES.index(n)) * W + SHARPS[n] * W
            side_shape(prof, c - 0.0063, c + 0.0063, black_m, 'sharp', bevel=0.0016)
    return x0 + whites * W


def knob(x, y, z, r, h, body_m, mark_m, skirt_m=None, turn=0.0, segs=40):
    """A knob on a face at height z: its body turned slightly narrower to its top, a pointer line across
    its top at `turn` degrees from straight up the panel, and a wider skirt under it if it has one."""
    zz = z
    if skirt_m:
        lathe([(r * 1.28, 0.0), (r * 1.3, 0.0012), (r * 1.22, 0.0028), (r * 1.02, 0.0032), (0.0, 0.0032)], skirt_m,
              segments=segs, loc=(x, y, z), name='skirt')
        zz = z + 0.003
    # (a ring just inside the top's edge keeps its face flat in the shading, not starred toward the centre)
    lathe([(r, 0.0), (r, h * 0.12), (r * 0.95, h * 0.88), (r * 0.9, h * 0.98), (r * 0.82, h), (r * 0.76, h),
           (r * 0.3, h), (0.0, h)], body_m, segments=segs, loc=(x, y, zz), name='knob')
    a = R(turn)
    box((max(0.0014, r * 0.2), r * 0.9, 0.0008), (x + math.sin(a) * r * 0.4, y + math.cos(a) * r * 0.4, zz + h), (0, 0, -a), mark_m)


def button(x, y, z, w, d, h, m, bevel=0.0012):
    box((w, d, h), (x, y, z + h / 2), m=m, bevel=bevel)


def led(x, y, z, r, lit, on, off):
    cyl(r, 0.0016, (x, y, z + 0.0008), m=on if lit else off, verts=16)


def lit_mat(name, color, strength=6.0):
    m = mat(name, srgb(color), rough=0.3, emission=srgb(color))
    m.node_tree.nodes['Principled BSDF'].inputs['Emission Strength'].default_value = strength
    return m


def wheel(x, y, z, r, w, m, mark=None):
    """A pitch or mod wheel turning front to back, its centre at (x, y, z), ribbed round its rim."""
    cyl(r, w, (x, y, z), (0, R(90), 0), m, verts=64)
    for k in range(40):
        a = R(k * 9)
        box((w * 0.92, 0.0016, 0.0016), (x, y + math.sin(a) * r, z + math.cos(a) * r), (a, 0, 0), m)
    if mark:
        # (the pitch wheel's centre line, set into its rim)
        box((w * 0.5, 0.0014, 0.0012), (x, y, z + r + 0.0002), m=mark)


def toggle(x, y, z, up, chrome, m_nut):
    """A bat-handle toggle switch on a face at height z: its nut, its bushing, the lever thrown up or down the panel."""
    cyl(0.005, 0.0018, (x, y, z + 0.0009), m=m_nut, verts=6)
    cyl(0.0032, 0.005, (x, y, z + 0.0025), m=chrome, verts=24)
    a = R(24 if up else -24)
    tip = (x, y + math.sin(a) * 0.014, z + 0.005 + math.cos(a) * 0.014)
    tube([(x, y, z + 0.005), ((x + tip[0]) / 2, (y + tip[1]) / 2, (z + 0.005 + tip[2]) / 2), tip], 1.0, chrome,
         taper=[0.0014, 0.0017, 0.0022], name='lever')
    sphere(0.0022, tip, chrome)


def knurled(m, flutes=36, strength=0.35):
    """Fine ridges round a turned part's side (its own centre the axis), as a knob's grip has; its top left smooth."""
    nt = m.node_tree
    tc = nt.nodes.new('ShaderNodeTexCoord')
    grad = nt.nodes.new('ShaderNodeTexGradient')
    grad.gradient_type = 'RADIAL'
    nt.links.new(tc.outputs['Object'], grad.inputs['Vector'])
    mul = nt.nodes.new('ShaderNodeMath')
    mul.operation = 'MULTIPLY'
    mul.inputs[1].default_value = 2 * math.pi * flutes
    nt.links.new(grad.outputs['Fac'], mul.inputs[0])
    sin = nt.nodes.new('ShaderNodeMath')
    sin.operation = 'SINE'
    nt.links.new(mul.outputs[0], sin.inputs[0])
    # (only where the surface faces sideways: its own normal's height near nought)
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(tc.outputs['Normal'], sep.inputs['Vector'])
    ab = nt.nodes.new('ShaderNodeMath')
    ab.operation = 'ABSOLUTE'
    nt.links.new(sep.outputs['Z'], ab.inputs[0])
    side = nt.nodes.new('ShaderNodeMath')
    side.operation = 'LESS_THAN'
    side.inputs[1].default_value = 0.5
    nt.links.new(ab.outputs[0], side.inputs[0])
    masked = nt.nodes.new('ShaderNodeMath')
    masked.operation = 'MULTIPLY'
    nt.links.new(sin.outputs[0], masked.inputs[0])
    nt.links.new(side.outputs[0], masked.inputs[1])
    bump = nt.nodes.new('ShaderNodeBump')
    bump.inputs['Strength'].default_value = strength
    bump.inputs['Distance'].default_value = 0.0004
    nt.links.new(masked.outputs[0], bump.inputs['Height'])
    nt.links.new(bump.outputs['Normal'], nt.nodes['Principled BSDF'].inputs['Normal'])
    return m


def digits(x0, y, z, shown, h, m, pitch=None):
    """Seven-segment digits from x0 along x on a face at height z, `h` tall; `shown` a string of digits (or spaces)."""
    w = h * 0.55
    t = h * 0.13
    pitch = pitch or w * 1.45
    segs = {'a': (0, h / 2, w, t), 'g': (0, 0, w, t), 'd': (0, -h / 2, w, t), 'f': (-w / 2, h / 4, t, h / 2),
            'b': (w / 2, h / 4, t, h / 2), 'e': (-w / 2, -h / 4, t, h / 2), 'c': (w / 2, -h / 4, t, h / 2)}
    lit = {'0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc', '5': 'afgcd', '6': 'afgedc',
           '7': 'abc', '8': 'abcdefg', '9': 'abcdfg', ' ': ''}
    for i, ch in enumerate(shown):
        for k in lit[ch]:
            sx, sy, sw, sh = segs[k]
            box((sw, sh, 0.0003), (x0 + i * pitch + sx, y + sy, z), m=m)


def luminance(hexstr):
    r, g, b = srgb(hexstr)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def lights(T, k=1.0, s=1.0):
    """A soft studio round `T` (`s` scales the distances, `k` the power): a warm key high at the front left,
    a broad soft light over the camera, a cool fill from the right, a rim low behind (out of a flat panel's
    reflection, which would turn a dark one grey) and a little from straight above."""
    tx, ty, tz = T
    bpy.context.scene.world.node_tree.nodes['Background'].inputs[1].default_value = 0.2
    q = k * s * s
    area('soft', (tx - 0.3 * s, ty - 1.4 * s, tz + 1.6 * s), T, 110 * q, 1.6 * s)
    area('key', (tx - 1.9 * s, ty - 1.2 * s, tz + 1.9 * s), T, 150 * q, 1.8 * s, (1.0, 0.95, 0.88))
    area('fill', (tx + 2.0 * s, ty - 1.6 * s, tz + 0.9 * s), T, 55 * q, 2.0 * s, (0.85, 0.9, 1.0))
    area('rim', (tx + 0.8 * s, ty + 2.6 * s, tz + 0.5 * s), T, 150 * q, 1.4 * s)
    area('top', (tx, ty + 0.3 * s, tz + 2.6 * s), T, 60 * q, 1.6 * s)


# ---- the polysynth ----

def poly_synth(panel='#2a2b2e', accent='#ff8a2a', ink='#d9d9d9'):
    """An analog polysynth, 61 keys, from measured front views of real ones (0.99 m wide, 0.40 m deep, 0.13 m
    at its back): wooden end cheeks, a sheet-metal case in `panel`, the knobs (their caps in `ink`) in boxed
    sections over a nearly flat panel, oscillators, mixer, filter, envelopes and effects from left to right,
    a programmer's row along its front with a three-digit display, and the pitch and mod wheels in a well
    left of the keys."""
    light_panel = luminance(panel) > 0.25
    case = mat('case', srgb(panel), rough=0.78, spec=0.2)
    add_bump(case, scale=1800, strength=0.04)
    # (the outline's own x runs along the case's depth: the grain along it)
    walnut = I.wood('cheeks', '#7a4a2a', '#5a341c', scale=5, axis='X', coat=0.08, rough=0.55)
    legend = mat('legend', srgb('#2a2a2a' if light_panel else '#d6d6d2'), rough=0.6)
    acc = mat('accent', srgb(accent), rough=0.45)
    glow = lit_mat('led', accent, 8.0)
    dim = mat('led off', srgb('#2a1c14' if not light_panel else '#4a3a30'), rough=0.35, coat=0.4)
    cap = knurled(mat('cap', srgb(ink), rough=0.42, coat=0.1))
    mark = mat('mark', srgb('#111111' if luminance(ink) > 0.25 else '#e8e6e0'), rough=0.5)
    skirt = mat('skirt', srgb('#121314'), rough=0.45, coat=0.1)
    btn = mat('button', srgb('#3a3b3e' if not light_panel else '#5a5754'), rough=0.42, coat=0.1)
    felt = mat('felt', srgb('#200809'), rough=0.95)
    dark = mat('well', srgb('#060606'), rough=0.8)
    whites = mat('whites', srgb('#f3f1ea'), rough=0.3, coat=0.3)
    sharps = mat('sharps', srgb('#09090a'), rough=0.22, coat=0.0, spec=0.4)

    XI, XO = 0.4715, 0.4935        # the cheeks' inner and outer faces
    # the end cheeks: full depth, square at the back, easing down over the keys' ends to the front
    cheek = [(-0.2, 0.0), (0.2, 0.0), (0.2, 0.128), (-0.02, 0.128)] + [
        (-0.02 - 0.15 * t, 0.128 - 0.04 * t * t * (3 - 2 * t)) for t in (0.2, 0.4, 0.6, 0.8)] + [
        (-0.17, 0.088)] + arc(-0.185, 0.073, 0.015, 90, 180, 5)[1:]
    for s in (-1, 1):
        side_shape(cheek, min(s * XI, s * XO), max(s * XI, s * XO), walnut, 'cheek', bevel=0.004)
    # the case: its bottom, the front rail under the keys, the key bed, the rear rail
    box((2 * XI, 0.4, 0.012), (0, 0.0, 0.014), m=case, bevel=0.002)
    box((2 * XI, 0.012, 0.044), (0, -0.194, 0.03), m=case, bevel=0.003)
    box((2 * XI, 0.15, 0.004), (0, -0.115, 0.048), m=dark)
    box((2 * XI, 0.016, 0.125), (0, 0.192, 0.0625), m=case, bevel=0.003)
    # the keys: 61, C to C, from just right of the wheels
    k0 = -XI + 0.087
    keyboard(k0, -0.198, 0.072, 36, 'C', whites, sharps)
    # the strip behind the keys: a felt under its edge, its front face with the accent line, its top sloping up to the panel
    box((2 * XI, 0.006, 0.016), (0, -0.054, 0.08), m=felt)
    side_shape([(-0.06, 0.086), (0.0, 0.086), (0.0, 0.104), (-0.006, 0.1045), (-0.06, 0.0935)], -XI, XI, case, 'strip', bevel=0.0015)
    box((2 * XI, 0.0012, 0.0022), (0, -0.0606, 0.0905), m=acc)
    # the wheels' well left of the keys: its plate, the slots, the pitch and mod wheels, two octave buttons
    box((0.085, 0.135, 0.012), (-XI + 0.0425, -0.126, 0.056), m=case, bevel=0.002)
    for x in (-XI + 0.026, -XI + 0.058):
        box((0.019, 0.07, 0.002), (x, -0.13, 0.0612), m=dark)
        wheel(x, -0.13, 0.05, 0.03, 0.0135, mat('wheel', srgb('#18181a'), rough=0.55), mark=legend if x < -XI + 0.04 else None)
    for x in (-XI + 0.026, -XI + 0.058):
        button(x, -0.077, 0.062, 0.016, 0.01, 0.003, btn)
        led(x, -0.0685, 0.062, 0.0011, x > -XI + 0.04, glow, dim)

    def face():
        # the panel itself, then its printing: section boxes, scale dots, the programmer's frame
        box((2 * XI, 0.19, 0.01), (0, 0.095, -0.005), m=case, bevel=0.0015)
        marks = []
        knobs = []          # (x, y, radius, turn)
        buttons = []        # (x, y, lit)
        sections = [(-XI + 0.008, -0.387), (-0.381, -0.24), (-0.234, 0.0), (0.006, 0.084), (0.09, 0.212),
                    (0.218, 0.39), (0.396, XI - 0.008)]
        for x0, x1 in sections:
            marks += box_outline(x0, 0.053, x1, 0.185, 0.0007)
            marks.append(rect(x0, 0.179, x1, 0.185))
        rows = (0.158, 0.117, 0.076)
        turns = iter([20, -40, 75, -110, 0, 35, 60, -20, 130, -75, 10, 45, -60, 100, -30, 15, 90, -130, 50, 0,
                      -90, 25, 140, -15, 70, -45, 30, 115, -100, 5, 55, -140, 40, -25, 85, -65, 120, 10, -50, 65,
                      -5, 95, -120, 35, 80, -35, 20, -85, 125, 0, 45, -15])
        # the master: volume, tune, glide
        for y in rows:
            knobs.append((-0.426, y, 0.0105 if y > 0.15 else 0.0085, next(turns)))
        # the modulation: two columns of three
        for x in (-0.345, -0.277):
            for y in rows:
                knobs.append((x, y, 0.0085, next(turns)))
        # the two oscillators a row each, their shared shaping under them
        for y in rows:
            for i, x in enumerate((-0.205, -0.15, -0.095, -0.04)):
                knobs.append((x, y, 0.0095 if (i == 0 and y > 0.1) else 0.0085, next(turns)))
        # the mixer's three levels
        for y in rows:
            knobs.append((0.045, y, 0.0085, next(turns)))
        # the filter: the cutoff, the resonance, envelope amount and key tracking beside it, a drive under it
        knobs += [(0.128, 0.132, 0.0165, 35), (0.128, 0.076, 0.0085, -50)]
        for y in rows:
            knobs.append((0.186, y, 0.0085, next(turns)))
        # two envelopes, four knobs each, their velocity amounts under them
        for y in rows:
            for x in ((0.244, 0.288, 0.332, 0.368) if y > 0.1 else (0.244, 0.288)):
                knobs.append((x, y, 0.0085, next(turns)))
        buttons += [(0.332, 0.076, True), (0.368, 0.076, False)]
        # the effects: three knobs, one over another
        for y in rows:
            knobs.append((0.43, y, 0.0085, next(turns)))
        for x, y, r, t in knobs:
            knob(x, y, 0.0, r, 0.0135 if r < 0.014 else 0.017, cap, mark, skirt, t)
            marks += scale_dots(x, y, r * 1.3 + 0.0032, 11)
        # screws along the panel's front and back edges
        for x in (-0.44, -0.15, 0.15, 0.44):
            for y in (0.006, 0.188):
                cyl(0.0021, 0.0012, (x, y, 0.0006), m=skirt, verts=16)
        # the front row: the modulation's and the oscillators' wave buttons, then the programmer
        buttons += [(-0.426, 0.031, False), (-0.345, 0.031, True), (-0.277, 0.031, False)]
        buttons += [(x, 0.031, x < -0.18) for x in (-0.205, -0.15, -0.095, -0.04)]
        marks += box_outline(0.006, 0.014, XI - 0.008, 0.047, 0.0007)
        box((0.05, 0.022, 0.002), (0.04, 0.031, 0.001), m=mat('display', srgb('#090807'), rough=0.15, coat=0.6))
        # (the program number, lit in the accent)
        digits(0.026, 0.031, 0.0021, '128', 0.013, glow, pitch=0.0125)
        for i in range(8):
            buttons.append((0.1 + i * 0.044, 0.031, i == 2))
        for x, y, on in buttons:
            button(x, y, 0.0, 0.017, 0.011, 0.0035, btn)
            led(x, y + 0.0105, 0.0, 0.0011, on, glow, dim)
        prints(marks, 0.0002, legend, 'legend')

    # (the panel nearly flat, rising a little toward the back)
    frame((0, -0.002, 0.1042), (R(5), 0, 0), face)
    # rubber feet under the case
    for x in (-0.44, 0.44):
        for y in (-0.17, 0.17):
            cyl(0.012, 0.008, (x, y, 0.004), m=mat('foot', srgb('#0a0a0a'), rough=0.8), verts=24)

    lights((0.0, 0.0, 0.07))
    camera((-0.8, -1.48, 0.95), (0.03, 0.0, 0.045), lens=52)


# ---- the mono synth ----

def mono_synth():
    """An analog mono synth, its proportions from measured photos of real ones (0.74 m wide, 0.40 m deep, 44
    keys, F to C) but its case our own: one powder-coated metal shell in a warm dark grey whose top folds up
    behind the keys into a panel sloping toward the player at 28 degrees, between end cheeks of black
    anodised aluminium. On the panel, boxed in amber rules: two oscillators, the mixer, the filter with its
    big cutoff knob, two envelopes and the output, with knurled aluminium knobs and chrome toggles. Left of
    the keys the pitch and mod wheels sit in a small black panel of their own."""
    shell = mat('powder coat', srgb('#2b2826'), rough=0.78, spec=0.2)
    add_bump(shell, scale=2600, strength=0.08)
    cheek_m = mat('black aluminium', srgb('#161618'), metallic=0.85, rough=0.38)
    module = mat('wheel panel', srgb('#141415'), rough=0.5, spec=0.3)
    amber = mat('amber', srgb('#e2953a'), rough=0.5)
    legend = mat('legend', srgb('#d6d0c4'), rough=0.6)
    alu = knurled(mat('aluminium', srgb('#cdd1d4'), metallic=1.0, rough=0.3), flutes=40, strength=0.45)
    black = mat('pointer', srgb('#0d0d0e'), rough=0.5)
    chrome = I.CHROME
    whites = mat('whites', srgb('#f2efe6'), rough=0.3, coat=0.3)
    sharps = mat('sharps', srgb('#09090a'), rough=0.22, coat=0.0, spec=0.4)
    felt = mat('felt', srgb('#200809'), rough=0.95)
    dark = mat('slot', srgb('#060606'), rough=0.8)
    glow = lit_mat('led', '#ffa030', 9.0)
    dim = mat('led off', srgb('#3a2414'), rough=0.3, coat=0.4)

    XI, XO = 0.357, 0.371
    slope = R(28)
    S = (-0.052, 0.1)                       # the panel's foot, just behind the keys
    E = (S[0] + 0.205 * math.cos(slope), S[1] + 0.205 * math.sin(slope))
    # the shell: the lip under the keys, the key bed, the step up behind the keys (over the keys' ends),
    # the sloping panel, a short flat top rounded over to the back
    prof = [(-0.2, 0.006), (0.195, 0.006), (0.195, 0.178)] + arc(0.177, 0.178, 0.018, 0, 90, 5)[1:] + [
        E, S, (S[0], 0.095), (-0.035, 0.095), (-0.035, 0.058), (-0.194, 0.058), (-0.2, 0.052)]
    side_shape(prof, -XI, XI, shell, 'shell', bevel=0.002)
    # the end cheeks, a little proud of the shell all round, over the keys' ends
    off = 0.008
    top = [(E[0] + off * math.sin(slope), E[1] + off * math.cos(slope)), (S[0] + off * math.sin(slope) - 0.004, S[1] + off * math.cos(slope) - 0.002)]
    cheek = [(-0.202, 0.0), (0.2, 0.0), (0.2, 0.184)] + arc(0.18, 0.184, 0.02, 0, 90, 5)[1:] + top + [
        (-0.07, 0.094), (-0.188, 0.091)] + arc(-0.19, 0.079, 0.012, 80, 180, 5)[1:]
    for s_ in (-1, 1):
        side_shape(cheek, min(s_ * XI, s_ * XO), max(s_ * XI, s_ * XO), cheek_m, 'cheek', bevel=0.003)
    # the keys: 44, F to C, a felt under the step's edge and along the lip
    keyboard(-XI + 0.097, -0.193, 0.082, 26, 'F', whites, sharps)
    box((2 * XI, 0.005, 0.012), (0, -0.048, 0.089), m=felt)
    box((0.613, 0.006, 0.003), (-XI + 0.097 + 0.3065, -0.19, 0.0595), m=felt)
    # the wheels' own panel left of the keys: its black bezel, four screws, the wheels in their slots,
    # two octave keys with their LEDs behind them
    wx = -XI + 0.0475
    box((0.087, 0.134, 0.028), (wx, -0.123, 0.072), m=module, bevel=0.003)
    for dx in (-0.036, 0.036):
        for dy in (-0.058, 0.058):
            cyl(0.0022, 0.001, (wx + dx, -0.123 + dy, 0.0865), m=chrome, verts=16)
    for x, mk in ((wx - 0.0165, True), (wx + 0.0165, False)):
        box((0.019, 0.07, 0.001), (x, -0.14, 0.0863), m=dark)
        wheel(x, -0.14, 0.072, 0.028, 0.0135, mat('wheel', srgb('#1e1e1f'), rough=0.55), mark=amber if mk else None)
    for x, lit in ((wx - 0.0165, False), (wx + 0.0165, True)):
        button(x, -0.083, 0.086, 0.016, 0.009, 0.003, mat('key grey', srgb('#5a5856'), rough=0.42))
        led(x, -0.072, 0.086, 0.0011, lit, glow, dim)

    def face():
        """The sloping panel: x across, y up it from its foot, z off it."""
        marks = []
        rows = (0.15, 0.1, 0.05)
        # the sections' boxes in amber, a tab at each one's top left
        for x0, x1 in ((-0.343, -0.108), (-0.1, -0.002), (0.006, 0.148), (0.156, 0.288), (0.296, 0.343)):
            marks += box_outline(x0, 0.022, x1, 0.188, 0.0012)
            marks.append(rect(x0, 0.181, x0 + 0.028, 0.188))
        prints(marks, 0.0003, amber, 'sections')
        marks = []
        knobs = []
        # two oscillators, a row each: octave, tune, wave, pulse width; under them glide and the modulation's rate
        for j, y in enumerate(rows[:2]):
            for i, x in enumerate((-0.312, -0.255, -0.197, -0.14)):
                knobs.append((x, y, 0.0135 if i == 1 else 0.0112, (-45, 20, 90, -100, 60, -30, 130, 10)[j * 4 + i]))
        knobs += [(-0.197, rows[2], 0.0112, -70), (-0.14, rows[2], 0.0112, 40)]
        # the mixer: both oscillators and the noise
        knobs += [(-0.069, y, 0.0108, t) for y, t in zip(rows, (100, 60, -120))]
        # the filter: the cutoff, resonance and envelope amount beside it, the drive under them
        knobs += [(0.05, 0.128, 0.0205, 25), (0.115, rows[0], 0.0112, -50), (0.115, rows[1], 0.0112, 75),
                  (0.115, rows[2], 0.0112, -15)]
        # two envelopes, attack decay sustain release a row each
        for j, y in enumerate(rows[:2]):
            for i, x in enumerate((0.174, 0.206, 0.238, 0.27)):
                knobs.append((x, y, 0.0094, (-130, 10, 95, -40, -110, 35, 120, -20)[j * 4 + i]))
        # the output's volume
        knobs.append((0.3195, rows[0], 0.0142, 70))
        for x, y, r, t in knobs:
            knob(x, y, 0.0, r, 0.016 if r < 0.015 else 0.019, alu, black, None, t, segs=48)
            marks += scale_dots(x, y, r + 0.0042, 11, 0.0005)
        # chrome toggles: the oscillators' sync and range, the mixer's on/offs, the filter's mode, the envelopes' loop and gate
        for x, y, up in ((-0.312, rows[2], True), (-0.255, rows[2], False), (-0.03, rows[0], True), (-0.03, rows[1], True),
                         (-0.03, rows[2], False), (0.032, rows[2], True), (0.19, rows[2], False), (0.254, rows[2], True)):
            toggle(x, y, 0.0, up, chrome, module)
        # the output's phones socket, the power toggle and its LED
        cyl(0.0062, 0.003, (0.3195, rows[1], 0.0015), m=chrome, verts=32)
        cyl(0.0034, 0.0032, (0.3195, rows[1], 0.0018), m=dark, verts=24)
        toggle(0.3125, rows[2], 0.0, True, chrome, module)
        led(0.331, rows[2], 0.0, 0.0018, True, glow, dim)
        # screws at the panel's corners
        for x in (-0.35, 0.35):
            for y in (0.01, 0.197):
                cyl(0.0022, 0.0012, (x, y, 0.0006), m=chrome, verts=16)
        prints(marks, 0.0002, legend, 'legend')

    frame((0, S[0], S[1]), (slope, 0, 0), face)
    for x in (-0.33, 0.33):
        for y in (-0.17, 0.17):
            cyl(0.011, 0.006, (x, y, 0.003), m=mat('foot', srgb('#0a0a0a'), rough=0.8), verts=24)
    lights((0.0, 0.0, 0.1), s=0.85)
    camera((-0.56, -1.13, 0.74), (0.035, 0.005, 0.085), lens=50)


# ---- the digital keyboard ----

def fader(x, y, z, length, pos, cap_m, slot_m):
    """A slider in its slot along y on a face at height z, its cap `pos` of the way up."""
    box((0.0035, length, 0.0006), (x, y, z + 0.0003), m=slot_m)
    yc = y - length / 2 + pos * length
    box((0.011, 0.007, 0.007), (x, yc, z + 0.0035), m=cap_m, bevel=0.0015)
    box((0.0095, 0.0012, 0.0005), (x, yc, z + 0.0072), m=slot_m)


def fm_synth():
    """A digital keyboard on an X stand, from measured photos of a real one (1.0 m wide, 0.33 m deep, 0.1 m
    high) on its stand: a flat charcoal case between two end caps, 61 keys, C to C, the pitch and mod
    wheels on a lower deck left of them; behind the keys a step up to a sloping strip of flat membrane
    buttons with a small backlit display, the volume and data sliders at its left, a flat deck behind it.
    The stand: two steel bars crossed on a pivot, a padded arm under the keyboard at the top of each and a
    foot at the bottom, each across the keyboard's depth."""
    body = mat('case', srgb('#26272a'), rough=0.6, spec=0.25)
    add_bump(body, scale=1600, strength=0.05)
    deck = mat('deck', srgb('#1d1e20'), rough=0.55, spec=0.25)
    endcap = mat('end caps', srgb('#141415'), rough=0.45, coat=0.1)
    legend = mat('legend', srgb('#bdb9b0'), rough=0.6)
    membrane = mat('membrane', srgb('#b9b4a9'), rough=0.45, coat=0.25)
    rust = mat('membrane red', srgb('#b0533a'), rough=0.45, coat=0.25)
    slate = mat('membrane dark', srgb('#5d6166'), rough=0.45, coat=0.25)
    lcd = lit_mat('lcd', '#b6d46a', 1.6)
    cell = mat('lcd cell', srgb('#7a9a40'), rough=0.4)
    slot = mat('slot', srgb('#050505'), rough=0.8)
    whites = mat('whites', srgb('#f1efe8'), rough=0.3, coat=0.3)
    sharps = mat('sharps', srgb('#09090a'), rough=0.22, coat=0.0, spec=0.4)
    dark = mat('well', srgb('#060606'), rough=0.8)
    steel = mat('stand', srgb('#111213'), metallic=0.6, rough=0.4)
    rubber = mat('rubber', srgb('#0c0c0c'), rough=0.85)
    Z = 0.655                      # the case's underside, on the stand's arms (set for playing seated)
    XI, XO = 0.488, 0.5
    # the end caps, their tops rounded down to the front
    cap = [(-0.165, 0.0), (0.165, 0.0), (0.165, 0.098)] + arc(0.14, 0.073, 0.025, 90, 30, 4)[1:] + [
        (-0.03, 0.088), (-0.13, 0.072)] + arc(-0.145, 0.057, 0.02, 60, 180, 6)[1:]
    for s_ in (-1, 1):
        side_shape([(y, z + Z) for y, z in cap], min(s_ * XI, s_ * XO), max(s_ * XI, s_ * XO), endcap, 'end cap', bevel=0.003)
    # the case: its bottom and front rail, the key bed, the wheels' deck, the step behind the keys,
    # the sloping strip, the flat deck at the back
    box((2 * XI, 0.33, 0.03), (0, 0.0, Z + 0.015), m=body, bevel=0.002)
    box((2 * XI, 0.012, 0.022), (0, -0.159, Z + 0.035), m=body, bevel=0.003)
    box((2 * XI, 0.14, 0.004), (0, -0.09, Z + 0.032), m=dark)
    box((0.092, 0.135, 0.03), (-XI + 0.046, -0.097, Z + 0.035), m=body, bevel=0.003)
    side_shape([(-0.032, Z + 0.03), (0.062, Z + 0.03), (0.062, Z + 0.094), (-0.026, Z + 0.088), (-0.032, Z + 0.083)],
               -XI, XI, body, 'strip', bevel=0.002)
    side_shape([(0.06, Z + 0.03), (0.165, Z + 0.03), (0.165, Z + 0.096), (0.062, Z + 0.096)], -XI, XI, deck, 'deck', bevel=0.002)
    # the keys: 61, C to C
    k0 = -XI + 0.094
    keyboard(k0, -0.166, Z + 0.067, 36, 'C', whites, sharps, L=0.145, BL=0.09)
    box((2 * XI, 0.004, 0.012), (0, -0.03, Z + 0.075), m=mat('felt', srgb('#1a0c0c'), rough=0.95))
    # the wheels, side by side in their slots
    for x, mk in ((-XI + 0.03, True), (-XI + 0.062, False)):
        box((0.02, 0.07, 0.001), (x, -0.1, Z + 0.0503), m=dark)
        wheel(x, -0.1, Z + 0.037, 0.028, 0.014, mat('wheel', srgb('#141415'), rough=0.6), mark=legend if mk else None)

    def strip():
        """The membrane strip's face, x across, y up it, z off it."""
        marks = []
        # the volume and data sliders at its left, the data entry's two buttons beside them
        fader(-0.44, 0.045, 0.0, 0.05, 0.75, membrane, slot)
        fader(-0.4, 0.045, 0.0, 0.05, 0.4, membrane, slot)
        marks += box_outline(-0.462, 0.012, -0.32, 0.08, 0.0006)
        for i in range(2):
            box((0.018, 0.011, 0.0012), (-0.37 + i * 0.024, 0.03, 0.0006), m=slate, bevel=0.0005)
        # the function buttons, two rows of four, one in red
        for j, y in enumerate((0.055, 0.03)):
            for i in range(4):
                x = -0.29 + i * 0.026
                box((0.019, 0.011, 0.0012), (x, y, 0.0006), m=rust if (i, j) == (0, 0) else membrane, bevel=0.0005)
                marks.append(rect(x - 0.0095, y + 0.008, x + 0.0095, y + 0.0092))
        # the display: its bezel, the lit glass, its two rows of character cells
        box((0.1, 0.032, 0.002), (-0.1, 0.045, 0.001), m=slot, bevel=0.0008)
        box((0.088, 0.021, 0.0006), (-0.1, 0.045, 0.0021), m=lcd)
        for j, y in enumerate((0.0495, 0.0405)):
            for i in range(16):
                if (j, i) in ((0, 3), (0, 9), (1, 0), (1, 15)) or (j == 0 and i > 12):
                    continue
                box((0.0042, 0.0072, 0.0002), (-0.1395 + i * 0.00527, y, 0.0025), m=cell)
        # the voice buttons: two rows of twelve, numbered by printed rules
        for j, y in enumerate((0.055, 0.03)):
            for i in range(12):
                x = 0.0 + i * 0.033 + (0.012 if i >= 6 else 0.0)
                box((0.024, 0.011, 0.0012), (x, y, 0.0006), m=membrane, bevel=0.0005)
                marks.append(rect(x - 0.012, y + 0.008, x + 0.012, y + 0.0092))
        marks += box_outline(-0.018, 0.012, 0.403, 0.08, 0.0006)
        prints(marks, 0.0002, legend, 'legend')

    # (the strip rises toward the back at about four degrees)
    frame((0, -0.0265, Z + 0.0881), (math.atan2(0.006, 0.0885), 0, 0), strip)
    # the flat deck: a slot for memory cards at its right, a rule along its front
    box((0.12, 0.012, 0.002), (0.38, 0.12, Z + 0.096), m=slot, bevel=0.0006)
    prints([line(-0.46, 0.075, 0.46, 0.075, 0.0007)], Z + 0.0962, legend, 'deck rule')
    # feet under the case's ends, clear of the stand's arms it rests on
    for x in (-0.45, 0.45):
        for y in (-0.13, 0.13):
            cyl(0.012, 0.004, (x, y, Z - 0.002), m=rubber, verts=24)

    # the X stand: two flat bars crossed on a pivot bolt, a padded arm across the top of each, a foot across the bottom
    A, top, bot = 0.3, Z - 0.0165, 0.022
    for sgn, y in ((1, -0.018), (-1, 0.018)):
        p0, p1 = (-sgn * A, y, bot + 0.01), (sgn * A, y, top - 0.012)
        d = Vector(p1) - Vector(p0)
        box((0.022, 0.03, d.length), tuple((Vector(p0) + Vector(p1)) / 2),
            Vector((0, 0, 1)).rotation_difference(d).to_euler(), steel, bevel=0.003)
    for y in (-0.034, 0.034):
        cyl(0.012, 0.006, (0, y, (top + bot) / 2), (R(90), 0, 0), steel, verts=32)
    cyl(0.004, 0.08, (0, 0, (top + bot) / 2), (R(90), 0, 0), steel, verts=16)
    lathe([(0.0, 0.0), (0.02, 0.0), (0.022, 0.006), (0.02, 0.016), (0.012, 0.02), (0.0, 0.021)], rubber,
          loc=(0, -0.04, (top + bot) / 2), rot=(R(90), 0, 0), name='knob')
    for x, z, half, r in ((-A, top, 0.19, 0.0125), (A, top, 0.19, 0.0125), (-A, bot, 0.24, 0.0125), (A, bot, 0.24, 0.0125)):
        cyl(r, 2 * half, (x, 0, z), (R(90), 0, 0), steel, verts=32)
        for s_ in (-1, 1):
            if z > 0.5:
                # (the arms' padded sleeves the keyboard rests on)
                cyl(r + 0.004, 0.1, (x, s_ * (half - 0.05), z), (R(90), 0, 0), rubber, verts=32)
            else:
                cyl(r + 0.003, 0.03, (x, s_ * (half - 0.012), z), (R(90), 0, 0), rubber, verts=32)
    lights((0.0, 0.0, 0.5), s=1.2)
    camera((1.29, -2.11, 2.11), (0.0, 0.0, 0.36), lens=50)


# ---- the drum machine ----

def drum_machine():
    """A drum machine, from measured photos of real ones (0.48 m wide, 0.30 m deep, a wedge 45 mm high at the
    front and 85 mm at the back, its face sloping toward the player between two end caps): along the front
    the start and record keys at its left, the sixteen step keys, each with its LED, in four groups of four,
    and a tap key at its right; over them a row of mode keys and two small knobs; behind those a column of
    knobs for each voice (level, tune, decay), and in the corner at the right the display, the tempo knob
    and the master volume."""
    case = mat('case', srgb('#1e1f22'), rough=0.65, spec=0.22)
    add_bump(case, scale=1600, strength=0.05)
    endcap = mat('end caps', srgb('#121314'), rough=0.42, coat=0.15)
    legend = mat('legend', srgb('#cfcbc2'), rough=0.6)
    amber = mat('rule', srgb('#e09a3a'), rough=0.5)
    keycap = mat('step keys', srgb('#d4cfc4'), rough=0.4, coat=0.2)
    keydark = mat('mode keys', srgb('#5a5d62'), rough=0.42, coat=0.15)
    start_m = mat('start key', srgb('#c8bfa6'), rough=0.4, coat=0.2)
    rec_m = mat('record key', srgb('#b4473a'), rough=0.4, coat=0.2)
    body = knurled(mat('knob', srgb('#101011'), rough=0.38, coat=0.2), flutes=24, strength=0.4)
    pointer = mat('pointer', srgb('#efe9dc'), rough=0.5)
    glow = lit_mat('led', '#ff9a2a', 9.0)
    red = lit_mat('digits', '#ff3a24', 7.0)
    dim = mat('led off', srgb('#3a2414'), rough=0.3, coat=0.4)
    window = mat('window', srgb('#0a0606'), rough=0.12, coat=0.6)

    D, H0, H1 = 0.3, 0.045, 0.085
    XI, XO = 0.228, 0.24
    slope = math.atan2(H1 - H0, D)
    # the case's wedge between its end caps, the caps a little proud of its face and rounded at the front
    side_shape([(-D / 2, 0.004), (D / 2, 0.004), (D / 2, H1), (-D / 2, H0)], -XI, XI, case, 'case', bevel=0.002)
    cap = [(-D / 2, 0.0), (D / 2, 0.0), (D / 2, H1 + 0.004)] + [(-D / 2 + 0.012, H0 + 0.004 + 0.0012)] + arc(
        -D / 2 + 0.012, H0 - 0.008, 0.012, 85, 180, 5)[1:]
    for s_ in (-1, 1):
        side_shape(cap, min(s_ * XI, s_ * XO), max(s_ * XI, s_ * XO), endcap, 'end cap', bevel=0.003)

    def face():
        """The sloping face: x across, y up it from its front edge, z off it."""
        marks = []
        zb = 0.0
        # start and record at the front's left, the tap key at its right
        box((0.03, 0.026, 0.008), (-0.193, 0.044, zb + 0.004), m=start_m, bevel=0.002)
        box((0.03, 0.016, 0.007), (-0.193, 0.08, zb + 0.0035), m=rec_m, bevel=0.002)
        box((0.024, 0.03, 0.008), (0.2, 0.05, zb + 0.004), m=keydark, bevel=0.002)
        # the sixteen steps: a key each, its LED over it, a rule under each group of four
        x0, p = -0.158, 0.0205
        for i in range(16):
            x = x0 + i * p + (i // 4) * 0.005
            box((0.0168, 0.022, 0.0075), (x, 0.042, zb + 0.00375), m=keycap, bevel=0.0018)
            led(x, 0.064, zb, 0.0015, i in (0, 4, 8, 10, 12), glow, dim)
            if i % 4 == 0:
                marks.append(rect(x - 0.0085, 0.0245, x + p * 3 + 0.0085, 0.0262))
            marks += [dot(x, 0.0745, 0.0006, 6)]
        prints(marks, zb + 0.0002, amber, 'rules')
        marks = [rect(-0.215, 0.093, 0.215, 0.0942)]
        # a row of eight mode keys with their LEDs, then the swing and accent knobs
        for i in range(8):
            x = -0.19 + i * 0.026
            box((0.016, 0.01, 0.005), (x, 0.124, 0.0025), m=keydark, bevel=0.0012)
            led(x, 0.137, 0.0, 0.0012, i in (1, 5), glow, dim)
            marks.append(rect(x - 0.008, 0.113, x + 0.008, 0.1142))
        for x, t in ((0.05, -30), (0.095, 60)):
            knob(x, 0.128, 0.0, 0.0085, 0.013, body, pointer, None, t, segs=40)
            marks += scale_dots(x, 0.128, 0.012, 11, 0.0005)
        # the voices: nine columns of knobs, level at the top, tune and decay under it where the voice has them
        rows = (0.27, 0.228, 0.186)
        has = [3, 3, 2, 3, 3, 2, 2, 3, 3]
        turns = iter([-40, 30, 80, 20, -60, 110, 0, 45, -90, 60, -20, 30, 100, -45, 15, 70, -110, 40, -10,
                      90, 25, -70, 50, 120, -30, 10, 65, -100, 35, 75, -55])
        for c in range(9):
            x = -0.2 + c * 0.036
            for k in range(has[c]):
                r = 0.0096 if k == 0 else 0.008
                knob(x, rows[k], 0.0, r, 0.014, body, pointer, None, next(turns), segs=40)
                marks += scale_dots(x, rows[k], r + 0.0035, 11, 0.0005)
            if c:
                marks.append(rect(x - 0.0182, 0.166, x - 0.0174, 0.288))
            marks.append(rect(x - 0.014, 0.292, x + 0.014, 0.2945))
        # the master corner at the right: the display, the tempo knob under it and the volume beside that
        marks.append(rect(0.1188, 0.166, 0.1196, 0.288))
        box((0.07, 0.026, 0.0015), (0.172, 0.265, 0.00075), m=window, bevel=0.0006)
        digits(0.1525, 0.265, 0.0016, '1240', 0.013, red, pitch=0.0118)
        knob(0.15, 0.2, 0.0, 0.017, 0.017, body, pointer, None, 40, segs=48)
        marks += scale_dots(0.15, 0.2, 0.0225, 15, 0.0006)
        knob(0.203, 0.2, 0.0, 0.0115, 0.015, body, pointer, None, 100, segs=48)
        marks += scale_dots(0.203, 0.2, 0.0165, 11, 0.0006)
        prints(marks, 0.0002, legend, 'legend')

    frame((0, -D / 2, H0), (slope, 0, 0), face)
    for x in (-0.2, 0.2):
        for y in (-0.12, 0.12):
            cyl(0.01, 0.004, (x, y, 0.002), m=mat('foot', srgb('#0a0a0a'), rough=0.8), verts=24)
    lights((0.0, 0.0, 0.05), s=0.45)
    camera((-0.29, -0.7, 0.55), (0.0, 0.005, 0.035), lens=50)


# ---- scenes ----

SCENES = {
    'poly-dark': lambda: poly_synth('#2a2b2e', '#ff8a2a', '#d9d9d9'),
    'poly-silver': lambda: poly_synth('#3a4048', '#bcd6f2', '#e6e9ec'),
    'poly-light': lambda: poly_synth('#c9c6bf', '#d8602a', '#2a2a2a'),
    'poly-black': lambda: poly_synth('#0e0f10', '#e0a040', '#d9d4c8'),
    'mono-synth': mono_synth,
    'fm-synth': fm_synth,
    'drum-machine': drum_machine,
}

if __name__ == '__main__':
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    name, out = argv[0], argv[1]
    samples = int(argv[2]) if len(argv) > 2 else None
    reset()
    I.common_materials()
    floor_catcher()
    SCENES[name]()
    render(out, samples=samples)
