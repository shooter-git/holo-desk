# The percussion instruments' pictures for their windows' stage: a pair of pedal timpani, a concert snare drum
# on its stand, a concert bass drum on its tilting frame, two congas with a pair of bongos, a tabla pair on
# their rings, and a table of small percussion with a suspended cymbal behind it. Each was laid out from a
# measured photo or drawing of a real one (sizes in metres), as instruments.py's trumpet and saxophone were.
# blender -b -P percussion.py -- NAME OUT.webp [samples]   (NAME: one of SCENES below)
import math
import os
import sys

import bpy
from mathutils import Euler, Vector

sys.path.insert(0, os.path.dirname(__file__))
from common import (add_bump, area, box, camera, cone, cyl, floor_catcher, lathe, mat, outline, render, reset, rod,
                    sphere, srgb, studio, torus, tube)
import instruments as I

R = math.radians


# ---- shared parts ----

def aim(v):
    """The rotation that turns local +Z toward v."""
    return Vector((0, 0, 1)).rotation_difference(Vector(v).normalized()).to_euler()


def bar(points, w, t, m, across=(1, 0, 0), name='bar', bevel=None):
    """A flat bar along a path of points: `w` wide toward `across`, `t` thick, its edges eased."""
    import bmesh
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    pts = [Vector(p) for p in points]
    rings = []
    for i, p in enumerate(pts):
        tg = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
        n = tg.cross(Vector(across)).normalized()
        a = n.cross(tg).normalized()
        rings.append([bm.verts.new(p + a * (sa * w / 2) + n * (sn * t / 2)) for sa, sn in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
    for r0, r1 in zip(rings, rings[1:]):
        for k in range(4):
            bm.faces.new((r0[k], r0[(k + 1) % 4], r1[(k + 1) % 4], r1[k]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.data.materials.append(m)
    b = o.modifiers.new('bevel', 'BEVEL')
    b.width = bevel if bevel is not None else min(w, t) * 0.3
    b.segments = 3
    b.limit_method = 'ANGLE'
    for f in o.data.polygons:
        f.use_smooth = True
    for e in o.data.edges:
        e.use_edge_sharp = False
    return o


def reflections(top=0.9, bottom=0.22, horizon=None):
    """A studio round the instrument seen only in its reflections: light above the horizon, dark below,
    so chrome and polished metal read as such while the light on everything else stays as it was (with
    `horizon`, the light only overhead: dimmer walls between, so a flat bar facing up shows a gradient)."""
    nt = bpy.context.scene.world.node_tree
    base = nt.nodes['Background']
    out = nt.nodes['World Output']
    room = nt.nodes.new('ShaderNodeBackground')
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(tc.outputs['Generated'], sep.inputs[0])
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].position = 0.3
    ramp.color_ramp.elements[0].color = (bottom, bottom, bottom * 1.1, 1)
    ramp.color_ramp.elements[1].position = 0.52
    ramp.color_ramp.elements[1].color = (top, top, top, 1)
    if horizon is not None:
        ramp.color_ramp.elements[1].color = (horizon, horizon, horizon, 1)
        ramp.color_ramp.elements.new(0.92).color = (top, top, top, 1)
    # (the world's Generated direction runs from straight down to straight up as its Z goes -1 to 1)
    mr = nt.nodes.new('ShaderNodeMapRange')
    mr.inputs['From Min'].default_value = -1.0
    nt.links.new(sep.outputs['Z'], mr.inputs['Value'])
    nt.links.new(mr.outputs['Result'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], room.inputs['Color'])
    lp = nt.nodes.new('ShaderNodeLightPath')
    mix = nt.nodes.new('ShaderNodeMixShader')
    nt.links.new(lp.outputs['Is Glossy Ray'], mix.inputs['Fac'])
    nt.links.new(base.outputs['Background'], mix.inputs[1])
    nt.links.new(room.outputs['Background'], mix.inputs[2])
    nt.links.new(mix.outputs['Shader'], out.inputs['Surface'])


def weld(o):
    """Joins a lathed disc's points at its middle into one, so its shading there is smooth."""
    import bmesh
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bm.to_mesh(o.data)
    bm.free()
    for p in o.data.polygons:
        p.use_smooth = True
    return o


def ring_at(cx, cy, z):
    """Where a point round a drum is: its angle (0 toward +x), its radius, its height."""
    def at(a, r, h=0.0):
        return (cx + math.cos(a) * r, cy + math.sin(a) * r, z + h)
    return at


def caster(x, y, m_fork, m_wheel, r=0.032, turn=0.0):
    """A caster on the floor: its wheel, the fork round it, the swivel stem up from it."""
    cyl(r, r * 0.6, (x, y, r), (0, R(90), turn), m_wheel, verts=40)
    cyl(r * 0.45, r * 0.68, (x, y, r), (0, R(90), turn), m_fork, verts=24)
    for s in (-1, 1):
        box((0.004, r * 1.1, r * 1.2), (x + s * math.cos(turn) * r * 0.4, y + s * math.sin(turn) * r * 0.4, r * 1.35), (0, 0, turn), m_fork, bevel=0.0015)
    box((r * 0.9, r * 1.1, 0.006), (x, y, r * 2.0), (0, 0, turn), m_fork, bevel=0.002)
    cyl(0.008, 0.03, (x, y, r * 2.0 + 0.015), m=m_fork, verts=20)


def head_mat(name='head', color='#eee9dc', rough=0.42):
    """A drum head of white film: a faint mottle, as a coated head has."""
    m = mat(name, srgb(color), rough=rough, coat=0.15)
    return add_bump(m, scale=300, strength=0.04)


# ---- timpani ----

def timpano(cx, cy, D, Hr, copper, steel, black, head, pedal=True, gauge=False, turn=0.0):
    """One pedal timpano, its player toward -y: a copper bowl measured from a drawing of a real one (its
    depth 0.62 of its width, round and deep), the head over its rim held down by a chrome counterhoop, eight
    tuning rods with T-handles round the hoop down to brackets on the bowl, four flat struts from those
    brackets down to a cast base on two casters and the pedal's own, the pedal toward the player, the pull rod
    up the middle to the bowl, and (on one) the tuning gauge on the front."""
    Rb = D / 2
    depth = 0.62 * D
    front = -math.pi / 2 + turn
    at = ring_at(cx, cy, 0.0)
    # the bowl, round and deep: (depth below the rim as a share of its width, radius as a share of its own)
    prof = [(0.62, 0.0), (0.616, 0.12), (0.607, 0.24), (0.592, 0.36), (0.57, 0.46), (0.542, 0.55), (0.508, 0.63),
            (0.44, 0.74), (0.355, 0.835), (0.275, 0.9), (0.195, 0.948), (0.11, 0.983), (0.045, 0.997), (0.0, 1.0)]
    lathe([(r * Rb, Hr - d * D) for d, r in prof], copper, loc=(cx, cy, 0), name='bowl')
    # its rolled edge, the head over it and down its collar, the counterhoop round that
    torus(Rb, 0.006, (cx, cy, Hr - 0.002), m=copper)
    weld(lathe([(Rb + 0.016, Hr - 0.028), (Rb + 0.014, Hr - 0.005), (Rb + 0.006, Hr + 0.006), (Rb - 0.01, Hr + 0.011),
           (Rb * 0.95, Hr + 0.012), (Rb * 0.85, Hr + 0.012), (Rb * 0.6, Hr + 0.012), (Rb * 0.3, Hr + 0.012), (0.0, Hr + 0.012)],
          head, loc=(cx, cy, 0), name='head'))
    lathe([(Rb + 0.021, Hr - 0.03), (Rb + 0.023, Hr - 0.026), (Rb + 0.023, Hr - 0.004), (Rb + 0.02, Hr + 0.0)],
          steel, loc=(cx, cy, 0), name='hoop')
    torus(Rb + 0.019, 0.004, (cx, cy, Hr - 0.001), m=steel)
    # a band round the bowl under the hoop, where the brackets are
    lathe([(Rb * 0.995 + 0.004, Hr - 0.078), (Rb + 0.006, Hr - 0.072), (Rb + 0.006, Hr - 0.05), (Rb + 0.003, Hr - 0.045)], steel, loc=(cx, cy, 0), name='band')
    # the tuning rods: an ear on the hoop, the rod down to its bracket, a T-handle on top
    n_rods = 8
    for k in range(n_rods):
        a = front + math.pi / n_rods + 2 * math.pi * k / n_rods
        tang = (-math.sin(a), math.cos(a), 0)
        box((0.022, 0.018, 0.026), at(a, Rb + 0.034, Hr - 0.016), (0, 0, a), steel, bevel=0.004)
        rod(at(a, Rb + 0.04, Hr + 0.012), at(a, Rb + 0.04, Hr - 0.07), 0.0042, steel)
        box((0.026, 0.03, 0.03), at(a, Rb + 0.024, Hr - 0.062), (0, 0, a), steel, bevel=0.005)
        rod(at(a, Rb + 0.04, Hr + 0.002), at(a, Rb + 0.04, Hr + 0.02), 0.0075, steel)
        p = Vector(at(a, Rb + 0.04, Hr + 0.024))
        rod(p - Vector(tang) * 0.022, p + Vector(tang) * 0.022, 0.0055, steel)
        for s in (-1, 1):
            sphere(0.0068, p + Vector(tang) * 0.023 * s, steel)
    # the four struts, from the brackets (two either side of the front and of the back) down to the base,
    # bowed a little outward as they pass the bowl
    base_r, base_z = 0.17 * D / 0.74, 0.2
    cast = mat('cast', srgb('#111113'), rough=0.36, spec=0.22)
    for a in (front + R(45), front - R(45), front + R(135), front - R(135)):
        tang = (-math.sin(a), math.cos(a), 0)
        pts = []
        for i in range(13):
            t = i / 12
            r = (Rb + 0.045) * (1 - t) + (base_r + 0.02) * t + 0.035 * math.sin(math.pi * t)
            pts.append(at(a, r, (Hr - 0.06) * (1 - t) + base_z * t))
        bar(pts, 0.046, 0.016, black, across=tang, name='strut')
        box((0.054, 0.034, 0.05), at(a, Rb + 0.03, Hr - 0.062), (0, 0, a), black, bevel=0.006)
    # the cast base: a ring the struts stand on, a dish under the bowl, and its feet out to the casters
    lathe([(base_r + 0.035, base_z - 0.075), (base_r + 0.042, base_z - 0.03), (base_r + 0.035, base_z),
           (base_r - 0.02, base_z + 0.008), (base_r * 0.4, base_z - 0.01), (0.0, base_z - 0.012)], cast,
          loc=(cx, cy, 0), name='base')
    lathe([(0.0, base_z - 0.085), (base_r + 0.034, base_z - 0.08), (base_r + 0.036, base_z - 0.075)], cast,
          loc=(cx, cy, 0), name='base floor')
    for a in (front + R(130), front - R(130)):
        tang = (-math.sin(a), math.cos(a), 0)
        bar([at(a, base_r - 0.02, base_z - 0.04), at(a, base_r + 0.1, 0.085), at(a, base_r + 0.16, 0.078)], 0.05, 0.03, cast, across=tang, name='foot')
        caster(*at(a, base_r + 0.16)[:2], steel, black, turn=a)
    # the pull rod up the middle to the bowl, its spring housing and clutch at the base
    rod(at(0, 0, base_z), at(0, 0, Hr - depth + 0.004), 0.009, steel)
    cyl(0.032, 0.09, at(0, 0, base_z + 0.04), m=steel, verts=40)
    sphere(0.026, at(front, 0.07, base_z + 0.085), steel)
    rod(at(front, 0.0, base_z + 0.085), at(front, 0.07, base_z + 0.085), 0.006, steel)
    if pedal:
        # the pedal: its housing out of the base toward the player, the footplate on it with its tread, a
        # caster under its toe
        tang = (-math.sin(front), math.cos(front), 0)
        bar([at(front, base_r, base_z - 0.05), at(front, base_r + 0.12, 0.075), at(front, base_r + 0.33, 0.07)], 0.08, 0.035, cast, across=tang, name='pedal housing')
        caster(*at(front, base_r + 0.31)[:2], steel, black, turn=front)
        h0, h1 = Vector(at(front, base_r + 0.05, 0.118)), Vector(at(front, base_r + 0.34, 0.142))
        bar([h0, h1], 0.1, 0.012, steel, across=tang, name='footplate', bevel=0.004)
        tread = mat('tread', srgb('#2a2a2c'), rough=0.7)
        dirv = (h1 - h0).normalized()
        upv = dirv.cross(Vector(tang)).normalized()
        if upv.z < 0:
            upv = -upv
        for i in range(10):
            c = h0 + dirv * (0.03 + i * 0.026) + upv * 0.0065
            bar([c - dirv * 0.004, c + dirv * 0.004], 0.08, 0.003, tread, across=tang, name='tread', bevel=0.001)
        rod(at(front, base_r + 0.06, 0.08), h0, 0.008, steel)
    if gauge:
        # the tuning gauge on the front, a fan of dark plate with a chrome scale and its pointer
        fan = [(math.sin(R(t)) * rr, math.cos(R(t)) * rr - 0.08) for rr, ts in ((0.13, range(-30, 31, 5)), (0.05, range(30, -31, -10))) for t in ts]
        g = outline(fan, 0, 0.006, mat('gauge', srgb('#1c1c1e'), rough=0.65), 'gauge', bevel=0.002)
        g.rotation_euler = (R(90), 0, front + math.pi / 2)
        g.location = at(front, Rb + 0.022, Hr - 0.125)
        arc = [at(front + math.sin(R(t)) * 0.115 / Rb, Rb + 0.029, Hr - 0.125 + math.cos(R(t)) * 0.115 - 0.08) for t in range(-28, 29, 4)]
        tube(arc, 0.003, steel, name='gauge scale')
        rod(at(front, Rb + 0.03, Hr - 0.19), at(front + 0.035 / Rb, Rb + 0.031, Hr - 0.095), 0.002, steel)


def felt_mallet(tip, toward, felt, shaft, length=0.36):
    """A timpani mallet lying with its felt head at `tip`, its shaft running back toward `toward`."""
    t = Vector(tip)
    d = (Vector(toward) - t).normalized()
    s = sphere(0.021, tuple(t), felt, scale=(1, 1, 0.86))
    s.rotation_euler = aim(d)
    cyl(0.0085, 0.022, tuple(t + d * 0.018), aim(d), felt, verts=32)
    rod(tuple(t + d * 0.01), tuple(t + d * length), 0.0052, shaft)
    sphere(0.0058, tuple(t + d * length), shaft)


def timpani():
    """A pair of pedal timpani, a 29-inch and a 26-inch, as the player stands at them (the larger on the
    player's left), seen from the player's side and a little to the left; two felt mallets on the smaller."""
    copper = mat('copper', srgb('#e99c6c'), metallic=1.0, rough=0.24)
    add_bump(copper, scale=55, strength=0.035)
    steel = I.CHROME
    black = mat('struts', srgb('#131315'), rough=0.3, coat=0.0, spec=0.25)
    head = head_mat()
    big, small = 0.737, 0.66
    timpano(-0.43, 0.04, big, 0.80, copper, steel, black, head, gauge=True, turn=R(6))
    timpano(0.42, 0.0, small, 0.80, copper, steel, black, head, turn=R(-6))
    felt = mat('felt', srgb('#d9ccb2'), rough=0.95)
    add_bump(felt, scale=500, strength=0.15)
    shaft = I.wood('mallet', '#9a6a3c', '#7a4e2a', scale=12, axis='Z', coat=0.3, rough=0.4)
    zt = 0.80 + 0.012 + 0.018
    reflections(top=0.55, bottom=0.08)
    felt_mallet((0.36, 0.14, zt), (0.5, -0.21, zt), felt, shaft)
    felt_mallet((0.47, 0.17, zt), (0.58, -0.18, zt), felt, shaft)
    studio((0, 0, 0.5), key=460)
    area('soft', (0, -1.8, 2.6), (0, 0, 0.6), 220, 1.6)
    # (broad, dim lights low round the sides and behind: a polished bowl shows the room it stands in)
    area('side', (-2.6, 0.2, 1.0), (0, 0, 0.5), 300, 3.0)
    area('side2', (2.6, 0.6, 0.9), (0, 0, 0.5), 200, 3.0)
    area('low', (0.0, -2.6, 0.3), (0, 0, 0.5), 120, 3.0)
    camera((-0.95, -3.9, 1.62), (0.0, 0.0, 0.37), lens=66)


# ---- drums with two heads ----

def gather(build):
    """Runs `build`, and gathers what it made under one empty, to be placed and turned as one."""
    before = set(bpy.data.objects)
    build()
    e = bpy.data.objects.new('group', None)
    bpy.context.collection.objects.link(e)
    for o in bpy.data.objects:
        if o not in before and o.parent is None and o is not e:
            o.parent = e
    return e


def hoop(Rr, z, up, steel):
    """A triple-flanged steel hoop round a head at height z, its flange rolled over the head's edge
    (`up` +1 for a top hoop, -1 for a bottom one)."""
    lathe([(Rr + 0.008, z - up * 0.022), (Rr + 0.0095, z - up * 0.004), (Rr + 0.0085, z + up * 0.006),
           (Rr + 0.005, z + up * 0.0095)][::up], steel, name='hoop')
    torus(Rr + 0.0055, 0.0032, (0, 0, z + up * 0.0095), m=steel)


def drum_body(Rr, depth, shell, head, steel, lugs=10, lug_m=None, head_under=None, vent=True):
    """A drum along local Z from 0 to `depth`: its shell, a head at each end under a flanged hoop, and
    for each tension rod a lug on the shell near each end, the rod down from an ear on the hoop into it
    under its washer."""
    lug_m = lug_m or steel
    washer = mat('washer', srgb('#e8e6e0'), rough=0.5)
    lathe([(Rr, 0.002), (Rr, depth - 0.002)], shell, name='shell')
    for z, up, m in ((depth, 1, head), (0.0, -1, head_under or head)):
        flat = [(Rr * f, z + up * 0.004) for f in (0.0, 0.3, 0.6, 0.85, 0.95)]
        weld(lathe((flat + [(Rr - 0.004, z + up * 0.004), (Rr + 0.003, z - up * 0.002), (Rr + 0.004, z - up * 0.01)])[::up], m, name='head'))
        hoop(Rr, z, up, steel)
    for k in range(lugs):
        a = 2 * math.pi * (k + 0.5) / lugs
        at = ring_at(0, 0, 0)
        for z, up in ((depth, 1), (0.0, -1)):
            # (the ear on the hoop, the rod with its washer and head over it, the lug it threads into)
            box((0.016, 0.016, 0.005), at(a, Rr + 0.013, z - up * 0.019), (0, 0, a), steel, bevel=0.0015)
            rod(at(a, Rr + 0.015, z - up * 0.016), at(a, Rr + 0.015, z - up * 0.05), 0.0024, steel)
            cyl(0.0058, 0.0016, at(a, Rr + 0.015, z - up * 0.0153), m=washer, verts=24)
            cyl(0.0048, 0.0065, at(a, Rr + 0.015, z - up * 0.0115), m=steel, verts=6)
            box((0.012, 0.011, 0.026), at(a, Rr + 0.0075, z - up * 0.06), (0, 0, a), lug_m, bevel=0.0045)
            cyl(0.0042, 0.006, at(a, Rr + 0.0145, z - up * 0.047), m=lug_m, verts=24)
    if vent:
        at = ring_at(0, 0, 0)
        va = R(250)
        torus(0.0065, 0.0022, at(va, Rr + 0.001, depth / 2), (R(90), 0, va - math.pi / 2), steel)
        cyl(0.0055, 0.003, at(va, Rr - 0.0005, depth / 2), (R(90), 0, va - math.pi / 2), mat('vent', srgb('#050505'), rough=0.9), verts=24)


def stick(a, b, m):
    """A drumstick from its butt at `a` toward its tip at `b`: straight, then tapering to the shoulder,
    the neck and the acorn tip."""
    a, b = Vector(a), Vector(b)
    L = (b - a).length
    prof = [(0.0, 0.0), (0.0058, 0.0005), (0.0072, 0.003), (0.0072, 0.52), (0.0066, 0.66), (0.0052, 0.83),
            (0.0042, 0.92), (0.0033, 0.95), (0.0047, 0.968), (0.0052, 0.98), (0.0038, 0.995), (0.0, 1.0)]
    o = lathe([(r, t * L) for r, t in prof], m, loc=tuple(a), rot=aim(b - a), name='stick', segments=48)
    o.modifiers['solid'].thickness = 0.001
    return o


def snare_drum():
    """A concert snare drum, 14 by 6.5 inches, laid out from a measured side view of a real one: a maple
    shell, ten lugs at each end, triple-flanged hoops, the strainer's lever on its right and the butt
    opposite, the wires under it; on a double-braced stand whose basket's three rubber-sleeved arms hold
    its bottom hoop; a pair of sticks across its head."""
    steel = I.CHROME
    maple = I.wood('shell', '#5e2a12', '#54240e', scale=16, axis='Z', coat=0.7, rough=0.28)
    head = head_mat('head', '#f1efe8', rough=0.5)
    clear = mat('snare head', srgb('#e8e4da'), rough=0.3, coat=0.3)
    black = mat('black', srgb('#121214'), rough=0.35, spec=0.4)
    rubber = mat('rubber', srgb('#141414'), rough=0.75)
    Rd, depth, Z0 = 0.1778, 0.165, 0.5

    def build():
        drum_body(Rd, depth, maple, head, steel, lugs=10, head_under=clear)
        at = ring_at(0, 0, 0)
        # the strainer on the player's right: its body with the lever standing up beside it, its knob on top;
        # the butt plate opposite; the wires under the bottom head between them
        a = 0.0
        box((0.024, 0.022, 0.07), at(a, Rd + 0.012, depth * 0.42), (0, 0, a), black, bevel=0.004)
        bar([at(a, Rd + 0.028, depth * 0.2), at(a + 0.02, Rd + 0.03, depth * 0.62), at(a + 0.05, Rd + 0.03, depth * 0.78)],
            0.006, 0.011, steel, across=(math.cos(a), math.sin(a), 0), name='lever')
        cyl(0.0085, 0.016, at(a, Rd + 0.012, depth * 0.42 + 0.044), m=black, verts=32)
        rod(at(a, Rd + 0.012, depth * 0.42 + 0.03), at(a, Rd + 0.012, depth * 0.42 + 0.038), 0.003, steel)
        box((0.02, 0.016, 0.034), at(math.pi, Rd + 0.01, depth * 0.25), (0, 0, math.pi), steel, bevel=0.004)
        wire = mat('wires', srgb('#d0d2d4'), metallic=1.0, rough=0.3)
        for i in range(16):
            y = -0.035 + i * 0.07 / 15
            rod((-Rd * 0.72, y, -0.006), (Rd * 0.72, y, -0.006), 0.0008, wire)
        for x in (-Rd * 0.74, Rd * 0.74):
            box((0.012, 0.08, 0.002), (x, 0, -0.006), m=steel, bevel=0.0006)

    g = gather(build)
    g.location = (0, 0, Z0)
    # the stand: a tripod of double-braced legs, the column, its height clamp, the tilter, the basket
    at = ring_at(0, 0, 0)
    hub = Z0 - 0.055
    for a in (math.radians(30), math.radians(150), math.radians(270)):
        tang = (-math.sin(a), math.cos(a), 0)
        end = Rd + 0.012
        pts = [at(a, 0.02, hub), at(a, 0.07, hub + 0.004), at(a, end - 0.02, hub + 0.02), at(a, end, hub + 0.028)]
        bar(pts, 0.016, 0.006, steel, across=tang, name='basket arm')
        # (its tip turns up round the hoop and over it, sleeved in rubber)
        tube([at(a, end - 0.045, hub + 0.024), at(a, end, hub + 0.03), at(a, end + 0.005, Z0 - 0.012),
              at(a, end + 0.004, Z0 + 0.004), at(a, end - 0.008, Z0 + 0.01)], 0.0065, rubber, name='sleeve')
    cyl(0.024, 0.02, (0, 0, hub - 0.004), m=steel, verts=40)
    cyl(0.018, 0.05, (0, 0, hub - 0.035), (R(90), 0, 0), steel, verts=32)
    rod((0, -0.026, hub - 0.035), (0, -0.05, hub - 0.035), 0.0035, steel)
    box((0.004, 0.03, 0.012), (0, -0.052, hub - 0.035), m=steel, bevel=0.001)
    rod((0, 0, hub - 0.05), (0, 0, 0.34), 0.0095, steel)
    rod((0, 0, 0.36), (0, 0, 0.12), 0.0125, steel)
    cyl(0.018, 0.035, (0, 0, 0.36), m=steel, verts=32)
    rod((0.018, 0, 0.36), (0.045, 0, 0.36), 0.003, steel)
    box((0.004, 0.012, 0.03), (0.047, 0, 0.36), m=steel, bevel=0.001)
    cyl(0.02, 0.04, (0, 0, 0.27), m=steel, verts=32)
    cyl(0.02, 0.03, (0, 0, 0.08), m=steel, verts=32)
    for a in (math.radians(90), math.radians(210), math.radians(330)):
        tang = Vector((-math.sin(a), math.cos(a), 0))
        foot = Vector(at(a, 0.27, 0.018))
        for s in (-1, 1):
            rod(Vector(at(a, 0.02, 0.27)) + tang * 0.006 * s, foot + tang * 0.006 * s, 0.0045, steel)
            rod(Vector(at(a, 0.02, 0.08)) + tang * 0.005 * s, Vector(at(a, 0.145, 0.144)) + tang * 0.006 * s, 0.0035, steel)
        cyl(0.014, 0.03, tuple(foot - Vector((0, 0, 0.004))), m=rubber, verts=24)
    # the sticks, resting across the hoop, a little apart at their tips
    top = Z0 + depth + 0.0095 + 0.0032 + 0.0068
    stick_m = I.wood('stick', '#e2c596', '#c9a46e', scale=14, axis='Z', coat=0.3, rough=0.4)
    stick((0.22, -0.13, top), (-0.13, 0.12, top), stick_m)
    stick((0.2, -0.17, top), (-0.08, 0.16, top), stick_m)
    reflections()
    studio((0, 0, 0.6), key=420, spread=0.7)
    area('soft', (0, -1.2, 2.2), (0, 0, 0.6), 160, 1.4)
    camera((-0.6, -2.05, 1.38), (0.0, 0.0, 0.335), lens=50)


def skin_mat(name='skin', light='#efe6d2', dark='#d6c8aa', scale=6.0, rough=0.55):
    """A calf or goat skin head: an uneven mottle between a light and a darker tone, a fine grain in it;
    dry, with little sheen."""
    m = mat(name, srgb(light), rough=rough, spec=0.25)
    nt = m.node_tree
    tc = nt.nodes.new('ShaderNodeTexCoord')
    noise = nt.nodes.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = scale
    noise.inputs['Detail'].default_value = 6
    noise.inputs['Roughness'].default_value = 0.6
    nt.links.new(tc.outputs['Object'], noise.inputs['Vector'])
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].position = 0.35
    ramp.color_ramp.elements[0].color = (*srgb(dark), 1)
    ramp.color_ramp.elements[1].position = 0.65
    ramp.color_ramp.elements[1].color = (*srgb(light), 1)
    nt.links.new(noise.outputs['Fac'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], nt.nodes['Principled BSDF'].inputs['Base Color'])
    return add_bump(m, scale=600, strength=0.06)


def bass_drum_body(Rr, depth, shell, head, hoop_m, steel, rods=16):
    """A concert bass drum along local Z from 0 to `depth`: its shell, a skin head at each end under a
    wooden hoop, and for each tension rod a claw over the hoop, the T-handled rod along the shell to its lug."""
    lathe([(Rr, 0.003), (Rr, depth - 0.003)], shell, name='shell')
    for z, up in ((depth, 1), (0.0, -1)):
        flat = [(Rr * f, z + up * 0.006) for f in (0.0, 0.3, 0.6, 0.85, 0.95)]
        weld(lathe((flat + [(Rr - 0.006, z + up * 0.006), (Rr + 0.004, z - up * 0.004), (Rr + 0.005, z - up * 0.02)])[::up], head, name='head'))
        # the hoop: a wooden ring over the head's edge, its outer face square
        lathe([(Rr + 0.004, z - up * 0.03), (Rr + 0.034, z - up * 0.03), (Rr + 0.036, z - up * 0.026), (Rr + 0.036, z + up * 0.012),
               (Rr + 0.032, z + up * 0.016), (Rr + 0.008, z + up * 0.016), (Rr + 0.004, z + up * 0.01)][::up], hoop_m, name='hoop')
    at = ring_at(0, 0, 0)
    for k in range(rods):
        for z, up, off in ((depth, 1, 0.5), (0.0, -1, 0.0)):
            a = 2 * math.pi * (k + off) / rods
            tang = Vector((-math.sin(a), math.cos(a), 0))
            # (the claw hooks over the hoop's outer edge; the rod runs from the lug along the shell through
            # the claw's eye, its T-handle just past the hoop)
            bar([at(a, Rr + 0.026, z + up * 0.016), at(a, Rr + 0.04, z + up * 0.017), at(a, Rr + 0.042, z - up * 0.026),
                 at(a, Rr + 0.05, z - up * 0.036)], 0.016, 0.004, steel, across=tuple(tang), name='claw', bevel=0.0012)
            rod(at(a, Rr + 0.05, z + up * 0.008), at(a, Rr + 0.03, z - up * 0.16), 0.0035, steel)
            box((0.016, 0.014, 0.05), at(a, Rr + 0.012, z - up * 0.16), (0, 0, a), steel, bevel=0.005)
            p = Vector(at(a, Rr + 0.0505, z + up * 0.012))
            rod(tuple(p - tang * 0.018), tuple(p + tang * 0.018), 0.0045, steel)


def bass_drum():
    """A 32-inch concert bass drum, 18 inches deep, in its tilting frame stand, laid out from a photo of a
    real one: a maple shell, calf-look heads under black wooden hoops, sixteen T-rods on each side from claws
    on the hoops to lugs on the shell; the stand's two uprights hold it on pivots at the shell's sides over a
    base of floor rails on casters, the drum tilted back a little toward the player; its beater, a lambswool
    mallet, leaning against the head."""
    steel = I.CHROME
    maple = I.wood('shell', '#c99a60', '#bb8a52', scale=14, axis='Z', coat=0.45, rough=0.35)
    hoop_m = mat('hoop', srgb('#141210'), rough=0.3, coat=0.5, spec=0.4)
    head = skin_mat('head', '#efe6cf', '#bea67e', scale=3.0)
    frame = mat('frame', srgb('#151517'), rough=0.35, spec=0.4)
    rubber = mat('rubber', srgb('#141414'), rough=0.75)
    Rd, depth, Zc, tilt = 0.4064, 0.457, 0.66, R(22)
    g = gather(lambda: bass_drum_body(Rd, depth, maple, head, hoop_m, steel))
    rot = Euler((math.pi / 2 - tilt, 0, 0))
    g.rotation_euler = rot
    g.location = Vector((0, 0, Zc)) - rot.to_matrix() @ Vector((0, 0, depth / 2))
    # the stand: a rail on the floor each side on two casters, joined behind; an upright up each side to the
    # pivot on the shell, its bracket, the tilt lock's knob outside
    W = Rd + 0.075
    for sx in (-1, 1):
        x = sx * W
        rod((x, -0.36, 0.075), (x, 0.36, 0.075), 0.016, frame)
        for y in (-0.36, 0.36):
            cyl(0.02, 0.03, (x, y, 0.075), m=frame, verts=24)
            caster(x, y, steel, rubber, r=0.03, turn=0.0)
        rod((x, 0.0, 0.075), (x, 0.0, Zc), 0.017, frame)
        rod((x, 0.0, 0.3), (x, -0.22, 0.075), 0.011, frame)
        rod((x, 0.0, 0.3), (x, 0.22, 0.075), 0.011, frame)
        cyl(0.024, 0.06, (x, 0.0, Zc), (0, R(90), 0), frame, verts=32)
        cyl(0.04, 0.012, (sx * (Rd + 0.006), 0.0, Zc), (0, R(90), 0), steel, verts=40)
        rod((sx * (Rd + 0.01), 0.0, Zc), (x, 0.0, Zc), 0.011, steel)
        rod((x + sx * 0.03, 0.0, Zc), (x + sx * 0.07, 0.0, Zc), 0.007, steel)
        rod((x + sx * 0.075, 0.0, Zc - 0.035), (x + sx * 0.075, 0.0, Zc + 0.035), 0.009, frame)
    rod((-W, 0.36, 0.075), (W, 0.36, 0.075), 0.016, frame)
    # the beater: its handle on the floor before the drum, its lambswool head against the batter head
    n = Vector((0, -math.cos(tilt), math.sin(tilt)))
    centre = Vector((0, 0, Zc)) + n * (depth / 2 + 0.006)
    touch = centre + Vector((0.2, 0, 0)) + Vector((0, math.sin(tilt), math.cos(tilt))) * -0.2
    wool = mat('wool', srgb('#efe9dc'), rough=1.0)
    wool.node_tree.nodes['Principled BSDF'].inputs['Sheen Weight'].default_value = 0.8
    add_bump(wool, scale=90, strength=0.8)
    headc = touch + n * 0.05
    butt = Vector((0.42, headc.y - 0.26, 0.012))
    d = (headc - butt).normalized()
    # (its lambswool in tufts round a felt core, so its outline is soft and uneven)
    import random
    rnd = random.Random(7)
    sphere(0.036, tuple(headc), wool)
    for i in range(70):
        v = Vector((rnd.gauss(0, 1), rnd.gauss(0, 1), rnd.gauss(0, 1))).normalized()
        sphere(0.017 + rnd.random() * 0.006, tuple(headc + v * 0.033), wool)
    cyl(0.009, 0.03, tuple(headc - d * 0.05), aim(d), steel, verts=24)
    shaft = I.wood('beater', '#b88a54', '#a07444', scale=12, axis='Z', coat=0.3, rough=0.4)
    rod(tuple(butt), tuple(headc - d * 0.04), 0.0068, shaft)
    sphere(0.0075, tuple(butt), shaft)
    reflections()
    studio((0, 0, 0.6), key=440)
    area('soft', (0, -1.8, 2.4), (0, 0, 0.6), 200, 1.6)
    camera((-1.78, -3.3, 1.68), (0.03, 0.0, 0.5), lens=50)


# ---- hand drums ----

def staves_mat(name, light, dark, n=12, seam='#2a160a', alternate=False, coat=0.35, rough=0.4):
    """Wood in staves round local Z: each stave its own tone between `light` and `dark` (or the two in turn),
    a thin dark seam between them, a fine grain along each."""
    m = mat(name, srgb(light), rough=rough, coat=coat)
    nt = m.node_tree
    L = nt.links.new
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    L(tc.outputs['Object'], sep.inputs[0])

    def op(kind, a, b=None, val=None):
        node = nt.nodes.new('ShaderNodeMath')
        node.operation = kind
        for i, x in enumerate((a, b)):
            if x is None:
                continue
            if isinstance(x, (int, float)):
                node.inputs[i].default_value = x
            else:
                L(x, node.inputs[i])
        return node.outputs[0]

    ang = op('ARCTAN2', sep.outputs['Y'], sep.outputs['X'])
    u = op('ADD', op('MULTIPLY', ang, n / (2 * math.pi)), float(n))
    idx = op('FLOOR', u)
    f = op('FRACT', u)
    if alternate:
        tone = op('FLOORED_MODULO', idx, 2.0)
    else:
        wn = nt.nodes.new('ShaderNodeTexWhiteNoise')
        wn.noise_dimensions = '1D'
        L(idx, wn.inputs['W'])
        tone = wn.outputs['Value']
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].color = (*srgb(dark), 1)
    ramp.color_ramp.elements[1].color = (*srgb(light), 1)
    L(tone, ramp.inputs['Fac'])
    # (a grain along the stave: a noise stretched up its length, darkening it a little here and there)
    mp = nt.nodes.new('ShaderNodeMapping')
    mp.inputs['Scale'].default_value = (60.0, 60.0, 3.0)
    L(tc.outputs['Object'], mp.inputs['Vector'])
    noise = nt.nodes.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 2.0
    noise.inputs['Detail'].default_value = 4
    L(mp.outputs['Vector'], noise.inputs['Vector'])
    grain = nt.nodes.new('ShaderNodeMix')
    grain.data_type = 'RGBA'
    grain.blend_type = 'MULTIPLY'
    grain.inputs['Factor'].default_value = 0.35
    L(ramp.outputs['Color'], grain.inputs['A'])
    L(noise.outputs['Fac'], grain.inputs['B'])
    edge = op('LESS_THAN', op('MINIMUM', f, op('SUBTRACT', 1.0, f)), 0.012 * 12 / n)
    mix = nt.nodes.new('ShaderNodeMix')
    mix.data_type = 'RGBA'
    L(edge, mix.inputs['Factor'])
    L(grain.outputs['Result'], mix.inputs['A'])
    mix.inputs['B'].default_value = (*srgb(seam), 1)
    L(mix.outputs['Result'], nt.nodes['Principled BSDF'].inputs['Base Color'])
    return m


def rawhide(name='rawhide'):
    return skin_mat(name, '#c99e64', '#966a38', scale=9.0, rough=0.75)


def conga(cx, cy, Rh, H, shell, head, rim_m, steel, lugs=6, turn=0.0):
    """A conga standing on the floor: its staved body narrow at the foot, swelling to its belly a third of
    the way down and in again to the head; a rawhide head over the top under a rounded black rim, a
    pointed ear below the rim at each lug, the hook from it down to its plate on the shell."""
    prof = [(0.0, 0.8), (0.04, 0.812), (0.15, 0.86), (0.3, 0.95), (0.45, 1.04), (0.57, 1.095), (0.66, 1.115),
            (0.75, 1.105), (0.85, 1.07), (0.93, 1.03), (0.98, 1.005), (1.0, 0.995)]
    lathe([(r * Rh, t * H) for t, r in prof], shell, loc=(cx, cy, 0), name='conga')
    torus(0.8 * Rh, 0.006, (cx, cy, 0.006), m=rim_m)
    top = H
    weld(lathe([(Rh + 0.004, top - 0.018), (Rh + 0.006, top), (Rh, top + 0.012), (Rh - 0.012, top + 0.018), (Rh * 0.95 - 0.01, top + 0.02),
                (Rh * 0.85, top + 0.02), (Rh * 0.6, top + 0.02), (Rh * 0.3, top + 0.02), (0.0, top + 0.02)][::-1], head, loc=(cx, cy, 0), name='head'))
    lathe([(Rh + 0.004, top - 0.032), (Rh + 0.013, top - 0.03), (Rh + 0.018, top - 0.02), (Rh + 0.019, top - 0.002),
           (Rh + 0.015, top + 0.006), (Rh + 0.007, top + 0.007), (Rh + 0.003, top + 0.002)], rim_m, loc=(cx, cy, 0), name='rim')
    at = ring_at(cx, cy, 0)
    plate_m = rim_m
    for k in range(lugs):
        a = turn - math.pi / 2 + 2 * math.pi * k / lugs
        tang = Vector((-math.sin(a), math.cos(a), 0))
        # the ear, a pointed plate below the rim; the hook from it to the lug plate, its nut under that
        ear = [(-0.026, 0.0), (0.026, 0.0), (0.006, -0.03), (-0.006, -0.03)]
        o = outline(ear, 0, 0.004, rim_m, 'ear', bevel=0.0012)
        o.rotation_euler = (R(90), 0, a + math.pi / 2)
        o.location = at(a, Rh + 0.004, top - 0.028)
        r_lug = Rh * 1.06 + 0.012
        rod(at(a, Rh + 0.012, top - 0.05), at(a, r_lug, top - 0.15), 0.0032, steel)
        tube([at(a, Rh + 0.012, top - 0.05), at(a, Rh + 0.016, top - 0.04), at(a, Rh + 0.02, top - 0.046)], 0.0032, steel, name='hook')
        hexp = [(-0.024, 0.0), (-0.012, 0.012), (0.012, 0.012), (0.024, 0.0), (0.012, -0.012), (-0.012, -0.012)]
        o = outline(hexp, 0, 0.006, plate_m, 'lug plate', bevel=0.0015)
        o.rotation_euler = (R(90), 0, a + math.pi / 2)
        o.location = at(a, Rh * 1.06 + 0.002, top - 0.15)
        for s in (-1, 1):
            sphere(0.0028, tuple(Vector(at(a, Rh * 1.06 + 0.008, top - 0.15)) + tang * 0.014 * s), steel)
        cyl(0.0055, 0.012, at(a, r_lug, top - 0.162), m=steel, verts=6)


def bongo(cx, cy, Rh, H, shell, head, rim_m, steel, rubber, lugs=4, turn=0.0):
    """One bongo: a short staved shell, a rawhide head under a black hoop with its ears, the tension rods
    curving out and down from the ears to the bottom ring, their nuts and rubber feet on the floor."""
    z0 = 0.03
    lathe([(Rh * 0.93, z0), (Rh * 0.95, z0 + H * 0.3), (Rh * 0.985, z0 + H * 0.8), (Rh, z0 + H)], shell, loc=(cx, cy, 0), name='bongo')
    top = z0 + H
    weld(lathe([(Rh + 0.003, top - 0.014), (Rh + 0.004, top), (Rh - 0.002, top + 0.009), (Rh - 0.01, top + 0.012),
                (Rh * 0.85, top + 0.013), (Rh * 0.6, top + 0.013), (Rh * 0.3, top + 0.013), (0.0, top + 0.013)][::-1], head, loc=(cx, cy, 0), name='head'))
    lathe([(Rh + 0.003, top - 0.02), (Rh + 0.01, top - 0.02), (Rh + 0.011, top + 0.003), (Rh + 0.006, top + 0.006), (Rh + 0.002, top + 0.002)],
          rim_m, loc=(cx, cy, 0), name='hoop')
    lathe([(Rh * 0.93 + 0.001, z0 - 0.002), (Rh * 0.93 + 0.008, z0 - 0.002), (Rh * 0.93 + 0.008, z0 + 0.02), (Rh * 0.93 + 0.001, z0 + 0.02)],
          rim_m, loc=(cx, cy, 0), name='bottom ring')
    at = ring_at(cx, cy, 0)
    for k in range(lugs):
        a = turn + math.pi / lugs + 2 * math.pi * k / lugs
        box((0.022, 0.02, 0.012), at(a, Rh + 0.017, top - 0.01), (0, 0, a), rim_m, bevel=0.003)
        sphere(0.004, at(a, Rh + 0.027, top - 0.01), steel)
        r1 = Rh * 0.93 + 0.022
        tube([at(a, Rh + 0.024, top - 0.004), at(a, Rh + 0.03, top - 0.02), at(a, r1 + 0.008, top - 0.05),
              at(a, r1, top - 0.1), at(a, r1, z0 + 0.03), at(a, r1, z0 + 0.002)], 0.0033, steel, name='rod')
        box((0.02, 0.022, 0.016), at(a, Rh * 0.93 + 0.014, z0 + 0.008), (0, 0, a), rim_m, bevel=0.003)
        cyl(0.006, 0.008, at(a, r1, z0 - 0.004), m=steel, verts=6)
        cyl(0.0065, 0.02, at(a, r1, 0.01), m=rubber, verts=24)


def congas():
    """Two congas on the floor, a conga and the bigger tumba beside it, laid out from a photo of a real
    pair (their heads 11.75 and 12.5 inches, 30 inches tall, the belly a third of the way down); and before
    them a pair of bongos, the smaller (the macho) on the player's left, joined by their centre block."""
    steel = I.CHROME
    shell = staves_mat('staves', '#a8642e', '#844a20', n=14, coat=0.45, rough=0.32)
    head = rawhide()
    rim_m = mat('rim', srgb('#121214'), rough=0.32, spec=0.4)
    rubber = mat('rubber', srgb('#141414'), rough=0.75)
    conga(-0.2, 0.06, 0.149, 0.76, shell, head, rim_m, steel, turn=R(10))
    conga(0.16, 0.12, 0.159, 0.76, shell, head, rim_m, steel, turn=R(-8))
    bshell = staves_mat('bongo staves', '#c8925a', '#5a3018', n=10, alternate=True, coat=0.45, rough=0.32)
    bh = rawhide('bongo head')
    t = R(-18)
    ux, uy = math.cos(t), math.sin(t)
    bx, by = 0.5, -0.24
    cx1, cy1 = bx - ux * 0.105, by - uy * 0.105
    cx2, cy2 = bx + ux * 0.12, by + uy * 0.12
    bongo(cx1, cy1, 0.089, 0.15, bshell, bh, rim_m, steel, rubber, turn=t)
    bongo(cx2, cy2, 0.108, 0.15, bshell, bh, rim_m, steel, rubber, turn=t)
    box((0.07, 0.05, 0.075), (bx + ux * 0.005, by + uy * 0.005, 0.11), (0, 0, t), mat('block', srgb('#2a1a10'), rough=0.4, coat=0.3), bevel=0.006)
    reflections()
    studio((0.05, 0, 0.45), key=440, spread=0.8)
    area('soft', (0, -1.6, 2.2), (0, 0, 0.45), 180, 1.4)
    camera((-0.5, -2.6, 1.45), (0.15, 0.0, 0.36), lens=54)


def syahi_mat():
    """The black tuning paste on a tabla's head: dark grey, its fine rings showing in the light."""
    m = mat('syahi', srgb('#0e0d0c'), rough=0.62, spec=0.12)
    return add_bump(m, scale=700, strength=0.08, kind='rings')


def tabla_drum(cx, cy, H, prof, body, head, braid, strap, syahi, ring, spot_r, spot_off=0.0, straps=24,
               blocks=None, turn=0.0):
    """One drum of a tabla pair sitting in its cloth ring: its body turned to `prof` ((height share, radius)
    up from the foot), the goat-skin head with its outer ring of skin and the black syahi, the braided hoop
    round its edge, the leather straps laced from the braid down to a ring at its foot, held out by the
    body's swell and, on the dayan, by the wooden blocks under them."""
    zb = 0.045
    pts = [(r, zb + t * H) for t, r in prof]
    lathe(pts, body, loc=(cx, cy, 0), name='tabla')
    Rt = prof[-1][1]
    top = zb + H
    # the head: the skin over the edge, its outer ring, the syahi (off the middle on the bayan)
    weld(lathe([(Rt + 0.002, top - 0.012), (Rt + 0.003, top - 0.002), (Rt - 0.004, top + 0.003)] +
               [(Rt * f, top + 0.003) for f in (0.95, 0.85, 0.6, 0.3, 0.0)], head, loc=(cx, cy, 0), name='head'))
    lathe([(Rt + 0.001, top + 0.0032), (Rt - 0.004, top + 0.0045), (Rt * 0.86, top + 0.0045), (Rt * 0.84, top + 0.0032)],
          head, loc=(cx, cy, 0), name='kinar')
    a_off = turn - math.pi / 2
    sx, sy = cx + math.cos(a_off) * spot_off, cy + math.sin(a_off) * spot_off
    weld(lathe([(spot_r, top + 0.0032), (spot_r * 0.92, top + 0.0045), (spot_r * 0.6, top + 0.0052), (0.0, top + 0.0056)][::-1],
               syahi, loc=(sx, sy, 0), name='syahi'))
    # the braid round the edge: a ring of plaited leather, its plaits leaning one way then the other
    gz = top - 0.012
    torus(Rt + 0.008, 0.0085, (cx, cy, gz), m=braid)
    at = ring_at(cx, cy, 0)
    n = int(2 * math.pi * Rt / 0.011)
    for k in range(n):
        a = 2 * math.pi * k / n
        s = sphere(1.0, at(a, Rt + 0.011, gz + (0.0035 if k % 2 else -0.0035)), braid)
        s.scale = (0.006, 0.0105, 0.0055)
        s.rotation_euler = (R(42) if k % 2 else R(-42), 0, a)

    def body_r(z):
        for (r0, z0), (r1, z1) in zip(pts, pts[1:]):
            if z0 <= z <= z1:
                return r0 + (r1 - r0) * (z - z0) / (z1 - z0)
        return pts[0][0] if z < pts[0][1] else pts[-1][0]

    def taut(cands):
        """The line a taut strap takes past these (height, radius) points: their outer hull."""
        cands = sorted(cands)
        hull = []
        for p in cands:
            while len(hull) >= 2:
                (z1, r1), (z2, r2) = hull[-2], hull[-1]
                if (z2 - z1) * (p[1] - r1) - (r2 - r1) * (p[0] - z1) >= 0:
                    hull.pop()
                else:
                    break
            hull.append(p)
        return hull

    # the foot ring the straps run down to
    rb = prof[0][1]
    torus(rb + 0.004, 0.006, (cx, cy, zb + 0.008), m=braid)
    for k in range(straps):
        a = turn + 2 * math.pi * (k + 0.5) / straps
        tang = (-math.sin(a), math.cos(a), 0)
        cands = [(gz - 0.006, Rt + 0.012), (zb + 0.008, rb + 0.008)]
        cands += [(zb + 0.012 + (gz - zb - 0.02) * i / 40, body_r(zb + 0.012 + (gz - zb - 0.02) * i / 40) + 0.0025) for i in range(41)]
        for (ba, bz, br, bl) in (blocks or []):
            da = (a - ba + math.pi) % (2 * math.pi) - math.pi
            d = abs(math.sin(da)) * body_r(bz)
            if abs(da) < math.pi / 2 and d < bl / 2:
                # (over a block: its round side, as far out as the block reaches at this strap)
                rc = math.hypot(body_r(bz) + br, d)
                cands += [(bz + br * math.sin(R(q)), rc + br * math.cos(R(q)) + 0.0012) for q in range(-90, 91, 15)]
        path = [at(a, r, z) for z, r in taut(cands)]
        bar(path, 0.012, 0.0016, strap, across=tang, name='strap', bevel=0.0006)
    for (ba, bz, br, bl) in (blocks or []):
        # (a block lies across the straps, against the body)
        c = at(ba, body_r(bz) + br + 0.001, bz)
        cyl(br, bl, c, (R(90), 0, ba), body, verts=32)
    # the cloth ring it sits in: black, a silver braid round its side
    t = torus(rb + 0.012, 0.042, (cx, cy, 0.03), m=ring)
    t.scale = (1, 1, 0.72)
    lathe([(rb + 0.0515, 0.017), (rb + 0.0548, 0.021), (rb + 0.0552, 0.027), (rb + 0.0535, 0.031)], mat('braid', srgb('#a8a49a'), metallic=0.4, rough=0.5),
          loc=(cx, cy, 0), name='braid')


def tabla():
    """A tabla pair on their cloth rings, laid out from a measured side view of a real pair: the metal bayan
    (its head 9 inches, a round pot) on the player's left, the wooden dayan (its head 5.5 inches, a tall
    barrel with eight tuning blocks under its straps) on the right; each head with its black syahi."""
    nickel = mat('bayan', srgb('#d9d4ca'), metallic=1.0, rough=0.2)
    add_bump(nickel, scale=120, strength=0.04)
    wood = I.wood('dayan', '#6e3c1c', '#623418', scale=16, axis='Z', coat=0.3, rough=0.35)
    goat = skin_mat('puri', '#dcc8a0', '#bca478', scale=14.0, rough=0.7)
    braid = mat('gajra', srgb('#7a6448'), rough=0.8, spec=0.3)
    add_bump(braid, scale=300, strength=0.3)
    strap = mat('baddhi', srgb('#b08648'), rough=0.75, spec=0.3)
    add_bump(strap, scale=500, strength=0.15)
    syahi = syahi_mat()
    ring = mat('cloth', srgb('#141416'), rough=0.95, spec=0.2)
    # the bayan: (height share, radius) from its foot up, as measured
    bayan_prof = [(0.0, 0.07), (0.06, 0.092), (0.16, 0.115), (0.3, 0.132), (0.45, 0.139), (0.6, 0.137),
                  (0.75, 0.13), (0.88, 0.122), (0.96, 0.118), (1.0, 0.117)]
    tabla_drum(-0.16, 0.02, 0.215, bayan_prof, nickel, goat, braid, strap, syahi, ring, spot_r=0.043, spot_off=0.025,
               straps=22, turn=R(5))
    dayan_prof = [(0.0, 0.072), (0.1, 0.076), (0.25, 0.08), (0.4, 0.083), (0.55, 0.0825), (0.7, 0.079), (0.85, 0.074),
                  (0.95, 0.071), (1.0, 0.07)]
    blocks = [(R(22.5 + 90 * k), 0.045 + 0.215 * 0.62, 0.0135, 0.055) for k in range(4)]
    blocks += [(R(67.5 + 90 * k), 0.045 + 0.215 * 0.36, 0.0135, 0.055) for k in range(4)]
    tabla_drum(0.17, 0.0, 0.215, dayan_prof, wood, goat, braid, strap, syahi, ring, spot_r=0.03, straps=24, blocks=blocks,
               turn=R(-5))
    reflections()
    studio((0, 0, 0.12), key=380, spread=0.5)
    area('soft', (0, -1.0, 1.4), (0, 0, 0.12), 120, 1.0)
    camera((-0.3, -1.45, 0.72), (0.0, 0.0, 0.128), lens=82)


# ---- small percussion ----

def bronze_mat(name='bronze', color='#bf8838'):
    """Cymbal bronze: its lathe rings catching the light."""
    m = mat(name, srgb(color), metallic=1.0, rough=0.24)
    return add_bump(m, scale=70, strength=0.1, kind='rings')


def cymbal_disc(R_, loc, rot, m, bell=0.075, bell_h=0.026, drop=0.028):
    """A cymbal lying in its local XY: its bell, the bow falling away to the edge; a hole through the bell."""
    prof = [(0.007, bell_h + drop), (bell * 0.45, bell_h + drop - 0.002), (bell * 0.8, bell_h * 0.75 + drop),
            (bell, bell_h * 0.15 + drop), (bell * 1.15, drop * 0.96)]
    for i in range(1, 9):
        t = i / 8
        r = bell * 1.15 + (R_ - bell * 1.15) * t
        prof.append((r, drop * 0.96 * (1 - t) ** 1.25))
    o = lathe(prof[::-1], m, loc=loc, rot=rot, name='cymbal', segments=128)
    o.modifiers['solid'].thickness = 0.0018
    return o


def tambourine(cx, cy, z, m_shell, head, metal, R_=0.127, H=0.05, pairs=8, turn=0.0):
    """A concert tambourine lying on its back: a wooden shell with a skin head, its jingles in pairs in the
    slots round the shell, each pair cupped face to face on the pin across its slot, parallel to the drum's
    axis (so lying flat, the jingles lie flat too, through the shell and out past it)."""
    lathe([(R_ - 0.008, z), (R_, z), (R_, z + H), (R_ - 0.008, z + H)], m_shell, loc=(cx, cy, 0), name='tambourine')
    lathe([(R_ - 0.008, z), (R_ - 0.008, z + H)], m_shell, loc=(cx, cy, 0), name='tambourine inside')
    weld(lathe([(R_ + 0.001, z + H - 0.012), (R_ + 0.002, z + H), (R_ - 0.004, z + H + 0.003)] +
               [(R_ * f, z + H + 0.003) for f in (0.95, 0.85, 0.6, 0.3, 0.0)], head, loc=(cx, cy, 0), name='head'))
    slot = mat('slot', srgb('#0a0806'), rough=0.9)
    at = ring_at(cx, cy, 0)
    for k in range(pairs):
        a = turn + 2 * math.pi * (k + 0.5) / pairs
        box((0.056, 0.0102, 0.026), at(a, R_ - 0.004, z + H * 0.45), (0, 0, a + math.pi / 2), slot)
        c = Vector(at(a, R_ - 0.004, z + H * 0.45))
        rod(tuple(c - Vector((0, 0, 0.013))), tuple(c + Vector((0, 0, 0.013))), 0.0011, metal)
        for s in (-1, 1):
            # (each cupped toward the other, their rims nearly touching)
            j = cone(0.023, 0.006, 0.0032, tuple(c + Vector((0, 0, s * 0.0034))), (0, math.pi if s > 0 else 0, 0), metal, verts=48)
            j.modifiers.new('solid', 'SOLIDIFY').thickness = 0.0007


def triangle_shape(c, side, r, m, turn=0.0, gap=0.018, corner=0.012):
    """A triangle bar standing in a vertical plane round `c`: hung from its top corner, open at its lower
    left corner, its corners bent round."""
    h = side * math.sqrt(3) / 2
    # (the corners in the plane: top, lower right, lower left; then the path from beside the open corner)
    A, B, C = Vector((0, 0, h * 2 / 3)), Vector((side / 2, 0, -h / 3)), Vector((-side / 2, 0, -h / 3))
    pts = []

    def corner_arc(P, Pin, Pout, n=6):
        u, v = (Pin - P).normalized(), (Pout - P).normalized()
        a0, a1 = P + u * corner, P + v * corner
        return [a0 * (1 - t) ** 2 + P * 2 * t * (1 - t) + a1 * t * t for t in (k / n for k in range(n + 1))]

    start = C + (B - C).normalized() * gap
    pts.append(start)
    pts += corner_arc(B, C, A)
    pts += corner_arc(A, B, C)
    pts.append(C + (A - C).normalized() * gap)
    from mathutils import Matrix
    M = Matrix.Rotation(turn, 3, 'Z')
    world = [tuple(Vector(c) + M @ p) for p in pts]
    tube(world, r, m, name='triangle', resolution=12)
    return Vector(c) + M @ A


def hand_percussion():
    """A trap table of small percussion with a suspended cymbal on its stand behind it, laid out from photos
    of real ones: on the table's plush, a headed tambourine with its jingles, a pair of claves, a wood block
    with its slots, a tube shaker, a pair of finger cymbals on their elastics, and the triangle's beater; the
    triangle hanging from its holder at the table's corner."""
    steel = I.CHROME
    bronze = bronze_mat()
    plush = mat('plush', srgb('#32070b'), rough=1.0, spec=0.15)
    add_bump(plush, scale=900, strength=0.35)
    black = mat('black', srgb('#141416'), rough=0.38, spec=0.4)
    rubber = mat('rubber', srgb('#141414'), rough=0.75)
    T = 0.62  # the table top's height
    # the table: a black tray with its plush, on a column and tripod like a stand's
    box((0.66, 0.42, 0.024), (0, 0, T - 0.012), m=black, bevel=0.006)
    box((0.648, 0.408, 0.012), (0, 0, T + 0.006), m=plush, bevel=0.005)
    top = T + 0.012
    box((0.12, 0.12, 0.02), (0, 0, T - 0.034), m=black, bevel=0.004)
    rod((0, 0, T - 0.04), (0, 0, 0.28), 0.012, steel)
    rod((0, 0, 0.3), (0, 0, 0.1), 0.015, steel)
    cyl(0.02, 0.035, (0, 0, 0.3), m=steel, verts=32)
    rod((0.02, 0, 0.3), (0.05, 0, 0.3), 0.0035, steel)
    cyl(0.021, 0.04, (0, 0, 0.12), m=steel, verts=32)
    for a in (R(90), R(210), R(330)):
        foot = (math.cos(a) * 0.3, math.sin(a) * 0.3, 0.015)
        rod((math.cos(a) * 0.02, math.sin(a) * 0.02, 0.12), foot, 0.0065, steel)
        cyl(0.012, 0.026, (foot[0], foot[1], 0.013), m=rubber, verts=24)
    # the tambourine, front left
    shell = I.wood('tambourine', '#6e3818', '#623014', scale=14, axis='Z', coat=0.6, rough=0.3)
    calf = skin_mat('tambourine head', '#ece0c4', '#cdb890', scale=8.0, rough=0.6)
    tambourine(-0.17, -0.035, top, shell, calf, bronze_mat('jingles', '#d8b468'), turn=R(8))
    # the finger cymbals, front middle, on their black elastics
    for x, y in ((0.035, -0.135), (0.085, -0.11)):
        cymbal_disc(0.028, (x, y, top + 0.0012), (0, 0, 0), bronze, bell=0.012, bell_h=0.007, drop=0.003)
        torus(0.011, 0.0022, (x, y, top + 0.014), (R(70), 0, R(30)), black)
    # the claves, crossed, front right
    hard = I.wood('claves', '#c9a066', '#b48a54', scale=12, axis='Z', coat=0.4, rough=0.35)
    for a, b in (((0.12, -0.17, top + 0.011), (0.3, -0.07, top + 0.011)), ((0.15, -0.06, top + 0.011 + 0.0215), (0.3, -0.155, top + 0.012))):
        o = rod(a, b, 0.011, hard)
        o.modifiers['bevel'].width = 0.004
    # the wood block, right
    maple = I.wood('wood block', '#c48c52', '#b07a44', scale=10, axis='X', coat=0.3, rough=0.4)
    wb = (0.2, 0.08, top + 0.028)
    box((0.19, 0.068, 0.056), wb, (0, 0, R(-12)), maple, bevel=0.008)
    dark = mat('slot', srgb('#0c0906'), rough=0.9)
    for s in (-1, 1):
        dx, dy = -math.sin(R(-12)) * 0.0342 * s, math.cos(R(-12)) * 0.0342 * s
        box((0.16, 0.002, 0.008), (wb[0] + dx, wb[1] + dy, wb[2] + 0.012), (0, 0, R(-12)), dark)
    # the shaker, at the back, an aluminium tube with black caps
    alu = mat('aluminium', srgb('#c9ccd0'), metallic=1.0, rough=0.32)
    sa = R(8)
    c = Vector((-0.05, 0.13, top + 0.02))
    d = Vector((math.cos(sa), math.sin(sa), 0))
    cyl(0.02, 0.17, tuple(c), aim(d), alu, verts=48)
    for s in (-1, 1):
        cyl(0.021, 0.014, tuple(c + d * 0.088 * s), aim(d), black, verts=48)
    # the triangle's beater on the table, its grip toward us
    rod((0.0, -0.06, top + 0.004), (0.17, 0.02, top + 0.004), 0.0025, steel)
    rod((-0.04, -0.079, top + 0.0055), (0.02, -0.051, top + 0.0055), 0.0055, rubber)
    # the triangle's holder at the right back corner: a post clamped to the tray, its arm, the clip and the
    # loop of line, the triangle hanging from it
    px, py = 0.3, 0.18
    box((0.03, 0.03, 0.05), (px, py + 0.02, T - 0.01), m=black, bevel=0.004)
    rod((px, py + 0.025, T - 0.03), (px, py + 0.025, T + 0.36), 0.0065, steel)
    rod((px, py + 0.025, T + 0.355), (px - 0.13, py + 0.025, T + 0.355), 0.005, steel)
    box((0.018, 0.012, 0.03), (px - 0.13, py + 0.025, T + 0.343), m=black, bevel=0.003)
    tri_top = triangle_shape((px - 0.13, py + 0.025, T + 0.2), 0.165, 0.0042, mat('triangle', srgb('#d6d9dc'), metallic=1.0, rough=0.18), turn=R(-20))
    line = mat('line', srgb('#e8e4da'), rough=0.6)
    tube([(px - 0.133, py + 0.025, T + 0.328), (px - 0.137, py + 0.023, tri_top.z + 0.03), tuple(tri_top + Vector((-0.004, 0, 0.004)))], 0.0011, line, name='loop')
    tube([(px - 0.127, py + 0.025, T + 0.328), (px - 0.123, py + 0.027, tri_top.z + 0.03), tuple(tri_top + Vector((0.004, 0, 0.004)))], 0.0011, line, name='loop')
    # the suspended cymbal behind, on its straight stand: tripod, column, the felts and wing nut on top
    sx, sy, H = -0.17, 0.4, 0.93
    for a in (R(30), R(150), R(270)):
        foot = (sx + math.cos(a) * 0.32, sy + math.sin(a) * 0.32, 0.015)
        rod((sx + math.cos(a) * 0.02, sy + math.sin(a) * 0.02, 0.34), foot, 0.007, steel)
        cyl(0.013, 0.026, (foot[0], foot[1], 0.013), m=rubber, verts=24)
        rod((sx, sy, 0.14), (sx + math.cos(a) * 0.17, sy + math.sin(a) * 0.17, 0.2), 0.005, steel)
    rod((sx, sy, 0.12), (sx, sy, 0.55), 0.0125, steel)
    cyl(0.019, 0.035, (sx, sy, 0.55), m=steel, verts=32)
    cyl(0.019, 0.03, (sx, sy, 0.34), m=steel, verts=32)
    cyl(0.019, 0.03, (sx, sy, 0.14), m=steel, verts=32)
    rod((sx, sy, 0.55), (sx, sy, H - 0.01), 0.0095, steel)
    tilt = (R(-8), R(5), 0)
    felt = mat('felt', srgb('#2a2a2c'), rough=0.95)
    up = Euler(tilt).to_matrix() @ Vector((0, 0, 1))
    base = Vector((sx, sy, H))
    cyl(0.02, 0.012, tuple(base - up * 0.006), tilt, felt, verts=32)
    cymbal_disc(0.2286, tuple(base), tilt, bronze)
    cyl(0.02, 0.012, tuple(base + up * 0.06), tilt, felt, verts=32)
    rod(tuple(base - up * 0.01), tuple(base + up * 0.08), 0.004, steel)
    box((0.04, 0.008, 0.016), tuple(base + up * 0.076), tilt, steel, bevel=0.003)
    reflections()
    studio((0, 0.1, 0.65), key=440, spread=0.8)
    area('soft', (0, -1.4, 2.4), (0, 0.1, 0.65), 200, 1.4)
    camera((-0.62, -2.75, 2.05), (0.0, 0.12, 0.47), lens=50)


# ---- glockenspiel ----

def glockenspiel():
    """An orchestral glockenspiel in its open case, laid out from photos of real ones (a top view of the
    bars and a case on its stand): two and a half octaves from F to C, 19 naturals in front and 13 sharps in
    the raised row behind, steel bars 30 mm wide graduated from 170 mm at the low F to 94 mm at the top C
    (as the top view has them), each held at its two nodes by pins over a felt-topped rail; the naturals'
    front ends in a line along the case's front, the sharps' back ends along its back. The case is open, its
    lid off; two mallets with hard round heads lie across the bars."""
    steel_bar = mat('bars', srgb('#bcc0c6'), metallic=1.0, rough=0.3)
    add_bump(steel_bar, scale=1200, strength=0.02)
    tolex = add_bump(mat('tolex', srgb('#151516'), rough=0.8, spec=0.25), scale=700, strength=0.25)
    felt = mat('felt', srgb('#3e0e10'), rough=1.0, spec=0.15)
    add_bump(felt, scale=900, strength=0.3)
    bed = mat('bed', srgb('#141414'), rough=1.0, spec=0.15)
    add_bump(bed, scale=900, strength=0.3)
    alu = mat('trim', srgb('#c9ccd0'), metallic=1.0, rough=0.3)
    rail_m = mat('rail', srgb('#1e1a18'), rough=0.6)
    pin = I.CHROME
    hole = mat('hole', srgb('#050505'), rough=0.9)
    W, gap, T = 0.03, 0.0035, 0.008
    step = W + gap
    names = 'FGABCDEFGABCDEFGABC'
    # (each natural's semitones above the low F)
    semis = {'F': 0, 'G': 2, 'A': 4, 'B': 6, 'C': 7, 'D': 9, 'E': 11}

    def length(s):
        return 0.17 * 0.55 ** (s / 31)

    n = len(names)
    x0 = -step * n / 2
    yf = -0.13
    zb = 0.075
    lengths_n, xs = [], []
    for i, c in enumerate(names):
        lengths_n.append(length(12 * (i // 7) + semis[c]))
        xs.append(x0 + step * (i + 0.5))
    yb = yf + lengths_n[0] - 0.016 + length(1)
    sharp_after = set('FGACD')

    def bar_at(x, y0, L, z):
        box((W, L, T), (x, y0 + L / 2, z + T / 2), m=steel_bar, bevel=0.0028)
        for f in (0.224, 0.776):
            cyl(0.0032, 0.0012, (x, y0 + L * f, z + T + 0.0004), m=hole, verts=16)
            cyl(0.0016, 0.004, (x, y0 + L * f, z + T + 0.0012), m=pin, verts=12)

    # the naturals on their two rails
    for i in range(n):
        bar_at(xs[i], yf, lengths_n[i], zb)
    for f in (0.224, 0.776):
        a = Vector((xs[0] - step / 2, yf + lengths_n[0] * f, zb - 0.006))
        b = Vector((xs[-1] + step / 2, yf + lengths_n[-1] * f, zb - 0.006))
        rod(tuple(a - Vector((0, 0, 0.012))), tuple(b - Vector((0, 0, 0.012))), 0.009, rail_m)
        bar([a, b], 0.014, 0.006, felt, across=(0, 0, 1), name='felt rail', bevel=0.002)
    # the sharps on theirs, a step higher, their back ends along the case's back
    zs = zb + 0.024
    sx, sl = [], []
    for i, c in enumerate(names[:-1]):
        if c in sharp_after:
            s = 12 * (i // 7) + semis[c] + 1
            L = length(s)
            x = xs[i] + step / 2
            bar_at(x, yb - L, L, zs)
            sx.append(x)
            sl.append(L)
    for f in (0.224, 0.776):
        a = Vector((sx[0] - step, yb - sl[0] * f, zs - 0.006))
        b = Vector((sx[-1] + step, yb - sl[-1] * f, zs - 0.006))
        bar([a, b], 0.014, 0.006, felt, across=(0, 0, 1), name='felt rail', bevel=0.002)
    # the case: its walls in black tolex with an aluminium edge, the felt-lined bed, the step under the
    # sharps; the handle and two latches on its front; the lid open behind, lined in felt
    X = step * n / 2 + 0.035
    Y0, Y1 = yf - 0.03, yb + 0.03
    D = Y1 - Y0
    H = 0.085
    box((2 * X, D, 0.02), (0, (Y0 + Y1) / 2, 0.01), m=tolex, bevel=0.004)
    for x in (-X + 0.0075, X - 0.0075):
        box((0.015, D, H), (x, (Y0 + Y1) / 2, H / 2), m=tolex, bevel=0.003)
    for y in (Y0 + 0.0075, Y1 - 0.0075):
        box((2 * X, 0.015, H), (0, y, H / 2), m=tolex, bevel=0.003)
    box((2 * X - 0.03, D - 0.03, 0.04), (0, (Y0 + Y1) / 2, 0.04), m=bed)
    ymid = yf + lengths_n[0] - 0.02
    box((2 * X - 0.03, Y1 - 0.015 - ymid, 0.064), (0, (ymid + Y1 - 0.015) / 2, 0.05), m=bed, bevel=0.003)
    for x in (-X, X):
        box((0.004, D + 0.004, 0.006), (x, (Y0 + Y1) / 2, H - 0.001), m=alu)
    for y in (Y0, Y1):
        box((2 * X + 0.004, 0.004, 0.006), (0, y, H - 0.001), m=alu)
    for x in (-0.22, 0.22):
        box((0.03, 0.008, 0.04), (x, Y0 - 0.003, H - 0.025), m=alu, bevel=0.002)
    tube([(-0.06, Y0 - 0.004, 0.045), (-0.055, Y0 - 0.03, 0.05), (0.055, Y0 - 0.03, 0.05), (0.06, Y0 - 0.004, 0.045)], 0.007, tolex, name='handle')
    # (the lid's hinges on the back edge)
    for x in (-0.24, 0.24):
        box((0.04, 0.01, 0.02), (x, Y1 + 0.004, H - 0.008), m=alu, bevel=0.002)
    # the mallets across the naturals: hard round heads on birch shafts, their handles toward the player
    head = mat('mallet head', srgb('#6a1218'), rough=0.35, coat=0.4)
    shaft = I.wood('mallet', '#e0c49a', '#ccac80', scale=14, axis='Z', coat=0.3, rough=0.4)
    zt = zb + T
    for hx, hy, ex, ey in ((0.05, 0.02, 0.22, -0.3), (0.115, 0.03, 0.27, -0.27)):
        r = 0.0125
        c = Vector((hx, hy, zt + r))
        e = Vector((ex, ey, zt + 0.004))
        sphere(r, tuple(c), head)
        rod(tuple(c + (e - c).normalized() * r * 0.8), tuple(e), 0.0035, shaft)
    reflections(top=0.75, bottom=0.08, horizon=0.1)
    studio((0, 0.05, 0.1), key=420, spread=0.55)
    area('soft', (0, -1.1, 1.5), (0, 0.05, 0.08), 140, 1.1)
    camera((-0.31, -0.97, 1.02), (0.0, 0.03, 0.035), lens=50)


SCENES = {
    'glockenspiel': glockenspiel,
    'timpani': timpani,
    'snare-drum': snare_drum,
    'bass-drum': bass_drum,
    'congas': congas,
    'tabla': tabla,
    'hand-percussion': hand_percussion,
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
