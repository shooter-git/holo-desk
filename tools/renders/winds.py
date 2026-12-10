# The woodwinds' pictures for their windows' stage: a silver flute, a clarinet, an oboe, a bassoon and an
# ocarina, each laid out from a measured photo of a real one (in that picture's pixels, a known number of
# metres each) and rendered. Keys are modelled as a player knows them: cups over their tone holes, open
# rings where the fingers cover the hole themselves, arms running to the hinge tubes on their rods, and
# posts that hold the rods to the body.
# blender -b -P winds.py -- NAME OUT.webp [samples]   (NAME: one of SCENES below)
import math
import os
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(__file__))
from common import (box, camera, cyl, floor_catcher, keyboard, lathe, mat, render, reset, rod, sphere, srgb, studio,
                    torus, tube)
import instruments as I

R = math.radians


def aim(v):
    """The rotation that turns +Z toward v."""
    return Vector((0, 0, 1)).rotation_difference(Vector(v).normalized()).to_euler()


class Built:
    """Collects what a scene makes, to hang it all on one empty and place it as a whole."""

    def __enter__(self):
        self.before = set(bpy.data.objects)
        return self

    def __exit__(self, *exc):
        made = [o for o in bpy.data.objects if o not in self.before and o.parent is None]
        bpy.ops.object.empty_add(location=(0, 0, 0))
        self.root = bpy.context.object
        for o in made:
            o.parent = self.root
        global LAST_ROOT
        LAST_ROOT = self.root
        return False


LAST_ROOT = None


def shell(o, t=0.0004):
    """A lathe's wall made thin (a key's, a ring's), or none at all for a closed shape."""
    if t:
        o.modifiers['solid'].thickness = t
    else:
        o.modifiers.remove(o.modifiers['solid'])
    return o


def studio_world(top=0.85, horizon=0.03, below=0.72, strength=1.0, band=0.07):
    """A studio for polished metal to mirror: pale above, a dark line at the horizon (a sweep's far edge),
    greyer below, so a silver tube shows the bands a photo of one does rather than a flat grey."""
    nt = bpy.context.scene.world.node_tree
    bg = nt.nodes['Background']
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(tc.outputs['Generated'], sep.inputs[0])
    mr = nt.nodes.new('ShaderNodeMapRange')
    mr.inputs['From Min'].default_value = -1.0
    mr.inputs['From Max'].default_value = 1.0
    nt.links.new(sep.outputs['Z'], mr.inputs['Value'])
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    cr = ramp.color_ramp
    cr.elements[0].position = 0.0
    cr.elements[0].color = (below * 0.55, below * 0.55, below * 0.57, 1)
    cr.elements[1].position = 1.0
    cr.elements[1].color = (top, top, top * 1.02, 1)
    for pos, v in ((0.3, below * 0.75), (0.5 - band, below), (0.5, horizon), (0.5 + band, top * 0.8), (0.75, top)):
        el = cr.elements.new(pos)
        el.color = (v, v, v, 1)
    nt.links.new(mr.outputs['Result'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], bg.inputs['Color'])
    bg.inputs['Strength'].default_value = strength


def debug_camera():
    """For checking, never for the pictures: WINDS_CAM='x,y,z,tx,ty,tz,lens' looks at a detail instead;
    WINDS_ORTHO='cx,cz,width,w,h' sets the instrument back square and looks straight at it from the front,
    flat, as its reference photo does (WINDS_ROT='rx,ry,rz' in degrees turns it first)."""
    v = os.environ.get('WINDS_CAM')
    if v:
        x, y, z, tx, ty, tz, lens = map(float, v.split(','))
        camera((x, y, z), (tx, ty, tz), lens)
    v = os.environ.get('WINDS_ORTHO')
    if v:
        cx, cz, width, w, h = map(float, v.split(','))
        rot = [R(float(a)) for a in os.environ.get('WINDS_ROT', '0,0,0').split(',')]
        LAST_ROOT.rotation_euler = rot
        c = camera((cx, -3.0, cz), (cx, 0.0, cz))
        c.data.type = 'ORTHO'
        c.data.ortho_scale = width
        return int(w), int(h)
    return None


def silver_mat():
    return mat('silver', srgb('#e2e3e3'), metallic=1.0, rough=0.13)


# ---- the reed instruments' shared parts ----

class Frame:
    """A reference photo's frame for a body turned round one axis: x along it in that picture's pixels
    (S metres each, X0 its middle), e an elevation round the body (degrees from our line of sight, up
    positive) and r a distance from the axis in pixels. Built square to us, as the photo shows it."""

    def __init__(self, S, X0, Y0=0):
        self.S, self.X0, self.Y0 = S, X0, Y0

    def n(self, e):
        a = R(e)
        return Vector((0, -math.cos(a), math.sin(a)))

    def P(self, xp, e=0.0, r=0.0):
        return Vector(((xp - self.X0) * self.S, 0, 0)) + self.n(e) * (r * self.S)

    def ey(self, yp, r):
        """The elevation at which a part r from the axis shows at the picture's height yp."""
        return math.degrees(math.asin(max(-1.0, min(1.0, (self.Y0 - yp) / r))))

    def turned(self, profile, m, name, wall=0.0015):
        """A part turned round the axis: (radius, x) in pixels along it."""
        x0, S = profile[0][1], self.S
        return shell(lathe([(r * S, (x - x0) * S) for r, x in profile], m, loc=self.P(x0), rot=(0, R(90), 0), name=name), wall)


def strip(pts, ups, widths, thicks, m, name='lever', seg=14, sub=5, flat=3.0):
    """A flat bar along a path: wide across it (beside `ups`, the way its flat face looks), thin along
    `ups`, its section a rounded rectangle; the path smoothed through its points. Lengths in metres."""
    import bmesh
    n = len(pts)

    def cr(a, b, c, d, t):
        return 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t ** 3)

    P2, U2, W2, T2 = [], [], [], []
    for i in range(n - 1):
        a, b, c, d = pts[max(i - 1, 0)], pts[i], pts[i + 1], pts[min(i + 2, n - 1)]
        for k in range(sub):
            t = k / sub
            P2.append(cr(a, b, c, d, t))
            U2.append(ups[i].lerp(ups[i + 1], t))
            W2.append(widths[i] + (widths[i + 1] - widths[i]) * t)
            T2.append(thicks[i] + (thicks[i + 1] - thicks[i]) * t)
    P2.append(pts[-1]); U2.append(ups[-1]); W2.append(widths[-1]); T2.append(thicks[-1])
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    rings = []
    for i, p in enumerate(P2):
        tg = (P2[min(i + 1, len(P2) - 1)] - P2[max(i - 1, 0)]).normalized()
        up = (U2[i] - tg * U2[i].dot(tg)).normalized()
        side = tg.cross(up)
        ring = []
        for j in range(seg):
            a = 2 * math.pi * j / seg
            c, s = math.cos(a), math.sin(a)
            # (a superellipse: flat faces with eased edges)
            cx = math.copysign(abs(c) ** (2 / flat), c)
            sy = math.copysign(abs(s) ** (2 / flat), s)
            ring.append(bm.verts.new(p + side * (W2[i] / 2 * cx) + up * (T2[i] / 2 * sy)))
        rings.append(ring)
    for a, b in zip(rings, rings[1:]):
        for j in range(seg):
            bm.faces.new((a[j], a[(j + 1) % seg], b[(j + 1) % seg], b[j]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.data.materials.append(m)
    for f in o.data.polygons:
        f.use_smooth = True
    return o


class Keywork:
    """A woodwind's keys in a Frame: cups over pads, rings over bored holes, flat bars and arms, rods on posts."""

    def __init__(self, F, metal, pad):
        self.F, self.m, self.pad = F, metal, pad

    def cup(self, xp, e, rc, T, h=12, deep=1.0, hole=0.0):
        """A closed key's cup over its pad, standing h pixels off the body (with a small vent hole through
        its middle if `hole`, as a plateau key's perforation)."""
        F, S = self.F, self.F.S
        rot = aim(F.n(e))
        cyl(rc * 0.92 * S, 3 * S, F.P(xp, e, T + h - 1.5), rot, self.pad, verts=48)
        pr = [(0.9, 0), (0.97, 1), (1.0, 4), (1.0, 9), (0.97, 12), (0.9, 13.4), (0.8, 13.6), (0.6, 12.6)]
        if hole:
            f = hole / rc
            pr += [(f + 0.12, 12.3), (f + 0.04, 13.0), (f, 12.0), (f, 2.0)]
        else:
            pr += [(0.3, 12.2), (0.0, 12.2)]
        shell(lathe([(a * rc * S, hh * deep * S) for a, hh in pr], self.m, segments=64, loc=F.P(xp, e, T + h), rot=rot, name='cup'), 0)
        if hole:
            cyl(hole * S, 1 * S, F.P(xp, e, T + h + 1), rot, mat('vent', (0.01, 0.01, 0.01), rough=0.9), verts=24)
        return F.P(xp, e, T + h + 12.2 * deep)

    def ring_hole(self, xp, e, T, R_ring=40, hole=26, h=12):
        """An open tone hole bored in the wood, the key's ring standing round it; returns the borer."""
        F, S = self.F, self.F.S
        c = cyl(hole * S, 60 * S, tuple(F.P(xp, e, T)), aim(F.n(e)), None, verts=48)
        torus(R_ring * S, 5 * S, F.P(xp, e, T + h), aim(F.n(e)), self.m)
        return c

    def bar(self, path, width, thick, name='lever', face=0.0):
        """A key's flat bar through (x, e, r) points, lying flat to the body (or its face turned by `face`)."""
        F, S = self.F, self.F.S
        pts = [F.P(x, e, r) for x, e, r in path]
        ups = [F.n(e + face) for _, e, _ in path]
        k = len(path)
        w = width if isinstance(width, list) else [width] * k
        t = thick if isinstance(thick, list) else [thick] * k
        return strip(pts, ups, [a * S for a in w], [a * S for a in t], self.m, name)

    def arm_bar(self, x, e, r, e_to, r_to, width=14):
        """An arm round the body from a key at (x, e, r) to its rod, wide along the body."""
        F, S = self.F, self.F.S
        steps = 5
        path = [(x, e + (e_to - e) * k / steps, r + (r_to - r) * k / steps) for k in range(steps + 1)]
        pts = [F.P(*q) for q in path]
        side = Vector((1, 0, 0))
        return strip(pts, [side] * len(pts), [8 * S] * len(pts), [width * S] * len(pts), self.m, 'arm')

    def post(self, x, e, r, T, ball=10):
        F, S = self.F, self.F.S
        rod(tuple(F.P(x, e, T - 3)), tuple(F.P(x, e, r)), 7 * S, self.m)
        sphere(ball * S, tuple(F.P(x, e, r)), self.m)

    def rod_x(self, x0, x1, e, r, rr=6):
        F, S = self.F, self.F.S
        rod(tuple(F.P(x0, e, r)), tuple(F.P(x1, e, r)), rr * S, self.m)


def blob(loc, size, rot, m):
    """A flattened ellipsoid: a key's touch, a spatula; `size` its half-lengths in metres."""
    sphere(1.0, tuple(loc), m)
    o = bpy.context.object
    o.scale = size
    o.rotation_euler = rot
    return o


def drill(body, cutters):
    """Bores tone holes through a body's wall: each cutter a hidden cylinder taken away from it."""
    for c in cutters:
        b = body.modifiers.new('hole', 'BOOLEAN')
        b.operation = 'DIFFERENCE'
        b.solver = 'EXACT'
        b.object = c
        c.hide_render = True
        c.display_type = 'WIRE'
        c.visible_camera = False
        c.visible_shadow = False


def ebony_mat(name='grenadilla', light='#1d1a18', dark='#0b0a09', coat=0.22, rough=0.38, axis='Z', coat_rough=None):
    """A wood (near-black grenadilla unless given other tones): its grain fine streaks along `axis` in the
    object's own space (Z, a lathe's axis, by default), faint under a satin polish."""
    m = mat(name, srgb(light), rough=rough, coat=coat)
    nt = m.node_tree
    if coat_rough is not None:
        nt.nodes['Principled BSDF'].inputs['Coat Roughness'].default_value = coat_rough
    tc = nt.nodes.new('ShaderNodeTexCoord')
    mp = nt.nodes.new('ShaderNodeMapping')
    mp.inputs['Scale'].default_value = {'X': (2.0, 90.0, 90.0), 'Y': (90.0, 2.0, 90.0), 'Z': (90.0, 90.0, 2.0)}[axis]
    nt.links.new(tc.outputs['Object'], mp.inputs['Vector'])
    noise = nt.nodes.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 6.0
    noise.inputs['Detail'].default_value = 6.0
    nt.links.new(mp.outputs['Vector'], noise.inputs['Vector'])
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].position = 0.35
    ramp.color_ramp.elements[0].color = (*srgb(dark), 1)
    ramp.color_ramp.elements[1].position = 0.7
    ramp.color_ramp.elements[1].color = (*srgb(light), 1)
    nt.links.new(noise.outputs['Fac'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], nt.nodes['Principled BSDF'].inputs['Base Color'])
    return m


# ---- flute ----

def flute():
    """A silver concert flute with an open-hole body and a B foot, laid out from a measured side view of a
    real one (in that picture's pixels, S metres each: its body 19 mm across). In that view its keys are
    rolled toward us: each part sits at an elevation e round the tube (degrees from our line of sight,
    up positive) and a distance r from its axis. The head joint's crown and lip plate are at the left;
    the body's cups run in a line, five of them open rings, two (the offset G pair) rolled further back;
    arms run from the cups round to the hinge tubes below, on posts; the foot joint's three big cups hang
    toward us under its rod, the pinky cluster where it joins the body."""
    silver = silver_mat()
    pad = mat('pad', srgb('#d6ccb4'), rough=0.6)
    bore = mat('bore', srgb('#3a3836'), rough=0.6)
    S, X0, T = 0.000128, 2776, 73.5  # metres per pixel, the picture's middle, the body's radius in pixels

    def n(e):
        a = R(e)
        return Vector((0, -math.cos(a), math.sin(a)))

    def P(xp, e=0.0, r=0.0):
        return Vector(((xp - X0) * S, 0, 0)) + n(e) * (r * S)

    def turned(profile, name):
        """A part turned round the flute's axis: (radius, x) in pixels, from the crown toward the foot."""
        x0 = profile[0][1]
        return shell(lathe([(r * S, (x - x0) * S) for r, x in profile], silver, loc=P(x0), rot=(0, R(90), 0), name=name))

    with Built() as b:
        # the crown and the head joint's tube, narrowing toward the crown
        shell(lathe([(r * S, h * S) for r, h in [(0.0, 0), (22, 1), (40, 4), (52, 9), (60, 16), (64, 23), (66, 27)]],
                    silver, loc=P(101), rot=(0, R(90), 0), name='crown'), 0)
        turned([(66, 127), (70, 129), (72.5, 133), (72.5, 149), (70, 152), (67, 155), (66.5, 157)], 'crown ring')
        for x in range(135, 148, 3):
            torus(72.6 * S, 0.7 * S, P(x), (0, R(90), 0), silver)
        turned([(66.5, 156), (66.5, 500), (68, 800), (70.5, 1000), (72, 1200), (73.5, 1500), (73.5, 1532)], 'head')
        # the joint: the head's ring, the body's socket and its ring
        turned([(73.5, 1528), (80, 1529), (84, 1531), (85.5, 1534), (85.5, 1554), (84, 1557), (80.5, 1560), (79, 1563),
                (79, 1836), (84, 1838), (86, 1841), (86, 1872), (84, 1875), (77, 1877), (75.5, 1880), (73.5, 1890)], 'socket')
        turned([(73.5, 1888), (73.5, 4162)], 'body')
        turned([(73.5, 4158), (80, 4160), (84, 4163), (84, 4228), (80, 4231), (75, 4235), (73.5, 4240)], 'foot ring')
        turned([(73.5, 4238), (73.5, 5398), (79, 5402), (82, 5408), (83.5, 5418), (83, 5428), (80, 5436), (77, 5442),
                (74, 5446), (70, 5450), (64, 5452)], 'foot')

        # the lip plate: a curved plate wider than the tube, its embouchure hole set high on it, the riser under it
        import bmesh
        Rp, top, e0 = 140.0, 88.0, 0.0

        def plate_pt(u, v):
            th = math.asin(max(-0.999, min(0.999, v / Rp)))
            a = R(e0)
            toward = (top - Rp) + Rp * math.cos(th)
            up = Rp * math.sin(th)
            # (toward us along n(e0), up along n(e0 + 90))
            return P(u) + n(e0) * (toward * S) + n(e0 + 90) * (up * S)

        def superellipse(cx, cy, A, B, p, t):
            c, s = math.cos(t), math.sin(t)
            return cx + A * math.copysign(abs(c) ** (2 / p), c), cy + B * math.copysign(abs(s) ** (2 / p), s)

        N, K = 120, 10
        me = bpy.data.meshes.new('lip plate')
        bm = bmesh.new()
        grid = []
        for i in range(N):
            t = 2 * math.pi * i / N
            hu, hv = superellipse(672, 34, 48, 33, 3.2, t)
            ou, ov = superellipse(662, 0, 178, 96, 4.0, t)
            grid.append([bm.verts.new(plate_pt(hu + (ou - hu) * k / K, hv + (ov - hv) * k / K)) for k in range(K + 1)])
        for i in range(N):
            a, c = grid[i], grid[(i + 1) % N]
            for k in range(K):
                bm.faces.new((a[k], c[k], c[k + 1], a[k + 1]))
        bm.to_mesh(me)
        bm.free()
        plate = bpy.data.objects.new('lip plate', me)
        bpy.context.collection.objects.link(plate)
        plate.data.materials.append(silver)
        sol = plate.modifiers.new('solid', 'SOLIDIFY')
        sol.thickness = 0.0011
        sol.offset = 0.0
        for p in plate.data.polygons:
            p.use_smooth = True
        # the riser: the hole's wall down to the tube, and the dark bore under it
        me = bpy.data.meshes.new('riser')
        bm = bmesh.new()
        upper, lower = [], []
        for i in range(N):
            t = 2 * math.pi * i / N
            hu, hv = superellipse(672, 34, 48, 33, 3.2, t)
            q = plate_pt(hu, hv)
            axis = P(hu)
            upper.append(bm.verts.new(q))
            lower.append(bm.verts.new(axis + (q - axis).normalized() * (T - 6) * S))
        for i in range(N):
            j = (i + 1) % N
            bm.faces.new((upper[i], upper[j], lower[j], lower[i]))
        floor = [v.co.copy() for v in lower]
        bm.to_mesh(me)
        bm.free()
        riser = bpy.data.objects.new('riser', me)
        bpy.context.collection.objects.link(riser)
        riser.data.materials.append(mat('riser', srgb('#7a7a78'), metallic=1.0, rough=0.25))
        me = bpy.data.meshes.new('mouth')
        bm = bmesh.new()
        bm.faces.new([bm.verts.new(c) for c in floor])
        bm.to_mesh(me)
        bm.free()
        mouth = bpy.data.objects.new('mouth', me)
        bpy.context.collection.objects.link(mouth)
        mouth.data.materials.append(bore)

        # ---- the keys ----
        BASE = T + 16  # where a cup's skirt starts, over its pad

        def cup(xp, e, rc, holed=False, lift=0, deep=1.0):
            """A key cup over its tone hole: the chimney, the pad, the cup with its rolled rim and dished top,
            or, open, a raised ring round a hole through it (its pad a ring, so the bore shows through)."""
            rot = aim(n(e))
            base = BASE + lift
            chim = lathe([(rc * 0.8 * S, 0), (rc * 0.8 * S, (base - T + 6) * S)], silver, segments=48, loc=P(xp, e, T - 6), rot=rot, name='chimney')
            shell(chim, 0.0005)
            if holed:
                torus(rc * 0.74 * S, rc * 0.2 * S, P(xp, e, base - 1), rot, pad)
                cyl(rc * 0.78 * S, 1 * S, P(xp, e, T - 4), rot, bore, verts=48)
            else:
                cyl(rc * 0.9 * S, 3 * S, P(xp, e, base - 1.5), rot, pad, verts=48)
            prof = [(0.9, 0), (0.97, 1), (1.0, 4), (1.0, 10), (0.98, 13), (0.93, 14.5), (0.86, 14.6), (0.82, 13.5)]
            if holed:
                prof += [(0.66, 12.8), (0.6, 13.6), (0.56, 15.2), (0.5, 15.4), (0.46, 14.2), (0.44, 12), (0.44, -12)]
            else:
                prof += [(0.7, 11.8), (0.45, 10.8), (0.2, 10.5), (0.0, 10.5)]
            shell(lathe([(a * rc * S, h * deep * S) for a, h in prof], silver, segments=64, loc=P(xp, e, base), rot=rot, name='cup'), 0)
            return rot

        def arm(xp, e, rc, e_to, r_to, lift=0, deep=1.0):
            """A pointed arm from a cup's centre over its rim and round the tube to its hinge."""
            top = BASE + lift + 10.5 * deep
            sgn = 1 if e_to > e else -1
            c0, nn, tt = P(xp, e, top), n(e), n(e + 90 * sgn)
            # (across the cup's face, in its plane, rising to a ridge at the rim; then down past the rim)
            pts = [c0 + nn * (2.0 * S), c0 + tt * (0.55 * rc * S) + nn * (3.6 * S), c0 + tt * (0.98 * rc * S) + nn * (4.2 * S),
                   c0 + tt * ((rc + 10) * S) - nn * (6 * S)]
            e1 = e + sgn * math.degrees((rc + 10) / top)
            r1 = T + 24
            for k in (1, 2, 3):
                pts.append(P(xp, e1 + (e_to - e1) * k / 3, r1 + (r_to - r1) * k / 3))
            # (flat, wider along the flute than it is thick: drawn round, then widened about its own plane)
            o = tube([tuple(p - P(xp)) for p in pts], 1.0, silver, taper=[0.0004, 0.0008, 0.0011, 0.0012, 0.0012, 0.0013, 0.0014], name='arm')
            o.location = P(xp)
            o.scale = (1.55, 1, 1)
            # (and where it meets its hinge tube, the arm's block round it)
            box((rc * 0.5 * S, 30 * S, 30 * S), tuple(P(xp, e_to, r_to)), (R(-e_to), 0, 0), silver, bevel=3 * S)

        def post(xp, e, r, ball=12):
            """A post from the body out to a rod, a ball where it holds it."""
            rod(tuple(P(xp, e, T - 2)), tuple(P(xp, e, r)), 8 * S, silver)
            sphere(ball * S, tuple(P(xp, e, r)), silver)

        def hinge(x0, x1, e, r, rr, cuts=()):
            """A rod with its hinge tubes: the steel through them, the tubes cut where one key's ends."""
            rod(tuple(P(x0 - 10, e, r)), tuple(P(x1 + 10, e, r)), rr * 0.55 * S, silver)
            edges = [x0] + sorted(cuts) + [x1]
            for a, c in zip(edges, edges[1:]):
                o = cyl(rr * S, (c - a - 5) * S, tuple(P((a + c) / 2, e, r)), (0, R(90), 0), silver, verts=24)

        # the body: (x, elevation, cup radius, open ring) from the head toward the foot
        EK = 19
        body_keys = [(2445, 10, 50, False), (2680, EK, 57, False), (2825, EK, 71, False), (2965, EK, 66, True),
                     (3145, 37, 66, True), (3295, 37, 66, False), (3520, EK, 71, False), (3700, EK, 68, True),
                     (3905, EK, 68, True), (4115, EK, 64, True)]
        EB, RB = -62, 114  # the main hinge tube
        EC, RC = -76, 130  # the lower rod, for the right hand's levers
        for xp, e, rc, holed in body_keys:
            cup(xp, e, rc, holed)
            arm(xp, e, rc, EB, RB)
        hinge(2370, 4165, EB, RB, 14, cuts=[2560, 2752, 2895, 3050, 3220, 3410, 3610, 3800, 4010])
        hinge(2370, 4150, EC, RC, 11, cuts=[2600, 3000, 3420, 3800])
        rod(tuple(P(2400, -27, 100)), tuple(P(4160, -27, 100)), 6 * S, silver)
        hinge(2620, 4100, -44, 106, 9, cuts=[3000, 3420, 3800])
        # (posts at each rod's ends and between, a ball where each holds its rod)
        for xp in (2360, 2600, 3045, 3390, 3610, 3810, 4160):
            post(xp, EB - 3, RB, 13)
            post(xp + 14, EC, RC, 11)
        for xp in (2400, 2620, 3230, 3800, 4100, 4160):
            post(xp, -27, 100, 9)
            post(xp + 10, -44, 106, 9)
        # the trill keys' teardrop touches between the right hand's rings, the B-flat lever's crook
        for xp in (3785, 3995):
            sphere(1.0, tuple(P(xp, -2, T + 26)), silver)
            o = bpy.context.object
            o.scale = (15 * S, 42 * S, 8 * S)
            o.rotation_euler = aim(n(-2))
            tube([tuple(P(xp, -14, T + 24)), tuple(P(xp, -30, T + 28)), tuple(P(xp, -50, 100)), tuple(P(xp, EC, RC))], 1.0, silver,
                 taper=[0.0011, 0.0012, 0.0013, 0.0014], name='trill arm')
        tube([tuple(P(3605, -28, 108)), tuple(P(3560, -42, 114)), tuple(P(3470, -46, 116)), tuple(P(3425, -52, 118)),
              tuple(P(3415, -64, 124)), tuple(P(3420, EC, RC))], 1.0, silver, taper=[0.0018, 0.0015, 0.0014, 0.0014, 0.0013, 0.0013], name='b-flat lever')
        sphere(1.0, tuple(P(3600, -22, 106)), silver)
        o = bpy.context.object
        o.scale = (22 * S, 32 * S, 12 * S)
        o.rotation_euler = aim(n(-22))
        # the G-sharp lever: up from its cup on the far side to the left little finger's spoon
        tube([tuple(P(3290, 45, T + 30)), tuple(P(3248, 62, 112)), tuple(P(3240, 80, 125)), tuple(P(3232, 90, 135)),
              tuple(P(3205, 95, 140))], 1.0, silver, taper=[0.0015, 0.0016, 0.0018, 0.0019, 0.002], name='g-sharp lever')
        sphere(1.0, tuple(P(3165, 93, 140)), silver)
        o = bpy.context.object
        o.scale = (52 * S, 10 * S, 38 * S)
        o.rotation_euler = (R(-2), R(28), 0)

        # the foot: the D-sharp cup on the far side, three big cups hanging toward us under the rod, the cluster
        cup(4362, 56, 77)
        tube([tuple(P(4355, 56, BASE + 14)), tuple(P(4355, 40, BASE + 10)), tuple(P(4355, 26, 104)), tuple(P(4355, 18, 100))], 1.0, silver,
             taper=[0.0004, 0.0012, 0.0014, 0.0015], name='d-sharp arm')
        EF, RF = 18, 100
        for xp in (4605, 4865, 5130):
            cup(xp, -42, 78, lift=4, deep=1.6)
            arm(xp, -42, 78, EF, RF, lift=4, deep=1.6)
        hinge(4290, 5320, EF, RF, 10, cuts=[4480, 4740, 5000])
        rod(tuple(P(4440, 36, 104)), tuple(P(5180, 36, 104)), 5 * S, silver)
        for xp in (4300, 4560, 4800, 5310):
            post(xp, EF, RF, 10)
        for xp in (4560, 5160):
            post(xp, 36, 104, 8)
        # the little finger's touches: two spatulas and two rollers where the foot meets the body
        # (both hang in front of the tube, faced toward us: the D-sharp's tall one, the C-sharp's long one under the rollers)
        for xc, yc, w, h, r, tilt in ((4285, 340, 45, 70, 124, 8), (4432, 372, 97, 27, 128, -4)):
            e = math.degrees(math.asin((263 - yc) / r))
            sphere(1.0, tuple(P(xc, e, r)), silver)
            o = bpy.context.object
            o.scale = (w * S, h * S, 5 * S)
            o.rotation_euler = (R(90 + e * 0.3), R(tilt), 0)
            tube([tuple(P(xc - w * 0.3, e + 8, r - 4)), tuple(P(xc - w * 0.4, e + 30, T + 30)), tuple(P(xc - w * 0.4, 0, T + 28)),
                  tuple(P(xc - w * 0.4, EF, RF))], 1.0, silver, taper=[0.0013, 0.0013, 0.0013, 0.0014], name='touch arm')
        # (the rollers, fat and turned, on a rod between two posts)
        for yc, r in ((282, 110), (322, 118)):
            e = math.degrees(math.asin((263 - yc) / r))
            shell(lathe([(0.0, 0), (13 * S, 1 * S), (16 * S, 5 * S), (16 * S, 135 * S), (13 * S, 139 * S), (0.0, 140 * S)], silver,
                        segments=32, loc=P(4337, e, r), rot=(0, R(90), 0), name='roller'), 0)
            for xe in (4330, 4482):
                rod(tuple(P(xe, e + 10, T)), tuple(P(xe, e, r)), 6 * S, silver)

    # placed: rolled a little more toward the camera than the picture had it, lifted, its foot raised a little
    root = b.root
    Z0 = 0.065
    root.rotation_euler = (R(-10), R(-7), R(4))
    root.location = (0, 0, Z0)
    studio_world()
    studio((0, 0, Z0), spread=0.6, key=160, fill=40, rim=200)
    camera((0.0, -1.86, Z0 + 0.36), (0.0, 0.0, Z0 - 0.022), lens=85)


# ---- clarinet ----

def clarinet():
    """A B-flat clarinet, laid out from a measured front view of a real one (in that picture's pixels, S
    metres each: its bell 72 mm across), mouthpiece at our left. The mouthpiece's beak faces us, its reed
    on the table behind, both held by a leather ligature whose screw hangs below; then the barrel between
    its two rings, the upper joint (three open holes ringed for the left hand, the throat keys above them,
    the A key's long spatula over the top), the middle rings, the lower joint (three ringed holes for the
    right hand, the little finger's plate with its rollers, two cups below toward the bell, the long key
    over the top to the low cup by the bell ring), and the bell."""
    F = Frame(0.000178, 1920, 315)
    S, P, n, ey = F.S, F.P, F.n, F.ey
    silver = silver_mat()
    wood = ebony_mat()
    rubber = mat('mouthpiece', srgb('#151515'), rough=0.3, coat=0.25)
    cane = mat('reed', srgb('#d6bd80'), rough=0.6)
    leather = mat('ligature', srgb('#1b1917'), rough=0.75)
    from common import add_bump
    add_bump(leather, scale=900, strength=0.15)
    dark = mat('bore', srgb('#060505'), rough=0.9)
    roller = mat('roller', srgb('#0e0e0e'), rough=0.35, coat=0.3)
    pad = mat('pad', srgb('#d6ccb4'), rough=0.6)

    with Built() as b:
        # ---- the mouthpiece: round, its back flattened to the reed's table, its front sloped to the beak
        import bmesh
        prof = [(95, 18), (100, 30), (107, 36), (115, 40), (140, 48), (165, 52), (190, 54), (215, 55.5), (240, 56.5),
                (262, 57.5), (268, 62), (276, 63), (424, 63)]

        def rad(x):
            for (x1, r1), (x2, r2) in zip(prof, prof[1:]):
                if x1 <= x <= x2:
                    return r1 + (r2 - r1) * (x - x1) / (x2 - x1)
            return prof[-1][1]

        def front(x):
            # (the beak: a quarter of the radius at the tip, rising in a curve to round by the ligature)
            t = min(1.0, max(0.0, (x - 95) / 175))
            return rad(x) * (0.28 + 0.72 * math.sin(t * math.pi / 2) ** 1.4)

        def table(x):
            return rad(x) * 0.56

        xs = [95, 96.5, 98, 100, 103] + list(range(107, 425, 6))
        me = bpy.data.meshes.new('mouthpiece')
        bm = bmesh.new()
        rings = []
        for x in xs:
            r = rad(x)
            ring = []
            for j in range(64):
                a = 2 * math.pi * j / 64
                u, v = r * math.cos(a), r * math.sin(a)
                u = max(-table(x), min(front(x), u))
                ring.append(bm.verts.new(P(x) + n(0) * (u * S) + n(90) * (v * S)))
            rings.append(ring)
        for a, c in zip(rings, rings[1:]):
            for j in range(64):
                bm.faces.new((a[j], a[(j + 1) % 64], c[(j + 1) % 64], c[j]))
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(me)
        bm.free()
        mp = bpy.data.objects.new('mouthpiece', me)
        bpy.context.collection.objects.link(mp)
        mp.data.materials.append(rubber)
        for f in mp.data.polygons:
            f.use_smooth = True
        # the reed on the table: as wide as the rails, thin at its tip, thick from its vamp to the heel
        me = bpy.data.meshes.new('reed')
        bm = bmesh.new()
        rings = []
        for x in [97, 99, 102, 106] + list(range(110, 462, 8)):
            w = min(rad(x) * 0.97, 36.0)
            t = 0.7 + 15.0 * min(1.0, max(0.0, (x - 97) / 200)) ** 1.3
            u0 = -table(x)
            ring = []
            for j in range(16):
                a = 2 * math.pi * j / 16
                c, s2 = math.cos(a), math.sin(a)
                cx = math.copysign(abs(c) ** 0.5, c)
                sy = math.copysign(abs(s2) ** 0.5, s2)
                ring.append(bm.verts.new(P(x) + n(0) * ((u0 - t / 2 + t / 2 * cx) * S) + n(90) * (w * sy * S)))
            rings.append(ring)
        for a, c in zip(rings, rings[1:]):
            for j in range(16):
                bm.faces.new((a[j], a[(j + 1) % 16], c[(j + 1) % 16], c[j]))
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(me)
        bm.free()
        reed = bpy.data.objects.new('reed', me)
        bpy.context.collection.objects.link(reed)
        reed.data.materials.append(cane)
        for f in reed.data.polygons:
            f.use_smooth = True
        # the ligature: a leather band round mouthpiece and reed, its plate and screw in front, the knob below
        F.turned([(68, 266), (76, 268), (81, 273), (82, 300), (82, 405), (81, 422), (76, 428), (68, 430)], leather, 'ligature', 0.002)
        for v in (72, -78):
            box((26 * S, 6 * S, 8 * S), tuple(P(347) + n(0) * (79 * S) + n(90) * (v * S)), m=silver, bevel=2 * S)
        rod(tuple(P(347) + n(0) * (82 * S) + n(90) * (76 * S)), tuple(P(347) + n(0) * (82 * S) + n(90) * (-84 * S)), 5 * S, silver)
        rod(tuple(P(351) + n(0) * (80 * S) + n(90) * (-84 * S)), tuple(P(351) + n(0) * (78 * S) + n(90) * (-92 * S)), 9 * S, silver)
        knob = cyl(21 * S, 50 * S, tuple(P(351) + n(0) * (76 * S) + n(90) * (-120 * S)), (0, 0, 0), silver, verts=32)
        for k in range(10):
            torus(21 * S, 1.2 * S, tuple(P(351) + n(0) * (76 * S) + n(90) * ((-100 - k * 4.5) * S)), (0, 0, 0), silver)
        sphere(19 * S, tuple(P(351) + n(0) * (76 * S) + n(90) * (-145 * S)), silver).scale = (1, 1, 0.5)

        # ---- the turned body: shank, barrel and its rings, the joints, the middle rings, the bell
        F.turned([(70, 418), (72, 440), (72, 482)], rubber, 'shank')
        F.turned([(72, 476), (79, 478), (82, 482), (82.5, 490), (80.5, 495), (82.5, 500), (82.5, 520), (80, 528), (76, 532)], silver, 'barrel ring')
        F.turned([(75, 528), (77, 545), (79, 570), (82, 610), (83, 650), (83, 690), (81.5, 715), (80, 748)], wood, 'barrel')
        F.turned([(79, 744), (83, 746), (84.5, 752), (84.5, 762), (83, 766), (84.5, 770), (84.5, 784), (82, 789), (78, 793)], silver, 'barrel ring 2')
        upper = F.turned([(77.5, 790), (77.5, 1300), (78, 1856)], wood, 'upper joint', 0.004)
        F.turned([(78, 1852), (84, 1855), (85, 1860), (85, 1868), (83, 1871), (85, 1874), (85, 1884), (83, 1888), (77, 1892)], silver, 'middle rings')
        lower = F.turned([(77, 1890), (77, 2400), (79, 2800), (81, 2950), (83, 3064)], wood, 'lower joint', 0.004)
        F.turned([(83, 3060), (88, 3063), (90, 3068), (90, 3082), (88, 3086), (90, 3090), (90, 3110), (88, 3114), (90, 3118),
                  (90, 3130), (87, 3135), (86, 3138)], silver, 'bell ring')
        F.turned([(86, 3136), (88.5, 3140), (90.5, 3190), (95, 3240), (97.5, 3290), (100, 3340), (104, 3390), (110, 3440),
                  (116, 3490), (122, 3540), (130, 3580), (140, 3615), (154, 3640), (175, 3665), (192, 3690), (200, 3710),
                  (201.5, 3726), (198, 3739), (189, 3746), (176, 3746), (168, 3740)], wood, 'bell', 0.004)

        # ---- the keys
        K = Keywork(F, silver, pad)
        cup, ring_hole, bar, arm_bar, post, rod_x = K.cup, K.ring_hole, K.bar, K.arm_bar, K.post, K.rod_x

        # the upper joint: register key over the top at its head, the throat keys, the A key's spatula
        TU = 77.5
        cup(925, 66, 26, TU, h=14)
        bar([(925, 66, TU + 30), (980, 70, TU + 32), (1030, 72, TU + 30), (1040, 62, TU + 22)], [18, 16, 16, 12], 9, 'register lever', face=-30)
        cup(1150, ey(305, 92), 26, TU)
        cup(1172, ey(355, 92), 22, TU)
        blob(P(1300, ey(305, 95), 95), (36 * S, 16 * S, 6 * S), aim(n(ey(305, 95))), silver)
        bar([(1190, 68, 108), (1280, 70, 110), (1370, 68, 108)], [26, 40, 26], 12, 'a key', face=-35)
        bar([(1232, 72, 104), (1236, 55, 96), (1238, 35, TU + 10)], 12, 7, 'a stem')
        cut_u = []
        for x in (1410, 1570, 1740):
            e = ey(292, TU + 12)
            cut_u.append(ring_hole(x, e, TU))
            arm_bar(x + 30, e - 25, TU + 10, -49, 100)
        # the crescents beside the rings, the C-sharp key's cup and its long crescent
        for x in (1465, 1630):
            bar([(x - 8, 28, TU + 14), (x + 6, 10, TU + 16), (x + 4, -12, TU + 14), (x - 6, -38, TU + 16)], [10, 18, 16, 10], 7, 'crescent')
        cup(1820, 58, 30, TU)
        bar([(1805, 46, TU + 16), (1798, 20, TU + 18), (1792, -10, TU + 16)], [14, 20, 12], 8, 'c-sharp lever')
        # rods over the top and under the bottom, on posts
        e_top, e_bot = ey(245, 100), ey(390, 100)
        rod_x(1120, 1850, e_top, 100)
        rod_x(1040, 1850, e_bot, 100)
        for x in (1150, 1255, 1440, 1600, 1720, 1840):
            post(x, e_top, 100, TU)
        for x in (1060, 1230, 1395, 1545, 1685, 1840):
            post(x, e_bot, 100, TU)
        # the trill keys: three more levers over the top beside the A key, their small cups at its head
        for k, (e, r) in enumerate(((58, 100), (84, 104), (96, 106))):
            bar([(1150 + k * 20, e, r), (1300, e + 2, r + 2), (1430 - k * 25, e, r)], [12, 18, 12], 7, 'trill key', face=-30)
            cup(1130 + k * 30, e + 6, 18, TU, h=8)
        for x in (1300, 1380):
            post(x, 82, 100, TU, 9)
        # the left little finger's long levers along the bottom, their touches on the lower joint's head
        bar([(1040, -58, 102), (1400, -59, 103), (1700, -60, 104), (1900, -62, 106)], 24, 8, 'pinky lever', face=30)
        bar([(1300, -66, 106), (1600, -66, 108), (1800, -68, 110), (1960, -70, 112)], 18, 7, 'pinky lever 2', face=30)
        bar([(1500, -52, 100), (1750, -54, 102), (1930, -58, 106)], 14, 7, 'pinky lever 3', face=30)
        for x, e in ((1945, -66), (1985, -74)):
            blob(P(x, e, 112), (26 * S, 14 * S, 6 * S), aim(n(e)), silver)
        drill(upper, cut_u)

        # the lower joint: ringed holes, the small trill cup, crescents, the little finger's plate and rollers
        TL = 78
        cut_l = []
        for x in (1985, 2165, 2330):
            e = ey(295, TL + 12)
            cut_l.append(ring_hole(x, e, TL, R_ring=42, hole=27))
            arm_bar(x + 32, e - 25, TL + 10, -50, 98)
        cup(2090, ey(285, 92), 25, TL)
        for x in (2105, 2272):
            bar([(x - 6, 40, TL + 14), (x + 8, 15, TL + 16), (x + 4, -10, TL + 16), (x - 8, -32, TL + 14)], [10, 18, 16, 10], 7, 'crescent')
        e = ey(365, 108)
        blob(P(2450, e, 108), (72 * S, 52 * S, 6 * S), aim(n(e)), silver)
        for x in (2468, 2496):
            cyl(9 * S, 62 * S, tuple(P(x, e, 116)), aim(n(e + 90)), roller, verts=24)
        bar([(2400, e, 104), (2380, -45, 100), (2360, ey(390, 98), 98)], 16, 7, 'plate arm')
        # two cups toward the bell, their arms up to the rod across the front
        e_front = ey(301, 98)
        for x, rc in ((2625, 35), (2770, 37)):
            ec = ey(385, TL + 30)
            top = cup(x, ec, rc, TL, h=14, deep=1.3)
            bar([(x, ec + 4, TL + 31), (x, ec + 20, TL + 28), (x, ec + 38, TL + 24), (x, e_front, 98)], [6, 12, 14, 16], 7, 'cup arm')
        rod_x(2400, 2830, e_front, 98)
        e_up = ey(262, 98)
        rod_x(2350, 2840, e_up, 98)
        rod_x(1910, 2360, ey(390, 98), 98)
        for x in (2420, 2560, 2815):
            post(x, e_front, 98, TL)
        for x in (2360, 2600, 2830):
            post(x, e_up, 98, TL)
        for x in (1925, 2120, 2350):
            post(x, ey(390, 98), 98, TL)
        # the long key over the top, from the upper joint's head of levers to the low cup by the bell ring
        bar([(1880, 84, 140), (1950, 76, 120), (2100, 68, 112), (2420, 67, 112), (2470, 80, 140), (2510, 80, 140),
             (2560, 67, 112), (2900, 66, 112), (2945, 62, 112)], 26, 9, 'long key', face=-40)
        cup(2965, ey(225, 115), 40, 80, h=16, deep=1.3)
        drill(lower, cut_l)

    root = b.root
    Z0 = 0.18
    root.rotation_euler = (R(-12), R(27), 0)
    root.location = (0, 0, Z0)
    studio_world()
    studio((0, 0, Z0), spread=0.6, key=160, fill=40, rim=220)
    camera((0.0, -1.62, Z0 + 0.3), (0.01, 0.0, Z0 - 0.035), lens=85)


# ---- oboe ----

def double_reed(F, x_tip, x_bind, x_cork0, x_cork1, w_tip, w_bind, thread, name='reed', cork=True):
    """A double reed along the axis toward -x: two cane blades meeting at a thin tip (their opening a dark
    slit), bound with thread over the staple, a cork below (or, a bassoon's, no cork: its wires round the
    blades instead, the thread's ball sliding straight onto the bocal). Pixels in the Frame F; the blades'
    broad faces toward us."""
    import bmesh
    S, P, n = F.S, F.P, F.n
    cane = mat('cane', srgb('#d2b679'), rough=0.55, coat=0.1)
    nt = cane.node_tree
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(tc.outputs['Object'], sep.inputs[0])
    mr = nt.nodes.new('ShaderNodeMapRange')
    mr.inputs['From Min'].default_value = (x_tip - F.X0) * S
    mr.inputs['From Max'].default_value = (x_bind - F.X0) * S
    nt.links.new(sep.outputs['X'], mr.inputs['Value'])
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    # (the scraped tip paler, the bark-side cane toward the thread a warmer tan)
    ramp.color_ramp.elements[0].position = 0.25
    ramp.color_ramp.elements[0].color = (*srgb('#e8d7a4'), 1)
    ramp.color_ramp.elements[1].position = 0.75
    ramp.color_ramp.elements[1].color = (*srgb('#c9a45e'), 1)
    nt.links.new(mr.outputs['Result'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], nt.nodes['Principled BSDF'].inputs['Base Color'])
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    rings = []
    N = 28
    xs = [x_tip + (x_bind + 12 - x_tip) * k / 30 for k in range(31)]
    for x in xs:
        t = (x - x_tip) / (x_bind - x_tip)
        # (in face view a long, gently waisted blade; edge on, thin at the tip and round at the thread)
        w = w_tip + (w_bind - w_tip) * min(1.0, t) ** 1.3
        th = (2.5 + 0.86 * w_bind * min(1.0, t) ** 1.6) if t > 0 else 2.0
        th = max(th, 2.2)
        ring = []
        for j in range(N):
            a = 2 * math.pi * j / N
            ring.append(bm.verts.new(P(x) + n(90) * (w * math.cos(a) * S) + n(0) * (th * math.sin(a) * S)))
        rings.append(ring)
    for a, c in zip(rings, rings[1:]):
        for j in range(N):
            bm.faces.new((a[j], a[(j + 1) % N], c[(j + 1) % N], c[j]))
    bm.faces.new(rings[-1])
    tip = bm.faces.new(list(reversed(rings[0])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.data.materials.append(cane)
    for f in o.data.polygons:
        f.use_smooth = True
    # the tip's opening: a dark slit across the end
    sl = cyl(1.0, 1.0, tuple(P(x_tip - 0.3)), (0, R(90), 0), mat('slit', (0.01, 0.008, 0.006), rough=0.9), verts=32)
    sl.scale = (1.6 * S, w_tip * 0.92 * S, 0.6 * S)
    sl.rotation_euler = (R(90), R(90), 0)
    # the thread over the staple, the staple's bare end, the cork
    F.turned([(w_bind * 0.7, x_bind - 6), (w_bind * 0.92, x_bind), (w_bind + 1.5, x_bind + 25), (w_bind + 3, x_cork0 - 22),
              (w_bind + 3.5, x_cork0 - 10), (w_bind + 1, x_cork0 - 6)], thread, 'thread', 0)
    if not cork:
        # (two brass wires round the blades' lower part)
        brass = mat('wire', srgb('#c9a24a'), metallic=1.0, rough=0.3)
        for x in (x_bind - 25, x_bind - 60):
            t = (x - x_tip) / (x_bind - x_tip)
            w = w_tip + (w_bind - w_tip) * t ** 1.3
            th = 2.5 + 0.86 * w_bind * t ** 1.6
            o2 = torus(1.0, 0.012, F.P(x), (0, R(90), 0), brass)
            o2.scale = (th * S * 1.15, w * S * 1.05, 1.0 * S * 40)
        return o
    F.turned([(w_bind * 0.85, x_cork0 - 8), (w_bind * 0.85, x_cork0 + 2)], silver_mat(), 'staple', 0)
    cork_m = mat('cork', srgb('#a77d52'), rough=0.85)
    from common import add_bump
    add_bump(cork_m, scale=500, strength=0.25)
    F.turned([(w_bind + 2, x_cork0), (w_bind + 4, x_cork0 + 4), (w_bind + 4.5, x_cork1 - 4), (w_bind + 3, x_cork1)], cork_m, 'cork', 0)
    return o


def oboe():
    """An oboe, laid out from a measured front view of a real one (in that picture's pixels, S metres each:
    its body 59 cm long), reed at our left: the double reed in its socket, the top joint narrow under its
    rounded cap, its plates with small vents for the fingers and the octave key's spatula over the top,
    the little finger's spoons standing out above it; the middle rings; the wider lower joint with its
    plates, the ring key, the spoons hanging below and the low keys' cups; the bell with its rounded lip
    and its two keys. Slimmer than the clarinet and conical, with no barrel and keys all along it."""
    F = Frame(0.000148, 1764, 251)
    S, P, n, ey = F.S, F.P, F.n, F.ey
    silver = silver_mat()
    wood = ebony_mat('oboe wood')
    pad = mat('pad', srgb('#d6ccb4'), rough=0.6)
    thread = mat('thread', srgb('#7c2a24'), rough=0.7)

    def rr(x):
        for (r1, x1), (r2, x2) in zip(BODY, BODY[1:]):
            if x1 <= x <= x2:
                return r1 + (r2 - r1) * (x - x1) / (x2 - x1)
        return BODY[-1][0]

    BODY = [(71, 166), (72, 600), (76, 1000), (82, 1300), (85, 1550), (87, 1592), (88, 2000), (90, 2400), (93, 2900),
            (95, 3160), (98, 3200), (100, 3300)]
    with Built() as b:
        double_reed(F, -478, -330, -160, 22, 23.5, 15.5, thread)
        # the turned body: the cap, the top joint, the middle rings, the lower joint, its ring, the bell
        F.turned([(0.0, 2), (36, 3), (42, 8), (45, 20), (50, 28), (64, 36), (77, 48), (85, 64), (87, 85), (87, 120), (85, 138),
                  (80, 147), (82, 151), (82, 158), (75, 162), (71, 166)], wood, 'cap', 0)
        F.turned([(71, 165), (72, 600), (76, 1000), (82, 1300), (85, 1552)], wood, 'top joint', 0.003)
        F.turned([(85, 1548), (89, 1552), (90, 1556), (90, 1585), (89, 1589), (87, 1593)], silver, 'middle ring')
        F.turned([(87, 1590), (88, 2000), (90, 2400), (93, 2900), (95, 3162)], wood, 'lower joint', 0.003)
        F.turned([(95, 3158), (98, 3162), (98.5, 3166), (98.5, 3180), (97, 3184), (96, 3186)], silver, 'lower ring')
        F.turned([(96, 3184), (98, 3200), (100, 3300), (102, 3400), (108, 3500), (115, 3600), (122, 3680), (131, 3750),
                  (142, 3800), (155, 3850), (163, 3875), (167, 3900), (167.5, 3940), (165, 3965), (160, 3985), (150, 3998),
                  (135, 4005), (118, 4008), (100, 4006), (95, 4000)], wood, 'bell', 0.004)

        K = Keywork(F, silver, pad)
        cup, bar, post, rod_x = K.cup, K.bar, K.post, K.rod_x

        def ball(x, e, r, size=9):
            sphere(size * S, tuple(P(x, e, r)), silver)

        # ---- the top joint
        # the octave key's spatula over the top, its stem down to the body
        blob(P(740, ey(97, 165), 165), (130 * S, 14 * S, 6 * S), aim(n(ey(97, 165) - 60)), silver)
        bar([(612, 70, 160), (612, 62, 120), (612, 48, 86)], 12, 7, 'octave stem')
        bar([(612, 70, 160), (640, 72, 163)], 12, 7, 'octave neck')
        # small closed keys near the cap, the cross-shaped linkage, the thumb plate's rod
        cup(190, ey(240, 84), 22, 72)
        cup(530, ey(245, 84), 24, 72)
        bar([(300, 8, 86), (430, 8, 87), (555, 8, 87)], 9, 7, 'cross bar')
        bar([(415, 38, 88), (415, 0, 88), (415, -38, 88)], 10, 7, 'cross bar 2')
        for x, e in ((300, 8), (555, 8), (415, 38), (415, -38)):
            ball(x, e, 90, 11)
        # the finger plates down the front: vented for the first three fingers, small closed keys between
        e0 = ey(245, 90)
        for x, rc, vent in ((880, 33, 8), (935, 22, 0), (1010, 24, 0), (1105, 36, 8), (1180, 20, 0), (1325, 36, 8),
                            (1405, 22, 0), (1525, 22, 0)):
            cup(x, e0, rc, rr(x), h=10, hole=vent)
            bar([(x, e0 - 8, rr(x) + 16), (x, -30, rr(x) + 14), (x, ey(350, 112), 112)], [14, 10, 10], 7, 'arm')
        # rods over the top and under the bottom, two deep, on posts; the long levers along the bottom
        e_top, e_top2 = ey(160, 100), ey(148, 112)
        rod_x(230, 1540, e_top, 100, 7)
        rod_x(600, 1540, e_top2, 112, 6)
        rod_x(450, 1540, ey(340, 108), 108, 7)
        rod_x(450, 1540, ey(358, 120), 120, 6)
        for x in (240, 420, 640, 820, 1000, 1180, 1300, 1450, 1530):
            post(x, e_top, 100, rr(x), 11)
        for x in (640, 900, 1250, 1530):
            post(x, e_top2, 112, rr(x), 10)
        for x in (460, 620, 830, 990, 1150, 1360, 1530):
            post(x, ey(340, 108), 108, rr(x), 11)
            post(x + 14, ey(358, 120), 120, rr(x), 9)
        bar([(470, -60, 116), (800, -62, 118), (1200, -62, 120), (1540, -64, 122)], 14, 7, 'bottom lever', face=40)
        for x in (700, 1060, 1240):
            blob(P(x, -40, 104), (16 * S, 10 * S, 7 * S), aim(n(-40)), silver)
        # the left little finger's spoons standing out above, the long lever over them; the spoon hanging below
        blob(P(1372, 96, 135), (28 * S, 7 * S, 80 * S), (0, R(-8), 0), silver)
        blob(P(1462, 96, 195), (60 * S, 7 * S, 26 * S), (0, R(-28), 0), silver)
        blob(P(1440, 94, 150), (40 * S, 7 * S, 18 * S), (0, R(20), 0), silver)
        bar([(1470, 88, 175), (1600, 87, 172), (1760, 86, 165), (1770, 75, 140)], [16, 18, 14, 12], 7, 'pinky lever', face=-80)
        bar([(1372, 88, 70 + 120), (1380, 75, 110), (1390, 55, 96)], 10, 7, 'spoon stem')
        bar([(1450, -60, 112), (1540, -72, 150), (1640, -80, 175), (1690, -78, 170)], [12, 14, 14, 10], 7, 'banana lever', face=80)
        blob(P(1520, ey(425, 180), 180), (42 * S, 6 * S, 20 * S), (0, R(15), 0), silver)

        # ---- the lower joint
        e1 = ey(245, 100)
        for x, rc, vent in ((1700, 37, 8), (1830, 30, 0), (1945, 37, 8), (2150, 40, 20)):
            cup(x, e1, rc, rr(x), h=10, hole=vent)
            bar([(x, e1 - 8, rr(x) + 16), (x, -32, rr(x) + 14), (x, ey(355, 118), 118)], [14, 10, 10], 7, 'arm')
        # the closed keys over the top and their arms
        for x in (2400, 2820):
            e = ey(190, rr(x) + 26)
            cup(x, e, 38, rr(x), h=12)
            bar([(x, e + 10, rr(x) + 24), (x, e + 28, rr(x) + 30), (x, ey(125, 135), 135)], [14, 10, 10], 7, 'arm')
        # the low keys' cups hanging toward us below, one on the bell's top
        for x in (2580, 3030, 3310):
            e = ey(345, rr(x) + 32)
            cup(x, e, 52, rr(x), h=14, deep=1.4)
            bar([(x, e + 10, rr(x) + 30), (x, -20, rr(x) + 20), (x, ey(240, 100), 100)], [16, 12, 10], 7, 'arm')
        cup(3490, ey(155, 128), 32, 104, h=12)
        # the right little finger's spoons hanging below the ring key
        for x, y, w, h, tilt in ((2215, 405, 30, 62, 10), (2290, 425, 36, 66, -6), (2335, 330, 14, 40, 0)):
            blob(P(x, ey(y, 150), 150), (w * S, 6 * S, h * S), (0, R(tilt), 0), silver)
            bar([(x, ey(y - h * 0.8, 130), 130), (x, -55, 108), (x - 10, -30, 100)], 12, 7, 'spoon stem')
        # rods: over the top, across the front, under the bottom; their posts
        e_t = ey(125, 135)
        rod_x(2000, 3060, e_t, 135, 7)
        rod_x(2000, 3060, ey(150, 120), 120, 6)
        rod_x(1100, 2000, ey(145, 115), 115, 7)
        rod_x(2250, 3540, ey(240, 100), 100, 7)
        rod_x(2000, 2460, ey(265, 100), 100, 6)
        rod_x(1600, 2300, ey(345, 118), 118, 7)
        rod_x(1600, 2300, ey(362, 130), 130, 6)
        for x in (2010, 2150, 2300, 2430, 2560, 2680, 2800, 2930, 3050):
            post(x, e_t, 135, rr(x), 11)
        for x in (2260, 2460, 2700, 2900, 3060, 3300, 3540):
            post(x, ey(240, 100), 100, rr(x), 11)
        for x in (1610, 1800, 1990, 2150, 2300):
            post(x, ey(345, 118), 118, rr(x), 11)
            post(x + 14, ey(362, 130), 130, rr(x), 9)
        for x in (1110, 1300, 1500, 1700, 1900):
            post(x, ey(145, 115), 115, rr(x), 10)
        for x in (2470, 2620, 2760, 2900):
            blob(P(x, 20, rr(x) + 10), (14 * S, 9 * S, 7 * S), aim(n(20)), silver)

    root = b.root
    Z0 = 0.18
    root.rotation_euler = (R(-12), R(27), 0)
    root.location = (0, 0, Z0)
    studio_world()
    studio((0, 0, Z0), spread=0.6, key=160, fill=40, rim=220)
    camera((0.0, -1.7, Z0 + 0.31), (0.0, 0.0, Z0 - 0.025), lens=85)


# ---- bassoon ----

def bassoon():
    """A bassoon standing upright, laid out from a measured view of a real one (in that picture's pixels,
    S metres each: 1.34 m from the boot's cap to the bell's rim). The boot joint at the bottom, oval, its
    metal cap under it and its ring at the top, the hand rest on its side; out of it the long joint (behind,
    to our left) under the bell joint with its pale rim, and the wing joint (in front, to our right) with
    its finger holes, the metal bocal curving out of its top and down to the double reed. Silver keys:
    rods running up the joints on posts, cups over the closed holes, rings round the finger holes."""
    S = 0.000634
    zb = lambda yp: (2140 - yp) * S  # a height from the reference's pixel row
    wood = ebony_mat('bassoon', light='#50180f', dark='#40110a', coat=0.45, rough=0.32)
    silver = silver_mat()
    ivory = mat('rim', srgb('#ece6d8'), rough=0.3, coat=0.4)
    black = mat('hand rest', srgb('#121212'), rough=0.35, coat=0.3)
    pad = mat('pad', srgb('#d6ccb4'), rough=0.6)
    dark = mat('hole', srgb('#070505'), rough=0.9)
    thread = mat('thread', srgb('#8a2420'), rough=0.7)
    LJ = Vector((-0.021, 0.0, 0))   # the long joint's and the bell's axis
    WJ = Vector((0.021, -0.002, 0))  # the wing joint's axis, beside it toward us
    r_l, r_w, r_b = 0.0232, 0.0178, 0.0262

    def on(axis, r, z, th, dr=0.0):
        """A point on a tube's surface (or dr off it) at height z, th degrees round from facing us (toward +x)."""
        a = R(th)
        return Vector((axis.x + (r + dr) * math.sin(a), axis.y - (r + dr) * math.cos(a), z))

    def out(th):
        a = R(th)
        return Vector((math.sin(a), -math.cos(a), 0))

    def vrod(axis, r, th, z0, z1, dr=0.006, rr=0.0014, posts=()):
        rod(tuple(on(axis, r, z0, th, dr)), tuple(on(axis, r, z1, th, dr)), rr, silver)
        for z in posts:
            rod(tuple(on(axis, r, z, th, -0.002)), tuple(on(axis, r, z, th, dr)), 0.0016, silver)
            sphere(0.0024, tuple(on(axis, r, z, th, dr)), silver)

    def cup(axis, r, z, th, rc=0.007, h=0.003):
        n = out(th)
        rot = aim(n)
        cyl(rc * 0.92, 0.0006, tuple(on(axis, r, z, th, h - 0.0003)), rot, pad, verts=40)
        pr = [(0.9, 0), (0.97, 0.12), (1.0, 0.45), (1.0, 0.9), (0.95, 1.15), (0.85, 1.25), (0.6, 1.15), (0.3, 1.1), (0.0, 1.1)]
        shell(lathe([(a * rc, hh * 0.002) for a, hh in pr], silver, segments=48, loc=on(axis, r, z, th, h), rot=rot, name='cup'), 0)

    def hole(axis, r, z, th, rh=0.0042):
        """A finger hole: dark, a silver bushing's rim round it, standing a little proud of the wood."""
        n = out(th)
        cyl(rh, 0.004, tuple(on(axis, r, z, th, 0.0)), aim(n), dark, verts=40)
        torus(rh + 0.0007, 0.0007, on(axis, r, z, th, 0.0019), aim(n), silver)

    with Built() as b:
        # the boot: an oval body, its cap of metal under it and its ring at the top
        boot_rot = (0, 0, math.atan2(WJ.y - LJ.y, WJ.x - LJ.x))
        mid = (LJ + WJ) / 2
        o = cyl(1.0, 1.0, (mid.x, mid.y, zb(1475) / 2 + zb(2050) / 2), boot_rot, wood, verts=96)
        o.scale = (0.0465, 0.0285, zb(1475) - zb(2050))
        o.modifiers['bevel'].width = 0.25
        o = cyl(1.0, 1.0, (mid.x, mid.y, zb(2050) / 2 + 0.0045), boot_rot, silver, verts=96)
        o.scale = (0.0452, 0.0275, zb(2050) - 0.009)
        o.modifiers['bevel'].width = 0.12
        o = cyl(1.0, 1.0, (mid.x, mid.y, (zb(1460) + zb(1500)) / 2), boot_rot, silver, verts=96)
        o.scale = (0.0478, 0.0296, zb(1460) - zb(1500))
        o.modifiers['bevel'].width = 0.08
        # the long joint, its ring at the top, the bell joint with its rim
        lathe([(r_l, zb(1460)), (r_l, zb(530))], wood, loc=(LJ.x, LJ.y, 0), name='long joint')
        lathe([(r_l + 0.001, zb(532)), (r_b + 0.0012, zb(528)), (r_b + 0.0012, zb(468)), (r_b, zb(464))], silver, loc=(LJ.x, LJ.y, 0), name='bell ring')
        lathe([(r_b - 0.001, zb(468)), (r_b, zb(400)), (r_b + 0.0008, zb(300)), (r_b + 0.0002, zb(200)), (r_b - 0.0018, zb(110)),
               (r_b - 0.0008, zb(70)), (r_b + 0.0004, zb(48))], wood, loc=(LJ.x, LJ.y, 0), name='bell')
        shell(lathe([(r_b + 0.0004, zb(50)), (r_b + 0.0016, zb(46)), (r_b + 0.0019, zb(36)), (r_b + 0.0012, zb(29)),
                     (r_b - 0.002, zb(27.5)), (r_b - 0.0045, zb(29))], ivory, loc=(LJ.x, LJ.y, 0), name='bell rim'), 0.0015)
        # the wing joint: wider toward the boot, its socket for the bocal at the top
        lathe([(r_w + 0.0018, zb(1460)), (r_w + 0.001, zb(1100)), (r_w, zb(760))], wood, loc=(WJ.x, WJ.y, 0), name='wing joint')
        lathe([(r_w + 0.0004, zb(762)), (r_w + 0.0016, zb(758)), (r_w + 0.0016, zb(704)), (r_w + 0.0004, zb(700)), (0.004, zb(699))],
              silver, loc=(WJ.x, WJ.y, 0), name='bocal socket')

        # the bocal: up out of the socket, over in a curve and down to the reed, narrowing as it goes
        X = lambda xp: (xp - 102) * S + mid.x
        top = zb(700)
        path = [Vector((WJ.x, WJ.y, top - 0.01)), Vector((WJ.x, WJ.y, top + 0.02)), Vector((WJ.x + 0.002, WJ.y, top + 0.04)),
                Vector((WJ.x + 0.012, WJ.y, top + 0.054)), Vector((WJ.x + 0.03, WJ.y, top + 0.055)), Vector((X(220), WJ.y, zb(632))),
                Vector((X(270), WJ.y, zb(680))), Vector((X(320), WJ.y, zb(716))), Vector((X(370), WJ.y, zb(736))),
                Vector((X(425), WJ.y, zb(748)))]
        radii = [0.0032, 0.0031, 0.003, 0.0029, 0.0028, 0.0026, 0.0024, 0.0022, 0.002, 0.0019]
        tube([tuple(p) for p in path], 1.0, silver, taper=radii, name='bocal', resolution=32)
        sphere(0.0022, tuple(path[3] + Vector((0, -0.003, 0))), silver)  # (the whisper key's pip)
        end = path[-1]
        d = (path[-1] - path[-2]).normalized()
        # the double reed, built along its own axis then laid on the bocal's end
        with Built() as rb:
            Fr = Frame(0.0001, 0, 0)
            double_reed(Fr, -560, -270, -60, 0, 70, 30, thread, 'bassoon reed', cork=False)
        rb.root.rotation_euler = Vector((-1, 0, 0)).rotation_difference(d).to_euler()
        # (its thread's ball slid over the bocal's end)
        rb.root.location = end - d * 0.0105
        rb.root.rotation_mode = 'XYZ'

        # ---- the keys
        # on the bell joint: its closed cup facing us, the rod down from it to the long joint
        cup(LJ, r_b, zb(345), -18, rc=0.0085)
        vrod(LJ, r_l, -20, zb(560), zb(352), dr=0.005, posts=(zb(440),))
        # down the long joint: rods on posts at its front-left and toward the wing joint, small cups, levers
        vrod(LJ, r_l, -55, zb(1440), zb(560), dr=0.006, posts=(zb(600), zb(820), zb(1050), zb(1300)))
        vrod(LJ, r_l, -30, zb(1440), zb(620), dr=0.0055, rr=0.0010, posts=(zb(700), zb(1000), zb(1400)))
        vrod(LJ, r_l, 30, zb(1440), zb(760), dr=0.006, posts=(zb(800), zb(1150)))
        for z, th in ((zb(640), -40), (zb(900), -45), (zb(1200), -42)):
            cup(LJ, r_l, z, th, rc=0.006)
        for z in (zb(980), zb(1180)):
            rod(tuple(on(LJ, r_l, z, -55, 0.006)), tuple(on(LJ, r_l, z, -20, 0.006)), 0.001, silver)
        # the left thumb's keys where the long and wing joints meet: S-curved levers, cross bars, more cups
        for th, dz in ((-25, 0), (-5, 40)):
            pts = [on(LJ, r_l, zb(1080 + dz), th, 0.006), on(LJ, r_l, zb(1120 + dz), th + 18, 0.009), on(LJ, r_l, zb(1165 + dz), th, 0.009),
                   on(LJ, r_l, zb(1210 + dz), th + 18, 0.009), on(LJ, r_l, zb(1255 + dz), th + 5, 0.007)]
            tube([tuple(p) for p in pts], 1.0, silver, taper=[0.0016, 0.0019, 0.0019, 0.0019, 0.0016], name='thumb key')
            sphere(0.0034, tuple(pts[2]), silver).scale = (1, 0.6, 1.4)
        for z in (zb(760), zb(870), zb(1330), zb(1420)):
            rod(tuple(on(LJ, r_l, z, -60, 0.006)), tuple(on(LJ, r_l, z, 15, 0.006)), 0.0012, silver)
        for z, th in ((zb(1020), -12), (zb(1300), -18), (zb(1390), -35)):
            cup(LJ, r_l, z, th, rc=0.0065)
        vrod(LJ, r_l, -78, zb(1440), zb(580), dr=0.005, rr=0.0012, posts=(zb(620), zb(900), zb(1200), zb(1430)))
        # the wing joint: its finger holes, the whisper key's pad near the top and its long rod, small cups
        for z in (zb(1240), zb(1300), zb(1360)):
            hole(WJ, r_w + 0.001, z, -8)
        cup(WJ, r_w, zb(800), 30, rc=0.006)
        vrod(WJ, r_w, 40, zb(1440), zb(790), dr=0.005, posts=(zb(830), zb(1000), zb(1200), zb(1420)))
        vrod(WJ, r_w, -40, zb(1440), zb(860), dr=0.0045, rr=0.0010, posts=(zb(900), zb(1150), zb(1400)))
        for z, th in ((zb(950), 10), (zb(1080), 15), (zb(1160), -15), (zb(1050), 40), (zb(1410), 30)):
            cup(WJ, r_w + 0.0008, z, th, rc=0.0055)
        for z in (zb(980), zb(1120), zb(1420)):
            rod(tuple(on(WJ, r_w, z, -40, 0.0045)), tuple(on(WJ, r_w, z, 40, 0.005)), 0.0011, silver)
        # the boot: on its oval front, u across it from our left (-1) to our right (+1)
        BA, BB = 0.0465, 0.0285

        def ob(z, u, dr=0.0):
            t = math.asin(max(-0.999, min(0.999, u)))
            nrm = Vector((math.sin(t) / BA, -math.cos(t) / BB, 0)).normalized()
            return Vector((mid.x + BA * math.sin(t), mid.y - BB * math.cos(t), z)) + nrm * dr, nrm

        def bcup(z, u, rc, h=0.003):
            p, nrm = ob(z, u, h)
            rot = aim(nrm)
            cyl(rc * 0.92, 0.0006, tuple(p - nrm * 0.0003), rot, pad, verts=40)
            pr = [(0.9, 0), (0.97, 0.12), (1.0, 0.45), (1.0, 0.9), (0.95, 1.15), (0.85, 1.25), (0.6, 1.15), (0.3, 1.1), (0.0, 1.1)]
            shell(lathe([(q * rc, hh * 0.002) for q, hh in pr], silver, segments=48, loc=p, rot=rot, name='cup'), 0)

        def bhole(z, u, rh=0.0045):
            p, nrm = ob(z, u)
            cyl(rh, 0.004, tuple(p), aim(nrm), dark, verts=40)
            torus(rh + 0.0008, 0.0008, p + nrm * 0.0019, aim(nrm), silver)

        def brod(z0, z1, u0, u1, dr=0.006, rr=0.0014, posts=()):
            rod(tuple(ob(z0, u0, dr)[0]), tuple(ob(z1, u1, dr)[0]), rr, silver)
            for z in posts:
                f = (z - z0) / (z1 - z0) if z1 != z0 else 0
                u = u0 + (u1 - u0) * f
                rod(tuple(ob(z, u, -0.002)[0]), tuple(ob(z, u, dr)[0]), 0.0016, silver)
                sphere(0.0024, tuple(ob(z, u, dr)[0]), silver)

        # the right hand's two finger holes, the closed keys round them, the low keys' cups toward the cap
        for z in (zb(1760), zb(1830)):
            bhole(z, 0.25)
        bcup(zb(1570), -0.45, 0.0095)
        bcup(zb(1650), 0.62, 0.0068)
        bcup(zb(1720), -0.5, 0.0075)
        bcup(zb(1880), 0.55, 0.0068)
        bcup(zb(1985), 0.05, 0.0095)
        # rods up its front on posts, the cross levers between them, the S-shaped lever by the high cup
        brod(zb(2020), zb(1520), 0.78, 0.78, posts=(zb(1540), zb(1700), zb(1900), zb(2010)))
        brod(zb(2010), zb(1520), -0.8, -0.8, posts=(zb(1540), zb(1760), zb(2000)))
        brod(zb(2000), zb(1600), -0.1, -0.1, dr=0.005, rr=0.0012, posts=(zb(1620), zb(1880), zb(1990)))
        for z, u0, u1 in ((zb(1660), -0.8, 0.15), (zb(1800), -0.8, 0.78), (zb(1990), -0.8, 0.0), (zb(1600), -0.1, 0.78)):
            brod(z, z, u0, u1, rr=0.0013)
        tube([tuple(ob(zb(1700), -0.3, 0.007)[0]), tuple(ob(zb(1660), -0.05, 0.009)[0]), tuple(ob(zb(1615), -0.25, 0.009)[0]),
              tuple(ob(zb(1585), 0.0, 0.008)[0])], 1.0, silver, taper=[0.0016, 0.0019, 0.0019, 0.0016], name='boot lever')
        # (the key guard: a small square frame round the low key's touch)
        for (za, ua), (zc, uc) in (((zb(1900), -0.35), (zb(1900), 0.1)), ((zb(1950), -0.35), (zb(1950), 0.1)),
                                   ((zb(1900), -0.35), (zb(1950), -0.35)), ((zb(1900), 0.1), (zb(1950), 0.1))):
            rod(tuple(ob(za, ua, 0.008)[0]), tuple(ob(zc, uc, 0.008)[0]), 0.0011, silver)
        # the thumb's levers on the boot's right side, the hand rest above them
        for z, l in ((zb(1560), 0.022), (zb(1620), 0.018)):
            p0 = ob(z, 0.97, 0.002)[0]
            tube([tuple(p0), tuple(p0 + Vector((0.008, -0.004, -0.004))), tuple(p0 + Vector((l, -0.006, -0.012)))], 1.0, silver,
                 taper=[0.0016, 0.0018, 0.0026], name='thumb lever')
        hr = ob(zb(1555), 0.99, 0.004)[0]
        rod(tuple(ob(zb(1555), 0.99, -0.002)[0]), tuple(hr), 0.0022, silver)
        blob(hr + Vector((0.016, -0.002, 0.012)), (0.009, 0.006, 0.03), (0, R(-25), 0), black)
        blob(hr + Vector((0.03, -0.002, 0.034)), (0.008, 0.006, 0.014), (0, R(-55), 0), black)

    root = b.root
    root.location = (0, 0, 0.03)
    root.rotation_euler = (0, 0, R(-14))
    studio_world()
    studio((0, 0, 0.7), spread=1.0, key=380, fill=90, rim=420)
    camera((0.25, -5.6, 1.1), (0.09, 0.0, 0.705), lens=70)


# ---- ocarina ----

def ocarina():
    """A twelve-hole alto ocarina in the transverse (sweet-potato) shape, glazed, seen from above in three-
    quarter view, after a photo of a real one (16.5 cm from its broad end to its tail). In plan it is broad
    and rounded, nearly three fifths as wide as it is long, bowed a little; its upper face is wide and
    gently domed; it narrows to a tail that rises to a rounded point. The mouthpiece grows out of the
    front of the broad end, short and tapering, angled down toward the player, its windway a slot in its
    end; the voicing window opens in the top face above it, a bevel running back from its sharp labium
    edge. The finger holes, of different sizes, lie across the top in two loose rows: the left hand's along
    the back of the broad end, the right hand's toward the front and the tail, a small sub-hole by each;
    the thumbs' two are underneath. The glaze is crackled; the holes are dark inside."""
    import bmesh
    from mathutils import Matrix
    from mathutils.bvhtree import BVHTree
    glaze = mat('glaze', srgb('#11808a'), rough=0.12, coat=0.15, spec=0.4)
    nt = glaze.node_tree
    tc = nt.nodes.new('ShaderNodeTexCoord')
    vor = nt.nodes.new('ShaderNodeTexVoronoi')
    vor.feature = 'DISTANCE_TO_EDGE'
    vor.inputs['Scale'].default_value = 190.0
    nt.links.new(tc.outputs['Object'], vor.inputs['Vector'])
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (*srgb('#0b5258'), 1)
    ramp.color_ramp.elements[1].position = 0.02
    ramp.color_ramp.elements[1].color = (*srgb('#11808a'), 1)
    nt.links.new(vor.outputs['Distance'], ramp.inputs['Fac'])
    # (the glaze pools darker toward the hollows: a soft second tone from a broad noise)
    noise = nt.nodes.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 14.0
    nt.links.new(tc.outputs['Object'], noise.inputs['Vector'])
    mix = nt.nodes.new('ShaderNodeMix')
    mix.data_type = 'RGBA'
    mix.blend_type = 'MULTIPLY'
    mix.inputs['Factor'].default_value = 0.25
    nt.links.new(ramp.outputs['Color'], mix.inputs['A'])
    nt.links.new(noise.outputs['Fac'], mix.inputs['B'])
    nt.links.new(mix.outputs['Result'], nt.nodes['Principled BSDF'].inputs['Base Color'])
    wall = mat('hole wall', srgb('#3a322c'), rough=0.9)
    inside = mat('inside', srgb('#15110e'), rough=0.95)
    bevel = mat('bevel', srgb('#6fbdbc'), rough=0.3, coat=0.1)
    L = 0.165

    def curve(pts, u):
        """A smooth value at u through (u, value) points."""
        for k in range(len(pts) - 1):
            (u1, v1), (u2, v2) = pts[k], pts[k + 1]
            if u1 <= u <= u2:
                v0 = pts[k - 1][1] if k > 0 else v1
                v3 = pts[k + 2][1] if k + 2 < len(pts) else v2
                t = (u - u1) / (u2 - u1)
                return 0.5 * ((2 * v1) + (-v0 + v2) * t + (2 * v0 - 5 * v1 + 4 * v2 - v3) * t * t + (-v0 + 3 * v1 - 3 * v2 + v3) * t ** 3)
        return pts[-1][1]

    # in plan: half its width front to back, and half its height, each times sin(theta) so both ends close round
    WB = [(0.0, 0.072), (0.1, 0.064), (0.25, 0.055), (0.5, 0.046), (0.75, 0.038), (1.0, 0.030)]
    HB = [(0.0, 0.036), (0.1, 0.0325), (0.25, 0.0275), (0.5, 0.0205), (0.75, 0.016), (1.0, 0.0135)]

    def centre(u):
        """Its centre line: a gentle bow back at the middle, the tail rising."""
        return Vector((-L / 2 + L * u, 0.009 * math.sin(math.pi * u) - 0.003, 0.03 * u ** 2.2))

    with Built() as b:
        me = bpy.data.meshes.new('ocarina')
        bm = bmesh.new()
        NT, NP = 90, 72
        rings = []
        for i in range(1, NT):
            th = math.pi * i / NT
            u = (1 - math.cos(th)) / 2
            w, h = math.sin(th) * curve(WB, u), math.sin(th) * curve(HB, u)
            c = centre(u)
            ring = []
            for j in range(NP):
                a = 2 * math.pi * j / NP
                ca, sa = math.cos(a), math.sin(a)
                # (the upper face flatter than a plain ellipse: gently domed; the underside rounder)
                n = 2.5 if sa > 0 else 2.1
                y = w * math.copysign(abs(ca) ** (2 / n), ca)
                z = h * math.copysign(abs(sa) ** (2 / n), sa)
                ring.append(bm.verts.new(c + Vector((0, y, z))))
            rings.append(ring)
        for ra, rc in zip(rings, rings[1:]):
            for j in range(NP):
                bm.faces.new((ra[j], ra[(j + 1) % NP], rc[(j + 1) % NP], rc[j]))
        for ring, end in ((rings[0], centre(0.0)), (rings[-1], centre(1.0))):
            pole = bm.verts.new(end)
            for j in range(NP):
                bm.faces.new((ring[j], ring[(j + 1) % NP], pole))
        # the mouthpiece: rounded oblong sections, from deep in the body out along mdir, flared at its root
        mdir = Vector((-0.62, -0.72, -0.22)).normalized()
        side = Vector((0, 0, 1)).cross(mdir).normalized()
        upm = mdir.cross(side).normalized()
        root = centre(0.22) + Vector((0.0, -0.02, -0.004))
        mrings = []
        NS = 18
        for k in range(NS + 1):
            t = k / NS
            p = root + mdir * (0.046 * t)
            # (half-sizes: across, up; wide where it leaves the body, a little narrower toward its end)
            hw = 0.0135 - 0.003 * t + 0.008 * max(0.0, 0.5 - t) ** 2 / 0.25
            hh = 0.0078 - 0.0018 * t + 0.005 * max(0.0, 0.5 - t) ** 2 / 0.25
            ring = []
            for j in range(40):
                a = 2 * math.pi * j / 40
                ca, sa = math.cos(a), math.sin(a)
                ring.append(bm.verts.new(p + side * (hw * math.copysign(abs(ca) ** 0.7, ca)) + upm * (hh * math.copysign(abs(sa) ** 0.7, sa))))
            mrings.append(ring)
        for ra, rc in zip(mrings, mrings[1:]):
            for j in range(40):
                bm.faces.new((ra[j], ra[(j + 1) % 40], rc[(j + 1) % 40], rc[j]))
        bm.faces.new(list(reversed(mrings[0])))
        bm.faces.new(mrings[-1])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(me)
        bm.free()
        body = bpy.data.objects.new('ocarina', me)
        bpy.context.collection.objects.link(body)
        for m in (glaze, wall, inside, bevel):
            body.data.materials.append(m)
        # one solid: the two shapes fused on a fine grid, the join eased into a fillet, then a wall 3 mm thick
        rm = body.modifiers.new('fuse', 'REMESH')
        rm.mode = 'VOXEL'
        rm.voxel_size = 0.0006
        rm.use_smooth_shade = True
        sm = body.modifiers.new('ease', 'SMOOTH')
        sm.factor = 0.9
        sm.iterations = 14
        sol = body.modifiers.new('wall', 'SOLIDIFY')
        sol.thickness = 0.003
        sol.material_offset = 2
        dg = bpy.context.evaluated_depsgraph_get()
        tree = BVHTree.FromObject(body, dg)

        def top(x, y, up=1):
            """The surface over (or, up=-1, under) a point in plan, and its normal there."""
            hit, nrm, _, _ = tree.ray_cast(Vector((x, y, up * 0.2)), Vector((0, 0, -up)))
            return hit, nrm

        cutters = []

        def bore(u, s, r, up=1):
            """A finger hole at u along it, s across it (-1 the front edge, +1 the back), r its radius."""
            c = centre(u)
            th = math.acos(1 - 2 * u)
            w = math.sin(th) * curve(WB, u)
            p, nrm = top(c.x, c.y + s * w, up)
            cutters.append(cyl(r, 0.012, tuple(p), aim(nrm), wall, verts=48))

        # the left hand's four along the back of the broad end (its little finger's the smallest), its sub-hole
        for u, s, r in ((0.10, 0.5, 0.0030), (0.2, 0.58, 0.0047), (0.315, 0.55, 0.0042), (0.43, 0.46, 0.0042)):
            bore(u, s, r)
        bore(0.2, 0.22, 0.0019)
        # the right hand's four toward the front and the tail, its sub-hole
        for u, s, r in ((0.47, -0.1, 0.0047), (0.6, -0.08, 0.0031), (0.72, -0.18, 0.0044), (0.84, -0.22, 0.0036)):
            bore(u, s, r)
        bore(0.6, 0.26, 0.0021)
        # the thumbs' two underneath
        for u in (0.3, 0.55):
            bore(u, 0.0, 0.0042, up=-1)
        # the voicing window in the top face above the mouthpiece: an oblong opening across the airstream,
        # the far side of it the labium's sharp edge, a bevel sloping up and back from that edge
        wx = root.x - 0.004
        wy = centre(0.2).y - 0.5 * math.sin(math.acos(1 - 2 * 0.2)) * curve(WB, 0.2)
        p, nrm = top(wx, wy)
        fwd = Vector((0, 1, 0))
        fwd = (fwd - nrm * fwd.dot(nrm)).normalized()      # (back along the surface, the way the air goes)
        acr = fwd.cross(nrm).normalized()
        frame = Matrix((acr, fwd, nrm)).transposed()
        wc = box((0.011, 0.005, 0.012), tuple(p), m=inside)
        wc.rotation_euler = frame.to_euler()
        cutters.append(wc)
        beta = R(18)
        edge = p + fwd * 0.0025 - nrm * 0.0013
        yb = fwd * math.cos(beta) + nrm * math.sin(beta)
        zb_ = -fwd * math.sin(beta) + nrm * math.cos(beta)
        bc = box((0.011, 0.014, 0.01), tuple(edge + yb * 0.007 + zb_ * 0.005), m=bevel)
        bc.rotation_euler = Matrix((acr, yb, zb_)).transposed().to_euler()
        cutters.append(bc)
        # the windway: a slot into the mouthpiece's end, toward its upper side
        tip = root + mdir * 0.046
        hit, n2, _, _ = tree.ray_cast(tip + mdir * 0.03, -mdir)
        sc = box((0.0095, 0.0014, 0.012), tuple(hit + upm * 0.0016), m=inside)
        sc.rotation_euler = Matrix((side, upm, mdir)).transposed().to_euler()
        cutters.append(sc)
        for c in cutters:
            bo = body.modifiers.new('hole', 'BOOLEAN')
            bo.operation = 'DIFFERENCE'
            bo.solver = 'EXACT'
            bo.material_mode = 'TRANSFER'
            bo.object = c
            c.hide_render = True
            c.visible_camera = False
            c.visible_shadow = False
            c.display_type = 'WIRE'

    root_ = b.root
    Z0 = 0.05
    root_.location = (0, 0, Z0)
    root_.rotation_euler = (0, 0, R(float(os.environ.get('OC_YAW', '8'))))
    studio_world(top=0.55, below=0.5)
    studio((0, 0, Z0), spread=0.3, key=260, fill=110, rim=70)
    el = R(float(os.environ.get('OC_EL', '46')))
    d = 0.53
    camera((0.0, -d * math.cos(el), Z0 + d * math.sin(el)), (-0.004, -0.014, Z0 + 0.002), lens=85)

# ---- harmonium ----

def harmonium():
    """A hand-pumped harmonium on the floor in three-quarter view, after photos of a real one (56 cm wide,
    its keyboard 39 keys from C, 3 1/4 octaves). A wooden box on a plinth: its keys set into the top at the
    front between two cheeks, a rail behind them, then the lid with its sound slots and an inlaid border;
    on the front, a narrow strip with the drone stops' small knobs, a hinge, and the flap below with the
    main stops' knobs. At the back the hand bellows, hinged at the bottom and drawn a little open, its
    cloth folded in pleats between the box and its back board, a strap on the board for the hand; a drop
    handle on each side."""
    import bmesh
    W, D = 0.56, 0.30
    teak = ebony_mat('teak', light='#7d5233', dark='#5c3a22', coat=0.2, rough=0.45, axis='X', coat_rough=0.3)
    teak_v = ebony_mat('teak end', light='#785032', dark='#5a3921', coat=0.2, rough=0.45, axis='Z', coat_rough=0.3)
    inlay_l = mat('inlay light', srgb('#e2c88f'), rough=0.5)
    inlay_d = mat('inlay dark', srgb('#3a2414'), rough=0.5)
    dark = mat('slot', srgb('#0d0907'), rough=0.9)
    keys_w = mat('keys', srgb('#eeebe4'), rough=0.3, coat=0.3)
    keys_b = mat('sharps', srgb('#0c0c0c'), rough=0.42, coat=0.0, spec=0.35)
    metal = silver_mat()
    cloth = mat('bellows cloth', srgb('#34507e'), rough=0.85)
    from common import add_bump
    add_bump(cloth, scale=600, strength=0.2)
    leather = mat('strap', srgb('#4a2c18'), rough=0.7)
    cap = mat('knob cap', srgb('#6a1e1e'), rough=0.35, coat=0.4)

    with Built() as b:
        Y0, Y1 = -D / 2, D / 2   # front and back faces
        # the plinth and the box: its lower flap and the strip over it, the sides
        box((W + 0.014, D + 0.012, 0.022), (0, 0, 0.011), m=teak, bevel=0.004)
        box((W, D, 0.153), (0, 0, 0.022 + 0.0765), m=teak, bevel=0.002)
        box((W - 0.03, 0.006, 0.088), (0, Y0 - 0.002, 0.08), m=teak, bevel=0.0015)
        box((W - 0.03, 0.006, 0.042), (0, Y0 - 0.002, 0.152), m=teak, bevel=0.0015)
        rod((-W / 2 + 0.02, Y0 - 0.006, 0.1275), (W / 2 - 0.02, Y0 - 0.006, 0.1275), 0.0018, metal)
        # (inlaid lines along the strip: light between dark)
        for z, m_ in ((0.1395, inlay_d), (0.1415, inlay_l), (0.1435, inlay_d), (0.1665, inlay_d), (0.1685, inlay_l), (0.1705, inlay_d)):
            box((W - 0.05, 0.0012, 0.0016), (0, Y0 - 0.0052, z), m=m_)
        # the drone stops' small knobs on the strip (to the left), the main stops on the flap below
        def knob(x, z, r, length):
            rod((x, Y0 - 0.004, z), (x, Y0 - 0.004 - length, z), r * 0.35, metal)
            lathe([(0.0, 0.0), (r * 0.8, 0.0005), (r, 0.003), (r, 0.006), (r * 0.85, 0.009), (0.0, 0.0095)], metal,
                  loc=(x, Y0 - 0.004 - length, z), rot=(R(90), 0, 0), name='knob')
            cyl(r * 0.62, 0.0015, (x, Y0 - 0.004 - length - 0.0094, z), (R(90), 0, 0), cap, verts=32)

        for x in (-0.15, -0.1, -0.05, 0.0):
            knob(x, 0.155, 0.0078, 0.01)
        for x in (-0.18, -0.09, 0.0, 0.09, 0.18):
            knob(x, 0.082, 0.0115, 0.014)

        # the keyboard set into the top at the front: 23 white keys from C (39 keys), cheeks either side
        kw = 0.0222 * 23
        box((W - 0.02, 0.135, 0.012), (0, Y0 + 0.0675 + 0.004, 0.169), m=teak)
        keyboard(-kw / 2, Y0 + 0.006, 0.183, kw, 23, keys_w, keys_b, start='C', depth=0.122)
        for sx in (-1, 1):
            box((0.018, 0.13, 0.03), (sx * (kw / 2 + 0.009), Y0 + 0.068, 0.181), m=teak_v, bevel=0.002)
        # the rail behind the keys and the lid over the rest of the top, its sound slots and inlaid border
        box((W, 0.016, 0.03), (0, Y0 + 0.136, 0.19), m=teak, bevel=0.002)
        lid = box((W, D - 0.144, 0.022), (0, Y0 + 0.144 + (D - 0.144) / 2, 0.186), m=teak, bevel=0.003)
        box((W - 0.06, D - 0.2, 0.004), (0, Y0 + 0.144 + (D - 0.144) / 2, 0.1945), m=dark)
        cutters = []
        lid_c = Y0 + 0.144 + (D - 0.144) / 2
        for sx in (-1, 1):
            for k in range(3):
                c = box((0.13, 0.008, 0.06), (sx * 0.15, lid_c - 0.032 + k * 0.032, 0.2), m=dark, bevel=0.0035)
                cutters.append(c)
        for k in range(8):
            a = 2 * math.pi * k / 8
            cutters.append(cyl(0.006, 0.06, (0.034 * math.cos(a), lid_c + 0.034 * math.sin(a), 0.2), m=dark, verts=24))
        cutters.append(cyl(0.01, 0.06, (0, lid_c, 0.2), m=dark, verts=32))
        drill(lid, cutters)
        for b_ in lid.modifiers:
            if b_.type == 'BOOLEAN':
                b_.material_mode = 'TRANSFER'
        bw, bd = W - 0.05, D - 0.18
        for (w_, d_, m_) in ((bw, bd, inlay_d), (bw - 0.004, bd - 0.004, inlay_l), (bw - 0.008, bd - 0.008, inlay_d)):
            for sy in (-1, 1):
                box((w_, 0.0015, 0.0008), (0, lid_c + sy * d_ / 2, 0.1972), m=m_)
            for sx in (-1, 1):
                box((0.0015, d_, 0.0008), (sx * w_ / 2, lid_c, 0.1972), m=m_)
        # metal corners on the top and drop handles on the sides
        for sx in (-1, 1):
            for sy in (-1, 1):
                box((0.022, 0.022, 0.0012), (sx * (W / 2 - 0.011), sy * (D / 2 - 0.011), 0.1755), m=metal)
            for y in (-0.025, 0.025):
                box((0.0015, 0.018, 0.026), (sx * (W / 2 + 0.0008), y, 0.13), m=metal, bevel=0.0005)
            # (a half ring hanging below its two plates)
            arc = [(sx * (W / 2 + 0.004), 0.025 * math.cos(R(a)), 0.13 - 0.025 * math.sin(R(a))) for a in range(0, 181, 15)]
            tube(arc, 0.0025, metal, name='handle')

        # the bellows at the back: hinged along the bottom, drawn open, its cloth in pleats to the back board
        alpha = R(26)
        hz, Hb, Wb = 0.03, 0.17, W - 0.02
        N = 7
        me = bpy.data.meshes.new('bellows')
        bm = bmesh.new()
        secs = []
        for k in range(2 * N + 1):
            th = alpha * k / (2 * N)
            inward = k % 2 == 1
            r = Hb - (0.012 if inward else 0.0)
            w = Wb / 2 - (0.012 if inward else 0.0)
            pts = []
            for (xx, rr) in ((-w, 0.0), (-w, r), (w, r), (w, 0.0)):
                pts.append(bm.verts.new((xx, Y1 + 0.002 + rr * math.sin(th), hz + rr * math.cos(th))))
            secs.append(pts)
        for a_, c_ in zip(secs, secs[1:]):
            for j in range(3):
                bm.faces.new((a_[j], a_[j + 1], c_[j + 1], c_[j]))
        bm.to_mesh(me)
        bm.free()
        bel = bpy.data.objects.new('bellows', me)
        bpy.context.collection.objects.link(bel)
        bel.data.materials.append(cloth)
        sol = bel.modifiers.new('cloth', 'SOLIDIFY')
        sol.thickness = 0.0012
        board = box((W, 0.012, Hb + 0.012), (0, 0, 0), m=teak_v, bevel=0.002)
        board.rotation_euler = (alpha, 0, 0)
        board.location = Vector((0, Y1 + 0.008, hz)) + Vector((0, math.sin(alpha), math.cos(alpha))) * ((Hb + 0.012) / 2) + Vector((0, math.cos(alpha), -math.sin(alpha))) * 0.0
        # the strap on the back board for the left hand, and its two studs
        top = Vector((0, Y1 + 0.016, hz)) + Vector((0, math.sin(alpha), math.cos(alpha))) * (Hb * 0.72)
        st = box((0.07, 0.004, 0.022), tuple(top + Vector((-0.17, 0.004, 0))), m=leather, bevel=0.0015)
        st.rotation_euler = (alpha, 0, 0)
        for dx in (-0.2, -0.14):
            sphere(0.003, tuple(top + Vector((dx, 0.007, 0))), metal)
        # the hinge along the bottom of the back
        rod((-W / 2 + 0.01, Y1 + 0.006, hz - 0.004), (W / 2 - 0.01, Y1 + 0.006, hz - 0.004), 0.0022, metal)

    root = b.root
    root.rotation_euler = (0, 0, R(float(os.environ.get('HM_YAW', '-42'))))
    studio_world(top=0.4, below=0.32, horizon=0.12)
    # (no strong light behind it: on a box's flat top seen from the front it spreads a pale sheen)
    studio((0, 0.0, 0.12), spread=0.55, key=320, fill=120, rim=25)
    el = R(float(os.environ.get('HM_EL', '36')))
    d = 1.58
    camera((0.0, -d * math.cos(el), 0.1 + d * math.sin(el)), (0.01, 0.03, 0.06), lens=50)


# ---- pipes: a wooden folk flute and a whistle ----

def pipes():
    """A wooden folk flute and a tin whistle lying side by side on the floor, diagonally across it, their
    holes up; after photos of real ones (the flute 60 cm long, the whistle 30 cm). The flute is keyless:
    its head with the end cap and the embouchure hole, metal ferrules where its joints meet and at the
    foot, six finger holes in two groups of three, the bore narrowing a little toward the foot. The
    whistle is a brass tube with six finger holes, open at the bottom, and a plastic fipple head: the
    windway a slot in its mouthpiece, the window cut in its top with the labium's bevel."""
    wood = ebony_mat('flute wood', light='#5a3726', dark='#3c2416', coat=0.45, rough=0.32, axis='Z', coat_rough=0.15)
    silver = mat('ferrule', srgb('#d9d9d6'), metallic=1.0, rough=0.2)
    brass = mat('brass tube', srgb('#d6b560'), metallic=1.0, rough=0.24)
    plastic = mat('fipple head', srgb('#1e382d'), rough=0.38, coat=0.2)
    dark = mat('bore', srgb('#0c0906'), rough=0.9)
    bevel = mat('labium', srgb('#2c4b3e'), rough=0.4)
    up = Vector((0, 0, 1))

    def turned(profile, m, x0=0.0, wall=0.0015, name='part'):
        """A part turned round the x axis: (radius, x) in metres from its own end."""
        return shell(lathe([(r, x - x0) for r, x in profile], m, loc=(x0, 0, 0), rot=(0, R(90), 0), name=name), wall)

    def holes(body, spots, depth=0.02):
        """Finger holes down through a body's top at (x, radius along, radius across)."""
        cs = []
        for x, ra, rc in spots:
            c = cyl(1.0, 1.0, (x, 0, 0.012), m=dark, verts=40)
            c.scale = (ra, rc, depth)
            cs.append(c)
        drill(body, cs)
        for md in body.modifiers:
            if md.type == 'BOOLEAN':
                md.material_mode = 'TRANSFER'

    # the flute: head end at x=0, foot at 0.6
    with Built() as fl:
        F_R = [(0.0125, 0.012), (0.0123, 0.178), (0.0124, 0.188), (0.0124, 0.243), (0.0121, 0.253), (0.0116, 0.4), (0.0113, 0.497),
               (0.0111, 0.507), (0.0108, 0.594)]
        body = turned(F_R, wood, x0=0.012, wall=0.003, name='flute')
        shell(lathe([(0.0, 0.0), (0.006, 0.0002), (0.0118, 0.001), (0.0125, 0.003), (0.0125, 0.0125)], wood, loc=(0.0, 0, 0),
                    rot=(0, R(90), 0), name='head cap'), 0)
        for x0, x1, r in ((0.0015, 0.0125, 0.0134), (0.178, 0.188, 0.0136), (0.243, 0.253, 0.0135), (0.497, 0.507, 0.0127),
                          (0.5935, 0.6, 0.0122)):
            turned([(r - 0.0012, x0), (r, x0 + 0.0008), (r, x1 - 0.0008), (r - 0.0012, x1)], silver, wall=0.0012, name='ferrule')
        # the embouchure (an oval along the flute) and the six finger holes, of slightly different sizes
        holes(body, [(0.08, 0.0055, 0.0047), (0.307, 0.0040, 0.0040), (0.343, 0.0046, 0.0046), (0.372, 0.0042, 0.0042),
                     (0.428, 0.0044, 0.0044), (0.452, 0.0048, 0.0048), (0.481, 0.0039, 0.0039)])
        # (a dark plug just inside the open foot)
        cyl(0.0077, 0.002, (0.596, 0, 0), (0, R(90), 0), dark, verts=32)

    # the whistle: open bottom end at x=0, its mouthpiece at 0.3
    with Built() as wh:
        tube_ = turned([(0.0064, 0.0), (0.0064, 0.216)], brass, wall=0.0005, name='whistle')
        holes(tube_, [(0.031, 0.0030, 0.0030), (0.051, 0.0036, 0.0036), (0.068, 0.0032, 0.0032), (0.089, 0.0034, 0.0034),
                      (0.109, 0.0036, 0.0036), (0.129, 0.0030, 0.0030)])
        head = turned([(0.0066, 0.212), (0.0082, 0.2135), (0.0085, 0.219), (0.0085, 0.282), (0.0081, 0.291), (0.0073, 0.297),
                       (0.0062, 0.3), (0.0, 0.3001)], plastic, wall=0.0, name='fipple head')
        # the window across the top, its labium edge on the far side and a bevel running up from it; the windway
        cs = [box((0.0058, 0.0068, 0.02), (0.264, 0, 0.0085), m=dark)]
        bev = box((0.012, 0.0068, 0.01), (0, 0, 0), m=bevel)
        b_ = R(16)
        edge = Vector((0.264 - 0.0029, 0, 0.0085 - 0.0011))
        ax = Vector((-math.cos(b_), 0, math.sin(b_)))
        nz = Vector((math.sin(b_), 0, math.cos(b_)))
        bev.location = edge + ax * 0.006 + nz * 0.005
        bev.rotation_euler = (0, -b_, 0)
        cs.append(bev)
        slot = box((0.02, 0.0062, 0.0012), (0.3, 0, 0.0028), m=dark)
        cs.append(slot)
        drill(head, cs)
        for md in head.modifiers:
            if md.type == 'BOOLEAN':
                md.material_mode = 'TRANSFER'

    # laid side by side on the floor, diagonally: the flute behind, the whistle before it, mouthpieces to our left
    yaw = R(float(os.environ.get('PP_YAW', '24')))
    fc = Vector((0.0, 0.035, 0.0136))
    fl.root.location = fc - Vector((math.cos(yaw), math.sin(yaw), 0)) * 0.3
    fl.root.rotation_euler = (R(8), 0, yaw)
    wy = yaw + R(3)
    wc = Vector((0.03, -0.06, 0.0074))
    wh.root.location = wc + Vector((math.cos(wy), math.sin(wy), 0)) * 0.15
    wh.root.rotation_euler = (R(-8), R(-0.4), wy + math.pi)
    studio_world(top=0.55, below=0.45)
    studio((0, 0, 0.01), spread=0.5, key=300, fill=100, rim=60)
    el = R(float(os.environ.get('PP_EL', '42')))
    d = 0.93
    camera((0.0, -d * math.cos(el), d * math.sin(el)), (-0.012, 0.012, 0.0), lens=50)


SCENES = {
    'flute': flute,
    'clarinet': clarinet,
    'oboe': oboe,
    'bassoon': bassoon,
    'ocarina': ocarina,
    'harmonium': harmonium,
    'pipes': pipes,
}

if __name__ == '__main__':
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    name, out = argv[0], argv[1]
    samples = int(argv[2]) if len(argv) > 2 else None
    reset()
    I.common_materials()
    floor_catcher()
    SCENES[name]()
    size = debug_camera()
    if size:
        render(out, w=size[0], h=size[1], samples=samples)
    else:
        render(out, samples=samples)
