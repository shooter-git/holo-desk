# Pictures of instruments from gamelan and other traditions for their windows' stage: a saron, a bonang,
# a singing bowl, angklung, a khaen and a steel pan, each laid out from measured photos of real ones.
# Each is shown as its player would find it, low notes to the player's left (ours, seen from the
# player's side), in a three-quarter view a little from above.
# blender -b -P world.py -- NAME OUT.webp [samples]   (NAME: one of SCENES below)
import math
import os
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(__file__))
from common import (add_bump, box, camera, cyl, floor_catcher, lathe, mat, outline, render, reset, rod, sphere, srgb,
                    studio, torus, tube)
import instruments as I

R = math.radians


# ---- shared pieces ----

def frame(fill=0.85, w=1120, h=630):
    """Fits the picture to the instrument: the lens so it fills `fill` of the frame's limiting
    dimension, the camera's shift so it sits in the middle (the view itself is left as it is)."""
    from bpy_extras.object_utils import world_to_camera_view
    scene = bpy.context.scene
    cam = scene.camera
    scene.render.resolution_x, scene.render.resolution_y = w, h
    bpy.context.view_layer.update()
    deps = bpy.context.evaluated_depsgraph_get()
    pts = []
    for o in scene.objects:
        if o.type not in ('MESH', 'CURVE') or o.is_shadow_catcher or o.hide_render:
            continue
        eo = o.evaluated_get(deps)
        me = eo.to_mesh()
        step = max(1, len(me.vertices) // 400)
        pts += [eo.matrix_world @ me.vertices[i].co for i in range(0, len(me.vertices), step)]
        eo.to_mesh_clear()
    for _ in range(3):
        bpy.context.view_layer.update()
        ndc = [world_to_camera_view(scene, cam, p) for p in pts]
        x0, x1 = min(p.x for p in ndc), max(p.x for p in ndc)
        y0, y1 = min(p.y for p in ndc), max(p.y for p in ndc)
        k = fill / max(x1 - x0, y1 - y0)
        cam.data.lens *= k
        cam.data.shift_x = (cam.data.shift_x + ((x0 + x1) / 2 - 0.5)) * k
        cam.data.shift_y = (cam.data.shift_y + ((y0 + y1) / 2 - 0.5) * h / w) * k


def look(o, target):
    o.rotation_euler = (Vector(target) - o.location).to_track_quat('-Z', 'Y').to_euler()


def aim(v):
    """The rotation that turns +Z toward v."""
    return Vector((0, 0, 1)).rotation_difference(Vector(v).normalized()).to_euler()


def bronze(name='bronze', color='#b39a62', rough=0.3):
    """Forged bronze: a little uneven in its sheen, as hammered and filed metal is."""
    m = mat(name, srgb(color), metallic=1.0, rough=rough)
    nt = m.node_tree
    noise = nt.nodes.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 18
    noise.inputs['Detail'].default_value = 6
    ramp = nt.nodes.new('ShaderNodeMapRange')
    ramp.inputs['To Min'].default_value = rough * 0.7
    ramp.inputs['To Max'].default_value = rough * 1.4
    nt.links.new(noise.outputs['Fac'], ramp.inputs['Value'])
    nt.links.new(ramp.outputs['Result'], nt.nodes['Principled BSDF'].inputs['Roughness'])
    return add_bump(m, scale=40, strength=0.015)


def lacquer():
    return (mat('dark lacquer', srgb('#1a0e08'), rough=0.34, coat=0.25),
            mat('red lacquer', srgb('#6e0d0a'), rough=0.45, coat=0.1),
            mat('gold leaf', srgb('#d6a640'), metallic=1.0, rough=0.3))


def spiral(cx, cy, r0, r1, a0, a1, n=28):
    """Points round a spiral in a plane, its radius going from r0 to r1 as its angle goes from a0 to a1."""
    return [(cx + (r0 + (r1 - r0) * k / n) * math.cos(a0 + (a1 - a0) * k / n),
             cy + (r0 + (r1 - r0) * k / n) * math.sin(a0 + (a1 - a0) * k / n)) for k in range(n + 1)]


def relief(curves, m, place, r=0.002, flat=0.5, name='relief'):
    """Beads in a plane: each curve (u, v points) a raised round line, `place` (location, rotation)
    turning (u, v, 0) into the world; flattened toward the surface it stands on."""
    objs = []
    for c in curves:
        o = tube([(u, v, 0.0) for u, v in c], r, m, name=name, resolution=8)
        o.location, o.rotation_euler = place[0], place[1]
        o.scale = (1, 1, flat)
        objs.append(o)
    return objs


def ribbon(path, widths):
    """A flat shape along a path (u, v points): as wide as `widths` says at each point, pointed where it
    says almost nothing."""
    left, right = [], []
    n = len(path)
    for i, (u, v) in enumerate(path):
        a, b = path[max(0, i - 1)], path[min(n - 1, i + 1)]
        tu, tv = b[0] - a[0], b[1] - a[1]
        L = math.hypot(tu, tv) or 1.0
        nu, nv = -tv / L, tu / L
        w = max(widths[i], 0.0002) / 2
        left.append((u + nu * w, v + nv * w))
        right.append((u - nu * w, v - nv * w))
    return left + list(reversed(right))


def carving(shapes, m, place, depth=0.0016, bevel=0.0006, name='carving'):
    """Gilded relief: flat shapes (u, v outlines) raised `depth` off a surface, their edges eased;
    `place` (location, rotation) turns (u, v, 0) into the world."""
    objs = []
    for pts in shapes:
        o = outline(pts, 0.0, depth, m, name, bevel=bevel)
        o.location, o.rotation_euler = place[0], place[1]
        objs.append(o)
    return objs


def leaf_widths(n, wmax, start=0.6):
    """A leaf's widths along its n points: from `start` of its widest, swelling for a third of its
    length, then narrowing to a point."""
    out = []
    for k in range(n):
        t = k / (n - 1)
        w = start + (1 - start) * t / 0.35 if t < 0.35 else ((1 - t) / 0.65) ** 0.9
        out.append(wmax * w + wmax * 0.04)
    return out


def vine(W, H, turns=3, rosette=True, bold=1.0):
    """A carved vine for a panel W wide and H high, centred on (0, 0), mirrored about its middle: a stem
    waving out to each end, a broad leaf curling off each crest, alternately up and down, a pointed
    leaf and a small curl between, and a flower in the middle."""
    shapes = []
    u0, u1 = (0.12 if rosette else 0.03) * W, 0.49 * W
    lam = (u1 - u0) / turns
    A = 0.17 * H
    for side in (-1, 1):
        n = 24 * turns
        stem = [(u0 + (u1 - u0) * k / n, A * math.sin(math.pi * k / n * turns)) for k in range(n + 1)]
        shapes.append([(side * u, v) for u, v in ribbon(stem, [bold * 0.075 * H * (1 - 0.4 * k / n) for k in range(n + 1)])])
        for j in range(turns):
            uc = u0 + lam * (j + 0.5)
            s = 1 if j % 2 == 0 else -1
            r0 = min(0.17 * H, 0.3 * lam)
            # the broad leaf: out of the crest, over and curling back toward the middle
            sp = [(uc - lam * 0.3 + lam * 0.3 * t, s * (A * (0.6 + 0.4 * t))) for t in (0.0, 0.5)]
            sp += spiral(uc, s * (A + r0), r0, r0 * 0.28, -s * R(90), -s * R(90) + s * R(320), n=24)
            shapes.append([(side * u, v) for u, v in ribbon(sp, leaf_widths(len(sp), bold * 0.62 * r0, start=0.5))])
            # a pointed leaf off the stem's other side, sweeping outward
            pts = [(uc + lam * 0.05 + lam * 0.5 * t, -s * (0.03 * H + 0.3 * H * math.sin(math.pi * t * 0.75))) for t in [k / 12 for k in range(13)]]
            shapes.append([(side * u, v) for u, v in ribbon(pts, [bold * 0.15 * H * math.sin(math.pi * min(0.999, k / 12)) ** 0.7 + 0.004 * H for k in range(13)])])
            # a second, shorter one back toward the middle
            pts = [(uc - lam * 0.08 - lam * 0.34 * t, -s * (0.02 * H + 0.26 * H * math.sin(math.pi * t * 0.7))) for t in [k / 10 for k in range(11)]]
            shapes.append([(side * u, v) for u, v in ribbon(pts, [bold * 0.11 * H * math.sin(math.pi * min(0.999, k / 10)) ** 0.7 + 0.004 * H for k in range(11)])])
    if rosette:
        rr = 0.4 * H
        for k in range(8):
            a = R(90 + 45 * k)
            pts = [(math.cos(a) * rr * t, math.sin(a) * rr * t) for t in [0.15 + 0.85 * i / 10 for i in range(11)]]
            shapes.append(ribbon(pts, [bold * 0.17 * H * math.sin(math.pi * min(0.999, i / 10)) ** 0.6 + 0.005 * H for i in range(11)]))
        shapes.append([(bold * 0.1 * H * math.cos(R(a)), bold * 0.1 * H * math.sin(R(a))) for a in range(0, 360, 20)])
    return shapes


# ---- gamelan ----

def stood(o, y=0.0):
    """An outline drawn in x, y and thick in z, stood up at depth y: its y becomes our height, its
    thickness runs from y toward us."""
    o.rotation_euler = (R(90), 0, 0)
    o.location = (0, y, 0)
    return o


def gamelan():
    """A saron: seven bronze bars over a carved, lacquered trough, laid out from a measured front view of
    a real one (its bars 22 cm long and 6 cm wide). The trough is shaped like a boat; at each end a
    rolled arm, its top a gilded panel, curls over and down into a scroll, and the trough's red front
    sweeps up under it. The front is carved with a gilded vine; the bars rest on padded rails, each held
    by two pins at its nodes, the longest on the player's left. It stands on a low plinth with rolled
    ends, its wooden mallet before it."""
    dark, red, gold = lacquer()
    bars = bronze('bars', '#977c4c', 0.34)
    iron = mat('pins', srgb('#3a3632'), metallic=1.0, rough=0.45)
    pad = mat('pad', srgb('#1a1410'), rough=0.85)
    D = 0.108  # the trough's half-depth (front to back)
    E = 0.122  # the arms' half-depth
    ZB = 0.152  # where the bars' undersides rest
    ZS = 0.186  # the underside of the arms' top

    # the plinth and its rolled ends, a red front carved with a gilded vine, a gilded rail on top
    box((0.52, 2 * 0.085, 0.044), (0, 0, 0.022), m=dark, bevel=0.004)
    for sx in (-1, 1):
        cyl(0.025, 2 * 0.085, (sx * 0.262, 0, 0.025), (R(90), 0, 0), dark)
        for sy in (-1, 1):
            torus(0.017, 0.0016, (sx * 0.262, sy * 0.0855, 0.025), (R(90), 0, 0), dark)
    box((0.46, 0.002, 0.032), (0, -0.0855, 0.022), m=red)
    carving(vine(0.44, 0.03, turns=4, bold=1.4), gold, ((0, -0.0865, 0.022), (R(90), 0, 0)), depth=0.0012, bevel=0.0004)
    box((0.42, 2 * 0.09, 0.006), (0, 0, 0.047), m=gold, bevel=0.002)

    # the trough: its boat-shaped body, rising at each end under the arm
    swoop = [(-0.2, 0.05), (-0.24, 0.054), (-0.275, 0.063), (-0.305, 0.077), (-0.328, 0.094), (-0.345, 0.112)]
    left = swoop + [(-0.348, 0.15), (-0.34, ZS), (-0.245, ZS), (-0.245, 0.13)]
    body = left + [(-x, z) for x, z in reversed(left)]
    stood(outline(body, -D, D, dark, 'trough', bevel=0.003))
    for sy in (-1, 1):
        box((0.49, 0.014, 0.02), (0, sy * (D - 0.007), 0.137), m=dark, bevel=0.002)
    # the red front, its gilded edges, its vine and the leaves curling up under the arms
    pl = [(x, z + 0.004) for x, z in swoop] + [(-0.345, 0.15), (-0.335, ZS - 0.004), (-0.245, ZS - 0.004), (-0.245, 0.134)]
    stood(outline(pl + [(-x, z) for x, z in reversed(pl)], 0, 0.002, red, 'front', bevel=0), -D - 0.0003)
    front = ((0, -D - 0.0023, 0), (R(90), 0, 0))
    edge = [(x, z) for x, z in reversed(pl[:len(swoop)])]
    relief([edge + [(-x, z) for x, z in reversed(edge)]], gold, front, r=0.0028)
    tube([(-0.245, -D - 0.0025, 0.144), (0.245, -D - 0.0025, 0.144)], 0.003, gold, name='top bead')
    carving([[(u, v + 0.097) for u, v in sh] for sh in vine(0.49, 0.074, turns=3, bold=1.5)], gold, front)
    for sx in (-1, 1):
        # (a broad leaf up the sweep, curling over under the arm)
        rise = [(0.25, 0.079), (0.268, 0.086), (0.285, 0.096), (0.299, 0.108), (0.306, 0.12)]
        curl = spiral(0.29, 0.142, 0.022, 0.005, R(-30), R(330), n=26)
        path = rise + curl
        widths = [0.004 + 0.002 * k for k in range(len(rise))] + [0.012 - 0.01 * k / len(curl) for k in range(len(curl))]
        tip = [(0.262 - 0.01 * t, 0.086 + 0.05 * t) for t in [k / 10 for k in range(11)]]
        for sh in (ribbon(path, widths), ribbon(tip, [0.009 * math.sin(math.pi * min(0.999, k / 10)) ** 0.7 + 0.0006 for k in range(11)])):
            carving([[(sx * u, v) for u, v in sh]], gold, front)

    # the arms: a top rounded over at its outer end and curling down into a scroll
    # (drawn for the left end, outward toward -x, and mirrored for the right)
    arm = [(-0.245, ZS), (-0.245, 0.2), (-0.249, 0.212), (-0.258, 0.221), (-0.274, 0.226), (-0.3, 0.228), (-0.345, 0.228)]
    arm += [(-0.37 + 0.034 * math.cos(R(a)), 0.194 + 0.034 * math.sin(R(a))) for a in range(90, 181, 15)]
    arm += [(-0.37 + 0.046 * math.cos(R(a)), 0.146 + 0.046 * math.sin(R(a))) for a in range(180, 361, 15)]
    arm += [(-0.326, 0.17), (-0.322, ZS)]
    for sx in (-1, 1):
        prof = arm if sx < 0 else [(-x, z) for x, z in reversed(arm)]
        o = stood(outline(prof, -E, E, dark, 'arm', bevel=0.01))
        o.modifiers['bevel'].segments = 6
        # the scroll's carved spiral on its front face
        a0 = R(180) if sx < 0 else 0.0
        relief([spiral(sx * 0.37, 0.146, 0.038, 0.004, a0, a0 + sx * R(700), n=60)], dark,
               ((0, -E - 0.0012, 0), (R(90), 0, 0)), r=0.0026)
        # the gilded panel on its top: a red ground under its gilded carving, a gilded frame
        cx = sx * 0.311
        box((0.07, 2 * E - 0.04, 0.002), (cx, 0, 0.2285), m=red)
        relief([[(cx + 0.035 * a, 0.101 * b) for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1), (-1, -1))]], gold,
               ((0, 0, 0.2295), (0, 0, 0)), r=0.0032)
        carving(vine(0.196, 0.064, turns=2, bold=1.6), gold, ((cx, 0, 0.2295), (0, 0, R(90))))

    # the padded rails the bars rest on, the bars, their pins
    rails = (-0.058, 0.058)
    for y in rails:
        box((0.49, 0.018, 0.02), (0, y, 0.138), m=dark, bevel=0.002)
        box((0.48, 0.014, 0.004), (0, y, 0.15), m=pad)
    widths = [0.066 - 0.0012 * i for i in range(7)]
    lengths = [0.224 - 0.004 * i for i in range(7)]
    gap = 0.0075
    x = -(sum(widths) + 6 * gap) / 2
    for w, L in zip(widths, lengths):
        cx = x + w / 2
        # (an arched section, thick through its middle, like a slice of a thick pipe)
        top = [(w / 2 * math.cos(R(a)), 0.006 + 0.008 * math.sin(R(a))) for a in range(0, 181, 12)]
        under = [(w / 2 * 0.92 * math.cos(R(a)), 0.0005 + 0.005 * math.sin(R(a))) for a in range(180, -1, -12)]
        bar = outline(top + under, -L / 2, L / 2, bars, 'bar', bevel=0.0016)
        bar.rotation_euler = (R(90), 0, 0)
        bar.location = (cx, 0, ZB)
        for y in rails:
            cyl(0.0024, 0.032, (cx, y, ZB + 0.012), m=iron, verts=16)
            sphere(0.0027, (cx, y, ZB + 0.028), iron)
        x += w + gap

    # the mallet on the floor before it: a turned wooden head on its handle
    wood = I.wood('mallet', '#5a3218', '#462410', scale=10, axis='Z', coat=0.4, rough=0.35)
    hd = Vector((-0.16, -0.25, 0.018))
    d = Vector((math.cos(R(80)), math.sin(R(80)), 0))
    lathe([(0.0, 0.0), (0.012, 0.0), (0.015, 0.008), (0.0175, 0.03), (0.018, 0.05), (0.0175, 0.07), (0.015, 0.092), (0.012, 0.1), (0.0, 0.1)],
          wood, loc=hd - d * 0.05, rot=aim(d), name='mallet head')
    handle = Vector((-d.y, d.x, 0))
    rod(hd, hd - handle * 0.21 + Vector((0, 0, -0.008)), 0.0075, wood)

    studio((0, 0, 0.12), spread=0.55, key=340, fill=120, rim=300)
    # (the rim high behind, out of the mirror line the lacquered tops would carry to the camera)
    rim = bpy.data.objects['rim']
    rim.location = (0.0, 0.9, 2.1)
    look(rim, (0, 0, 0.12))
    camera((0.55, -1.22, 0.86), (0.0, -0.03, 0.11), lens=55)
    frame(0.85)


def kettle(prof, m, loc):
    """A kettle gong turned from its (radius, height) profile, from its open rim up to its boss."""
    return lathe(prof, m, loc=loc, name='kettle')


# (from a measured bonang: the near row's tops rise in a cone to the boss's ring, the far row's lie flatter)
KETTLE_HIGH = [(0.074, 0.0), (0.079, 0.012), (0.083, 0.028), (0.085, 0.042), (0.0855, 0.05), (0.084, 0.055), (0.075, 0.062),
               (0.06, 0.071), (0.046, 0.078), (0.042, 0.079), (0.04, 0.081), (0.03, 0.082), (0.027, 0.083), (0.0262, 0.09),
               (0.022, 0.097), (0.014, 0.102), (0.0, 0.104)]
KETTLE_FLAT = [(0.076, 0.0), (0.081, 0.012), (0.085, 0.028), (0.087, 0.04), (0.087, 0.046), (0.084, 0.05), (0.07, 0.054),
               (0.055, 0.057), (0.05, 0.058), (0.048, 0.062), (0.03, 0.064), (0.027, 0.065), (0.0262, 0.073), (0.022, 0.08),
               (0.014, 0.085), (0.0, 0.087)]


def grouped(build, loc, rot):
    """Builds a part with `build` round the origin, then sets it at `loc`, turned by `rot`."""
    before = set(bpy.data.objects)
    build()
    e = bpy.data.objects.new('group', None)
    bpy.context.collection.objects.link(e)
    e.location, e.rotation_euler = loc, rot
    for o in bpy.data.objects:
        if o not in before and o is not e and o.parent is None:
            o.parent = e
    return e


def bonang():
    """A bonang: fourteen bronze kettle gongs in two rows of seven, each resting on cords across its
    cell of a long lacquered frame, laid out from measured photos of real ones (their kettles 17 cm
    across). The frame's rails are red, carved with a gilded vine; it stands on short legs with gilded
    brackets, and at each end a carved and gilded board leans outward between posts with gilded
    finials. Its two sticks, their ends bound in cord, lie before it."""
    dark, red, gold = lacquer()
    metal = bronze('kettles', '#8c7a55', 0.28)
    cord = mat('cord', srgb('#2a1c14'), rough=0.85)
    N, P = 7, 0.2  # kettles in a row, their pitch
    L = N * P + 0.03  # the frame's length between its ends
    Y = 0.235  # the rails' distance from the middle
    ZT = 0.19  # the rails' top
    rows = (-0.108, 0.108)

    # the long rails, front and back: red, a gilded vine on their faces, gilded edges
    for sy in (-1, 1):
        box((L + 0.09, 0.04, 0.058), (0, sy * Y, ZT - 0.029), m=red, bevel=0.003)
        box((L + 0.09, 0.046, 0.01), (0, sy * Y, ZT - 0.056), m=gold, bevel=0.002)
        box((L + 0.09, 0.046, 0.008), (0, sy * Y, ZT - 0.002), m=dark, bevel=0.002)
        carving(vine(L - 0.02, 0.036, turns=9, bold=1.6), gold,
                ((0, sy * (Y + 0.0205), ZT - 0.03), (R(90), 0, 0 if sy < 0 else R(180))), depth=0.0014)
    for sx in (-1, 1):
        box((0.05, 2 * Y + 0.04, 0.058), (sx * (L / 2 + 0.02), 0, ZT - 0.029), m=red, bevel=0.003)
    # the slats between the cells, the long one between the rows, the cords the kettles rest on
    for i in range(N + 1):
        box((0.022, 2 * Y, 0.024), (-N * P / 2 + i * P, 0, ZT - 0.02), m=dark, bevel=0.002)
    box((L, 0.022, 0.024), (0, 0, ZT - 0.02), m=dark, bevel=0.002)
    for yr in rows:
        for c in range(N):
            xc = -N * P / 2 + (c + 0.5) * P
            for d in (-0.042, 0.042):
                rod((xc + d, yr - 0.105, ZT - 0.006), (xc + d, yr + 0.105, ZT - 0.006), 0.0024, cord)
            rod((xc - 0.1, yr, ZT - 0.0015), (xc + 0.1, yr, ZT - 0.0015), 0.0022, cord)
    # the kettles: the near row's tall, the far row's flatter, a little smaller toward the right
    for yr, prof in ((rows[0], KETTLE_HIGH), (rows[1], KETTLE_FLAT)):
        for c in range(N):
            k = 1.07 - 0.01 * c
            xc = -N * P / 2 + (c + 0.5) * P
            kettle([(r * k, z * k * 1.1) for r, z in prof], metal, (xc, yr, ZT + 0.0008))

    # the ends: a carved, gilded board between two posts, leaning outward, gilded finials on the posts
    def end():
        H = 0.17
        sh = [(-Y, 0.0), (Y, 0.0), (Y + 0.01, H)] + [(Y * math.cos(R(a)), H + 0.045 * math.sin(R(a)) ** 1.5)
                                                    for a in range(10, 171, 10)] + [(-Y - 0.01, H)]
        board = outline(sh, -0.011, 0.011, gold, 'end board', bevel=0.003)
        board.rotation_euler = (R(90), 0, R(90))
        # (pierced and gilded: its carving reads as gold round the dark of its piercings)
        for face in (-1, 1):
            place = ((face * 0.0112, 0, 0), (R(90), 0, R(90) if face > 0 else R(-90)))
            carving([[(u, v + 0.095) for u, v in shp] for shp in vine(2 * Y - 0.03, 0.17, turns=5, bold=1.2)], dark,
                    place, depth=0.0012, bevel=0.0005)
            # (and its leaves standing out over the piercings, carved in the round)
            raised = ((face * 0.0124, 0, 0), place[1])
            carving([[(u, v + 0.06) for u, v in shp] for shp in vine(2 * Y - 0.04, 0.09, turns=4, bold=1.6, rosette=False)], gold,
                    raised, depth=0.006, bevel=0.0025)
            carving([[(u, 0.15 - v) for u, v in shp] for shp in vine(2 * Y - 0.12, 0.1, turns=3, bold=1.6)], gold,
                    raised, depth=0.006, bevel=0.0025)
        tube([(0, -Y - 0.01, H)] + [(0, Y * math.cos(R(a)), H + 0.045 * math.sin(R(a)) ** 1.5) for a in range(170, 9, -10)]
             + [(0, Y + 0.01, H)], 0.009, gold, name='crest bead')
        tube([(0, -Y, 0.008), (0, Y, 0.008)], 0.012, red, name='foot bead')
        for sy in (-1, 1):
            box((0.04, 0.04, H + 0.02), (0, sy * (Y + 0.01), H / 2), m=red, bevel=0.004)
            cyl(0.026, 0.01, (0, sy * (Y + 0.01), H + 0.02), m=gold, verts=48)
            lathe([(0.0, 0.0), (0.02, 0.0), (0.024, 0.012), (0.028, 0.03), (0.024, 0.045), (0.015, 0.06), (0.006, 0.072),
                   (0.0, 0.078)], gold, loc=(0, sy * (Y + 0.01), H + 0.025), name='finial')

    for sx in (-1, 1):
        grouped(end, (sx * (L / 2 + 0.02), 0, ZT - 0.01), (0, sx * R(26), 0))
    # the legs, short, at its corners, carved and gilded brackets beside them on the rails
    for sx in (-1, 1):
        x = sx * (L / 2 + 0.02)
        for sy in (-1, 1):
            lathe([(0.0, 0.0), (0.02, 0.0), (0.024, 0.008), (0.016, 0.02), (0.014, 0.04), (0.02, 0.07), (0.024, 0.09),
                   (0.024, 0.11), (0.026, 0.135), (0.0, 0.135)], dark, loc=(x, sy * Y, 0.0), name='leg')
            shapes = []
            for k, (r0, v0) in enumerate(((0.024, -0.075), (0.016, -0.05))):
                sp = spiral(-sx * (0.04 + 0.03 * k), ZT + v0, r0, r0 * 0.25, R(90), R(90) + sx * R(330), n=22)
                path = [(-sx * 0.012, ZT - 0.058), (-sx * (0.026 + 0.03 * k), ZT - 0.058 - 0.006 * k)] + sp
                shapes.append(ribbon(path, leaf_widths(len(path), 0.02 - 0.006 * k, start=0.9)))
            for sh in shapes:
                carving([[(x + u, v) for u, v in sh]], gold, ((0, sy * (Y + 0.021), 0), (R(90), 0, 0)) if sy < 0 else
                        ((0, sy * (Y + 0.021), 0), (R(-90), R(180), 0)), depth=0.006, bevel=0.002)

    # its two sticks on the floor before it, their ends bound in cord
    stick = I.wood('stick', '#4a2a14', '#3a200e', scale=10, axis='Z', coat=0.3, rough=0.4)
    binding = mat('binding', srgb('#4a1410'), rough=0.85)
    add_bump(binding, scale=60, strength=0.5, kind='rings')
    for k, (x0, a) in enumerate(((0.22, 166), (0.3, 158))):
        d = Vector((math.cos(R(a)), math.sin(R(a)), 0))
        p0 = Vector((x0, -0.4 - 0.05 * k, 0.0065))
        rod(p0, p0 + d * 0.36, 0.0062, stick)
        cyl(0.0155, 0.07, p0 + d * 0.315 + Vector((0, 0, 0.009)), aim(d), binding, verts=32)

    studio((0, 0, 0.2), spread=0.8, key=340, fill=120, rim=300)
    rim = bpy.data.objects['rim']
    rim.location = (0.0, 1.3, 3.0)
    look(rim, (0, 0, 0.2))
    camera((0.8, -2.3, 1.25), (0.0, -0.02, 0.16), lens=45)
    frame(0.85)


def solid_lathe(profile, m, loc=(0, 0, 0), rot=(0, 0, 0), name='turned'):
    """A solid turned body: its profile runs up the outside and back down the inside, so it needs no
    shell of its own thickness."""
    o = lathe(profile, m, loc=loc, rot=rot, name=name)
    o.modifiers.remove(o.modifiers['solid'])
    return o


def bowl_bronze():
    """A singing bowl's bronze: dark and hammered on its body, polished bright in a band at its rim, with
    three lines turned into it just under the band."""
    m = bpy.data.materials.new('bowl bronze')
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes['Principled BSDF']
    b.inputs['Metallic'].default_value = 1.0
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(tc.outputs['Object'], sep.inputs['Vector'])
    # the band: a ramp up its height (object z, in metres)
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (*srgb('#3e301c'), 1)
    ramp.color_ramp.elements[1].position = 1.0
    ramp.color_ramp.elements[1].color = (*srgb('#a88a5c'), 1)
    for pos, c in ((0.55, '#4a3a22'), (0.7, '#564428'), (0.705, '#3a2c18'), (0.715, '#3a2c18'), (0.72, '#8a7048'),
                   (0.745, '#8a7048'), (0.75, '#3a2c18'), (0.76, '#3a2c18'), (0.765, '#9a7e52'), (0.79, '#9a7e52'),
                   (0.795, '#3a2c18'), (0.805, '#3a2c18'), (0.81, '#b89868')):
        e = ramp.color_ramp.elements.new(pos)
        e.color = (*srgb(c), 1)
    mr = nt.nodes.new('ShaderNodeMapRange')
    mr.inputs['From Min'].default_value = 0.0
    mr.inputs['From Max'].default_value = 0.068
    nt.links.new(sep.outputs['Z'], mr.inputs['Value'])
    nt.links.new(mr.outputs['Result'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], b.inputs['Base Color'])
    rough = nt.nodes.new('ShaderNodeMapRange')
    rough.inputs['From Min'].default_value = 0.6
    rough.inputs['From Max'].default_value = 0.85
    rough.inputs['To Min'].default_value = 0.46
    rough.inputs['To Max'].default_value = 0.24
    nt.links.new(mr.outputs['Result'], rough.inputs['Value'])
    nt.links.new(rough.outputs['Result'], b.inputs['Roughness'])
    # the hammer's marks: shallow dimples all over it
    vor = nt.nodes.new('ShaderNodeTexVoronoi')
    vor.feature = 'SMOOTH_F1'
    vor.inputs['Scale'].default_value = 60
    nt.links.new(tc.outputs['Object'], vor.inputs['Vector'])
    bump = nt.nodes.new('ShaderNodeBump')
    bump.inputs['Strength'].default_value = 0.09
    nt.links.new(vor.outputs['Distance'], bump.inputs['Height'])
    nt.links.new(bump.outputs['Normal'], b.inputs['Normal'])
    return m


def brocade(name, ground, thread, scale=60):
    """Brocade: a ground woven with roundels in a brighter thread, each a ring round a dot."""
    m = mat(name, srgb(ground), rough=0.7, spec=0.35)
    nt = m.node_tree
    b = nt.nodes['Principled BSDF']
    tc = nt.nodes.new('ShaderNodeTexCoord')
    vor = nt.nodes.new('ShaderNodeTexVoronoi')
    vor.inputs['Scale'].default_value = scale
    vor.inputs['Randomness'].default_value = 0.35
    nt.links.new(tc.outputs['Object'], vor.inputs['Vector'])
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.interpolation = 'CONSTANT'
    ramp.color_ramp.elements[0].color = (*srgb(thread), 1)
    ramp.color_ramp.elements[1].position = 0.6
    ramp.color_ramp.elements[1].color = (*srgb(ground), 1)
    for pos, c in ((0.12, ground), (0.26, thread), (0.34, ground)):
        ramp.color_ramp.elements.new(pos).color = (*srgb(c), 1)
    nt.links.new(vor.outputs['Distance'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], b.inputs['Base Color'])
    bump = nt.nodes.new('ShaderNodeBump')
    bump.inputs['Strength'].default_value = 0.25
    nt.links.new(ramp.outputs['Color'], bump.inputs['Height'])
    nt.links.new(bump.outputs['Normal'], b.inputs['Normal'])
    return m


def velvet(name, color, sheen):
    """Velvet: a deep matte colour with a soft sheen of a lighter one where it turns away, a fine weave."""
    m = mat(name, srgb(color), rough=0.9, spec=0.2)
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Sheen Weight'].default_value = 0.7
    b.inputs['Sheen Tint'].default_value = (*srgb(sheen), 1)
    b.inputs['Sheen Roughness'].default_value = 0.45
    return add_bump(m, scale=900, strength=0.15)


def singing_bowl():
    """A singing bowl on its round cushion, its striker beside it, laid out from a measured side view of a
    real one (16 cm across, 6.8 cm tall). Its wall swells from a slightly turned-in rim to its widest a
    third of the way down, then rounds in to a flat bottom about half as wide; its rim is a polished band
    with three lines turned under it, the rest of it dark and hammered. The cushion is a stuffed ring of
    brocade with a corded seam; the striker is turned wood with rings near its grip."""
    bronze_m = bowl_bronze()
    Z = 0.03  # where the bowl's bottom sits, down in the cushion's hollow
    out = [(0.0, 0.0), (0.03, 0.0), (0.042, 0.0015), (0.054, 0.006), (0.064, 0.014), (0.0715, 0.024), (0.0765, 0.034),
           (0.0792, 0.043), (0.08, 0.049), (0.0796, 0.055), (0.0786, 0.06), (0.0777, 0.064), (0.0772, 0.0668), (0.0766, 0.068)]
    inside = [(0.0738, 0.0682), (0.0734, 0.0665), (0.0742, 0.06), (0.0752, 0.053), (0.0754, 0.048), (0.0744, 0.04),
              (0.0712, 0.03), (0.065, 0.02), (0.056, 0.012), (0.044, 0.0068), (0.03, 0.0048), (0.0, 0.0045)]
    solid_lathe(out + inside, bronze_m, loc=(0, 0, Z), name='bowl')
    # the cushion: round and stuffed, dipping where the bowl sits, its seam corded round it
    cloth = velvet('cushion', '#4a0810', '#b8404c')
    pillow = [(0.0, 0.0), (0.05, 0.0), (0.078, 0.002), (0.09, 0.008), (0.096, 0.017), (0.096, 0.025), (0.09, 0.033),
              (0.078, 0.038), (0.06, 0.038), (0.04, 0.033), (0.02, 0.0305), (0.0, 0.03)]
    solid_lathe(pillow, cloth, name='cushion')
    cord = mat('piping', srgb('#b08a3a'), metallic=0.4, rough=0.45)
    add_bump(cord, scale=180, strength=0.6, kind='rings')
    torus(0.0962, 0.003, (0, 0, 0.021), m=cord)
    # the striker, on the floor before it
    wood = I.wood('striker', '#5a3418', '#4c2a12', scale=14, axis='Z', coat=0.0, rough=0.6)
    d = Vector((-0.5, 0.866, 0.0)).normalized()
    p0 = Vector((0.16, -0.075, 0.0125))
    solid_lathe([(0.0, 0.0), (0.008, 0.0), (0.0105, 0.004), (0.0118, 0.02), (0.0122, 0.06), (0.012, 0.1), (0.0118, 0.104),
                 (0.0108, 0.106), (0.0118, 0.108), (0.0118, 0.112), (0.0108, 0.114), (0.0118, 0.116), (0.0118, 0.12),
                 (0.0128, 0.125), (0.0132, 0.15), (0.0125, 0.16), (0.0105, 0.166), (0.006, 0.17), (0.0, 0.171)],
                wood, loc=p0 + Vector((0, 0, 0.0005)), rot=aim(d), name='striker')

    studio((0, 0, 0.06), spread=0.3, key=420, fill=140, rim=420)
    rim = bpy.data.objects['rim']
    rim.location = (0.1, 0.6, 0.9)
    look(rim, (0, 0, 0.06))
    camera((0.12, -0.58, 0.3), (0.035, -0.005, 0.045), lens=62)
    frame(0.85)


def bamboo(name, light, dark, scale=30, rough=0.45, mottle=0.0):
    """Bamboo's skin: fine streaks along its length (local Z), a waxy sheen, and, if `mottle`, the darker
    blotches dried cane takes on."""
    m = I.wood(name, light, dark, scale=scale, axis='Z', coat=0.25, rough=rough)
    if mottle:
        nt = m.node_tree
        b = nt.nodes['Principled BSDF']
        ramp = [n for n in nt.nodes if n.type == 'VALTORGB'][0]
        tc = nt.nodes.new('ShaderNodeTexCoord')
        noise = nt.nodes.new('ShaderNodeTexNoise')
        noise.inputs['Scale'].default_value = 28
        noise.inputs['Detail'].default_value = 6
        nt.links.new(tc.outputs['Object'], noise.inputs['Vector'])
        spots = nt.nodes.new('ShaderNodeMapRange')
        spots.inputs['From Min'].default_value = 0.5
        spots.inputs['From Max'].default_value = 0.7
        spots.inputs['To Min'].default_value = 0.0
        spots.inputs['To Max'].default_value = mottle
        nt.links.new(noise.outputs['Fac'], spots.inputs['Value'])
        mix = nt.nodes.new('ShaderNodeMix')
        mix.data_type = 'RGBA'
        mix.inputs['B'].default_value = (*srgb('#5a3a1c'), 1)
        nt.links.new(spots.outputs['Result'], mix.inputs['Factor'])
        nt.links.new(ramp.outputs['Color'], mix.inputs['A'])
        nt.links.new(mix.outputs['Result'], b.inputs['Base Color'])
    return m


def cut_tube(r, z0, z1, zcut, m, keep=R(150), face=R(90), name='tube'):
    """A bamboo tube from z0 to z1, whole below zcut and cut away above it to a tongue (an arc `keep`
    wide, centred on the direction `face`), the cut rounded where it starts."""
    import bmesh
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    nz, na = 70, 64
    rings = []
    for i in range(nz + 1):
        z = z0 + (z1 - z0) * i / nz
        t = min(1.0, max(0.0, (z - zcut + 0.012) / 0.024))
        t = t * t * (3 - 2 * t)
        span = 2 * math.pi * 0.999 * (1 - t) + keep * t
        rings.append([bm.verts.new((r * math.cos(face - span / 2 + span * k / na), r * math.sin(face - span / 2 + span * k / na), z))
                      for k in range(na + 1)])
    for i in range(nz):
        for k in range(na):
            bm.faces.new((rings[i][k], rings[i][k + 1], rings[i + 1][k + 1], rings[i + 1][k]))
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    sol = o.modifiers.new('solid', 'SOLIDIFY')
    sol.thickness = 0.0028
    sol.offset = -1
    from common import obj_done
    obj_done(o, m)
    # (its bottom closed by the node, a ring where the node swells; both carried with it)
    for c in (cyl(r - 0.001, 0.006, (0, 0, z0 + 0.003), m=m, verts=48), torus(r, 0.0016, (0, 0, z0 + 0.008), m=m)):
        c.parent = o
    return o


def coil(center, axis, r, length, turns, wire, m, name='lashing'):
    """A lashing wound round a rod: a helix about `axis` through `center`."""
    ax = Vector(axis).normalized()
    u = ax.orthogonal().normalized()
    v = ax.cross(u)
    pts = []
    n = int(turns * 16)
    for k in range(n + 1):
        a = 2 * math.pi * turns * k / n
        p = Vector(center) + ax * (length * (k / n - 0.5)) + (u * math.cos(a) + v * math.sin(a)) * r
        pts.append(tuple(p))
    return tube(pts, wire, m, name=name, resolution=4)


def angklung_one(cane, dark_cane, pole, rattan, big=None):
    """One angklung, from a measured front view of a real one (its base tube 29 cm long): two tuned tubes
    an octave apart hanging in a frame of three thin poles and two rails, their tongues lashed to the
    rails, their feet in a slot along the base tube; the poles go through the base and stand on their tips."""
    S, X0, Y0 = 0.0005, 494, 1347

    def X(px):
        return (px - X0) * S

    def Z(py):
        return (Y0 - py) * S

    # the base tube, its nodes, the slot along its top
    cyl(0.0225, X(783) - X(205), (X(494), 0, Z(1278)), (0, R(90), 0), cane, verts=48)
    for x in (X(212), X(776)):
        torus(0.0226, 0.0018, (x, 0, Z(1278)), (0, R(90), 0), cane)
    box((X(645) - X(318), 0.007, 0.004), (X(482), -0.006, Z(1233) + 0.0005), m=mat('slot', srgb('#120a04'), rough=0.9))
    # the poles: through the base, up past the rails, their nodes
    for x, top, bottom in ((258, 112, 1347), (518, 108, 1233), (717, 102, 1347)):
        rod((X(x), 0.008, Z(bottom)), (X(x), 0.008, Z(top)), 0.0036, pole)
        for zz in (0.17, 0.33, 0.5):
            if Z(top) > zz > Z(bottom):
                torus(0.0038, 0.0009, (X(x), 0.008, zz), m=pole)
    # the rails, lashed to the poles where they cross
    rod((X(235), 0.008, Z(536)), (X(742), 0.008, Z(536)), 0.0045, pole)
    rod((X(495), 0.008, Z(768)), (X(747), 0.008, Z(768)), 0.0042, pole)
    for x, z, h in ((258, 536, 0.06), (518, 536, 0.07), (717, 536, 0.07), (518, 768, 0.05), (717, 768, 0.06)):
        coil((X(x), 0.008, Z(z)), (0, 0, 1), 0.0048, h, h / 0.0026, 0.0011, rattan)
    # the tubes: tongues lashed to the front of the rails, feet down into the slot
    for (x, rpx, top, notch, bottom, rail, m) in ((377.5, 52, 303, 848, 1228, 536, big or dark_cane), (615.5, 38, 622, 1020, 1220, 768, cane)):
        r = rpx * S
        yc = 0.008 - 0.0045 - r
        t = cut_tube(r, Z(bottom), Z(top), Z(notch), m, keep=R(125), face=R(150), name='tuned tube')
        t.location = (X(x), yc, 0)
        for dx in (-0.4, 0.4):
            box((0.008, 0.004, 0.012), (X(x) + dx * r, -0.006, Z(bottom) - 0.003), m=m, bevel=0.001)
        coil((X(x), yc + r * 0.86, Z(rail)), (0, 0, 1), 0.0065, 0.018, 7, 0.0011, rattan)


def angklung():
    """Three angklung of different sizes standing together, each laid out from a measured front view of a
    real one: bamboo tubes cut as tuned pipes hanging in a bamboo frame on a base tube."""
    cane = bamboo('cane', '#c89c5c', '#a87c44', scale=40, mottle=0.55)
    dark_cane = bamboo('smoked cane', '#6e4626', '#56341a', scale=40, mottle=0.4)
    pole = bamboo('pole', '#cfa868', '#b08648', scale=40, mottle=0.35)
    rattan = mat('rattan', srgb('#9a7442'), rough=0.6)
    for scale, loc, yaw, big in ((1.22, (-0.44, 0.08, 0.0), R(-6), dark_cane), (1.0, (0.0, -0.04, 0.0), R(-12), cane),
                                 (0.8, (0.38, -0.14, 0.0), R(-18), dark_cane)):
        e = grouped(lambda: angklung_one(cane, dark_cane, pole, rattan, big), loc, (0, 0, yaw))
        e.scale = (scale, scale, scale)
    studio((0.05, 0, 0.35), spread=0.7, key=380, fill=130, rim=420)
    rim = bpy.data.objects['rim']
    rim.location = (0.4, 1.6, 2.2)
    look(rim, (0.05, 0, 0.35))
    camera((0.4, -2.2, 0.8), (-0.01, 0.0, 0.34), lens=50)
    frame(0.85)


def loop_band(w, d, r, z, wire, m, name='band', x0=0.0):
    """A band round a bundle w wide and d deep (centred on x0), its corners rounded to r, at height z."""
    pts = []
    for cx, cy, a0 in ((w / 2 - r, d / 2 - r, 0), (-w / 2 + r, d / 2 - r, 90), (-w / 2 + r, -d / 2 + r, 180), (w / 2 - r, -d / 2 + r, 270)):
        for k in range(7):
            a = R(a0 + 15 * k)
            pts.append((x0 + cx + r * math.cos(a), cy + r * math.sin(a), z))
    pts.append(pts[0])
    pts.append(pts[1])
    return tube(pts, wire, m, name=name, resolution=4)


def khaen_body():
    """A khaen upright, from a measured front view of a real one (its pipes 1.3 cm across, 78 cm at the
    longest): sixteen bamboo pipes in two rows of eight, their tops stepping down in pairs, held in a
    hardwood windchest a third of the way up, sealed into it with black wax; the mouthpiece in the middle
    of the windchest's front, a finger hole in each pipe above it, the bundle bound near its top and
    bottom with rattan."""
    S = 0.00138
    cane = bamboo('khaen cane', '#c89452', '#a8743a', scale=36, mottle=0.3)
    hard = mat('windchest', srgb('#3e1a10'), rough=0.3, coat=0.5)
    wax = mat('wax', srgb('#0c0908'), rough=0.5)
    rattan = mat('rattan', srgb('#7a5428'), rough=0.55)
    hole = mat('hole', srgb('#0a0604'), rough=0.9)
    P, r = 0.0116, 0.0056  # the pipes' pitch and radius
    canes = [cane, bamboo('khaen cane 2', '#c08a48', '#a06a32', scale=36, mottle=0.3),
             bamboo('khaen cane 3', '#cc9c5c', '#ae7c42', scale=36, mottle=0.3)]
    front = [580 - y for y in (12, 12, 85, 85, 112, 112, 126, 126)]
    back = [580 - y for y in (20, 30, 78, 92, 106, 118, 124, 132)]
    for row, lens in ((-1, front), (1, back)):
        for i, Lp in enumerate(lens):
            x = (i - 3.5) * P
            o = lathe([(r, 0.0), (r, Lp * S)], canes[(i * 2 + row) % 3], loc=(x, row * P / 2, 0.0), name='pipe')
            o.modifiers['solid'].thickness = 0.0016
            cyl(r - 0.0012, 0.004, (x, row * P / 2, 0.003), m=cane, verts=24)
    # the finger holes, just above the windchest, a little staggered
    for i in range(8):
        x = (i - 3.5) * P
        z = (580 - (333 if i < 7 else 352)) * S + 0.004 * ((i * 3) % 4)
        cyl(0.0019, 0.002, (x, -P / 2 - r + 0.0004, z), (R(90), 0, 0), hole, verts=16)
    # the bindings near the top and bottom, and the cap on the longest pair
    for z0 in ((580 - 150) * S, 0.03):
        for k in range(5):
            loop_band(8 * P + 0.0018, 2 * P + 0.0018, r + 0.0009, z0 + k * 0.0027, 0.0011, rattan)
    for k in range(4):
        loop_band(2 * P + 0.0018, 2 * P + 0.0018, r + 0.0009, (580 - 24) * S + k * 0.0027, 0.0011, rattan, x0=-3 * P)
    # the windchest: a pod of turned hardwood across the bundle, rounded at one end, pointed at the other
    zc = (580 - 381) * S
    pod = [(0.0, 0.0), (0.0068, 0.001), (0.013, 0.005), (0.018, 0.012), (0.0225, 0.024), (0.0255, 0.04), (0.0265, 0.056),
           (0.026, 0.072), (0.0235, 0.09), (0.019, 0.106), (0.013, 0.12), (0.0075, 0.13), (0.0055, 0.134), (0.006, 0.137),
           (0.0035, 0.141), (0.0, 0.143)]
    solid_lathe(pod, hard, loc=(-0.068, 0, zc), rot=(0, R(90), 0), name='windchest')
    for zz in (zc + 0.0225, zc - 0.0225):
        sphere(1.0, (0.0, 0.0, zz), wax)
        bpy.context.object.scale = (0.055, 0.016, 0.006)
    # the mouthpiece: a raised lip round a hole in the windchest's front
    torus(0.0042, 0.0016, (-0.004, -0.0262, zc), (R(90), 0, 0), hard)
    cyl(0.0038, 0.002, (-0.004, -0.0268, zc), (R(90), 0, 0), hole, verts=24)


def khaen():
    """A khaen leaning a little, its windchest and mouthpiece toward us, held just off the floor
    (see khaen_body)."""
    grouped(khaen_body, (-0.16, 0.0, 0.035), (0, R(34), R(-18)))
    studio((0.0, 0, 0.35), spread=0.6, key=380, fill=130, rim=420)
    rim = bpy.data.objects['rim']
    rim.location = (0.3, 1.3, 2.0)
    look(rim, (0, 0, 0.35))
    camera((0.2, -1.75, 0.62), (0.03, 0.0, 0.36), lens=50)
    frame(0.85)


# a tenor pan's notes in the usual fourths-and-fifths layout: (ring's middle radius, radial half-length,
# tangential half-width, how many), outer ring to inner
PAN_RINGS = ((0.222, 0.05, 0.048, 12), (0.13, 0.036, 0.029, 12), (0.05, 0.022, 0.02, 5))


def pan_surface(Rp, D, m, nr=150, na=360):
    """A pan's playing surface: a bowl sunk D deep inside a rim of radius Rp, its notes hammered up in
    rings, each a shallow dome with a groove round it."""
    import bmesh

    def base(r):
        return -D * (1 - (r / Rp) ** 2) ** 1.25

    notes = []
    for rc, a, b, n in PAN_RINGS:
        off = math.pi / n if n == 5 else 0.0
        for k in range(n):
            notes.append((rc, math.pi / 2 + off + 2 * math.pi * k / n, a, b))
    notes.append((0.0, 0.0, 0.0, 0.0))  # (the core between the inner notes is left plain)
    me = bpy.data.meshes.new('pan')
    bm = bmesh.new()
    rows = []
    for i in range(nr + 1):
        r = Rp * (i / nr) ** 0.85
        row = []
        for k in range(na if i else 1):
            th = 2 * math.pi * k / na
            z = base(r)
            h = 0.0
            for rc, tc, a, b in notes[:-1]:
                dth = (th - tc + math.pi) % (2 * math.pi) - math.pi
                du, dv = abs(r - rc) / a, abs((rc + r) / 2 * dth) / b
                # (a rounded oblong: the outer notes' sides run nearly straight between their neighbours')
                d = (du ** 3 + dv ** 3) ** (1 / 3)
                if d < 1.0:
                    h += 0.0024 * (1 - d * d) ** 1.5
                h -= 0.0016 * math.exp(-((d - 1.06) / 0.045) ** 2)
            dr = 1e-4
            sl = (base(min(Rp, r + dr)) - base(max(0.0, r - dr))) / (2 * dr)
            n = Vector((-sl * math.cos(th), -sl * math.sin(th), 1.0)).normalized()
            row.append(bm.verts.new(Vector((r * math.cos(th), r * math.sin(th), z)) + n * h))
        rows.append(row)
    for k in range(na):
        bm.faces.new((rows[0][0], rows[1][k], rows[1][(k + 1) % na]))
    for i in range(1, nr):
        for k in range(na):
            bm.faces.new((rows[i][k], rows[i + 1][k], rows[i + 1][(k + 1) % na], rows[i][(k + 1) % na]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new('pan', me)
    bpy.context.collection.objects.link(o)
    from common import obj_done
    obj_done(o, m)
    s = o.modifiers.new('solid', 'SOLIDIFY')
    s.thickness = 0.0012
    return o


def pan_body():
    """A tenor pan, rim at the origin: its playing surface sunk into the drum's end, the rim rolled
    round it, a short skirt below; three holes near the skirt's top take the stand's hooks."""
    chrome = mat('pan chrome', srgb('#eef0f2'), metallic=1.0, rough=0.09)
    add_bump(chrome, scale=60, strength=0.02)
    Rp = 0.278
    pan_surface(Rp, 0.19, chrome)
    torus(Rp + 0.004, 0.0055, (0, 0, -0.002), m=chrome)
    skirt = lathe([(Rp + 0.004, -0.16), (Rp + 0.005, -0.15), (Rp + 0.004, -0.012), (Rp + 0.003, -0.004)], chrome, name='skirt')
    skirt.modifiers['solid'].thickness = 0.0012
    torus(Rp + 0.0045, 0.0035, (0, 0, -0.158), m=chrome)
    torus(Rp + 0.005, 0.0016, (0, 0, -0.09), m=chrome)


def steel_pan():
    """A steel pan (a tenor) on its stand, tilted toward its player, its two rubber-tipped sticks resting
    in it; its notes laid out from a measured photo of a real one's playing surface (the outer ring's
    long notes, the smaller ring inside them, the small notes at the bottom of the bowl)."""
    black = mat('stand', srgb('#1a1a1c'), metallic=0.6, rough=0.35)
    Z, tilt = 0.68, R(24)
    grouped(pan_body, (0, 0, Z), (tilt, 0, 0))
    # the stand: three legs, the pole, a cradle of three arms up to hooks under the rim
    hub = Vector((0, 0.04, 0.2))
    for k in range(3):
        a = R(90 + 120 * k)
        rod(hub, (0.27 * math.cos(a), 0.04 + 0.27 * math.sin(a), 0.014), 0.011, black)
        sphere(0.016, (0.27 * math.cos(a), 0.04 + 0.27 * math.sin(a), 0.012), mat('foot', srgb('#0c0c0c'), rough=0.8))
    cyl(0.02, 0.05, (0, 0.04, 0.2), m=black, verts=32)
    rod((0, 0.04, 0.2), (0, 0.04, Z - 0.3), 0.014, black)
    rod((0, 0.04, Z - 0.4), (0, 0.04, Z - 0.3), 0.0165, CH())
    cyl(0.022, 0.03, (0, 0.04, Z - 0.4), m=black, verts=32)
    top = Vector((0, 0.04, Z - 0.3))
    for k in range(3):
        a = R(-90 + 120 * k)
        # (the hook's point on the tilted skirt, a little below the rim)
        local = Vector((0.284 * math.cos(a), 0.284 * math.sin(a), -0.03))
        q = Vector((local.x, local.y * math.cos(tilt) - local.z * math.sin(tilt), local.y * math.sin(tilt) + local.z * math.cos(tilt) + Z))
        out = Vector((math.cos(a), math.sin(a) * math.cos(tilt), 0.0)).normalized()
        elbow = q + out * 0.05 + Vector((0, 0, -0.08))
        tube([tuple(top), tuple(top + (elbow - top) * 0.5 + Vector((0, 0, -0.03))), tuple(elbow)], 0.009, black, name='arm')
        tube([tuple(elbow), tuple(elbow + Vector((0, 0, 0.06))), tuple(q + out * 0.022 + Vector((0, 0, 0.012))),
              tuple(q + out * 0.004 + Vector((0, 0, 0.004)))], 0.0026, CH(), name='hook')
    # the sticks, resting in the bowl, tips down among the notes, handles over the rim
    rubber = mat('rubber', srgb('#c23a4a'), rough=0.7)
    add_bump(rubber, scale=300, strength=0.3, kind='rings')
    alu = I.wood('stick', '#c9a274', '#b08a5a', scale=10, axis='Z', coat=0.2, rough=0.45)

    def tw(v):
        return Vector((v[0], v[1] * math.cos(tilt) - v[2] * math.sin(tilt), v[1] * math.sin(tilt) + v[2] * math.cos(tilt) + Z))

    for tip, over in (((0.06, -0.12, -0.126), (0.2, -0.19, 0.016)), ((0.125, -0.075, -0.115), (0.25, -0.118, 0.016))):
        p0, p1 = tw(tip), tw(over)
        d = (p1 - p0).normalized()
        rod(p0 + d * 0.02, p0 + d * 0.21, 0.0042, alu)
        cyl(0.0105, 0.03, p0 + d * 0.02, aim(d), rubber, verts=32)
        sphere(0.0105, p0 + d * 0.006, rubber)
    studio((0, 0, 0.7), spread=0.75, key=420, fill=150, rim=420)
    rim = bpy.data.objects['rim']
    rim.location = (0.2, 1.4, 2.6)
    look(rim, (0, 0, 0.7))
    camera((0.7, -1.9, 1.95), (0.0, 0.0, 0.55), lens=50)
    frame(0.85)


def CH():
    return I.CHROME


def gong_bronze():
    """A big gong's bronze: dark and hammered over its face and flange, the boss worn bright where it is
    struck."""
    m = bpy.data.materials.new('gong bronze')
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes['Principled BSDF']
    b.inputs['Metallic'].default_value = 1.0
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(tc.outputs['Object'], sep.inputs['Vector'])
    # (its radius from the axis, in metres: the boss within 9 cm)
    rad = nt.nodes.new('ShaderNodeVectorMath')
    rad.operation = 'LENGTH'
    comb = nt.nodes.new('ShaderNodeCombineXYZ')
    nt.links.new(sep.outputs['X'], comb.inputs['X'])
    nt.links.new(sep.outputs['Y'], comb.inputs['Y'])
    nt.links.new(comb.outputs['Vector'], rad.inputs[0])
    noise = nt.nodes.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 7
    noise.inputs['Detail'].default_value = 5
    nt.links.new(tc.outputs['Object'], noise.inputs['Vector'])
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (*srgb('#c9a564'), 1)
    ramp.color_ramp.elements[1].position = 1.0
    ramp.color_ramp.elements[1].color = (*srgb('#76582e'), 1)
    e = ramp.color_ramp.elements.new(0.2)
    e.color = (*srgb('#b89050'), 1)
    e = ramp.color_ramp.elements.new(0.26)
    e.color = (*srgb('#9a7640'), 1)
    mr = nt.nodes.new('ShaderNodeMapRange')
    mr.inputs['From Min'].default_value = 0.0
    mr.inputs['From Max'].default_value = 0.42
    nt.links.new(rad.outputs['Value'], mr.inputs['Value'])
    # (patches of darker patina over it)
    add = nt.nodes.new('ShaderNodeMath')
    add.operation = 'MULTIPLY_ADD'
    add.inputs[1].default_value = 0.25
    nt.links.new(noise.outputs['Fac'], add.inputs[0])
    nt.links.new(mr.outputs['Result'], add.inputs[2])
    nt.links.new(add.outputs['Value'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], b.inputs['Base Color'])
    rough = nt.nodes.new('ShaderNodeMapRange')
    rough.inputs['From Min'].default_value = 0.2
    rough.inputs['From Max'].default_value = 0.3
    rough.inputs['To Min'].default_value = 0.2
    rough.inputs['To Max'].default_value = 0.36
    nt.links.new(mr.outputs['Result'], rough.inputs['Value'])
    nt.links.new(rough.outputs['Result'], b.inputs['Roughness'])
    vor = nt.nodes.new('ShaderNodeTexVoronoi')
    vor.feature = 'SMOOTH_F1'
    vor.inputs['Scale'].default_value = 26
    nt.links.new(tc.outputs['Object'], vor.inputs['Vector'])
    bump = nt.nodes.new('ShaderNodeBump')
    bump.inputs['Strength'].default_value = 0.12
    nt.links.new(vor.outputs['Distance'], bump.inputs['Height'])
    nt.links.new(bump.outputs['Normal'], b.inputs['Normal'])
    return m


# (a hanging gong's section, from a measured front view of a real one 80 cm across: its flange, the face
# out to the step at 63 % of its width, the raised middle, the boss 21.5 % of its width)
GONG = [(0.388, -0.13), (0.396, -0.12), (0.4, -0.09), (0.401, -0.04), (0.399, -0.014), (0.394, -0.003), (0.385, 0.004),
        (0.33, 0.01), (0.27, 0.0155), (0.257, 0.017), (0.253, 0.023), (0.249, 0.03), (0.2, 0.035), (0.14, 0.04),
        (0.094, 0.044), (0.087, 0.047), (0.086, 0.062), (0.08, 0.083), (0.066, 0.1), (0.045, 0.111), (0.02, 0.116),
        (0.0, 0.117)]


def gong():
    """A large gong with a raised boss, hanging by cords in its frame, a padded beater leaning on a post.
    The gong is laid out from a measured front view of a real one (80 cm across, its face stepping up
    to a raised middle round the boss, its deep flange pierced near the top for the cords, which run up
    and outward to the beam). The frame is lacquered red: turned posts on broad feet, a beam with a
    carved, gilded crest; the beater's head is bound in cloth."""
    dark, red, gold = lacquer()
    ZC, K = 0.63, 1.06
    face = Vector((0, -1, 0))
    o = lathe([(r * K, z * K) for r, z in GONG], gong_bronze(), loc=(0, 0, ZC), rot=aim(face), name='gong')
    o.modifiers['solid'].thickness = 0.004
    # the frame: turned posts on broad feet, the beam and its crest
    X, ZB = 0.57, 1.3
    for sx in (-1, 1):
        box((0.2, 0.34, 0.06), (sx * X, 0, 0.03), m=dark, bevel=0.012)
        box((0.14, 0.26, 0.04), (sx * X, 0, 0.08), m=red, bevel=0.01)
        lathe([(0.0, 0.0), (0.045, 0.0), (0.045, 0.03), (0.038, 0.04), (0.036, 0.1), (0.05, 0.16), (0.054, 0.22),
               (0.046, 0.28), (0.036, 0.31), (0.04, 0.33), (0.046, 0.345), (0.036, 0.36), (0.034, 0.5), (0.042, 0.6),
               (0.046, 0.7), (0.04, 0.8), (0.034, 0.86), (0.04, 0.88), (0.046, 0.895), (0.036, 0.91), (0.036, 1.12),
               (0.044, 1.14), (0.044, 1.16), (0.0, 1.16)], red, loc=(sx * X, 0, 0.1), name='post')
        for zz in (0.435, 0.985):
            torus(0.047, 0.007, (sx * X, 0, 0.1 + zz - 0.04), m=gold)
        lathe([(0.0, 0.0), (0.05, 0.0), (0.054, 0.02), (0.044, 0.05), (0.03, 0.08), (0.032, 0.1), (0.02, 0.13), (0.0, 0.15)],
              gold, loc=(sx * X, 0, ZB + 0.05), name='finial')
    box((2 * X + 0.16, 0.1, 0.1), (0, 0, ZB), m=red, bevel=0.012)
    box((2 * X + 0.18, 0.11, 0.014), (0, 0, ZB - 0.054), m=gold, bevel=0.004)
    box((2 * X + 0.18, 0.11, 0.014), (0, 0, ZB + 0.054), m=gold, bevel=0.004)
    carving(vine(2 * X - 0.12, 0.07, turns=6, bold=1.6), gold, ((0, -0.0505, ZB), (R(90), 0, 0)), depth=0.002)
    # the crest over the beam: an arched board, gilded leaves on red
    crest = [(-0.42, 0.0), (0.42, 0.0)] + [(0.42 * math.cos(R(a)), 0.16 * math.sin(R(a)) ** 0.8) for a in range(5, 176, 10)]
    stood(outline(crest, -0.02, 0.02, red, 'crest', bevel=0.004)).location.z = ZB + 0.055
    carving([[(u, v + ZB + 0.12) for u, v in sh] for sh in vine(0.74, 0.12, turns=3, bold=1.9)], gold,
            ((0, -0.0205, 0), (R(90), 0, 0)), depth=0.003)
    tube([(0.42 * math.cos(R(a)), -0.021, ZB + 0.055 + 0.16 * math.sin(R(a)) ** 0.8) for a in range(5, 176, 5)], 0.008, gold,
         name='crest bead')
    # the cords: from the beam, down and in, through the holes in the flange's top
    cord = mat('cord', srgb('#9a1c16'), rough=0.7)
    add_bump(cord, scale=300, strength=0.5, kind='rings')
    for sx in (-1, 1):
        a = R(37)
        hole = Vector((sx * 0.4 * K * math.sin(a), 0.055 * K, ZC + 0.4 * K * math.cos(a)))
        top = Vector((sx * 0.44, 0.03, ZB - 0.05))
        tube([tuple(top), tuple(top + (hole - top) * 0.5 + Vector((0, 0.01, 0))), tuple(hole)], 0.0055, cord, name='cord')
        torus(0.012, 0.004, hole + Vector((0, 0, 0.004)), (0, R(90), 0), cord)
        torus(0.022, 0.006, top, (0, R(90), 0), dark)
    # the beater: a wooden handle, its head padded and bound in cloth, leaning head up on the right post
    wood = I.wood('beater', '#6a3c1c', '#4a2810', scale=10, axis='Z', coat=0.3, rough=0.4)
    cloth = mat('beater cloth', srgb('#5a1210'), rough=0.85)
    add_bump(cloth, scale=500, strength=0.3)
    foot = Vector((X - 0.3, -0.42, 0.014))
    head = Vector((X - 0.02, -0.13, 0.56))
    d = (head - foot).normalized()
    rod(foot, head - d * 0.05, 0.014, wood)
    sphere(0.088, head, cloth)
    bpy.context.object.scale = (1.0, 1.0, 0.78)
    bpy.context.object.rotation_euler = aim(d)
    for t in (-0.034, 0.034):
        torus(0.081, 0.006, head + d * t, aim(d), mat('binding', srgb('#c8a050'), rough=0.6))

    studio((0, 0, 0.75), spread=0.85, key=420, fill=140, rim=420)
    rim = bpy.data.objects['rim']
    rim.location = (0.5, 2.0, 3.0)
    look(rim, (0, 0, 0.75))
    camera((1.3, -3.0, 1.3), (0.0, 0.0, 0.7), lens=50)
    frame(0.85)


def along(o):
    """Lays an outline drawn in (across, up) and thick in z along the x axis: its across our y, its up
    our z, its thickness running along x."""
    o.rotation_euler = (R(90), 0, R(90))
    return o


def koto():
    """A koto on the floor, laid out from measured photos of real ones (182 cm of paulownia, 24.5 cm
    wide, its top arched across): its head to our right on two small feet, a brocade cover over it and
    the fixed bridge before it; thirteen strings from there to the fixed bridge at its tail, where their
    spare lengths lie coiled; the movable bridges standing under them in a slanting line, the far
    (lowest) string's furthest from the head. Three plectra lie before it."""
    L, W, H, A = 1.82, 0.245, 0.062, 0.014  # length, width, side height, the top's arch
    top_wood = I.wood('paulownia', '#5e3c26', '#4c2e1c', scale=14, axis='X', coat=0.0, rough=0.5)
    side_wood = I.wood('koto side', '#3a2214', '#2e1a0e', scale=10, axis='X', coat=0.4, rough=0.35)
    lac = mat('black lacquer', srgb('#0e0a08'), rough=0.45, coat=0.15)
    brass = mat('brass eyelet', srgb('#c9a450'), metallic=1.0, rough=0.3)
    ivory = mat('ivory', srgb('#efe6d0'), rough=0.35, coat=0.2)
    silk = mat('string', srgb('#f2ead8'), rough=0.45)
    ZF = 0.022  # the feet lift it this much

    def arch_z(y):
        return A * (1 - (2 * y / W) ** 2)

    def ztop(y):
        return ZF + H + arch_z(y)

    # the body: sides of darker wood, the arched top of paulownia over it, its edges rounded
    ring = [(W / 2 * math.cos(R(a)), H + arch_z(W / 2 * math.cos(R(a)))) for a in range(0, 181, 10)]
    body = along(outline([(-W / 2, 0.0), (W / 2, 0.0)] + ring, -L / 2, L / 2, side_wood, 'body', bevel=0.006))
    body.location.z = ZF
    skin = [(y * 0.995, z - 0.004) for y, z in ring] + [(y * 0.995, z + 0.0005) for y, z in reversed(ring)]
    along(outline(skin, -L / 2 + 0.02, L / 2 - 0.12, top_wood, 'top', bevel=0.0015)).location.z = ZF
    # its feet: two under the head, two under the tail
    for x in (L / 2 - 0.07, -L / 2 + 0.06):
        for sy in (-1, 1):
            box((0.05, 0.03, ZF + 0.004), (x, sy * 0.09, (ZF + 0.004) / 2), m=lac, bevel=0.004)

    def fixed_bridge(x, thick, rise):
        """A fixed bridge across the top, its foot following the arch, `rise` above it."""
        ys_ = [W / 2 * 0.93 * math.cos(R(a)) for a in range(0, 181, 10)]
        sec = [(y, arch_z(y) + rise) for y in ys_] + [(y, arch_z(y) - 0.003) for y in reversed(ys_)]
        o = along(outline(sec, -thick / 2, thick / 2, lac, 'bridge', bevel=0.002))
        o.location = (x, 0, ZF + H)
        return o

    # the head: its end capped in black lacquer edged in gold, rounding down over the end, the fixed
    # bridge before it
    XH, XT = L / 2 - 0.13, -L / 2 + 0.07
    cap = [(y, z) for y, z in ring]
    capo = along(outline([(-W / 2, 0.0), (W / 2, 0.0)] + [(y * 1.01, z + 0.006) for y, z in cap], -0.055, 0.055, lac, 'head cap', bevel=0.012))
    capo.location = (L / 2 - 0.055, 0, ZF)
    capo.modifiers['bevel'].segments = 6
    for x in (L / 2 - 0.112, L / 2 - 0.004):
        tube([(x, y * 1.012, ZF + z + 0.0062) for y, z in ring], 0.0022, brass, name='gold edge')
    fixed_bridge(XH, 0.014, 0.014)
    ys = [0.0952 - i * 0.01587 for i in range(13)]  # string 1 farthest from the player, 13 nearest
    for y in ys:
        cyl(0.0022, 0.003, (XH + 0.03, y, ztop(y) + 0.0005), m=brass, verts=16)
    # the tail: a lacquered cap, its fixed bridge, the strings' spare lengths coiled beyond it
    capt = along(outline([(-W / 2, 0.0), (W / 2, 0.0)] + [(y * 1.01, z + 0.003) for y, z in cap], -0.025, 0.025, lac, 'tail cap', bevel=0.008))
    capt.location = (-L / 2 + 0.025, 0, ZF)
    fixed_bridge(XT, 0.012, 0.012)
    for k, (cx, cy, rr, tilt) in enumerate(((-L / 2 + 0.05, 0.05, 0.045, 8), (-L / 2 + 0.035, -0.02, 0.05, -10),
                                            (-L / 2 + 0.06, -0.07, 0.04, 14), (-L / 2 + 0.03, 0.0, 0.055, 4))):
        torus(rr, 0.0014, (cx - 0.02, cy, ztop(cy) + 0.004 + 0.002 * k), (R(tilt), R(-6), 0), silk)
    # the strings, over the head bridge, their movable bridges and the tail bridge
    wobble = [0.0, 0.03, -0.015, 0.02, 0.0, -0.02, 0.025, 0.0, -0.015, 0.02, -0.01, 0.015, 0.0]
    inner = [(-0.0135 * math.cos(R(a)), 0.02 * math.sin(R(a))) for a in range(0, 181, 15)]
    ji = [(-0.023, 0.0)] + inner + [(0.023, 0.0), (0.0145, 0.018), (0.008, 0.032), (0.0048, 0.042), (0.0062, 0.048),
                                     (0.0042, 0.0525), (0.0012, 0.0505), (-0.0012, 0.0505), (-0.0042, 0.0525),
                                     (-0.0062, 0.048), (-0.0048, 0.042), (-0.008, 0.032), (-0.0145, 0.018)]
    for i, y in enumerate(ys):
        xj = -0.2 + 0.52 * i / 12 + wobble[i]
        zj = ztop(y) + 0.0505
        rod((XH, y, ZF + H + arch_z(y) + 0.014), (xj, y, zj), 0.0009, silk)
        rod((xj, y, zj), (XT, y, ZF + H + arch_z(y) + 0.012), 0.0009, silk)
        # (the movable bridge: two feet astride an arch, narrowing up to the notch the string sits in)
        along(outline(ji, -0.0042, 0.0042, ivory, 'ji', bevel=0.0012)).location = (xj, y, ztop(y) - 0.0005)
    # the three plectra before it: a ring of leather each, its ivory pick standing out
    leather = mat('ring', srgb('#6a1a14'), rough=0.6)
    for k, (x, y, a) in enumerate(((0.55, -0.27, 20), (0.63, -0.3, 75), (0.7, -0.255, 140))):
        torus(0.0095, 0.0032, (x, y, 0.0032), m=leather)
        d = Vector((math.cos(R(a)), math.sin(R(a)), 0))
        box((0.022, 0.013, 0.0022), Vector((x, y, 0.004)) + d * 0.02, (0, 0, R(a)), ivory, bevel=0.001)

    studio((0, 0, 0.1), spread=0.75, key=420, fill=140, rim=420)
    rim = bpy.data.objects['rim']
    rim.location = (-0.3, 1.6, 2.2)
    look(rim, (0, 0, 0.1))
    camera((1.45, -1.55, 1.22), (-0.05, 0.02, 0.06), lens=50)
    frame(0.86)


# ---- the choir's window ----

def pointed(w, c, zs, z0=0.0, n=24):
    """A two-centred arch's outline: sides w either side of the middle from z0 up to the springing zs,
    each side's curve centred c past the middle (c = w makes it equilateral, less makes it blunter)."""
    rr = w + c
    ta = math.acos(c / rr)
    right = [(-c + rr * math.cos(ta * k / n), zs + rr * math.sin(ta * k / n)) for k in range(n + 1)]
    left = [(c + rr * math.cos(math.pi - ta + ta * k / n), zs + rr * math.sin(math.pi - ta + ta * k / n)) for k in range(1, n + 1)]
    return [(-w, z0), (w, z0)] + right + left


def slab(pts, y0, y1, m, name):
    """An outline in (x, z) given depth from y0 to y1, its bevel left for after any cutting."""
    o = outline(pts, -y1, -y0, m, name, bevel=0)
    o.rotation_euler = (R(90), 0, 0)
    return o


def cut(o, cutters, bevel=0.0):
    for k, c in enumerate(cutters):
        c.hide_render = True
        c.hide_viewport = True
        b = o.modifiers.new('cut %d' % k, 'BOOLEAN')
        b.operation = 'DIFFERENCE'
        b.solver = 'EXACT'
        b.object = c
    if bevel:
        bv = o.modifiers.new('bevel', 'BEVEL')
        bv.width = bevel
        bv.segments = 3
        bv.limit_method = 'ANGLE'
    return o


def cusp(p, tdir, ndir, half, depth, n=10):
    """A cusp: a stone point standing in from an edge at p (its tangent tdir, inward normal ndir),
    half wide at its foot and reaching depth, its two sides curving in to the point."""
    p, t, nn = Vector(p), Vector(tdir).normalized(), Vector(ndir).normalized()
    a, b, tip = p - t * half, p + t * half, p + nn * depth
    # (each side a foil's edge: leaving the stone almost along it, then curving in to the point)
    ctrl1, ctrl2 = p + t * half * 0.3 + nn * depth * 0.12, p - t * half * 0.3 + nn * depth * 0.12
    side1 = [(b * (1 - u) ** 2 + ctrl1 * 2 * u * (1 - u) + tip * u * u) for u in [k / n for k in range(n + 1)]]
    side2 = [(tip * (1 - u) ** 2 + ctrl2 * 2 * u * (1 - u) + a * u * u) for u in [k / n for k in range(1, n + 1)]]
    # (its foot runs a little way back into the stone it grows from)
    return [(v.x, v.y) for v in [a - nn * 0.02, b - nn * 0.02] + side1 + side2]


def glass_mat():
    """Stained glass lit from behind: in each light a column of quatrefoil medallions, ruby inside a
    gold ring round a gold heart, on a blue ground leaded in a diamond lattice, a border of gold and
    ruby up each side; a rose of the same colours in the head; the lead dark between the pieces; the
    light a little uneven, as old glass is."""
    m = bpy.data.materials.new('stained glass')
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (0.0, 0.0, 0.0, 1)
    b.inputs['Roughness'].default_value = 0.2

    def math_(op, x, y=None, z=None):
        n = nt.nodes.new('ShaderNodeMath')
        n.operation = op
        for i, v in enumerate((x, y, z)):
            if v is None:
                continue
            if isinstance(v, (int, float)):
                n.inputs[i].default_value = v
            else:
                nt.links.new(v, n.inputs[i])
        return n.outputs[0]

    def mix(fac, a, bb):
        n = nt.nodes.new('ShaderNodeMix')
        n.data_type = 'RGBA'
        nt.links.new(fac, n.inputs['Factor'])
        for sock, v in ((n.inputs['A'], a), (n.inputs['B'], bb)):
            if isinstance(v, tuple):
                sock.default_value = (*srgb(v[0]), 1) if isinstance(v[0], str) else v
            else:
                nt.links.new(v, sock)
        return n.outputs['Result']

    def length(x, y):
        return math_('SQRT', math_('ADD', math_('MULTIPLY', x, x), math_('MULTIPLY', y, y)))

    def near(x, at, half):
        return math_('LESS_THAN', math_('ABSOLUTE', math_('SUBTRACT', x, at)), half)

    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(tc.outputs['Object'], sep.inputs['Vector'])
    # (the glass is an outline stood up: its own y runs up from the sill)
    u, v = sep.outputs['X'], sep.outputs['Y']
    au = math_('ABSOLUTE', u)
    lu = math_('SUBTRACT', au, 0.265)
    lv = math_('SUBTRACT', math_('MODULO', v, 0.36), 0.18)
    d = length(lu, lv)
    th = math_('ARCTAN2', lv, lu)
    rq = math_('MULTIPLY_ADD', math_('COSINE', math_('MULTIPLY', th, 4.0)), 0.022, 0.11)
    ring = math_('ADD', rq, 0.014)
    petal = math_('MULTIPLY_ADD', math_('COSINE', math_('MULTIPLY', th, 8.0)), 0.012, 0.05)
    # each piece of glass its own shade, the lead between the pieces
    cells = nt.nodes.new('ShaderNodeTexVoronoi')
    cells.inputs['Scale'].default_value = 15
    nt.links.new(tc.outputs['Object'], cells.inputs['Vector'])
    rsep = nt.nodes.new('ShaderNodeSeparateColor')
    nt.links.new(cells.outputs['Color'], rsep.inputs['Color'])
    edges = nt.nodes.new('ShaderNodeTexVoronoi')
    edges.feature = 'DISTANCE_TO_EDGE'
    edges.inputs['Scale'].default_value = 15
    nt.links.new(tc.outputs['Object'], edges.inputs['Vector'])
    shade = math_('MULTIPLY_ADD', rsep.outputs['Red'], 0.4, 0.75)
    col = mix(rsep.outputs['Green'], ('#081a58',), ('#12307c',))
    col = mix(math_('LESS_THAN', d, ring), col, ('#c08418',))
    # (the medallions ruby and green by turns up the light)
    row = math_('MODULO', math_('FLOOR', math_('DIVIDE', v, 0.36)), 2.0)
    col = mix(math_('LESS_THAN', d, rq), col, mix(row, ('#7e0a16',), ('#0c4a2c',)))
    col = mix(math_('LESS_THAN', d, petal), col, ('#d8cca8',))
    col = mix(math_('LESS_THAN', d, 0.018), col, ('#c08418',))
    # the canopy in each light's head: pale glass, its pieces leaded
    # (its lower edge an arch over the top medallion, highest in the middle of the light)
    arch_v = math_('MULTIPLY_ADD', math_('SQRT', math_('MAXIMUM', math_('SUBTRACT', 1.0, math_('MULTIPLY', math_('DIVIDE', lu, 0.2), math_('DIVIDE', lu, 0.2))), 0.0)), 0.13, 1.3)
    canopy = math_('MULTIPLY', math_('GREATER_THAN', v, arch_v), math_('SUBTRACT', 1.0, math_('LESS_THAN', d, ring)))
    col = mix(canopy, col, mix(rsep.outputs['Blue'], ('#c8b888',), ('#e0d4a8',)))
    # the border up each side of each light: gold and ruby by turns
    bord = math_('MAXIMUM', math_('GREATER_THAN', au, 0.464), math_('LESS_THAN', au, 0.066))
    turn = math_('MODULO', math_('FLOOR', math_('DIVIDE', v, 0.05)), 2.0)
    col = mix(bord, col, mix(turn, ('#c08418',), ('#7e0a16',)))
    # the rose in the head
    dr = length(u, math_('SUBTRACT', v, 1.845))
    tr = math_('ARCTAN2', math_('SUBTRACT', v, 1.845), u)
    head = math_('LESS_THAN', dr, 0.25)
    rpet = math_('MULTIPLY_ADD', math_('COSINE', math_('MULTIPLY', tr, 8.0)), 0.02, 0.12)
    rose = mix(math_('LESS_THAN', dr, 0.19), col, ('#7e0a16',))
    rose = mix(math_('LESS_THAN', dr, rpet), rose, ('#d8cca8',))
    rose = mix(math_('LESS_THAN', dr, 0.045), rose, ('#c08418',))
    col = mix(head, col, rose)
    # the lead: round the shapes, between the pieces, across the border
    # (the ground's pieces are bigger; the shapes' own lines do the drawing)
    inside = math_('LESS_THAN', d, ring)
    lead = math_('MULTIPLY', math_('LESS_THAN', edges.outputs['Distance'], 0.03), math_('SUBTRACT', 1.0, inside))
    for at, half in ((rq, 0.003), (ring, 0.003), (petal, 0.0025)):
        lead = math_('MAXIMUM', lead, math_('MULTIPLY', near(d, at, half), math_('SUBTRACT', 1.0, bord)))
    for at in (0.464, 0.066):
        lead = math_('MAXIMUM', lead, near(au, at, 0.0025))
    lead = math_('MAXIMUM', lead, math_('MULTIPLY', bord, math_('LESS_THAN', math_('FRACT', math_('DIVIDE', v, 0.05)), 0.06)))
    lead = math_('MAXIMUM', lead, math_('MULTIPLY', near(v, arch_v, 0.004), math_('SUBTRACT', 1.0, bord)))
    for at in (0.19, 0.045):
        lead = math_('MAXIMUM', lead, math_('MULTIPLY', near(dr, at, 0.003), head))
    lead = math_('MAXIMUM', lead, math_('MULTIPLY', near(dr, rpet, 0.0025), head))
    col = mix(math_('MINIMUM', lead, 1.0), col, ('#050403',))
    nt.links.new(col, b.inputs['Emission Color'])
    nt.links.new(math_('MULTIPLY', shade, 1.5), b.inputs['Emission Strength'])
    return m


def choir():
    """A church window and its candles. The window is laid out from a measured photo of a real one with
    cusped tracery: two lights 0.47 of its width under a blunt pointed arch (its height 2.1 times its
    width), their heads cusped into trefoils, a roundel cusped into a quatrefoil above them, small lights
    in the spandrels. It stands in a stone surround with a stepped reveal, a sill and a hood moulding,
    its glass glowing; before it a wrought-iron stand of lit candles."""
    stone = mat('stone', srgb('#a89c88'), rough=0.85)
    add_bump(stone, scale=40, strength=0.25)
    # (the surround laid in courses of dressed stone, the joints a little darker and sunk)
    ashlar = mat('ashlar', srgb('#a89c88'), rough=0.85)
    nt = ashlar.node_tree
    tcn = nt.nodes.new('ShaderNodeTexCoord')
    brick = nt.nodes.new('ShaderNodeTexBrick')
    brick.inputs['Scale'].default_value = 1.0
    brick.inputs['Brick Width'].default_value = 0.34
    brick.inputs['Row Height'].default_value = 0.2
    brick.inputs['Mortar Size'].default_value = 0.006
    brick.inputs['Color1'].default_value = (*srgb('#ab9f8a'), 1)
    brick.inputs['Color2'].default_value = (*srgb('#9e927e'), 1)
    brick.inputs['Mortar'].default_value = (*srgb('#857a6a'), 1)
    brick.inputs['Bias'].default_value = 0.0
    nt.links.new(tcn.outputs['Object'], brick.inputs['Vector'])
    nt.links.new(brick.outputs['Color'], nt.nodes['Principled BSDF'].inputs['Base Color'])
    bmp = nt.nodes.new('ShaderNodeBump')
    bmp.inputs['Strength'].default_value = 0.25
    nt.links.new(brick.outputs['Fac'], bmp.inputs['Height'])
    nt.links.new(bmp.outputs['Normal'], nt.nodes['Principled BSDF'].inputs['Normal'])
    w, c, ZS = 0.5, 0.1, 0.8  # the opening's half-width, its arch's centres, its sill
    SP = 1.52  # its springing above the sill
    open_ = [(x, z + ZS) for x, z in pointed(w, c, SP)]
    # the surround: a stone panel from the floor to its own arch, the opening through it, its reveal
    panel = slab(pointed(w + 0.42, c, ZS + SP), -0.14, 0.16, ashlar, 'surround')
    through = slab(open_, -0.5, 0.5, stone, 'opening')
    step = slab([(x * 1.0, z) for x, z in pointed(w + 0.07, c, ZS + SP, ZS - 0.04)], -0.5, -0.05, stone, 'reveal')
    cut(panel, [through, step], bevel=0.008)
    # the sill, the hood moulding round the arch with its stops
    box((2 * w + 0.2, 0.24, 0.05), (0, -0.14, ZS - 0.03), m=stone, bevel=0.01)
    hood = [(x, -0.15, z) for x, z in pointed(w + 0.16, c, ZS + SP, ZS + SP)[2:]]
    tube([(w + 0.16, -0.15, ZS + SP - 0.12)] + hood + [(-w - 0.16, -0.15, ZS + SP - 0.12)], 0.022, stone, name='hood')
    for sx in (-1, 1):
        sphere(0.034, (sx * (w + 0.16), -0.15, ZS + SP - 0.13), stone)
    # the tracery: the opening's stone, the two lights, the roundel and the spandrel lights cut from it
    a, cl = 0.235, 0.047
    tracery = slab(open_, -0.05, 0.05, stone, 'tracery')
    cutters = []
    for sx in (-1, 1):
        light = [(x + sx * 0.265, z + ZS) for x, z in pointed(a, cl, 1.437, -0.1)]
        cutters.append(slab(light, -0.5, 0.5, stone, 'light'))
        cutters.append(slab([(sx * 0.392 + 0.042 * math.cos(R(k * 15)), ZS + 1.765 + 0.042 * math.sin(R(k * 15))) for k in range(24)],
                            -0.5, 0.5, stone, 'spandrel'))
    cutters.append(slab([(0.24 * math.cos(R(k * 5)), ZS + 1.845 + 0.24 * math.sin(R(k * 5))) for k in range(72)], -0.5, 0.5, stone, 'roundel'))
    cut(tracery, cutters, bevel=0.01)
    # the cusps: two in each light's head (a trefoil), four in the roundel (a quatrefoil)
    shapes = []
    rr = a + cl
    for sx in (-1, 1):
        for side in (-1, 1):
            # (a point up each side of the light's arch, a little above halfway to its apex)
            ta = math.acos(cl / rr) * 0.5
            cx = sx * 0.265 - side * cl
            px, pz = cx + side * rr * math.cos(ta), ZS + 1.437 + rr * math.sin(ta)
            nrm = (cx - px, ZS + 1.437 - pz)
            tg = (-nrm[1] * side, nrm[0] * side)
            shapes.append(cusp((px, pz), tg, nrm, 0.11, 0.115))
    for k in range(4):
        ang = R(45 + 90 * k)
        p = (0.24 * math.cos(ang), ZS + 1.845 + 0.24 * math.sin(ang))
        shapes.append(cusp(p, (-math.sin(ang), math.cos(ang)), (-math.cos(ang), -math.sin(ang)), 0.1, 0.1))
    for sh in shapes:
        o = slab(sh, -0.045, 0.045, stone, 'cusp')
        bv = o.modifiers.new('bevel', 'BEVEL')
        bv.width, bv.segments, bv.limit_method = 0.006, 3, 'ANGLE'
    # the glass, glowing, held in the middle of the tracery
    g = slab(pointed(w, c, SP), -0.004, 0.004, glass_mat(), 'glass')
    g.location.z = ZS

    # the candle stand: four iron legs, three trays stepping back and up, candles of different heights
    iron = mat('iron', srgb('#16130f'), metallic=0.7, rough=0.45)
    brass = I.brass_mat()
    wax = mat('wax', srgb('#f1e8d6'), rough=0.5)
    wax.node_tree.nodes['Principled BSDF'].inputs['Subsurface Weight'].default_value = 0.3
    flame = mat('flame', srgb('#ffcf7a'), emission=srgb('#ffb04a'))
    flame.node_tree.nodes['Principled BSDF'].inputs['Emission Strength'].default_value = 18
    YS, WS = -0.6, 0.72
    for sx in (-1, 1):
        for y in (YS - 0.12, YS + 0.12):
            rod((sx * WS, y, 0.0), (sx * WS, y, 0.62 + (y - YS + 0.12) * 0.8), 0.012, iron)
            sphere(0.02, (sx * WS, y, 0.012), iron)
        rod((sx * WS, YS - 0.12, 0.18), (sx * WS, YS + 0.12, 0.18), 0.009, iron)
    rod((-WS, YS + 0.12, 0.18), (WS, YS + 0.12, 0.18), 0.009, iron)
    import random
    rnd = random.Random(7)
    for t in range(3):
        y, z = YS - 0.1 + 0.1 * t, 0.6 + 0.09 * t
        box((2 * WS + 0.04, 0.07, 0.012), (0, y, z), m=iron, bevel=0.003)
        tube([(-WS - 0.02, y - 0.036, z + 0.012), (WS + 0.02, y - 0.036, z + 0.012)], 0.004, iron, name='lip')
        n = 11 - t
        for k in range(n):
            x = -WS + 0.07 + (2 * WS - 0.14) * k / max(1, n - 1)
            h = 0.06 + 0.11 * rnd.random()
            r = 0.016 + 0.007 * rnd.random()
            cyl(r + 0.006, 0.014, (x, y, z + 0.013), m=brass, verts=24)
            cyl(r, h, (x, y, z + 0.02 + h / 2), m=wax, verts=24)
            top = z + 0.02 + h
            rod((x, y, top), (x, y, top + 0.008), 0.0008, mat('wick', srgb('#1a1410'), rough=0.9))
            sphere(1.0, (x, y, top + 0.022), flame, scale=(0.0065, 0.0065, 0.019))
            bpy.ops.object.light_add(type='POINT', location=(x, y, top + 0.03))
            lt = bpy.context.object
            lt.data.energy = 2.2
            lt.data.color = (1.0, 0.62, 0.28)
            lt.data.shadow_soft_size = 0.01
    bpy.context.scene.world.node_tree.nodes['Background'].inputs[1].default_value = 0.08
    studio((0, 0, 1.4), key=70, fill=22, rim=120, spread=1.2)
    camera((-1.1, -5.2, 1.5), (0.05, 0.0, 1.55), lens=50)
    frame(0.86)


SCENES = {
    'gamelan': gamelan,
    'bonang': bonang,
    'singing-bowl': singing_bowl,
    'angklung': angklung,
    'khaen': khaen,
    'steel-pan': steel_pan,
    'gong': gong,
    'koto': koto,
    'choir': choir,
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
