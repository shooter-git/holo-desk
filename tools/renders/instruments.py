# The instruments' pictures for their windows' stage, modelled from primitives and rendered.
# blender -b -P instruments.py -- NAME OUT.webp [samples]   (NAME: one of SCENES below)
#
# Each is placed as a player would find it: a keyboard's low notes to the player's left (ours, seen
# from the player's side), a guitar strung right-handed, a glockenspiel's sharps in the row behind.
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(__file__))
from common import (add_bump, area, box, camera, cone, cyl, floor_catcher, keyboard, lathe, mat, outline, render,
                    reset, rod, sphere, srgb, studio, torus, tube)

R = math.radians


# ---- materials ----

def wood(name, light, dark, scale=3.0, rough=0.45, coat=0.4, axis='X'):
    """Wood: its grain as bands along `axis`, wavering, between a light and a dark tone."""
    m = mat(name, srgb(light), rough=rough, coat=coat)
    nt = m.node_tree
    tc = nt.nodes.new('ShaderNodeTexCoord')
    mp = nt.nodes.new('ShaderNodeMapping')
    # (the grain runs along the axis: squeeze the other two)
    mp.inputs['Scale'].default_value = (0.15, 6.0, 6.0) if axis == 'X' else (6.0, 0.15, 6.0) if axis == 'Y' else (6.0, 6.0, 0.15)
    nt.links.new(tc.outputs['Object'], mp.inputs['Vector'])
    wave = nt.nodes.new('ShaderNodeTexWave')
    wave.wave_type = 'BANDS'
    wave.inputs['Scale'].default_value = scale
    wave.inputs['Distortion'].default_value = 6
    wave.inputs['Detail'].default_value = 4
    nt.links.new(mp.outputs['Vector'], wave.inputs['Vector'])
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].color = (*srgb(dark), 1)
    ramp.color_ramp.elements[1].color = (*srgb(light), 1)
    nt.links.new(wave.outputs['Fac'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], nt.nodes['Principled BSDF'].inputs['Base Color'])
    return m


def tolex(color='#1c1c1c'):
    m = mat('tolex', srgb(color), rough=0.75)
    return add_bump(m, scale=700, strength=0.25)


CHROME = None
BLACK = None
IVORY = None
EBONY = None


def common_materials():
    global CHROME, BLACK, IVORY, EBONY
    CHROME = mat('chrome', srgb('#f2f4f6'), metallic=1.0, rough=0.07)
    BLACK = mat('black', srgb('#121212'), rough=0.4, coat=0.3)
    IVORY = mat('ivory', srgb('#f2ede2'), rough=0.32, coat=0.3)
    EBONY = mat('ebony', srgb('#0a0a0a'), rough=0.45, coat=0.15, spec=0.3)


def knob_row(x0, y, z, n, step, r, m, cap=None, tilt=0.0):
    for i in range(n):
        k = cyl(r, r * 0.9, (x0 + i * step, y, z + r * 0.45), (tilt, 0, 0), m, verts=32)
        if cap:
            cyl(r * 0.35, 0.002, (x0 + i * step, y - math.sin(tilt) * r * 0.9, z + r * 0.9), (tilt, 0, 0), cap, verts=16)


def text(body, loc, size, m, rot=(R(90), 0, 0), align='CENTER'):
    bpy.ops.object.text_add(location=loc, rotation=rot)
    t = bpy.context.object
    t.data.body = body
    t.data.align_x = align
    t.data.size = size
    t.data.extrude = 0.0004
    t.data.materials.append(m)
    return t


# ---- keyboards ----

def electric_piano(body='#1d1d1d', top='#262626', shell='tolex'):
    """A stage electric piano on four splayed chrome legs, its sustain pedal on the floor."""
    case = tolex(body) if shell == 'tolex' else wood('case', top, body, axis='X', coat=0.12) if shell == 'wood' else mat('shell', srgb(body), rough=0.45, coat=0.15)
    lid = tolex(top) if shell == 'tolex' else case if shell == 'wood' else mat('lid', srgb(top), rough=0.42, coat=0.15)
    # the case: its body, its lid rounded at the front, the keybed's cheeks
    box((1.16, 0.56, 0.16), (0, 0.06, 0.70), m=case, bevel=0.03)
    box((1.16, 0.4, 0.05), (0, 0.14, 0.80), m=lid, bevel=0.024)
    for x in (-0.555, 0.555):
        box((0.05, 0.3, 0.1), (x, -0.08, 0.72), m=lid, bevel=0.02)
    # the name rail in chrome, its two knobs at the left
    box((1.06, 0.03, 0.035), (0, -0.03, 0.775), m=CHROME, bevel=0.006)
    for x in (-0.46, -0.41):
        cyl(0.012, 0.014, (x, -0.048, 0.775), (R(90), 0, 0), BLACK, verts=24)
    # 73 keys: 43 white from E
    keyboard(-0.505, -0.22, 0.72, 1.01, 43, IVORY, EBONY, start='E', depth=0.17)
    box((1.06, 0.02, 0.025), (0, -0.23, 0.70), m=case, bevel=0.006)
    # legs, splayed, and the pedal with its cable
    for x, y, dx, dy in ((-0.5, -0.12, -0.06, -0.06), (0.5, -0.12, 0.06, -0.06), (-0.5, 0.25, -0.06, 0.06), (0.5, 0.25, 0.06, 0.06)):
        rod((x, y, 0.62), (x + dx, y + dy, 0.01), 0.016, CHROME)
    box((0.1, 0.22, 0.03), (0.02, -0.42, 0.02), (R(6), 0, 0), BLACK, bevel=0.01)
    tube([(0.02, 0.1, 0.62), (0.03, -0.05, 0.3), (0.0, -0.25, 0.05), (0.02, -0.33, 0.03)], 0.004, BLACK)
    studio((0, 0, 0.6))
    camera((0.75, -3.4, 1.85), (0, 0.02, 0.52), lens=50)


def organ():
    """A console organ: its key desk with two stepped manuals, the drawbars behind them, a walnut cabinet, a pedalboard."""
    walnut = wood('walnut', '#6e4024', '#3a1e0e', scale=4, axis='X', coat=0.15)
    # the cabinet: sides, the front under the key desk, the back above it, the top over all
    for x in (-0.63, 0.63):
        box((0.05, 0.66, 1.02), (x, 0.08, 0.61), m=walnut, bevel=0.01)
    box((1.21, 0.03, 0.5), (0, -0.22, 0.37), m=walnut, bevel=0.006)
    box((1.21, 0.26, 0.44), (0, 0.28, 0.9), m=walnut)
    box((1.33, 0.7, 0.05), (0, 0.07, 1.14), m=walnut, bevel=0.014)
    # the key desk and its two manuals, the upper a step back and up; reverse-colored preset keys at their left
    box((1.21, 0.4, 0.03), (0, -0.04, 0.665), m=walnut)
    for y, z in ((-0.23, 0.705), (-0.08, 0.785)):
        keyboard(-0.42, y, z, 0.84, 36, IVORY, EBONY, start='C', depth=0.14)
        if z > 0.75:
            box((1.21, 0.15, 0.08), (0, y + 0.07, 0.72), m=walnut)
        for k in range(12):
            box((0.0105, 0.09, 0.02), (-0.56 + k * 0.0115, y + 0.045, z), m=IVORY if k in (1, 3, 6, 8, 10) else EBONY, bevel=0.001)
    # the drawbars: two sets of nine in a dark panel behind the upper manual, pulled out as registrations have them
    box((1.1, 0.03, 0.15), (0, 0.13, 0.9), (R(-15), 0, 0), BLACK, bevel=0.004)
    colors = ['#5a2e1a', '#5a2e1a', '#efe8da', '#efe8da', '#111111', '#efe8da', '#111111', '#111111', '#efe8da']
    sets = ([8, 8, 8, 0, 0, 0, 0, 0, 0], [8, 3, 8, 0, 0, 0, 0, 0, 4])
    for x0, pulls in ((-0.42, sets[0]), (0.07, sets[1])):
        for i in range(9):
            x = x0 + i * 0.038
            out = 0.012 + pulls[i] * 0.007
            rod((x, 0.12, 0.9), (x, 0.12 - out, 0.9 + out * 0.27), 0.0035, CHROME)
            cyl(0.0105, 0.024, (x, 0.11 - out, 0.902 + out * 0.27), (R(75), 0, 0), mat(f'bar{x0}{i}', srgb(colors[i]), rough=0.3, coat=0.5), verts=24)
    # the music rest on top, the legs, the pedalboard
    box((0.6, 0.02, 0.18), (0, 0.26, 1.26), (R(-12), 0, 0), walnut, bevel=0.006)
    for x in (-0.6, 0.6):
        for y in (-0.2, 0.36):
            cyl(0.03, 0.12, (x, y, 0.06), m=walnut, verts=24)
    box((1.0, 0.5, 0.04), (0, -0.42, 0.04), m=walnut, bevel=0.01)
    for i in range(13):
        box((0.045, 0.42, 0.035), (-0.42 + i * 0.07, -0.44, 0.075), m=mat('pedal', srgb('#c8a878'), rough=0.5), bevel=0.006)
    for i in (0, 1, 3, 4, 5, 7, 8, 10, 11):
        box((0.03, 0.16, 0.04), (-0.385 + i * 0.07, -0.27, 0.11), m=EBONY, bevel=0.006)
    studio((0, 0.0, 0.6), key=420)
    camera((0.85, -4.1, 1.95), (0, -0.12, 0.6), lens=50)


def mono_synth():
    """An analog mono synth: wooden cheeks, its front panel tipped up behind the keys, big knobs set square
    into it in three sections, pitch and mod wheels left of a three-octave keyboard."""
    walnut = wood('cheeks', '#8a5530', '#4a2a14', scale=4, axis='Y', coat=0.0, rough=0.6)
    panel = mat('panel', srgb('#111112'), rough=0.75, coat=0.0, spec=0.2)
    black_keys = mat('sharps', srgb('#080808'), rough=0.6, coat=0.05, spec=0.25)
    legend = mat('legend', srgb('#e8e2d4'), rough=0.6)
    for x in (-0.43, 0.43):
        o = outline([(0, 0), (0.42, 0), (0.42, 0.07), (0.32, 0.3), (0.12, 0.32), (0, 0.12)], -0.02, 0.02, walnut, 'cheek', 0.006)
        o.rotation_euler = (R(90), 0, R(90))
        o.location = (x, -0.2, 0.0)
    # the key bed: wheels at the left, then the keys (37, from C)
    box((0.84, 0.24, 0.06), (0, -0.08, 0.03), m=panel, bevel=0.004)
    keyboard(-0.3, -0.2, 0.07, 0.71, 22, IVORY, black_keys, start='C', depth=0.15)
    box((0.1, 0.16, 0.02), (-0.36, -0.12, 0.065), m=panel, bevel=0.004)
    for x in (-0.385, -0.335):
        w = cyl(0.03, 0.016, (x, -0.12, 0.072), (0, R(90), 0), mat('wheel', srgb('#1c1c1c'), rough=0.6), verts=48)
        for k in range(18):
            a2 = R(k * 20)
            box((0.017, 0.0025, 0.004), (x, -0.12 + math.sin(a2) * 0.03, 0.072 + math.cos(a2) * 0.03), (a2, 0, 0), mat('rib', srgb('#2a2a2a'), rough=0.5))
    # the panel, tipped up toward the player, and where a point on it is: across (u) and up it (v)
    tilt = R(55)
    C = (0.0, 0.14, 0.17)
    up = (0.0, math.cos(tilt), math.sin(tilt))
    n = (0.0, -math.sin(tilt), math.cos(tilt))
    box((0.84, 0.26, 0.02), C, (tilt, 0, 0), panel, bevel=0.004)
    at = lambda u, v, h: (C[0] + u, C[1] + up[1] * v + n[1] * h, C[2] + up[2] * v + n[2] * h)
    # an orange stripe along its foot, section rules and a mark in white
    box((0.84, 0.01, 0.002), at(0, -0.118, 0.011), (tilt, 0, 0), mat('stripe', srgb('#d8542a'), rough=0.5))
    for x in (-0.13, 0.15):
        box((0.002, 0.2, 0.001), at(x, 0.0, 0.0105), (tilt, 0, 0), legend)
    for x0, x1 in ((-0.4, -0.14), (-0.12, 0.14), (0.16, 0.4)):
        box((x1 - x0, 0.0015, 0.001), at((x0 + x1) / 2, 0.105, 0.0105), (tilt, 0, 0), legend)
    bpy.ops.object.text_add(location=at(0.33, -0.1, 0.0107), rotation=(tilt, 0, 0))
    t = bpy.context.object
    t.data.body = 'HO[LO]'
    t.data.align_x = 'CENTER'
    t.data.size = 0.016
    t.data.materials.append(legend)
    # the knobs: a black skirt and a ribbed cap, a silver insert, each square to the panel
    cap = mat('knob', srgb('#161616'), rough=0.4, coat=0.2)
    insert = mat('insert', srgb('#c8ccd0'), metallic=1.0, rough=0.3)
    for row, v in enumerate((0.07, 0.01, -0.05)):
        for u in (-0.36, -0.29, -0.22, -0.08, -0.01, 0.06, 0.2, 0.27, 0.34):
            cyl(0.02, 0.006, at(u, v, 0.013), (tilt, 0, 0), cap, verts=48)
            k = cyl(0.015, 0.018, at(u, v, 0.022), (tilt, 0, 0), cap, verts=48)
            cyl(0.008, 0.002, at(u, v, 0.032), (tilt, 0, 0), insert, verts=32)
            # (the pointer line on its skirt, each at its own setting)
            a3 = R(-120 + ((row * 9 + int((u + 0.4) * 50)) * 37) % 240)
            box((0.0015, 0.01, 0.0012), at(u + math.sin(a3) * 0.016, v + math.cos(a3) * 0.016, 0.0165), (tilt, 0, 0), legend)
    studio((0, 0, 0.12), key=380, spread=0.6)
    camera((0.35, -1.75, 0.95), (0, 0.0, 0.1), lens=50)


def fm_synth():
    """A digital keyboard on its X stand: a brown-grey slab, membrane buttons in colors, a green display."""
    body = mat('body', srgb('#3a332c'), rough=0.45, coat=0.2)
    box((1.04, 0.34, 0.08), (0, 0.04, 0.84), m=body, bevel=0.01)
    keyboard(-0.49, -0.13, 0.85, 0.98, 36, IVORY, EBONY, start='C', depth=0.15)
    box((0.3, 0.07, 0.004), (-0.3, 0.12, 0.881), m=mat('lcd', srgb('#88d070'), rough=0.3, emission=srgb('#5aa040')))
    for i, c in enumerate(['#d8402a', '#e08a2a', '#2aa0a0', '#d8402a', '#e0b02a', '#efe8da', '#efe8da', '#efe8da']):
        box((0.032, 0.03, 0.006), (0.0 + i * 0.045, 0.12, 0.882), m=mat(f'm{i}', srgb(c), rough=0.4), bevel=0.003)
    for i in range(2):
        box((0.012, 0.08, 0.01), (0.42 + i * 0.04, 0.1, 0.882), m=BLACK, bevel=0.003)
    # the X stand
    for a in (1, -1):
        rod((-0.32 * a, -0.18, 0.02), (0.32 * a, -0.18, 0.8), 0.014, BLACK)
        rod((-0.32 * a, 0.22, 0.02), (0.32 * a, 0.22, 0.8), 0.014, BLACK)
    for x in (-0.32, 0.32):
        rod((x, -0.18, 0.8), (x, 0.22, 0.8), 0.012, BLACK)
    studio((0, 0, 0.6))
    camera((0.7, -3.3, 1.9), (0, 0.02, 0.55), lens=50)


def poly_synth(panel='#2a2b2e', accent='#ff8a2a', ink='#d9d9d9'):
    """A polysynth: a long slab with wooden end cheeks, sliders and knobs on its panel, a small screen, five octaves."""
    walnut = wood('cheeks', '#7a4a2a', '#3e2212', scale=4, axis='Y')
    # (matte: seen this low, any sheen would mirror the room and turn a black panel silver)
    pm = mat('panel', srgb(panel), rough=0.8, coat=0.0, spec=0.15)
    for x in (-0.56, 0.56):
        box((0.04, 0.44, 0.13), (x, 0.02, 0.065), m=walnut, bevel=0.008)
    # the panel behind the keys, the key bed in front of it lower down
    box((1.08, 0.24, 0.1), (0, 0.12, 0.05), m=pm, bevel=0.006)
    box((1.08, 0.2, 0.04), (0, -0.1, 0.02), m=pm, bevel=0.004)
    box((1.08, 0.004, 0.003), (0, 0.002, 0.1), m=mat('accent', srgb(accent), rough=0.4))
    keyboard(-0.52, -0.19, 0.05, 1.04, 36, IVORY, EBONY, start='C', depth=0.17)
    # the screen, its wave lit in the accent
    box((0.16, 0.08, 0.004), (-0.4, 0.12, 0.1), m=mat('screen', srgb('#0c0e0d'), rough=0.2))
    trace = [(-0.47 + i * 0.007, 0.12 + 0.025 * math.sin(i * 0.55), 0.1025) for i in range(20)]
    tube(trace, 0.0012, mat('trace', srgb(accent), emission=srgb(accent)))
    # sliders, then knobs in two rows
    cap = mat('slider', srgb(ink), rough=0.35)
    for i in range(12):
        x = -0.27 + i * 0.03
        box((0.004, 0.08, 0.002), (x, 0.12, 0.101), m=mat('slot', srgb('#050505'), rough=0.8))
        box((0.016, 0.01, 0.012), (x, 0.09 + (i * 7 % 6) * 0.01, 0.107), m=cap, bevel=0.002)
    for row in range(2):
        for i in range(9):
            cyl(0.012, 0.016, (0.13 + i * 0.042, 0.1 + row * 0.05, 0.108), m=BLACK, verts=24)
            cyl(0.0025, 0.002, (0.13 + i * 0.042, 0.092 + row * 0.05, 0.117), m=cap, verts=12)
    studio((0, 0, 0.08), key=300, fill=90, spread=0.7)
    camera((0.42, -2.15, 1.0), (0, 0.02, 0.06), lens=50)


def harmonium():
    """A harmonium as it's played on the floor: keys toward the player, stops along its front, its bellows at the back."""
    teak = wood('teak', '#7a4822', '#3e220e', scale=5, axis='X', coat=0.12)
    box((0.72, 0.36, 0.2), (0, 0.04, 0.1), m=teak, bevel=0.008)
    keyboard(-0.3, -0.12, 0.205, 0.6, 22, IVORY, EBONY, start='C', depth=0.12)
    box((0.66, 0.02, 0.04), (0, -0.135, 0.2), m=teak)
    # the stops on the front, the drone knobs
    for i in range(9):
        cyl(0.012, 0.03, (-0.26 + i * 0.065, -0.15, 0.1), (R(90), 0, 0), IVORY, verts=24)
    # the bellows behind: its folds
    fold = mat('bellows', srgb('#2a1a12'), rough=0.7)
    for i in range(6):
        box((0.7, 0.02, 0.17), (0, 0.24 + i * 0.022, 0.12 + i * 0.006), (R(-8 + i * 3), 0, 0), fold, bevel=0.004)
    box((0.72, 0.02, 0.19), (0, 0.38, 0.14), (R(10), 0, 0), teak, bevel=0.006)
    box((0.05, 0.03, 0.06), (-0.25, 0.4, 0.24), m=mat('strap', srgb('#3a2a1a'), rough=0.8), bevel=0.01)
    studio((0, 0.08, 0.1), key=380, spread=0.55)
    camera((0.35, -1.35, 0.95), (0, 0.06, 0.1), lens=50)


def drum_machine():
    """A drum machine: a dark case sloped toward the player, its sixteen steps along the front, knobs above."""
    body = mat('case', srgb('#1e1f22'), rough=0.55, coat=0.05)
    o = outline([(0, 0), (0.32, 0), (0.32, 0.07), (0.02, 0.04)], -0.27, 0.27, body, 'case', 0.006)
    o.rotation_euler = (R(90), 0, R(90))
    o.location = (0, -0.14, 0.0)
    tilt = math.atan2(0.03, 0.3)
    lit = mat('step lit', srgb('#ffb347'), rough=0.3, emission=srgb('#ff8a1a'))
    for i in range(16):
        on = i in (0, 4, 6, 8, 12, 14)
        c = ['#c8c2b4', '#d07a2a', '#c8c2b4', '#d07a2a'][i // 4]
        x = -0.24 + i * 0.032
        box((0.026, 0.026, 0.008), (x, -0.105, 0.045 + 0.004), (tilt, 0, 0), mat(f's{i}', srgb(c), rough=0.35), bevel=0.003)
        sphere(0.0035, (x, -0.085, 0.05), lit if on else mat('led off', srgb('#3a1a0a'), rough=0.4))
    for row in range(2):
        for i in range(11):
            cyl(0.009, 0.012, (-0.23 + i * 0.046, -0.02 + row * 0.07, 0.058 + row * 0.006), (tilt, 0, 0), BLACK, verts=24)
            cyl(0.0022, 0.002, (-0.23 + i * 0.046, -0.024 + row * 0.07, 0.065 + row * 0.006), (tilt, 0, 0), CHROME, verts=12)
    box((0.08, 0.03, 0.004), (0.18, 0.12, 0.072), (tilt, 0, 0), mat('led', srgb('#ff3a2a'), emission=srgb('#ff2a1a')))
    studio((0, 0, 0.04), spread=0.35)
    camera((0.25, -1.1, 0.62), (0, 0.0, 0.03), lens=50)


# ---- strings ----

def bout(widths, height, n=90):
    """A body's outline from its half-widths up its height: (t, half-width) points, joined by a smooth
    spline (Catmull-Rom) and mirrored left and right."""
    def w(t):
        pts = widths
        for k in range(len(pts) - 1):
            (t1, w1), (t2, w2) = pts[k], pts[k + 1]
            if t1 <= t <= t2:
                w0 = pts[k - 1][1] if k > 0 else w1
                w3 = pts[k + 2][1] if k + 2 < len(pts) else w2
                u = (t - t1) / (t2 - t1)
                return max(0.0, 0.5 * ((2 * w1) + (-w0 + w2) * u + (2 * w0 - 5 * w1 + 4 * w2 - w3) * u * u + (-w0 + 3 * w1 - 3 * w2 + w3) * u ** 3))
        return 0.0
    right = [(w(i / n), i / n * height) for i in range(n + 1)]
    left = [(-x, y) for x, y in reversed(right)]
    return right + left[1:-1]


def upright(o, base_z, y=0.0):
    """Stands a flat outline (drawn in x, y, thick in z) up: its height up, its front toward us."""
    o.rotation_euler = (R(90), 0, 0)
    o.location = (0, y, base_z)
    return o


def string_set(xs_bottom, xs_top, z0, z1, y, radii, m):
    for xb, xt, r in zip(xs_bottom, xs_top, radii):
        rod((xb, y, z0), (xt, y, z1), r, m)


def guitar_stand(neck_z, body_z, back=0.16):
    """An A-frame stand behind the instrument: two legs and a third behind them up to the yoke under the neck,
    arms reaching forward under the body to its padded cradle."""
    m = mat('stand', srgb('#141414'), rough=0.5)
    rubber = mat('rubber', srgb('#2a2a2a'), rough=0.8)
    top = (0, back - 0.02, neck_z)
    for sx in (-1, 1):
        rod((sx * 0.2, back, 0.0), top, 0.008, m)
        rod((sx * 0.15, back - 0.02, body_z + 0.02), (sx * 0.15, -0.06, body_z + 0.02), 0.008, m)
        cyl(0.012, 0.06, (sx * 0.15, -0.04, body_z + 0.03), (R(90), 0, 0), rubber, verts=16)
    rod((0, back + 0.3, 0.0), (0, back, neck_z * 0.62), 0.008, m)
    rod(top, (0, -0.03, neck_z), 0.008, m)
    torus(0.028, 0.006, (0, -0.0, neck_z), (R(90), 0, 0), rubber)


def guitar():
    """An acoustic guitar on its stand, strung right-handed: its low E on our left, the pickguard on its treble side."""
    spruce = wood('top', '#e8c48a', '#d4a868', scale=12, axis='Y', coat=0.6, rough=0.3)
    sides = wood('sides', '#7a3a1a', '#3a1608', scale=6, axis='X', coat=0.6, rough=0.3)
    rosewood = mat('fretboard', srgb('#2a160c'), rough=0.4)
    steel = mat('strings', srgb('#d8d4cc'), metallic=1.0, rough=0.3)
    H, T, Z0 = 0.5, 0.1, 0.12
    shape = bout([(0, 0.0), (0.03, 0.13), (0.12, 0.19), (0.25, 0.2), (0.45, 0.15), (0.55, 0.125), (0.7, 0.14), (0.85, 0.145), (0.95, 0.11), (1, 0)], H)
    upright(outline(shape, 0, T - 0.006, sides, 'sides', bevel=0.012), Z0, T)
    upright(outline(shape, 0, 0.006, spruce, 'top', bevel=0.004), Z0, 0.006)
    # the sound hole and its rosette, the bridge, the pickguard on the treble side (our right)
    cyl(0.048, 0.003, (0, -0.0075, Z0 + 0.31), (R(90), 0, 0), mat('hole', srgb('#0a0604'), rough=0.9))
    torus(0.058, 0.004, (0, -0.0075, Z0 + 0.31), (R(90), 0, 0), mat('rosette', srgb('#3a2414'), rough=0.5))
    box((0.16, 0.012, 0.03), (0, -0.01, Z0 + 0.12), m=rosewood, bevel=0.004)
    guard = outline([(0.0, 0.0), (0.05, -0.01), (0.09, 0.02), (0.08, 0.08), (0.03, 0.1)], 0, 0.002, mat('guard', srgb('#2a1408'), rough=0.3, coat=0.5), 'guard', bevel=0)
    guard.rotation_euler = (R(90), 0, 0)
    guard.location = (0.035, -0.008, Z0 + 0.2)
    # the neck: fretboard and frets, the headstock and its six tuners
    box((0.05, 0.02, 0.45), (0, -0.02, Z0 + H + 0.12), m=mat('neck', srgb('#5a2a10'), rough=0.4), bevel=0.008)
    box((0.048, 0.006, 0.44), (0, -0.032, Z0 + H + 0.08), m=rosewood, bevel=0.002)
    for k in range(14):
        z = Z0 + H - 0.12 + 0.44 * (1 - 0.94 ** k) / (1 - 0.94 ** 14) * 1.0
        box((0.048, 0.003, 0.0015), (0, -0.036, Z0 + H + 0.3 - (z - Z0 - H + 0.12)), m=CHROME)
    box((0.075, 0.018, 0.17), (0, -0.015, Z0 + H + 0.43), m=mat('head', srgb('#1a0c06'), rough=0.3, coat=0.6), bevel=0.01)
    for k in range(3):
        for sx in (-1, 1):
            cyl(0.006, 0.04, (sx * 0.055, -0.01, Z0 + H + 0.39 + k * 0.04), (0, R(90), 0), CHROME, verts=16)
    # strings, low E on our left (thickest) to high E on our right
    string_set([-0.03 + i * 0.012 for i in range(6)], [-0.019 + i * 0.0076 for i in range(6)], Z0 + 0.12, Z0 + H + 0.36, -0.04, [0.0011, 0.001, 0.0009, 0.0007, 0.0005, 0.0004], steel)
    guitar_stand(Z0 + H + 0.18, Z0 + 0.01)
    studio((0, 0, 0.6), key=420)
    camera((0.55, -3.0, 0.95), (0.0, 0, 0.66), lens=50)


def bass_guitar():
    """An electric bass on its stand: an offset body, its four strings (the low E on our left), tuners in a line."""
    paint = mat('paint', srgb('#1c2f4a'), rough=0.2, coat=1.0)
    maple = wood('neck', '#e8c48a', '#d0a060', scale=8, axis='Z', coat=0.6, rough=0.3)
    steel = mat('strings', srgb('#d8d4cc'), metallic=1.0, rough=0.3)
    Z0, T = 0.12, 0.045
    body = [(-0.02, 0.0), (0.12, 0.02), (0.19, 0.1), (0.17, 0.2), (0.13, 0.26), (0.16, 0.34), (0.15, 0.42), (0.1, 0.44),
            (0.06, 0.36), (0.03, 0.33), (-0.04, 0.34), (-0.09, 0.4), (-0.13, 0.46), (-0.17, 0.45), (-0.16, 0.36), (-0.12, 0.27),
            (-0.17, 0.16), (-0.16, 0.06)]
    upright(outline(body, 0, T, paint, 'body', bevel=0.012), Z0, T)
    # (its pickguard the body's own shape, smaller, set round the strings)
    cx = sum(x for x, _ in body) / len(body)
    cy = sum(y for _, y in body) / len(body)
    guard = outline([(cx + (x - cx) * 0.72, cy + (y - cy) * 0.74) for x, y in body], 0, 0.002, mat('guard', srgb('#161616'), rough=0.3, coat=0.4), 'guard', bevel=0)
    upright(guard, Z0, -0.0005)
    box((0.07, 0.01, 0.025), (0.0, -0.005, Z0 + 0.22), m=BLACK, bevel=0.004)
    box((0.07, 0.01, 0.03), (0.0, -0.005, Z0 + 0.07), m=CHROME, bevel=0.004)
    for z in (0.1, 0.15):
        cyl(0.012, 0.015, (0.11, -0.01, Z0 + z), (R(90), 0, 0), CHROME, verts=24)
    # the neck to its headstock, frets, tuners in a line on our right
    box((0.045, 0.02, 0.86), (0, -0.01, Z0 + 0.74), m=maple, bevel=0.006)
    for k in range(20):
        box((0.045, 0.003, 0.0015), (0, -0.021, Z0 + 1.15 - 0.6 * (1 - 0.944 ** k) / (1 - 0.944 ** 20)), m=CHROME)
    box((0.07, 0.016, 0.19), (0.01, -0.008, Z0 + 1.26), m=maple, bevel=0.01)
    for k in range(4):
        cyl(0.008, 0.035, (0.055, -0.01, Z0 + 1.2 + k * 0.035), (0, R(90), 0), CHROME, verts=16)
    string_set([-0.016 + i * 0.0107 for i in range(4)], [-0.011 + i * 0.0073 for i in range(4)], Z0 + 0.07, Z0 + 1.16, -0.03, [0.0016, 0.0013, 0.001, 0.0008], steel)
    guitar_stand(Z0 + 0.62, Z0 + 0.01)
    studio((0, 0, 0.7), key=420)
    camera((0.65, -4.0, 1.05), (0.0, 0, 0.74), lens=50)


def koto():
    """A koto on the floor, its thirteen strings over their bridges set in a diagonal."""
    paulownia = wood('koto', '#b8834a', '#6a4220', scale=7, axis='X', coat=0.3)
    silk = mat('silk', srgb('#f4ead6'), rough=0.4)
    ji = mat('ji', srgb('#f2ede4'), rough=0.3, coat=0.4)
    L, W = 1.82, 0.25
    body = box((L, W, 0.06), (0, 0, 0.09), m=paulownia, bevel=0.03)
    for x in (-0.82, 0.78):
        box((0.06, W - 0.04, 0.06), (x, 0, 0.035), m=paulownia, bevel=0.01)
    box((0.06, W, 0.02), (-0.84, 0, 0.13), m=mat('end', srgb('#e8dcc6'), rough=0.4), bevel=0.004)
    box((0.06, W, 0.02), (0.84, 0, 0.13), m=mat('end2', srgb('#e8dcc6'), rough=0.4), bevel=0.004)
    for i in range(13):
        y = -0.1 + i * (0.2 / 12)
        rod((-0.84, y, 0.142), (0.84, y, 0.142), 0.0012, silk)
        x = 0.55 - i * 0.075
        cone(0.012, 0.004, 0.035, (x, y, 0.14), (0, 0, 0), ji, verts=12)
    studio((0, 0, 0.1), spread=0.75)
    camera((0.5, -2.2, 1.15), (0, 0.0, 0.06), lens=42)


# ---- winds ----

def pipes():
    """A wooden flute and a tin whistle crossed on the floor."""
    blackwood = wood('flute', '#5a2e14', '#2a1206', scale=10, axis='X', coat=0.6, rough=0.3)
    silver = mat('rings', srgb('#d8d2c4'), metallic=1.0, rough=0.2)
    f = cyl(0.014, 0.66, (0, 0, 0.016), (0, R(90), R(12)), blackwood, verts=32)
    for x in (-0.3, -0.12, 0.08, 0.3):
        cyl(0.0155, 0.012, (x * math.cos(R(12)), x * math.sin(R(12)), 0.016), (0, R(90), R(12)), silver, verts=32)
    for x in (-0.22, 0.0, 0.04, 0.08, 0.16, 0.2, 0.24):
        cyl(0.004, 0.006, (x * math.cos(R(12)), x * math.sin(R(12)) - 0.002, 0.03), m=mat('hole', srgb('#050302'), rough=0.9), verts=16)
    w = cyl(0.008, 0.3, (0.02, 0.01, 0.042), (0, R(90), R(-20)), mat('whistle', srgb('#c9ccd0'), metallic=1.0, rough=0.25), verts=32)
    cyl(0.0085, 0.07, (-0.12 * math.cos(R(20)) + 0.02, 0.12 * math.sin(R(20)) + 0.01, 0.042), (0, R(90), R(-20)), mat('head', srgb('#1d3a2a'), rough=0.3), verts=32)
    studio((0, 0, 0.02), spread=0.4)
    camera((0.2, -1.05, 0.62), (0.0, 0.0, 0.0), lens=50)


def brass_mat():
    m = mat('brass', srgb('#eac460'), metallic=1.0, rough=0.16)
    return m


def trumpet():
    """A B-flat trumpet in profile, mouthpiece to our left, laid out from a measured side view of a real
    one (in that picture's pixels, PX metres each: its bell 12.6 cm across). The bell section starts at
    the bell bow by the mouthpiece and runs back along the top, widening, to its flare; the leadpipe runs
    in front from the receiver past the valves to the main tuning slide under the bell, whose lower leg
    goes into the third valve. The first slide (its thumb saddle) reaches toward the mouthpiece, the
    third (its ring) toward the bell, the second is short, in front of the middle valve."""
    brass = brass_mat()
    silver = mat('silver', srgb('#e8e8e6'), metallic=1.0, rough=0.12)
    pearl = mat('pearl', srgb('#efe6d4'), rough=0.25, coat=0.6)
    felt = mat('felt', srgb('#18181a'), rough=0.8)
    S, X0, Y0, Z0 = 0.00034, 900, 546, 0.42

    def P(xp, yp, d=0.0):
        return ((xp - X0) * S, d, Z0 + (Y0 - yp) * S)

    def arc(cx, cy, R, a0, a1, d, n=18):
        """Points round an arc in the picture (degrees, 90 up), at depth d."""
        return [P(cx + R * math.cos(R_(a0 + (a1 - a0) * k / n)), cy - R * math.sin(R_(a0 + (a1 - a0) * k / n)), d) for k in range(n + 1)]

    R_ = math.radians
    FRONT, BACK = -0.016, 0.0166  # the leadpipe's plane (in front of the valves), the bell section's (behind)
    # the bell section: from the first valve back along the bottom, round the bell bow, then the flare
    bow = [P(702, 645, 0.004), P(684, 645, BACK), P(600, 645, BACK), P(470, 645, BACK)] + arc(414, 533.5, 111.5, 270, 90, BACK)
    tube(bow, 16 * S, brass, name='bell bow')
    profile = [(16, 414), (17, 650), (21, 850), (27, 1000), (30, 1100), (34, 1200), (39, 1300), (46, 1400), (50, 1450),
               (55, 1500), (66, 1560), (76, 1590), (92, 1620), (103, 1635), (119, 1650), (140, 1660), (163, 1670),
               (180, 1678), (186, 1683)]
    def shell(o):
        # (the lathe's 2 mm wall centred on its profile, which sits 1 mm in: its outside where the picture has it)
        o.modifiers['solid'].offset = 0.0
        return o

    shell(lathe([(r * S - 0.001, (x - 414) * S) for r, x in profile], brass, loc=P(414, 422, BACK), rot=(0, R_(90), 0), name='bell'))
    torus(184 * S, 3.5 * S, P(1683, 422, BACK), (0, R_(90), 0), brass)
    # the receiver and the mouthpiece in it
    shell(lathe([(r * S - 0.001, h * S) for r, h in [(19.5, 0), (19.5, 8), (18, 10), (18, 132), (16, 136), (15, 140)]],
                brass, loc=P(258, 477, FRONT), rot=(0, R_(90), 0), name='receiver'))
    shell(lathe([(r * S - 0.001, h * S) for r, h in [(11, 0), (11.5, 40), (12.5, 80), (13.5, 92), (16.5, 95), (16.5, 108),
                                                     (13.5, 112), (14, 118), (21, 124), (27.5, 132), (32, 143), (35, 156),
                                                     (37, 169), (38.5, 179), (38.5, 184), (36.5, 188), (32, 189),
                                                     (26, 187), (20, 181)]],
                silver, loc=P(262, 477, FRONT), rot=(0, R_(-90), 0), name='mouthpiece'))
    # the leadpipe to the main tuning slide, round its crook and back into the third valve
    crook = arc(1310, 527, 50, 90, 0, FRONT, 9) + arc(1310, 598, 50, 0, -90, FRONT, 9)
    # (its lower leg turns into the third valve through a round elbow, as wide as it stands in front of it)
    reach = -FRONT / S
    elbow = [P(842 + reach * (1 - math.sin(R_(t))), 648, FRONT * math.cos(R_(t))) for t in range(0, 91, 10)]
    lead = [P(392, 477, FRONT), P(600, 477, FRONT), P(970, 477, FRONT), P(1200, 477, FRONT)] + crook + [
        P(1200, 648, FRONT), P(1000, 648, FRONT)] + elbow
    taper = [0.9, 0.94, 1.0, 1.06] + [1.06] * len(crook) + [1.04, 1.0] + [1.0] * len(elbow)
    tube(lead, 16 * S, brass, taper=taper, name='leadpipe')
    for x, y in ((395, 477), (970, 477), (1245, 477), (1240, 648), (1000, 648)):
        cyl(18.5 * S, 7 * S, P(x, y, FRONT), (0, R_(90), 0), brass, verts=40)
    # the first slide, toward the mouthpiece, its legs one over the other, straight out of the first
    # valve's side (a ferrule where each leaves it); its thumb saddle
    MID = -0.002
    first = [P(702, 612, MID), P(640, 612, MID), P(540, 612, MID)] + arc(512, 642, 30, 90, 270, MID, 10) + [
        P(540, 672, MID), P(640, 672, MID), P(702, 672, MID)]
    tube(first, 17 * S, brass, name='first slide')
    for x in (545, 666):
        for y in (612, 672):
            cyl(19 * S, 7 * S, P(x, y, MID), (0, R_(90), 0), brass, verts=40)
    tube([P(598, 515, MID), P(604, 540, MID), P(606, 570, MID), P(616, 590, MID), P(630, 595, MID),
          P(644, 590, MID), P(654, 570, MID), P(656, 540, MID), P(662, 515, MID)], 0.0016, silver, name='saddle')
    # the second slide: a short U out of the middle valve, toward us and a little to the left, its
    # bend standing up between its legs
    lean = R_(40)
    u = (-math.sin(lean), -math.cos(lean))
    x2, (_, _, za), (_, _, zb) = (772 - X0) * S, P(0, 606), P(0, 664)
    zm, rc, reach2 = (za + zb) / 2, (za - zb) / 2, 0.021

    def along(k, z):
        # (dipping as it comes out, as a real one does)
        return (x2 + u[0] * k, u[1] * k, z - k * math.tan(R_(22)))

    bend = [along(reach2 + rc * math.cos(R_(a)), zm + rc * math.sin(R_(a))) for a in range(90, -91, -15)]
    tube([along(0, za), along(reach2 * 0.6, za)] + bend + [along(reach2 * 0.6, zb), along(0, zb)], 15 * S, brass, name='second slide')
    for z in (za, zb):
        cyl(17 * S, 6 * S, along(0.0118, z), (0, R_(90), math.atan2(u[1], u[0])), brass, verts=32)
    # the third slide, toward the bell, behind the tuning slide's lower leg; its finger ring
    third = [P(842, 590, MID), P(1000, 590, MID), P(1232, 590, MID)] + arc(1232, 609, 19, 90, -90, MID, 10) + [P(1232, 628, MID), P(842, 628, MID)]
    tube(third, 17 * S, brass, taper=[1.0] * 3 + [0.9] * 11 + [0.76] * 2, name='third slide')
    for x in (885, 1180):
        cyl(18.5 * S, 6 * S, P(x, 590, MID), (0, R_(90), 0), brass, verts=40)
    cyl(15 * S, 6 * S, P(878, 628, MID), (0, R_(90), 0), brass, verts=40)
    torus(31 * S, 4 * S, P(975, 537, MID), (R_(90), 0, 0), silver)
    box((22 * S, 8 * S, 6 * S), P(975, 572, MID), m=silver)
    # the valve casings: caps, a felt ring under each button, the stems and pearl buttons; the ports between
    for x in (702, 772, 842):
        cyl(30 * S, (725 - 437) * S, P(x, 581), m=brass, verts=48)
        cyl(32.5 * S, 30 * S, P(x, 421), m=brass, verts=48)
        cyl(29 * S, 4 * S, P(x, 404), m=felt, verts=48)
        cyl(31.5 * S, 8 * S, P(x, 441), m=brass, verts=48)
        cyl(31.5 * S, 14 * S, P(x, 538), m=brass, verts=48)
        cyl(32.5 * S, 22 * S, P(x, 737), m=brass, verts=48)
        cyl(8 * S, 40 * S, P(x, 384), m=silver, verts=20)
        cyl(26 * S, 20 * S, P(x, 355), m=brass, verts=48)
        cyl(21.5 * S, 4 * S, P(x, 344), m=pearl, verts=48)
    for x in (737, 807):
        for y in (568, 688):
            cyl(8 * S, 14 * S, P(x, y), (0, R_(90), 0), brass, verts=24)
            sphere(10.5 * S, P(x, y), brass)
    # the finger hook on the leadpipe past the third valve
    tube([P(910, 470, FRONT), P(906, 450, FRONT), P(904, 420, FRONT), P(906, 398, FRONT), P(918, 386, FRONT),
          P(934, 385, FRONT), P(942, 392, FRONT)], 0.0017, silver, name='hook')
    # braces: the bell bow's to the receiver, the bell's to the tuning slide, the slide's own rod
    tube([P(400, 466, -0.012), P(450, 452, -0.002), P(530, 440, 0.008), P(565, 436, 0.012)], 0.0015, brass, name='brace')
    tube([P(1185, 463, -0.012), P(1215, 445, 0.004), P(1300, 440, 0.012)], 0.0015, brass, name='bell brace')
    rod(P(1260, 494, FRONT), P(1260, 632, FRONT), 0.0012, silver)
    # the water keys: the tuning slide's, the third slide's
    tube([P(1352, 652, FRONT - 0.004), P(1378, 634, FRONT - 0.005), P(1398, 606, FRONT - 0.005), P(1410, 576, FRONT - 0.005)], 0.0014, silver, name='water key')
    cyl(9 * S, 10 * S, P(1350, 652, FRONT), (0, R_(45), 0), silver, verts=24)
    tube([P(1262, 625, MID - 0.006), P(1280, 600, MID - 0.006), P(1283, 578, MID - 0.006)], 0.0011, silver, name='slide key')
    area('soft', (0, -1.2, Z0 + 1.2), (0, 0, Z0), 160, 1.2)
    studio((0, 0, Z0), spread=0.45)
    camera((0.0, -1.62, Z0 + 0.085), (0.0, 0.0, Z0 + 0.003), lens=85)


def sax():
    """An alto saxophone, its keys to us, laid out from a measured front view of a real one (in that
    picture's pixels, K metres each). A conical body runs from the neck's socket down to a tight bow,
    and the bell section rises beside it to a flared bell turned up toward us. The neck curves up and
    over to the mouthpiece, its octave key along it. Down the front are the key cups, with pearls
    under the fingers; the rods run on its left, the palm and side keys sit on its right, and the low
    keys sit on the bell and the bow behind their guards."""
    from mathutils import Vector
    brass = brass_mat()
    pearl = mat('pearl', srgb('#efe6d4'), rough=0.25, coat=0.6)
    rubber = mat('mouthpiece', srgb('#141414'), rough=0.35, coat=0.3)
    cork = mat('cork', srgb('#b98a5e'), rough=0.85)
    cane = mat('reed', srgb('#d8c08a'), rough=0.6)
    roller = mat('roller', srgb('#1a1a1a'), rough=0.4, coat=0.3)
    K, X0, Y0, ZB = 0.000165, 1000, 4377, 0.04
    R_ = math.radians
    AX, RB = 945, 240  # the body's axis in the picture; the bow's radius

    def P(xp, yp, d=0.0):
        return Vector(((xp - X0) * K, d, ZB + (Y0 - yp) * K))

    def body_r(yp):
        t = max(0.0, min(1.0, (yp - 790) / (3850 - 790)))
        return 0.0148 + (0.0305 - 0.0148) * t

    def aim(v):
        """The rotation that turns +Z toward v."""
        return Vector((0, 0, 1)).rotation_difference(Vector(v).normalized()).to_euler()

    # the body, the bow and the bell section: one tube, wider all the way (open at the bell)
    ys = (790, 1400, 2200, 3000, 3600, 3850)
    path = [P(AX, y) for y in ys]
    radii = [body_r(y) for y in ys]
    for a in range(195, 346, 15):
        path.append(P(AX + RB + RB * math.cos(R_(a)), 3850 - RB * math.sin(R_(a))))
        radii.append(0.0305 + 0.006 * (a - 180) / 180)
    bell_dir = Vector((0.2, -0.42, 0.885)).normalized()
    E = P(AX + 2 * RB + 70, 2790, -0.014)
    path += [P(AX + 2 * RB, 3850), P(AX + 2 * RB + 15, 3450, -0.001), P(AX + 2 * RB + 40, 3080, -0.004), E - bell_dir * 0.03, E]
    radii += [0.0365, 0.038, 0.0395, 0.0412, 0.0418]
    body = tube([tuple(p) for p in path], 1.0, brass, taper=radii, name='body', resolution=48)
    body.data.use_fill_caps = False
    # the bell's flare and its rolled rim
    rot = aim(bell_dir)
    lathe([(0.0418, 0.0), (0.0428, 0.015), (0.0448, 0.03), (0.048, 0.043), (0.0525, 0.054), (0.0575, 0.0615),
           (0.0618, 0.066), (0.0635, 0.0672)], brass, loc=E, rot=rot, name='bell')
    torus(0.0628, 0.0024, E + bell_dir * 0.067, rot, brass)
    # the bow's ring, round body and bell section, and the brace between them
    torus(body_r(3780) + 0.0016, 0.0018, P(AX, 3780), m=brass)
    torus(0.0378, 0.0018, P(AX + 2 * RB + 2, 3780), m=brass)
    rod(P(AX + 150, 3330, 0.012), P(AX + 2 * RB - 200, 3330, 0.012), 0.004, brass)

    # the neck: up out of its socket, over to the left, a little back; its socket and clamp screw
    cyl(0.0168, 0.022, P(AX, 760), m=brass, verts=64)
    cyl(0.0176, 0.004, P(AX, 830), m=brass, verts=64)
    cyl(0.0035, 0.014, P(AX + 108, 745, -0.004), (0, R_(90), 0), brass, verts=24)
    neck_pts = [P(AX, 700), P(AX + 5, 560, 0.003), P(AX - 10, 420, 0.008), P(AX - 70, 300, 0.014),
                P(AX - 170, 225, 0.018), P(AX - 300, 190, 0.02), P(AX - 440, 168, 0.02)]
    neck_r = [0.0136, 0.0128, 0.0118, 0.0108, 0.0098, 0.009, 0.0085]
    tube([tuple(p) for p in neck_pts], 1.0, brass, taper=neck_r, name='neck', resolution=32)
    # its octave key along the outside of its curve, its pad on top, its ring by the socket
    lever = []
    for i in range(1, 6):
        t = (neck_pts[i + 1] - neck_pts[i - 1]).normalized()
        out = Vector((t.z, 0, -t.x)).normalized()
        lever.append(neck_pts[i] + out * (neck_r[i] + 0.0024))
        if i in (1, 3, 5):
            rod(neck_pts[i] + out * neck_r[i] * 0.9, lever[-1], 0.0012, brass)
    tube([tuple(p) for p in lever], 0.0016, brass, name='octave key')
    cyl(0.0055, 0.004, P(AX - 300, 190, 0.02) + Vector((0, 0, 0.0105)), m=brass, verts=32)
    torus(0.0142, 0.0016, P(AX + 2, 640, 0.002), m=brass)
    # the cork, the mouthpiece, its reed and ligature
    N = neck_pts[-1]
    md = Vector((-0.96, 0.0, 0.27)).normalized()
    mrot = aim(md)
    cyl(0.0094, 0.022, N + md * 0.009, mrot, cork, verts=40)
    lathe([(0.0108, 0.0), (0.0112, 0.012), (0.0112, 0.035), (0.0104, 0.05), (0.0088, 0.062), (0.0062, 0.071),
           (0.0032, 0.076), (0.0005, 0.077)], rubber, loc=N + md * 0.014, rot=mrot, name='mouthpiece')
    down = Vector((-md.z, 0, md.x)) if md.x > 0 else Vector((md.z, 0, -md.x))
    if down.z > 0:
        down = -down
    reed = box((0.055, 0.0125, 0.0016), N + md * 0.05 + down * 0.0108, m=cane, bevel=0.0005)
    reed.rotation_euler = Vector((1, 0, 0)).rotation_difference(md).to_euler()
    for h in (0.024, 0.036):
        torus(0.0117, 0.0013, N + md * (0.014 + h), mrot, brass)
        cyl(0.0022, 0.012, N + md * (0.014 + h) + down * 0.017, mrot, brass, verts=16)

    # the rods on its left and right, and the posts that hold them
    def left(y, gap):
        return P(AX - body_r(y) / K - gap, y, -0.009)

    def right(y, gap):
        return P(AX + body_r(y) / K + gap, y, -0.009)

    for gap in (16, 34, 52):
        rod(left(820, gap), left(3300, gap), 0.0019, brass)
    for y in (880, 1700, 2500, 3260):
        rod(left(y, 56), P(AX - body_r(y) / K * 0.85, y, -0.005), 0.0026, brass)
    for gap in (18, 36):
        rod(right(1950, gap), right(3250, gap), 0.0019, brass)
    for y in (2000, 3200):
        rod(right(y, 40), P(AX + body_r(y) / K * 0.85, y, -0.005), 0.0026, brass)

    leather = mat('pad', srgb('#6b4a2c'), rough=0.8)

    def cup(x, y, r, d=None, facing=(0, -1, 0), arm_to=None):
        """A key's pad cup over its tone hole: a flat cup with a rim and a shallow dome, the pad's
        leather showing under its edge, a short chimney under that; an arm to its rod's sleeve."""
        n = Vector(facing).normalized()
        c = P(x, y, 0.0) + n * ((body_r(y) if d is None else d) + 0.0055)
        rr = aim(n)
        cyl(r * 0.86, 0.008, c - n * 0.006, rr, brass, verts=48)
        cyl(r * 0.97, 0.0024, c - n * 0.0022, rr, leather, verts=64)
        cyl(r, 0.0032, c, rr, brass, verts=64)
        sphere(r * 0.9, c + n * 0.0012, brass)
        dome = bpy.context.object
        dome.scale = (1, 1, 0.14)
        dome.rotation_euler = rr
        if arm_to is not None:
            rod(c - n * 0.0005, arm_to, 0.0016, brass)
            cyl(0.0033, 0.012, arm_to, m=brass, verts=24)
        return c

    # the key cups down its front, each with its arm to the rods on its left
    # (staggered round the body as a real one's are: toward us, toward our left, toward our right)
    F, L, Rt, Ls, Rs = (0, -1, 0), (-0.55, -0.83, 0), (0.5, -0.87, 0), (-0.9, -0.42, 0), (0.9, -0.42, 0)
    for x, y, r, f in ((975, 880, 52, F), (AX, 1040, 46, L), (AX, 1150, 38, Rs), (975, 1250, 56, F),
                       (AX, 1330, 38, Rs), (960, 1440, 60, F), (965, 1605, 64, F), (970, 1809, 68, F),
                       (AX, 1960, 70, L), (AX, 2160, 76, Rt), (955, 2380, 82, F), (AX, 2540, 50, Ls),
                       (AX, 2660, 86, L), (945, 2880, 90, F), (940, 3098, 94, F), (AX, 3205, 60, Rt),
                       (940, 3307, 98, F), (938, 3511, 102, F), (AX, 3700, 104, L)):
        cup(x, y, r * K, facing=f, arm_to=left(y + 30, 16) if f[0] <= 0 else right(y + 30, 18))
    # the pearls under the fingers: three and the bis for the left hand, three for the right
    for x, y, small in ((1035, 1605, False), (1030, 1712, True), (1040, 1809, False), (1045, 1906, False),
                        (900, 3098, False), (915, 3307, False), (875, 3511, False)):
        r = 0.0055 if small else 0.0078
        c = P(x, y, -(body_r(y) + 0.02))
        cyl(r + 0.0012, 0.005, c, (R_(90), 0, 0), brass, verts=48)
        cyl(r, 0.003, c + Vector((0, -0.0028, 0)), (R_(90), 0, 0), pearl, verts=48)
        rod(c + Vector((0, 0.002, 0)), P(AX, y, -(body_r(y) + 0.008)), 0.0016, brass)
    # the palm keys high on its right, the side keys lower down with their rollers
    for y, tilt in ((1240, 14), (1420, 20), (1600, 26)):
        c = right(y, 58) + Vector((0, 0.004, 0))
        sphere(1.0, c, brass)
        leaf = bpy.context.object
        leaf.scale = (0.0068, 0.0024, 0.02)
        leaf.rotation_euler = (0, R_(tilt), 0)
        rod(c + Vector((-0.002, 0, -0.012)), P(AX + body_r(y) / K * 0.8, y + 80, -0.004), 0.0017, brass)
    for y in (2040, 2170, 2300):
        c = right(y, 62) + Vector((0, -0.003, 0))
        sphere(1.0, c, brass)
        k = bpy.context.object
        k.scale = (0.0055, 0.0026, 0.014)
        rod(c, right(y, 36), 0.0017, brass)
    for y in (2080, 2180):
        cyl(0.0034, 0.015, right(y, 84) + Vector((0, -0.004, 0)), m=roller, verts=24)
    # the left little finger's table, its rollers
    sphere(1.0, P(705, 3610, -0.012), brass)
    t = bpy.context.object
    t.scale = (0.012, 0.004, 0.022)
    for y in (3585, 3650):
        cyl(0.0038, 0.016, P(700, y, -0.018), (0, R_(90), 0), roller, verts=24)
    rod(P(720, 3610, -0.01), P(720, 3300, -0.008), 0.0019, brass)

    # the low B and B-flat on the bell section, toward us and our left, behind their guard
    n = Vector((-0.5, -0.86, 0.0)).normalized()
    side = Vector((-n.y, n.x, 0.0))
    for y in (3200, 3640):
        bx = AX + 2 * RB + (3850 - y) / 800 * 40
        c = cup(bx, y, 0.021, d=0.0385, facing=n)
    g = []
    gx = AX + 2 * RB + 10
    for (sx, y) in ((-1, 3060), (1, 3060), (1, 3790), (-1, 3790), (-1, 3060)):
        g.append(P(gx, y) + n * 0.064 + side * (0.027 * sx))
    tube([tuple(p) for p in g], 0.0024, brass, name='bell guard')
    for y in (3420,):
        rod(P(gx, y) + n * 0.064 - side * 0.027, P(gx, y) + n * 0.064 + side * 0.027, 0.002, brass)
    # the low C on the bow's front, the low E-flat on its left, each with its guard
    lc = P(AX + RB + RB * math.cos(R_(300)), 3850 - RB * math.sin(R_(300)))
    cup((lc.x / K) + X0, 3850 - RB * math.sin(R_(300)), 0.022, d=0.034)
    torus(0.027, 0.002, lc + Vector((0, -0.05, 0)), (R_(90), 0, 0), brass)
    le_dir = Vector((-0.75, -0.66, 0.0)).normalized()
    le = P(AX + RB + RB * math.cos(R_(232)), 3850 - RB * math.sin(R_(232)))
    cup((le.x / K) + X0, 3850 - RB * math.sin(R_(232)), 0.017, d=0.032, facing=le_dir)
    torus(0.022, 0.002, le + le_dir * 0.05, aim(le_dir), brass)

    area('soft', (0.6, -1.6, 1.6), (0, 0, 0.4), 220, 1.4)
    studio((0, 0, 0.4), spread=0.6, key=420)
    camera((0.55, -2.75, 0.62), (-0.005, 0.0, 0.40), lens=70)


# ---- percussion and the rest ----

def glockenspiel():
    """A glockenspiel in its open case: its naturals in front, long to short from the player's left, its sharps behind."""
    case = tolex('#1c1c1c')
    felt = mat('felt', srgb('#7a1e22'), rough=0.9)
    steel = mat('bars', srgb('#cfd3d7'), metallic=1.0, rough=0.38)
    box((0.78, 0.36, 0.05), (0, 0.04, 0.025), m=case, bevel=0.01)
    box((0.74, 0.32, 0.01), (0, 0.04, 0.052), m=felt)
    names = 'CDEFGABCDEFGABCDEF'
    sharp = {'C': 1, 'D': 1, 'E': 0, 'F': 1, 'G': 1, 'A': 1, 'B': 0}
    n = len(names)
    step = 0.68 / n
    for i, c in enumerate(names):
        x = -0.34 + step * (i + 0.5)
        length = 0.15 - i * 0.0035
        box((step * 0.82, length, 0.008), (x, -0.06 + length / 2 - 0.075, 0.062), m=steel, bevel=0.0015)
        if i < n - 1 and sharp[c]:
            length2 = length * 0.92
            box((step * 0.75, length2, 0.008), (x + step / 2, 0.12, 0.072), m=steel, bevel=0.0015)
    mallet = mat('mallet', srgb('#c9a26a'), rough=0.5)
    for dx in (0.0, 0.05):
        rod((0.1 + dx, -0.32, 0.03), (-0.05 + dx, -0.12, 0.08), 0.0035, mallet)
        sphere(0.012, (-0.05 + dx, -0.12, 0.08), mat('head', srgb('#e8e2d4'), rough=0.4))
    studio((0, 0, 0.05), spread=0.45, key=420)
    camera((0.1, -1.05, 0.72), (0, 0.0, 0.03), lens=50)


def mic():
    """A studio condenser microphone in its shock mount on a stand, a pop filter before it."""
    body = mat('mic body', srgb('#d6d8da'), metallic=1.0, rough=0.25)
    grille = mat('grille', srgb('#9a9ea2'), metallic=1.0, rough=0.4)
    add_bump(grille, scale=900, strength=0.6)
    dark = mat('dark', srgb('#161616'), rough=0.5)
    z = 1.3
    lathe([(0.0, -0.12), (0.024, -0.12), (0.026, -0.1), (0.026, 0.0), (0.0262, 0.0)], body, loc=(0, 0, z), name='mic body')
    lathe([(0.0262, 0.0), (0.0262, 0.06), (0.024, 0.085), (0.016, 0.1), (0.0, 0.106)], grille, loc=(0, 0, z), name='grille')
    sphere(0.004, (0, -0.026, z - 0.03), mat('gold', srgb('#c9a24a'), metallic=1.0, rough=0.2))
    torus(0.055, 0.004, (0, 0, z - 0.03), m=dark)
    torus(0.055, 0.004, (0, 0, z - 0.1), m=dark)
    rod((0, 0, z - 0.13), (0, 0, z - 0.2), 0.008, dark)
    rod((0, 0, z - 0.2), (0, 0.05, 0.05), 0.011, CHROME)
    for a in (R(90), R(210), R(330)):
        rod((0, 0.05, 0.08), (math.cos(a) * 0.28, 0.05 + math.sin(a) * 0.28, 0.0), 0.009, dark)
    # the pop filter on its gooseneck, before the mic and to the side
    tube([(0.0, 0.05, 0.9), (-0.12, 0.0, 1.05), (-0.13, -0.1, 1.2), (-0.1, -0.16, 1.28)], 0.004, dark)
    pop = cyl(0.08, 0.004, (-0.07, -0.17, z + 0.02), (R(90), 0, R(25)), mat('pop', srgb('#151515'), rough=0.8), verts=48)
    pop.data.materials[0].node_tree.nodes['Principled BSDF'].inputs['Alpha'].default_value = 0.55
    pop.data.materials[0].blend_method = 'BLEND'
    torus(0.08, 0.004, (-0.07, -0.17, z + 0.02), (R(90), 0, R(25)), dark)
    studio((0, 0, z - 0.2), key=420)
    camera((0.95, -1.05, 1.42), (0.0, -0.03, 1.2), lens=50)


def gong():
    """A gong on its frame, a mallet leaning on a post."""
    bronze = mat('gong', srgb('#c99a48'), metallic=1.0, rough=0.28)
    add_bump(bronze, scale=40, strength=0.08, kind='rings')
    frame = wood('frame', '#4a2a18', '#24120a', scale=5, axis='Z', coat=0.3)
    for x in (-0.5, 0.5):
        box((0.06, 0.06, 1.2), (x, 0, 0.6), m=frame, bevel=0.008)
        box((0.25, 0.06, 0.05), (x, 0, 0.025), m=frame, bevel=0.008)
    box((1.12, 0.07, 0.07), (0, 0, 1.17), m=frame, bevel=0.01)
    lathe([(0.0, 0.03), (0.06, 0.03), (0.08, 0.012), (0.33, 0.0), (0.36, 0.0), (0.37, -0.03), (0.36, -0.035)], bronze, loc=(0, 0, 0.66), rot=(R(-90), 0, 0), name='gong')
    for x in (-0.12, 0.12):
        rod((x, 0, 1.13), (x * 0.6, 0, 1.0), 0.004, mat('cord', srgb('#8a1a1a'), rough=0.8))
    rod((0.62, -0.1, 0.0), (0.54, -0.05, 0.55), 0.01, frame)
    sphere(0.05, (0.535, -0.05, 0.57), mat('felt', srgb('#3a1a14'), rough=0.9))
    studio((0, 0, 0.65), key=420)
    camera((0.35, -3.4, 1.05), (0.02, 0, 0.62), lens=50)


def choir():
    """A choir's church window: a stone arch, its stained glass lit from behind, a candle each side."""
    stone = mat('stone', srgb('#b8b0a2'), rough=0.85)
    add_bump(stone, scale=60, strength=0.3)
    # the arch: two jambs and a pointed head, glass behind
    pts = [(-0.32, 0.0), (0.32, 0.0), (0.32, 0.7)]
    for i in range(1, 12):
        a = R(i * 7.5)
        pts.append((0.32 - 0.64 * (1 - math.cos(a)) * 0.5 * 1.0, 0.7 + 0.5 * math.sin(a)))
    pts = [(-0.32, 0.0), (0.32, 0.0), (0.32, 0.7)] + [(0.32 - (0.64 * (1 - math.cos(R(i * 7.5)))) * 0.5, 0.7 + 0.55 * math.sin(R(i * 7.5))) for i in range(1, 13)]
    pts += [(-x, y) for x, y in reversed(pts[3:-1])] + [(-0.32, 0.7)]
    glass = mat('glass', srgb('#e8c27a'), rough=0.3, emission=srgb('#ffb85a'))
    nt = glass.node_tree
    vor = nt.nodes.new('ShaderNodeTexVoronoi')
    vor.inputs['Scale'].default_value = 7
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.interpolation = 'CONSTANT'
    ramp.color_ramp.elements[0].color = (*srgb('#1e3a8a'), 1)
    ramp.color_ramp.elements.new(0.3).color = (*srgb('#a8201a'), 1)
    ramp.color_ramp.elements.new(0.55).color = (*srgb('#d89a1a'), 1)
    ramp.color_ramp.elements.new(0.8).color = (*srgb('#1e6a3a'), 1)
    ramp.color_ramp.elements[-1].color = (*srgb('#5a1e6a'), 1)
    nt.links.new(vor.outputs['Color'], ramp.inputs['Fac'])
    # (the lead between the pieces: dark where a piece meets the next)
    edge = nt.nodes.new('ShaderNodeTexVoronoi')
    edge.feature = 'DISTANCE_TO_EDGE'
    edge.inputs['Scale'].default_value = 7
    step = nt.nodes.new('ShaderNodeMath')
    step.operation = 'GREATER_THAN'
    step.inputs[1].default_value = 0.035
    nt.links.new(edge.outputs['Distance'], step.inputs[0])
    lit = nt.nodes.new('ShaderNodeMix')
    lit.data_type = 'RGBA'
    lit.inputs['A'].default_value = (0.02, 0.02, 0.02, 1)
    nt.links.new(step.outputs[0], lit.inputs['Factor'])
    nt.links.new(ramp.outputs['Color'], lit.inputs['B'])
    b = nt.nodes['Principled BSDF']
    nt.links.new(lit.outputs['Result'], b.inputs['Emission Color'])
    nt.links.new(lit.outputs['Result'], b.inputs['Base Color'])
    b.inputs['Emission Strength'].default_value = 1.6
    g = upright(outline(pts, 0, 0.01, glass, 'glass', bevel=0), 0.2, 0.05)
    frame = upright(outline([(x * 1.18, y * 1.08 - 0.04) for x, y in pts], 0, 0.08, stone, 'frame', bevel=0.01), 0.16, 0.12)
    # the leading: a cross of lead and a ring in the head
    lead = mat('lead', srgb('#1a1a1a'), rough=0.6)
    box((0.012, 0.012, 1.2), (0, 0.035, 0.8), m=lead)
    box((0.64, 0.012, 0.012), (0, 0.035, 0.75), m=lead)
    torus(0.1, 0.006, (0, 0.035, 1.12), (R(90), 0, 0), lead)
    # two candles on stands
    brass = brass_mat()
    wax = mat('wax', srgb('#f2ead8'), rough=0.5)
    flame = mat('flame', srgb('#ffcf7a'), emission=srgb('#ffb04a'))
    flame.node_tree.nodes['Principled BSDF'].inputs['Emission Strength'].default_value = 12
    for x in (-0.55, 0.55):
        cyl(0.07, 0.02, (x, -0.1, 0.01), m=brass, verts=32)
        rod((x, -0.1, 0.02), (x, -0.1, 0.62), 0.008, brass)
        cyl(0.035, 0.02, (x, -0.1, 0.63), m=brass, verts=32)
        cyl(0.018, 0.2, (x, -0.1, 0.74), m=wax, verts=24)
        sphere(0.009, (x, -0.1, 0.855), flame, scale=(1, 1, 2.0))
    bpy.context.scene.world.node_tree.nodes['Background'].inputs[1].default_value = 0.15
    studio((0, 0, 0.7), key=200, fill=60, rim=200)
    camera((0.3, -4.1, 1.0), (0.0, 0, 0.78), lens=50)


SCENES = {
    'ep-tine': lambda: electric_piano('#1d1d1d', '#262626', 'tolex'),
    'ep-reed': lambda: electric_piano('#b8a85a', '#d8cc86', 'shell'),
    'ep-clav': lambda: electric_piano('#5a3a20', '#8a5a34', 'wood'),
    'organ': organ,
    'mono-synth': mono_synth,
    'fm-synth': fm_synth,
    'poly-dark': lambda: poly_synth('#2a2b2e', '#ff8a2a', '#d9d9d9'),
    'poly-silver': lambda: poly_synth('#3a4048', '#bcd6f2', '#e6e9ec'),
    'poly-light': lambda: poly_synth('#c9c6bf', '#d8602a', '#2a2a2a'),
    'poly-black': lambda: poly_synth('#0e0f10', '#e0a040', '#d9d4c8'),
    'harmonium': harmonium,
    'drum-machine': drum_machine,
    'guitar': guitar,
    'bass': bass_guitar,
    'koto': koto,
    'pipes': pipes,
    'trumpet': trumpet,
    'sax': sax,
    'glockenspiel': glockenspiel,
    'mic': mic,
    'gong': gong,
    'choir': choir,
}

if __name__ == '__main__':
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    name, out = argv[0], argv[1]
    samples = int(argv[2]) if len(argv) > 2 else None
    reset()
    common_materials()
    floor_catcher()
    SCENES[name]()
    render(out, samples=samples)
