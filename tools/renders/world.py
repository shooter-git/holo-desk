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
        if o.type not in ('MESH', 'CURVE') or o.is_shadow_catcher:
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


SCENES = {
    'gamelan': gamelan,
    'bonang': bonang,
    'singing-bowl': singing_bowl,
    'angklung': angklung,
    'khaen': khaen,
    'steel-pan': steel_pan,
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
