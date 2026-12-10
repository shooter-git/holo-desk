# The strings' pictures for their windows' stage: a violin, a cello and a double bass, each with its bow, a concert
# pedal harp, an erhu with its bow, and on their stands a solid-body electric guitar, a steel-string acoustic
# guitar and an electric bass. Each is laid out from a
# measured photo of a real one: its outline and the places of its parts read off the picture in pixels and
# turned into millimetres with one known size (a violin's body is 356 mm long). The violin family's bodies
# are lofted ring by ring along their length, so their plates arch, their ribs stand under an overhanging
# edge and their corners point as a real one's do; the purfling and f-holes are laid onto that arching.
# blender -b -P strings.py -- NAME OUT.webp [samples]   (NAME: one of SCENES below)
import bisect
import math
import os
import sys

import bmesh
import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(__file__))
from common import (add_bump, area, box, camera, cyl, floor_catcher, lathe, mat, outline, render, reset, rod, sphere,
                    srgb, studio, torus, tube)
import instruments as I

R = math.radians


# ---- shapes ----

def monotone(points):
    """A smooth curve through (x, y) points that never overshoots them (a monotone cubic), so a step at a
    corner stays a step instead of ringing."""
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    n = len(points)
    h = [xs[i + 1] - xs[i] for i in range(n - 1)]
    d = [(ys[i + 1] - ys[i]) / h[i] for i in range(n - 1)]
    m = [d[0]] + [0.0] * (n - 2) + [d[-1]]
    for i in range(1, n - 1):
        if d[i - 1] * d[i] > 0:
            w1, w2 = 2 * h[i] + h[i - 1], h[i] + 2 * h[i - 1]
            m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i])

    def f(x):
        if x <= xs[0]:
            return ys[0]
        if x >= xs[-1]:
            return ys[-1]
        k = bisect.bisect_right(xs, x) - 1
        t = (x - xs[k]) / h[k]
        return ((2 * t ** 3 - 3 * t ** 2 + 1) * ys[k] + (t ** 3 - 2 * t ** 2 + t) * h[k] * m[k]
                + (-2 * t ** 3 + 3 * t ** 2) * ys[k + 1] + (t ** 3 - t ** 2) * h[k] * m[k + 1])
    return f


def loft(rings, m, name='loft', caps=True, sharp=(), closed=True, values=None):
    """A skin through rings of points (each ring the same count, in order round it), joined ring to ring and
    capped at both ends; `sharp` names the places round a ring whose run along the skin is a crease."""
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    vs = [[bm.verts.new(p) for p in ring] for ring in rings]
    n = len(rings[0])
    for a, b in zip(vs, vs[1:]):
        for i in range(n if closed else n - 1):
            j = (i + 1) % n
            bm.faces.new((a[i], a[j], b[j], b[i]))
    if caps and closed:
        bm.faces.new(vs[0])
        bm.faces.new(list(reversed(vs[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for a, b in zip(vs, vs[1:]):
        for i in sharp:
            e = bm.edges.get((a[i], b[i]))
            if e:
                e.smooth = False
    if caps and closed:
        for ring in (vs[0], vs[-1]):
            for i in range(n):
                e = bm.edges.get((ring[i], ring[(i + 1) % n]))
                if e:
                    e.smooth = False
    bm.to_mesh(me)
    bm.free()
    if values:
        # (a value at each point, for the material to read: how far in from the edge it is)
        at_ = me.attributes.new('shade', 'FLOAT', 'POINT')
        flat = [v for ring in values for v in ring]
        at_.data.foreach_set('value', flat)
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.data.materials.append(m)
    for p in o.data.polygons:
        p.use_smooth = True
    return o


def shaded(m, lo=0.55):
    """A copy of a varnish that darkens toward the edges, as a real one's does where the varnish lies thicker
    and the arching turns away: it reads the 'shade' each point of the body carries."""
    m = m.copy()
    nt = m.node_tree
    b = nt.nodes['Principled BSDF']
    src = b.inputs['Base Color'].links[0].from_socket
    attr = nt.nodes.new('ShaderNodeAttribute')
    attr.attribute_name = 'shade'
    mr = nt.nodes.new('ShaderNodeMapRange')
    mr.inputs['To Min'].default_value = lo
    nt.links.new(attr.outputs['Fac'], mr.inputs['Value'])
    mix = nt.nodes.new('ShaderNodeMix')
    mix.data_type = 'RGBA'
    mix.blend_type = 'MULTIPLY'
    mix.inputs['Factor'].default_value = 1.0
    nt.links.new(src, mix.inputs['A'])
    nt.links.new(mr.outputs['Result'], mix.inputs['B'])
    nt.links.new(mix.outputs['Result'], b.inputs['Base Color'])
    return m


def slab(points, origin, ax, ay, thick, m, name='slab', bevel=0.0):
    """A flat shape (x, y points round it, in metres along `ax` and `ay` from `origin`) given a thickness
    along their normal, centred on that plane; its edges eased."""
    ax, ay = Vector(ax).normalized(), Vector(ay).normalized()
    nz = ax.cross(ay).normalized()
    o = Vector(origin)
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    lo = [bm.verts.new(o + ax * x + ay * y - nz * thick / 2) for x, y in points]
    hi = [bm.verts.new(o + ax * x + ay * y + nz * thick / 2) for x, y in points]
    bm.faces.new(lo)
    bm.faces.new(list(reversed(hi)))
    n = len(points)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((lo[i], lo[j], hi[j], hi[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    ob.data.materials.append(m)
    if bevel:
        b = ob.modifiers.new('bevel', 'BEVEL')
        b.width = bevel
        b.segments = 3
        b.limit_method = 'ANGLE'
    return ob


def ribbon(points, widths, normal_of, m, lift=0.0, name='ribbon'):
    """A thin strip along a path of 3-D points, as wide as `widths` across it; `normal_of(p)` gives the
    surface's normal there, the strip lying on that surface (raised by `lift`)."""
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    left, right = [], []
    for i, p in enumerate(points):
        a = points[max(i - 1, 0)]
        b = points[min(i + 1, len(points) - 1)]
        t = (Vector(b) - Vector(a)).normalized()
        n = normal_of(p)
        side = t.cross(n).normalized()
        q = Vector(p) + n * lift
        left.append(bm.verts.new(q - side * widths[i] / 2))
        right.append(bm.verts.new(q + side * widths[i] / 2))
    for i in range(len(points) - 1):
        bm.faces.new((left[i], right[i], right[i + 1], left[i + 1]))
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    ob.data.materials.append(m)
    return ob


def disc_on(center, normal, r, m, name='disc', n=24):
    """A flat round patch lying on a surface."""
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    nn = Vector(normal).normalized()
    u = nn.orthogonal().normalized()
    v = nn.cross(u)
    vs = [bm.verts.new(Vector(center) + (u * math.cos(2 * math.pi * k / n) + v * math.sin(2 * math.pi * k / n)) * r) for k in range(n)]
    bm.faces.new(vs)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    ob.data.materials.append(m)
    return ob


class Fiddle:
    """A violin-family body, in millimetres: L up its length from the bottom edge, x across (bass side
    negative, on our left as we face it), F out of its front (the ribs' middle at 0). It stands upright,
    its front toward -y, and `at` turns a point into the world's metres."""

    def __init__(self, outline_mm, length, rib, edge, over, arch_top, arch_back, origin, k=0.001,
                 rows=520, cols=44, back_flat=False, rib_of=None, channel=8.0, mid_of=None):
        self.w = monotone(outline_mm)
        self.length, self.rib, self.edge, self.over = length, rib, edge, over
        self.arch_top, self.arch_back = arch_top, arch_back
        self.origin, self.k = Vector(origin), k
        self.rows, self.cols, self.back_flat = rows, cols, back_flat
        self.rib_of = rib_of or (lambda L: rib)
        # (where the ribs' middle sits: a bass's back slopes in toward the neck while its front stays put)
        self.mid_of = mid_of or (lambda L: 0.0)
        self.channel = channel
        # (the arching follows the outline smoothed, so it runs evenly past the corners instead of stepping
        # out into each one; its edge eases into a flat channel all round)
        n = 1200
        grid = [length * i / n for i in range(n + 1)]
        ws = [self.w(L) for L in grid]
        sig = length * 0.025
        half = int(3 * sig / (length / n))
        sm = []
        for i in range(n + 1):
            acc = wt = 0.0
            for j in range(max(0, i - half), min(n, i + half) + 1):
                g = math.exp(-0.5 * ((grid[j] - grid[i]) / sig) ** 2)
                acc += ws[j] * g
                wt += g
            sm.append(acc / wt)
        self._grid, self._ws = grid, sm

    def ws(self, L):
        n = len(self._grid) - 1
        f = min(max(L / self.length, 0.0), 1.0) * n
        i = min(int(f), n - 1)
        return self._ws[i] + (self._ws[i + 1] - self._ws[i]) * (f - i)

    def at(self, x, L, F):
        return self.origin + Vector((x * self.k, -F * self.k, L * self.k))

    def long_arch(self, L):
        t = min(max(L / self.length, 0.0), 1.0)
        return max(0.0, 1 - abs(2 * t - 1) ** 2.4)

    def arch(self, x, L):
        u = min(abs(x) / max(self.ws(L), 0.1), 1.0)
        c = ((1 + math.cos(math.pi * u)) / 2) ** 0.75
        d = (self.w(L) - self.edge / 2 - abs(x)) / self.channel
        d = min(max(d, 0.0), 1.0)
        return self.long_arch(L) * c * d * d * (3 - 2 * d)

    def top(self, x, L):
        """The front's height at (x, L)."""
        return self.mid_of(L) + self.rib_of(L) / 2 + self.edge + self.arch_top * self.arch(x, L)

    def back(self, x, L):
        if self.back_flat:
            return self.mid_of(L) - (self.rib_of(L) / 2 + self.edge)
        return self.mid_of(L) - (self.rib_of(L) / 2 + self.edge + self.arch_back * self.arch(x, L))

    def on_top(self, x, L, lift=0.0):
        return self.at(x, L, self.top(x, L) + lift)

    def local(self, p):
        """A world point back to (x, L)."""
        return (p[0] - self.origin.x) / self.k, (p[2] - self.origin.z) / self.k

    def normal(self, x, L):
        e = 0.3
        a = self.on_top(x - e, L)
        b = self.on_top(x + e, L)
        c = self.on_top(x, L - e)
        d = self.on_top(x, L + e)
        return (b - a).cross(d - c).normalized()

    def row_positions(self):
        # (rows evenly spaced round the outline, not up the length: dense where it turns at the ends and corners)
        n = 6000
        Ls = [self.length * i / n for i in range(n + 1)]
        ws = [self.w(L) for L in Ls]
        acc = [0.0]
        for i in range(1, n + 1):
            acc.append(acc[-1] + math.hypot(Ls[i] - Ls[i - 1], ws[i] - ws[i - 1]))
        out = []
        j = 0
        for r in range(self.rows + 1):
            s = acc[-1] * r / self.rows
            while j < n and acc[j + 1] < s:
                j += 1
            out.append(Ls[j])
        return sorted(set(out))

    def ring(self, L):
        w = max(self.w(L), 0.05)
        e, hh = self.edge, self.rib_of(L) / 2
        ov = min(self.over, w * 0.45)
        wi = max(w - e / 2, 0.02)
        U = [math.sin(math.pi / 2 * (-1 + 2 * i / self.cols)) for i in range(self.cols + 1)]
        mid = self.mid_of(L)
        pts = [(s * wi, self.top(s * wi, L) - mid) for s in U]
        bead = lambda cx, cy, a: (cx + e / 2 * math.cos(R(a)), cy + e / 2 * math.sin(R(a)))
        pts += [bead(wi, hh + e / 2, a) for a in (60, 30, 0, -30, -60, -90)]
        pts += [(w - ov, hh), (w - ov, -hh)]
        pts += [bead(wi, -hh - e / 2, a) for a in (90, 60, 30, 0, -30, -60)]
        pts += [(s * wi, self.back(s * wi, L) - mid) for s in reversed(U)]
        pts += [bead(-wi, -hh - e / 2, a) for a in (-120, -150, 180, 150, 120, 90)]
        pts += [(-(w - ov), -hh), (-(w - ov), hh)]
        pts += [bead(-wi, hh + e / 2, a) for a in (-90, -120, -150, 180, 150, 120)]
        return [self.at(x, L, F + mid) for x, F in pts]

    def shade_ring(self, L):
        w = max(self.w(L), 0.05)
        wi = max(w - self.edge / 2, 0.02)
        U = [math.sin(math.pi / 2 * (-1 + 2 * i / self.cols)) for i in range(self.cols + 1)]
        top = []
        for s in U:
            v = min(self.arch(s * wi, L) / 0.55, 1.0)
            top.append(v * v * (3 - 2 * v))
        return top + [0.0] * 14 + [0.5] * (self.cols + 1) + [0.0] * 14

    def build(self, m, name='body'):
        Ls = self.row_positions()
        rings = [self.ring(L) for L in Ls]
        c = self.cols + 1
        # (the creases: where each plate's underside meets the ribs)
        sharp = [c + 6, c + 7, 2 * c + 20, 2 * c + 21]
        return loft(rings, shaded(m), name, sharp=sharp, values=[self.shade_ring(L) for L in Ls])

    def outline_points(self, inset=0.0, n=700):
        """The outline (x, L) all round, or a line `inset` mm inside it (loops at the corners cut away)."""
        Ls = self.row_positions()
        right = [(self.w(L), L) for L in Ls]
        pts = right + [(-x, L) for x, L in reversed(right[1:-1])]
        if not inset:
            return pts
        out = []
        N = len(pts)
        for i in range(N):
            ax, aL = pts[i - 1]
            bx, bL = pts[(i + 1) % N]
            tx, tL = bx - ax, bL - aL
            ln = math.hypot(tx, tL) or 1
            # (inward: the outline runs anticlockwise from the bottom up the right side)
            nx, nL = -tL / ln, tx / ln
            out.append((pts[i][0] + nx * inset, pts[i][1] + nL * inset))
        keep = []
        for p in out:
            dmin = min((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 for q in pts[::3])
            if dmin > (inset * 0.8) ** 2:
                keep.append(p)
        return keep

    def purfling(self, m, inset=4.0, r=0.65):
        pts = self.outline_points(inset)
        path = [tuple(self.on_top(x, L, -r * 0.35)) for x, L in pts] + [tuple(self.on_top(*pts[0], -r * 0.35))]
        o = tube(path, r * self.k, m, name='purfling', resolution=2)
        o.data.bevel_resolution = 2
        return o

    def f_hole(self, spine, widths, eyes, m, side=-1):
        """An f-hole on the arching: its stroke along `spine` ((x, L) on the bass side), its eyes round."""
        sx = -1 if side > 0 else 1
        pts = [tuple(self.on_top(sx * x, L)) for x, L in spine]
        ribbon(pts, [w * self.k for w in widths], lambda p: self.normal(*self.local(p)), m, lift=0.25 * self.k, name='f-hole')
        for (x, L, r) in eyes:
            disc_on(self.on_top(sx * x, L, 0.3), self.normal(sx * x, L), r * self.k, m, name='f-eye')


def bow(base, up, hair_side, length=750.0, k=0.001, heft=1.0, stick_r=(4.3, 2.65), name='bow', camber_mm=8.5):
    """A bow standing on its button: `up` along it, the hair on `hair_side`. Its stick bends toward the hair
    in the middle (the camber); its frog under the stick at the bottom holds the hair's ribbon, which runs
    straight to the head at the top, its face under a white tip plate."""
    a = Vector(up).normalized()
    h = Vector(hair_side)
    h = (h - a * h.dot(a)).normalized()
    t = a.cross(h)
    O = Vector(base)
    s = length / 750.0
    g = heft

    def B(u, d, w=0.0):
        return O + a * (u * s * k) + h * (d * g * s * k) + t * (w * g * s * k)

    def flat(pts):
        return [(u * s * k, d * g * s * k) for u, d in pts]

    def th(x):
        return x * g * s * k

    stick = mat('stick', srgb('#3a1307'), rough=0.32, coat=0.45)
    head_m = mat('head', srgb('#3a1307'), rough=0.38, coat=0.15)
    ebony = mat('frog', srgb('#0c0a09'), rough=0.3, coat=0.4)
    silver = mat('bow silver', srgb('#d4d4d0'), metallic=1.0, rough=0.2)
    hair = mat('hair', srgb('#ddd5c2'), rough=0.7)
    pearl = mat('eye', srgb('#e8e4dc'), rough=0.2, coat=0.6)
    leather = mat('grip', srgb('#2a1a10'), rough=0.7)
    # the stick, its camber deepest a little past the middle
    us = [20 + 722 * i / 40 for i in range(41)]
    camber = lambda u: camber_mm * math.sin(math.pi * min(max((u - 20) / 722, 0), 1) ** 1.15)
    radius = lambda u: stick_r[0] if u < 140 else stick_r[0] + (stick_r[1] - stick_r[0]) * (u - 140) / 600
    tube([tuple(B(u, camber(u))) for u in us], 1.0, stick, taper=[th(radius(u)) for u in us], name=name + ' stick')
    # the button, the grip and its winding
    for u0, u1, r, m in ((0, 4, 4.5, silver), (4, 16, 4.5, ebony), (16, 19, 4.5, silver), (82, 97, 4.9, leather), (97, 136, 4.55, silver)):
        rod(tuple(B(u0, 0)), tuple(B(u1, 0)), th(r), m)
    # the frog: its block under the stick, the ferrule where the hair leaves it, its eye
    frog = [(24, -1.0), (80, -1.0), (82, 8), (82, 19.5), (34, 19.5), (27, 15), (24, 8)]
    slab(flat(frog), O, a, h, th(12.5), ebony, name + ' frog', bevel=th(1.2))
    slab(flat(((79, 9), (85, 9), (85, 20.2), (79, 20.2))), O, a, h, th(13.0), silver, name + ' ferrule', bevel=th(0.6))
    slab(flat(((30, 18.8), (80, 18.8), (80, 20.6), (30, 20.6))), O, a, h, th(12.8), silver, name + ' slide', bevel=th(0.4))
    for side in (-1, 1):
        disc_on(B(53, 10.5, side * 6.4), t * side, th(3.0), pearl, name + ' eye')
        disc_on(B(53, 10.5, side * 6.38), t * side, th(3.8), silver, name + ' eye ring')
    # the head and its tip plate
    head = [(700, -2.6), (722, -2.7), (738, -2.7), (746, -2.2), (750, -0.6), (751, 2.5), (748, 9), (744, 16), (739, 22),
            (736.5, 23.2), (733.5, 22.4), (731.5, 18.5), (729.5, 13.5), (726.5, 8.5), (722, 5.0), (715, 3.2), (706, 2.6), (700, 2.4)]
    slab(flat(head), O, a, h, th(6.2), head_m, name + ' head', bevel=th(0.9))
    plate = [(749.5, -1.0), (752.6, 2.6), (749.6, 9.6), (745.5, 16.6), (740.2, 23.2), (736.2, 24.6), (735, 23.5), (739, 22), (744, 16), (748, 9), (751, 2.5)]
    slab(flat(plate), O, a, h, th(6.4), mat('tip', srgb('#e6e1d6'), rough=0.35), name + ' tip')
    # the hair: a flat ribbon from the ferrule to the head
    hw = 5.0
    rings = []
    for u, d in ((84, 16.5), (728, 19.5)):
        rings.append([B(u, d - 0.5, -hw), B(u, d - 0.5, hw), B(u, d + 0.5, hw), B(u, d + 0.5, -hw)])
    loft(rings, hair, name + ' hair')


def scroll(at, Le, Fe, r0, m, q=0.6, turns=2.45, phi0=225.0, hw=None, boss=(3.6, 20.8), k=0.001, steps=150):
    """A scroll: a ribbon wound in toward its eye (at Le, Fe), each turn inside the last and wider than it,
    so its sides step out to the eyes. It leaves the pegbox's back, goes up over the top and down the front
    (the throat), then curls under and in."""
    rings = []
    for i in range(steps + 1):
        tau = turns * i / steps
        phi = R(phi0 - 360 * tau)
        ro = r0 * q ** tau
        ri = ro * q
        w = hw(tau)
        wi = hw(tau + 0.7)
        f = min(1.4, (ro - ri) / 3)
        sec = []
        # (its sides slope in from the inner turn's width to its own, so the volute winds down smoothly to the eye)
        for (cr, cx, a0) in ((ro - f, w - f, 0), (ri + f, wi - f, 90), (ri + f, -wi + f, 180), (ro - f, -w + f, 270)):
            for da in (0, 45, 90):
                aa = R(a0 + da)
                sec.append((cr + f * math.cos(aa), cx + f * math.sin(aa)))
        rings.append([at(x, Le + rho * math.sin(phi), Fe + rho * math.cos(phi)) for rho, x in sec])
    loft(rings, m, 'scroll')
    cyl(boss[0] * k, 2 * boss[1] * k, at(0, Le, Fe), (0, R(90), 0), m, verts=48)


def violin():
    """A violin upright and front-on, its bow standing beside it: laid out from a measured front view of a
    real one (in that picture's pixels, PX millimetres each: its body 356 mm long). Its G string is on our
    left, the chinrest on that side of the tailpiece, four fine tuners on the tailpiece, two pegs a side."""
    PX, YB, XC = 0.6617, 908.5, 218.0

    def L_(py):
        return (YB - py) * PX

    edge_px = [(908.5, 0), (907.5, 28), (906.5, 42), (905.5, 55), (904, 65), (902, 70), (898, 82), (890, 102), (882, 113),
               (875, 122), (866, 131), (858, 137), (850, 140), (840, 145), (832, 149.5), (822, 152), (812, 154.5),
               (802, 156), (790, 156.5), (775, 155), (760, 153.5), (750, 151), (740, 147.5), (730, 143.5), (720, 139.5),
               (712, 135.5), (704, 135), (696, 137.5), (690, 141.5), (686, 140.5), (682, 138), (680.5, 113), (678, 108.5),
               (672, 102.5), (664, 97), (654, 92.5), (644, 89), (634, 87), (624, 84.5), (610, 84), (592, 84.5), (580, 86.5),
               (572, 89), (566, 93.5), (563.5, 100), (561, 122), (554, 122), (546, 117.5), (538, 115), (530, 115.5),
               (518, 118), (505, 121), (492, 123.5), (478, 125.5), (460, 125.5), (445, 123), (430, 118), (415, 110),
               (403, 101), (395, 92), (387, 82), (379, 64), (375, 52), (372, 42), (371, 32), (370.5, 0)]
    outline_mm = [(L_(py), w * PX) for py, w in edge_px]
    BODY = 356.0
    Z0, X0 = 0.07, -0.085
    fid = Fiddle(outline_mm, BODY, rib=31.0, edge=3.6, over=2.6, arch_top=12.0, arch_back=11.5, origin=(X0, 0.0, Z0))
    at = fid.at
    k = fid.k
    # (a deep orange-brown varnish; the spruce's grain only just showing through it)
    varnish = I.wood('violin', '#58200a', '#4a1a07', scale=30, axis='Z', coat=0.9, rough=0.22)
    # (the pegbox and scroll a little less glossy: flat faces turned up would mirror the lights overhead)
    head_varnish = I.wood('violin head', '#58200a', '#4a1a07', scale=30, axis='Z', coat=0.0, rough=0.42)
    head_varnish.node_tree.nodes['Principled BSDF'].inputs['Specular IOR Level'].default_value = 0.25
    ebony = mat('ebony', srgb('#0c0a09'), rough=0.33, coat=0.35)
    peg_m = mat('pegs', srgb('#0a0908'), rough=0.42, coat=0.0, spec=0.3)
    satin = mat('fingerboard', srgb('#0b0a09'), rough=0.55, coat=0.0, spec=0.08)
    hole = mat('f-hole', srgb('#0a0403'), rough=0.9, spec=0.1)
    fid.build(varnish, 'violin body')
    fid.purfling(mat('purfling', srgb('#1c0f08'), rough=0.45), inset=4.0, r=0.6)
    # the f-holes, measured on the bass side; mirrored on the treble
    spine = [(-24.4, 193.4), (-25.6, 198.2), (-28.5, 200.2), (-32.6, 197.5), (-35.9, 189.2), (-38.8, 177.7), (-40.9, 167.7),
             (-42.6, 156.2), (-44.2, 146.2), (-46.7, 138.8), (-50.0, 134.6), (-54.1, 134.0), (-57.5, 136.2)]
    widths = [2.4, 2.6, 2.8, 3.2, 4.2, 5.0, 5.4, 5.2, 4.6, 3.9, 3.4, 3.0, 2.6]
    for side in (-1, 1):
        fid.f_hole(spine, widths, [(-24.4, 193.4, 3.4), (-59.1, 140.4, 3.9)], hole, side=side)
    # the line of the fingerboard: 27 mm over the arching at the bridge, 6.5 mm of neck over the edge at the body
    L_BR, L_NUT, L_FB = 163.0, 486.0, 216.0
    Fa = fid.top(0, L_BR)
    fb_w = lambda L: 24.0 + (L_NUT - L) / (L_NUT - L_FB) * 18.5
    crown = lambda L, x: 42.0 - math.sqrt(42.0 ** 2 - x ** 2)
    F356 = fid.rib / 2 + fid.edge + 6.5 + 5.0 + crown(0, fb_w(BODY) / 2)
    slope = (Fa + 27.0 - F356) / (BODY - L_BR)
    Ffb = lambda L: F356 + (BODY - L) * slope

    def fb_ring(L):
        w = fb_w(L) / 2
        pts = [(x, Ffb(L) - crown(L, x)) for x in [w * (-1 + 2 * i / 12) for i in range(13)]]
        under = Ffb(L) - crown(L, w) - 5.0
        return [at(x, L, F) for x, F in pts[::-1]] + [at(-w, L, under), at(w, L, under)]

    loft([fb_ring(L_FB + (L_NUT + 1 - L_FB) * i / 30) for i in range(31)], satin, 'fingerboard', sharp=(0, 12, 13, 14))

    # the neck under it, deepening into its heel at the body
    def neck_ring(L):
        w = fb_w(L) / 2 - 0.8
        front = Ffb(L) - crown(L, fb_w(L) / 2) - 5.0
        d = 13.0 + (L_NUT - L) / (L_NUT - 380) * 2.0 if L >= 380 else 15.0 + 31.0 * ((380 - L) / 30) ** 1.6
        return [at(w * math.cos(R(a)), L, front - d * math.sin(R(a))) for a in range(0, 181, 12)]

    loft([neck_ring(350 + (L_NUT + 2 - 350) * i / 40) for i in range(41)], varnish, 'neck')
    # the nut, the pegbox (its back deepening into the scroll) and its opening, the scroll
    nut_top = Ffb(L_NUT) + 0.9
    box((24.4 * k, 6.5 * k, 4.0 * k), at(0, L_NUT + 2.0, nut_top - 2.0), m=ebony, bevel=0.6 * k)
    pf = lambda L: Ffb(L) - 1.5

    def pegbox_ring(L):
        t = (L - L_NUT) / 64
        w = 13.2 - 2.4 * t
        d = 21.0 - 2.0 * t + 9.0 * max(0.0, (t - 0.65) / 0.35) ** 2
        f = pf(L)
        return [at(x, L, F) for x, F in ((w, f), (w, f - d + 4), (w - 4, f - d), (-w + 4, f - d), (-w, f - d + 4), (-w, f))]

    loft([pegbox_ring(L_NUT + 2 + 64 * i / 12) for i in range(13)], head_varnish, 'pegbox', sharp=(0, 5))
    slot = [at(x, L, pf(L) + 0.25) for x, L in ((-6.8, L_NUT + 6), (6.8, L_NUT + 6), (6.2, L_NUT + 60), (-6.2, L_NUT + 60))]
    me = bpy.data.meshes.new('slot')
    me.from_pydata([tuple(p) for p in slot], [], [(0, 1, 2, 3)])
    so = bpy.data.objects.new('slot', me)
    bpy.context.collection.objects.link(so)
    so.data.materials.append(mat('pegbox inside', srgb('#060302'), rough=1.0, spec=0.0))
    hw = lambda tau: 10.0 - 2.8 * min(tau / 0.35, 1.0) + (5.2 * (tau - 0.35) if tau > 0.35 else 0.0)
    scroll(at, 558.0, Ffb(L_NUT) - 26.0, 20.0, head_varnish, hw=hw, boss=(3.4, 20.6))
    # the pegs: G and D on our left, E and A on our right, their heads turned a little this way and that
    for L, side, turn in ((L_(157), -1, 18), (L_(138), 1, -12), (L_(117), -1, -20), (L_(102), 1, 15)):
        Fc = pf(L) - 10.0
        rod(tuple(at(-side * 8, L, Fc)), tuple(at(side * 18, L, Fc)), 3.3 * k, peg_m)
        cyl(4.8 * k, 2.6 * k, at(side * 14.4, L, Fc), (0, R(90), 0), peg_m, verts=32)
        cyl(4.0 * k, 1.4 * k, at(side * 17.6, L, Fc), (0, R(90), 0), peg_m, verts=32)
        # (its head a flat thumb-piece, wider at its outer end)
        tw = R(turn)
        ay = Vector((0, -math.sin(tw), math.cos(tw)))
        slab([(side * u * k, v * k) for u, v in ((0, -4.2), (6, -6.4), (13, -8.2), (17.2, -7.4), (18.6, -4), (18.8, 0), (18.6, 4),
                                                (17.2, 7.4), (13, 8.2), (6, 6.4), (0, 4.2))],
             at(side * 18.0, L, Fc), (1, 0, 0), ay, 5.6 * k, peg_m, 'peg', bevel=2.0 * k)
        sphere(1.6 * k, at(side * 37.2, L, Fc), peg_m)
    # the bridge on the arching, the tailpiece and its fine tuners, the saddle, the end button, the chinrest
    maple = mat('bridge', srgb('#dcc08e'), rough=0.55)
    top_arc = lambda x: Fa + 33.0 - x * x / 92.0 - 0.03 * x
    bridge = [(-20.5, fid.top(-20.5, L_BR) - 0.5), (-12.5, fid.top(-12.5, L_BR) - 0.5), (-8, Fa + 5.5), (0, Fa + 7.5),
              (8, Fa + 5.5), (12.5, fid.top(12.5, L_BR) - 0.5), (20.5, fid.top(20.5, L_BR) - 0.5), (19.5, Fa + 6),
              (16.0, Fa + 10.5), (15.0, Fa + 14.0), (18.0, Fa + 18.0), (19.0, Fa + 23.0), (17.5, top_arc(17.5))]
    bridge += [(x, top_arc(x)) for x in (12, 6, 0, -6, -12)] + [(-17.5, top_arc(-17.5)), (-19.0, Fa + 23.0), (-18.0, Fa + 18.0),
                                                              (-15.0, Fa + 14.0), (-16.0, Fa + 10.5), (-19.5, Fa + 6)]
    slab([(x * k, F * k) for x, F in bridge], at(0, L_BR, 0), (1, 0, 0), (0, -1, 0), 2.4 * k, maple, 'bridge', bevel=0.4 * k)

    def tail_hw(L):
        t = (L - 8) / 108
        w = 8.5 + 12.25 * t - 1.6 * math.sin(math.pi * t)
        if L > 112:
            w *= math.sqrt(max(1 - ((L - 112) / 4.0) ** 2, 0.02))
        return w

    tail_lift = lambda L: fid.top(0, L) + 2.5 + 4.5 * (L - 8) / 108
    tail_th = lambda L: 4.0 + 2.0 * (L - 8) / 108

    def tail_ring(L):
        w, F0, th = tail_hw(L), tail_lift(L), tail_th(L)
        top = [(w * c, F0 + th - 1.4 * c * c) for c in [-1 + 2 * i / 10 for i in range(11)]]
        return [at(x, L, F) for x, F in top[::-1]] + [at(-w, L, F0), at(w, L, F0)]

    loft([tail_ring(8 + 108 * i / 40) for i in range(41)], ebony, 'tailpiece', sharp=(0, 10, 11, 12))
    brass = I.brass_mat()
    nickel = mat('nickel', srgb('#c9c9c6'), metallic=1.0, rough=0.22)
    tail_x = [-15.0, -5.2, 5.2, 15.0]
    for x in tail_x:
        Ft = tail_lift(96) + tail_th(96) - 1.4 * (x / tail_hw(96)) ** 2
        box((5.0 * k, 2.4 * k, 13.0 * k), at(x, 96, Ft + 1.0), m=nickel, bevel=0.8 * k)
        cyl(1.3 * k, 6.0 * k, at(x, 92, Ft + 4.0), (R(90), 0, 0), nickel, verts=16)
        cyl(2.9 * k, 2.4 * k, at(x, 92, Ft + 7.6), (R(90), 0, 0), brass, verts=24)
    box((32 * k, 4 * k, 4.5 * k), at(0, 1.6, fid.top(0, 1.6) + 1.5), m=ebony, bevel=0.8 * k)
    tube([tuple(at(0, 1.5, fid.top(0, 1.5) + 4.0)), tuple(at(0, 5, tail_lift(8) + 1.5)), tuple(at(0, 10, tail_lift(10) + 1.0))],
         1.2 * k, mat('tailgut', srgb('#1a1a1a'), rough=0.6), name='tailgut')
    rod(tuple(at(0, 0.5, 0)), tuple(at(0, -4.0, 0)), 3.2 * k, ebony)
    sphere(4.4 * k, at(0, -4.6, 0), ebony)
    sphere(1.9 * k, at(0, -8.6, 0), ebony)
    # (the chinrest: a dished cup on the bass side, over the edge, as the photo has it)
    chin_px = [(90, 878), (95, 855), (112, 839), (150, 831), (200, 829), (240, 829), (251, 839), (249, 860), (237, 880),
               (215, 893), (180, 902), (140, 905), (106, 902), (93, 892)]
    tilt = math.atan2(5.5, 55.0)
    slab([((px - XC) * PX * k, L_(py) * k / math.cos(tilt)) for px, py in chin_px],
         at(0, 0, 23.6), (1, 0, 0), (0, -math.sin(tilt), math.cos(tilt)), 7.5 * k,
         mat('chinrest', srgb('#111111'), rough=0.42, coat=0.25), 'chinrest', bevel=2.8 * k)
    # the strings: G, D, A, E from our left, from the fine tuners over the bridge to the nut and into the pegbox
    steel = mat('strings', srgb('#d8d6d0'), metallic=1.0, rough=0.28)
    wound = mat('wound', srgb('#b8b6b2'), metallic=1.0, rough=0.35)
    radii = [0.5, 0.45, 0.4, 0.32]
    nut_x = [-8.3, -2.8, 2.8, 8.3]
    peg_L = [L_(157), L_(117), L_(102), L_(138)]
    for i in range(4):
        xb = [-16.6, -5.5, 5.5, 16.6][i]
        m = wound if i < 2 else steel
        Ft = tail_lift(102) + tail_th(102) + 1.2
        p_tail = at(tail_x[i], 102, Ft)
        p_br = at(xb, L_BR, top_arc(xb) + radii[i])
        p_nut = at(nut_x[i], L_NUT + 2, nut_top + radii[i])
        rod(tuple(p_tail), tuple(p_br), radii[i] * k, m)
        rod(tuple(p_br), tuple(p_nut), radii[i] * k, m)
        rod(tuple(p_nut), tuple(at(nut_x[i] * 0.8, peg_L[i], pf(peg_L[i]) - 6.0)), radii[i] * k, m)
        rod(tuple(at(tail_x[i], 103, Ft)), tuple(at(tail_x[i] + (xb - tail_x[i]) * 0.1, 109.5, Ft + 1.0)), (radii[i] + 0.35) * k,
            mat(f'silk{i}', srgb(['#7a2a1e', '#2e5a3a', '#c89a2a', '#3a3a6a'][i]), rough=0.7))
    # the bow beside it, leaning in toward the scroll, its hair toward the violin
    lean = R(19)
    bow((X0 + 0.37, 0.02, 0.004), (-math.sin(lean), 0.0, math.cos(lean)), (-math.cos(lean), -0.3, -math.sin(lean)), name='bow')
    area('soft', (0.25, -1.4, 1.6), (0, 0, 0.4), 200, 1.3)
    # (a broad softbox low at the front left, for the varnish's highlights along the arching)
    area('gloss', (-1.1, -2.2, 1.0), (X0, 0, 0.36), 120, 1.0)
    studio((0, 0, 0.38), key=380, fill=120, rim=500, spread=0.62)
    camera((0.52, -2.85, 0.6), (0.02, 0.0, 0.358), lens=70)


def cello():
    """A cello upright on its endpin, front-on, its bow beside it: laid out from a measured front view of a
    real one (in that picture's pixels, PX millimetres each: its body 755 mm long). Built as the violin and
    the double bass are: an arched, purfled body with corners and C-bouts, f-holes on the arching, a
    fingerboard ending well short of the bridge, a cut bridge, a tailpiece with four fine tuners, a scroll
    and pegbox with two pegs a side. Its C string is on our left."""
    PX, YB = 2.163, 561.5

    def L_(py):
        return (YB - py) * PX

    edge_px = [(561.6, 0), (561.3, 12), (560, 28), (558, 41), (555, 51.5), (552, 59), (549, 65), (543, 74.5), (537, 81),
               (531, 86), (525, 90.5), (519, 93.5), (513, 96), (507, 98), (501, 99), (495, 100), (480, 100), (474, 100),
               (468, 99), (462, 97.5), (456, 96), (450, 94), (444, 92), (438, 90), (432, 87), (426, 85), (420, 82.5),
               (417, 83.5), (414, 85), (411, 87), (408, 82), (406.5, 73), (405, 66.5), (402, 64), (399, 62), (393, 59.5),
               (387, 57.5), (381, 56), (375, 55), (369, 54.5), (360, 54), (351, 54), (345, 55), (342, 56), (339, 58),
               (337, 62), (335, 70), (333, 75), (330, 73), (327, 71), (324, 70.5), (321, 70), (318, 70.5), (312, 72.5),
               (306, 75), (300, 76.5), (294, 78), (288, 79), (282, 80), (276, 81), (270, 81), (264, 80), (258, 78.5),
               (252, 76.5), (246, 73.5), (240, 70), (234, 65), (228, 58.5), (222, 49.5), (219, 42), (216, 33), (214.5, 27),
               (213, 19.5), (212.5, 0)]
    outline_mm = [(L_(py), w * PX) for py, w in edge_px]
    BODY = L_(212.5)
    Z0, X0 = 0.245, -0.07
    fid = Fiddle(outline_mm, BODY, rib=120.0, edge=4.6, over=3.5, arch_top=21.0, arch_back=19.0, origin=(X0, 0.0, Z0),
                 rows=600, channel=12.0)
    at, k = fid.at, fid.k
    varnish = I.wood('cello', '#58200a', '#4a1a07', scale=22, axis='Z', coat=0.9, rough=0.22)
    head_varnish = I.wood('cello head', '#58200a', '#4a1a07', scale=22, axis='Z', coat=0.0, rough=0.42)
    head_varnish.node_tree.nodes['Principled BSDF'].inputs['Specular IOR Level'].default_value = 0.25
    ebony = mat('ebony', srgb('#0c0a09'), rough=0.33, coat=0.35)
    peg_m = mat('pegs', srgb('#0a0908'), rough=0.42, coat=0.0, spec=0.3)
    satin = mat('fingerboard', srgb('#0b0a09'), rough=0.55, coat=0.0, spec=0.08)
    hole = mat('f-hole', srgb('#0a0403'), rough=0.9, spec=0.1)
    fid.build(varnish, 'cello body')
    fid.purfling(mat('purfling', srgb('#1c0f08'), rough=0.45), inset=5.5, r=0.85)
    # the f-holes: the violin's shape, laid between the eyes measured on this one's bass side
    v_spine = [(-24.4, 193.4), (-25.6, 198.2), (-28.5, 200.2), (-32.6, 197.5), (-35.9, 189.2), (-38.8, 177.7), (-40.9, 167.7),
               (-42.6, 156.2), (-44.2, 146.2), (-46.7, 138.8), (-50.0, 134.6), (-54.1, 134.0), (-57.5, 136.2)]
    UE, LE = (-59.5, 418.0), (-128.0, 306.0)
    sxf, sLf = (LE[0] - UE[0]) / (-59.1 + 24.4), (LE[1] - UE[1]) / (140.4 - 193.4)
    spine = [(UE[0] + (x + 24.4) * sxf, UE[1] + (L - 193.4) * sLf) for x, L in v_spine]
    widths = [w * 1.8 for w in (2.4, 2.6, 2.8, 3.2, 4.2, 5.0, 5.4, 5.2, 4.6, 3.9, 3.4, 3.0, 2.6)]
    for side in (-1, 1):
        fid.f_hole(spine, widths, [(UE[0], UE[1], 6.6), (LE[0] + 0.5, LE[1], 7.6)], hole, side=side)
    # the line of the fingerboard: 82 mm over the arching at the bridge, 20 mm of neck over the edge at the body
    L_BR, L_NUT, L_FB = L_(399), L_(96), L_(348)
    Fa = fid.top(0, L_BR)
    fb_w = lambda L: 31.0 + (L_NUT - L) / (L_NUT - L_FB) * 31.0
    RC = 62.0
    crown = lambda x: RC - math.sqrt(RC * RC - x * x)
    F_b = fid.rib / 2 + fid.edge + 20.0 + 6.0 + crown(fb_w(BODY) / 2)
    slope = (Fa + 82.0 - F_b) / (BODY - L_BR)
    Ffb = lambda L: F_b + (BODY - L) * slope

    def fb_ring(L):
        w = fb_w(L) / 2
        pts = [(x, Ffb(L) - crown(x)) for x in [w * (-1 + 2 * i / 12) for i in range(13)]]
        under = Ffb(L) - crown(w) - 6.0
        return [at(x, L, F) for x, F in pts[::-1]] + [at(-w, L, under), at(w, L, under)]

    loft([fb_ring(L_FB + (L_NUT + 1 - L_FB) * i / 36) for i in range(37)], satin, 'fingerboard', sharp=(0, 12, 13, 14))

    # the neck under it, deepening into its heel at the body
    def neck_ring(L):
        w = fb_w(L) / 2 - 1.0
        front = Ffb(L) - crown(fb_w(L) / 2) - 6.0
        heel0 = BODY + 45
        if L >= heel0:
            d = 24.0 + (L_NUT - L) / (L_NUT - heel0) * 4.0
        else:
            d = 28.0 + (front - fid.back(0, BODY) - 28.0) * ((heel0 - L) / (heel0 - BODY + 12)) ** 1.6
        return [at(w * math.cos(R(a)), L, front - d * math.sin(R(a))) for a in range(0, 181, 12)]

    loft([neck_ring(BODY - 12 + (L_NUT + 3 - BODY + 12) * i / 44) for i in range(45)], varnish, 'neck')
    # the nut, the pegbox (its back deepening into the scroll) and its opening, the scroll
    nut_top = Ffb(L_NUT) + 1.2
    box((31.5 * k, 9 * k, 5.5 * k), at(0, L_NUT + 3.0, nut_top - 2.8), m=ebony, bevel=0.8 * k)
    pf = lambda L: Ffb(L) - 2.0

    def pegbox_ring(L):
        t = (L - L_NUT) / 98
        w = 20.5 - 3.8 * t
        d = 34.0 - 3.0 * t + 14.0 * max(0.0, (t - 0.65) / 0.35) ** 2
        f = pf(L)
        return [at(x, L, F) for x, F in ((w, f), (w, f - d + 6), (w - 6, f - d), (-w + 6, f - d), (-w, f - d + 6), (-w, f))]

    loft([pegbox_ring(L_NUT + 3 + 98 * i / 12) for i in range(13)], head_varnish, 'pegbox', sharp=(0, 5))
    slot = [at(x, L, pf(L) + 0.3) for x, L in ((-11.0, L_NUT + 9), (11.0, L_NUT + 9), (9.8, L_NUT + 92), (-9.8, L_NUT + 92))]
    me = bpy.data.meshes.new('slot')
    me.from_pydata([tuple(p) for p in slot], [], [(0, 1, 2, 3)])
    so = bpy.data.objects.new('slot', me)
    bpy.context.collection.objects.link(so)
    so.data.materials.append(mat('pegbox inside', srgb('#060302'), rough=1.0, spec=0.0))
    hw = lambda tau: 1.35 * (10.0 - 2.8 * min(tau / 0.35, 1.0) + (5.2 * (tau - 0.35) if tau > 0.35 else 0.0))
    scroll(at, L_NUT + 112.0, Ffb(L_NUT) - 38.0, 28.0, head_varnish, hw=hw, boss=(4.6, 27.8))
    # the pegs: C and G on our left, A and D on our right, their heads turned a little this way and that
    for L, side, turn in ((L_(83), -1, 16), (L_(75), 1, -12), (L_(67), -1, -18), (L_(64), 1, 14)):
        Fc = pf(L) - 16.0
        # (their shafts reach well out, as the picture has them, the heads about 70 mm either side)
        rod(tuple(at(-side * 12, L, Fc)), tuple(at(side * 52, L, Fc)), 4.4 * k, peg_m)
        cyl(6.8 * k, 3.6 * k, at(side * 21.0, L, Fc), (0, R(90), 0), peg_m, verts=32)
        cyl(5.8 * k, 2.4 * k, at(side * 50.5, L, Fc), (0, R(90), 0), peg_m, verts=32)
        tw = R(turn)
        ay = Vector((0, -math.sin(tw), math.cos(tw)))
        slab([(side * u * 1.42 * k, v * 1.42 * k) for u, v in ((0, -4.2), (6, -6.4), (13, -8.2), (17.2, -7.4), (18.6, -4), (18.8, 0),
                                                              (18.6, 4), (17.2, 7.4), (13, 8.2), (6, 6.4), (0, 4.2))],
             at(side * 51.0, L, Fc), (1, 0, 0), ay, 7.8 * k, peg_m, 'peg', bevel=2.8 * k)
        sphere(2.2 * k, at(side * 78.5, L, Fc), peg_m)
    # the bridge on the arching, the tailpiece and its fine tuners, the saddle, the endpin
    maple = mat('bridge', srgb('#dcc08e'), rough=0.55)
    top_arc = lambda x: Fa + 90.0 - x * x / 150.0 - 0.05 * x
    bridge = [(-46, fid.top(-46, L_BR) - 0.8), (-28, fid.top(-28, L_BR) - 0.8), (-20, Fa + 14), (0, Fa + 19),
              (20, Fa + 14), (28, fid.top(28, L_BR) - 0.8), (46, fid.top(46, L_BR) - 0.8), (43, Fa + 14), (35, Fa + 26),
              (32, Fa + 36), (39, Fa + 48), (42, Fa + 62), (39, top_arc(39))]
    bridge += [(x, top_arc(x)) for x in (26, 13, 0, -13, -26)] + [(-39, top_arc(-39)), (-42, Fa + 62), (-39, Fa + 48),
                                                                (-32, Fa + 36), (-35, Fa + 26), (-43, Fa + 14)]
    slab([(x * k, F * k) for x, F in bridge], at(0, L_BR, 0), (1, 0, 0), (0, -1, 0), 4.4 * k, maple, 'bridge', bevel=0.8 * k)
    L_TP0, L_TP1 = 12.0, L_(450)

    def tail_hw(L):
        t = (L - L_TP0) / (L_TP1 - L_TP0)
        w = 14.0 + 17.5 * t - 3.2 * math.sin(math.pi * t)
        if L > L_TP1 - 7:
            w *= math.sqrt(max(1 - ((L - L_TP1 + 7) / 7.5) ** 2, 0.02))
        return w

    tail_lift = lambda L: fid.top(0, L) + 4.0 + 10.0 * (L - L_TP0) / (L_TP1 - L_TP0)
    tail_th = lambda L: 6.5 + 3.0 * (L - L_TP0) / (L_TP1 - L_TP0)

    def tail_ring(L):
        w, F0, th = tail_hw(L), tail_lift(L), tail_th(L)
        top = [(w * c, F0 + th - 2.4 * c * c) for c in [-1 + 2 * i / 10 for i in range(11)]]
        return [at(x, L, F) for x, F in top[::-1]] + [at(-w, L, F0), at(w, L, F0)]

    loft([tail_ring(L_TP0 + (L_TP1 - L_TP0) * i / 40) for i in range(41)], ebony, 'tailpiece', sharp=(0, 10, 11, 12))
    brass = I.brass_mat()
    nickel = mat('nickel', srgb('#c9c9c6'), metallic=1.0, rough=0.22)
    L_FT = L_TP1 - 20
    tail_x = [-22.0, -7.4, 7.4, 22.0]
    for x in tail_x:
        Ft = tail_lift(L_FT) + tail_th(L_FT) - 2.4 * (x / tail_hw(L_FT)) ** 2
        box((7.0 * k, 3.4 * k, 20.0 * k), at(x, L_FT, Ft + 1.4), m=nickel, bevel=1.1 * k)
        cyl(1.9 * k, 8.5 * k, at(x, L_FT - 6, Ft + 5.5), (R(90), 0, 0), nickel, verts=16)
        cyl(4.0 * k, 3.2 * k, at(x, L_FT - 6, Ft + 10.6), (R(90), 0, 0), brass, verts=24)
    box((46 * k, 6 * k, 6.5 * k), at(0, 2.4, fid.top(0, 2.4) + 2.0), m=ebony, bevel=1.1 * k)
    tube([tuple(at(0, 2.2, fid.top(0, 2.2) + 5.5)), tuple(at(0, 7, tail_lift(10) + 2.0)), tuple(at(0, L_TP0 + 4, tail_lift(L_TP0 + 4) + 1.4))],
         1.8 * k, mat('tailgut', srgb('#1a1a1a'), rough=0.6), name='tailgut')
    lathe([(17 * k, 0), (17 * k, 4 * k), (12 * k, 10 * k), (8 * k, 18 * k), (6 * k, 21 * k)], ebony,
          loc=at(0, 1.5, 0), rot=(R(180), 0, 0), name='endpin socket')
    endpin = mat('endpin', srgb('#d8d8d4'), metallic=1.0, rough=0.2)
    rod(tuple(at(0, -20, 0)), (X0, 0.0, 0.02), 4.0 * k, endpin)
    cyl(7.5 * k, 20 * k, (X0, 0.0, 0.01), m=mat('rubber', srgb('#151515'), rough=0.8), verts=32)
    # the strings: C, G, D, A from our left, from the fine tuners over the bridge to the nut and into the pegbox
    steel = mat('strings', srgb('#d8d6d0'), metallic=1.0, rough=0.28)
    wound = mat('wound', srgb('#b8b6b2'), metallic=1.0, rough=0.35)
    radii = [0.85, 0.72, 0.6, 0.5]
    nut_x = [-11.3, -3.8, 3.8, 11.3]
    peg_L = [L_(83), L_(67), L_(64), L_(75)]
    silk = ['#7a2a1e', '#2e5a3a', '#c89a2a', '#3a3a6a']
    for i in range(4):
        xb = (-22.5, -7.5, 7.5, 22.5)[i]
        m = wound if i < 3 else steel
        Ft = tail_lift(L_FT + 6) + tail_th(L_FT + 6) + 1.6
        p_tail = at(tail_x[i], L_FT + 6, Ft)
        p_br = at(xb, L_BR, top_arc(xb) + radii[i])
        p_nut = at(nut_x[i], L_NUT + 3, nut_top + radii[i])
        rod(tuple(p_tail), tuple(p_br), radii[i] * k, m)
        rod(tuple(p_br), tuple(p_nut), radii[i] * k, m)
        rod(tuple(p_nut), tuple(at(nut_x[i] * 0.8, peg_L[i], pf(peg_L[i]) - 9.0)), radii[i] * k, m)
        rod(tuple(at(tail_x[i], L_FT + 7, Ft)), tuple(at(tail_x[i] + (xb - tail_x[i]) * 0.08, L_FT + 19, Ft + 1.6)),
            (radii[i] + 0.55) * k, mat(f'silk{i}', srgb(silk[i]), rough=0.7))
    # the bow beside it, standing on its button, leaning in toward the cello
    bow((X0 + 0.34, -0.05, 0.004), (-0.12, 0.0, 1.0), (-1.0, -0.38, 0.12), length=730.0, heft=1.2, stick_r=(4.4, 2.8),
        camber_mm=9.5, name='cello bow')
    area('soft', (0.45, -2.6, 2.7), (0, 0, 0.7), 330, 2.2)
    # (a broad softbox low at the front left, for the varnish's highlights along the arching)
    area('gloss', (-1.75, -3.5, 1.75), (X0, 0, 0.66), 200, 1.6)
    studio((0, 0, 0.7), key=400, fill=125, rim=510, spread=1.1)
    camera((0.86, -5.55, 1.1), (0.045, 0.0, 0.715), lens=70)


def double_bass():
    """A double bass upright on its endpin, front-on, its bow beside it: laid out from a measured front view
    of a real one (in that picture's pixels, PX millimetres each: its body 1118 mm long, about 1.85 m in
    all). Its shoulders slope into the neck; its back is flat, sloping in toward the neck; its E string is on
    our left; its pegbox, bent back, carries brass machine heads, their keys pointing behind it."""
    PX, YB = 1.06, 1676.0

    def L_(py):
        return (YB - py) * PX

    edge_px = [(1676, 0), (1675, 40), (1672, 78), (1666, 108), (1660, 123.5), (1650, 154), (1640, 179), (1630, 198),
               (1620, 215.5), (1610, 228), (1600, 239.5), (1590, 250), (1580, 259.5), (1570, 269), (1560, 277), (1550, 283),
               (1540, 289.5), (1530, 294.5), (1520, 299), (1510, 303.5), (1500, 307.5), (1490, 310.5), (1480, 314.5),
               (1470, 318), (1460, 319), (1450, 320.5), (1440, 321.5), (1425, 323), (1405, 322.5), (1390, 322), (1380, 321.5),
               (1370, 320), (1360, 319), (1350, 317), (1340, 314.5), (1330, 313), (1320, 310), (1310, 307.5), (1300, 306),
               (1290, 303.5), (1280, 299.5), (1270, 296.5), (1260, 293), (1250, 290.5), (1240, 287), (1230, 284), (1220, 280),
               (1210, 274.5), (1200, 268), (1190, 259.5), (1180, 249), (1175, 243), (1171, 232), (1169, 210), (1164, 206),
               (1160, 204), (1150, 199.5), (1140, 195), (1130, 192.5), (1120, 190.5), (1110, 190), (1100, 188), (1080, 187),
               (1060, 187.5), (1050, 188), (1040, 188.5), (1030, 191.5), (1020, 197.5), (1010, 211.5), (1000, 229), (990, 237.5),
               (980, 241), (965, 243), (950, 242.5), (930, 241.5), (910, 240.5), (900, 239.5), (890, 238.5), (880, 236),
               (870, 234.5), (860, 231), (850, 228.5), (840, 225.5), (830, 220.5), (820, 217.5), (810, 211), (800, 204.5),
               (790, 199.5), (780, 191.5), (770, 184.5), (760, 175.5), (748, 162), (740, 153), (732, 143), (724, 132), (716, 120),
               (708, 108), (700, 96), (692, 84), (684, 73), (676, 63), (668, 55), (660, 49), (650, 42), (640, 37), (630, 33),
               (624, 30), (622, 22), (621, 0)]
    outline_mm = [(L_(py), w * PX) for py, w in edge_px]
    BODY = L_(621)
    RIB = 215.0
    # (the back slopes in toward the neck from about two thirds of the way up, as the side view has it)
    rib_of = lambda L: RIB - 84.0 * max(0.0, (L - 822) / (BODY - 822)) ** 1.2
    mid_of = lambda L: (RIB - rib_of(L)) / 2
    Z0, X0 = 0.16, -0.06
    fid = Fiddle(outline_mm, BODY, rib=RIB, edge=7.0, over=5.0, arch_top=28.0, arch_back=0.0, origin=(X0, 0.0, Z0),
                 rows=760, back_flat=True, rib_of=rib_of, mid_of=mid_of, channel=20.0)
    at, k = fid.at, fid.k
    varnish = I.wood('bass', '#4a1607', '#3d1205', scale=14, axis='Z', coat=0.85, rough=0.24)
    head_varnish = I.wood('bass head', '#4a1607', '#3d1205', scale=14, axis='Z', coat=0.0, rough=0.45)
    head_varnish.node_tree.nodes['Principled BSDF'].inputs['Specular IOR Level'].default_value = 0.25
    satin = mat('fingerboard', srgb('#0b0a09'), rough=0.55, coat=0.0, spec=0.08)
    ebony = mat('ebony', srgb('#0c0a09'), rough=0.35, coat=0.25)
    hole = mat('f-hole', srgb('#0a0403'), rough=0.9, spec=0.1)
    brass = I.brass_mat()
    fid.build(varnish, 'bass body')
    fid.purfling(mat('purfling', srgb('#1c0f08'), rough=0.45), inset=9.0, r=1.3)
    # the f-holes, measured on the bass side
    spine = [(-104, 637), (-104, 650), (-110, 655), (-118, 651), (-125, 630), (-132, 603), (-136, 575), (-139, 547), (-143, 520),
             (-147, 497), (-153, 476), (-161, 459), (-170, 446), (-180, 441), (-188, 446), (-191, 456)]
    widths = [7, 8, 8.5, 9, 11, 14, 16, 17, 17, 16, 14.5, 13, 12, 11, 10, 9]
    for side in (-1, 1):
        fid.f_hole(spine, widths, [(-104, 637, 13.5), (-193, 462, 15.5)], hole, side=side)
    # the fingerboard's line: 140 mm over the arching at the bridge, 30 mm of neck over the edge at the body
    L_BR, L_NUT, L_FB = L_(1167), L_(290), L_(990)
    Fa = fid.top(0, L_BR)
    fb_w = lambda L: 43.0 + (L_NUT - L) / (L_NUT - L_FB) * 45.0
    RC = 95.0
    crown = lambda x: RC - math.sqrt(RC * RC - x * x)
    Ftop = fid.top(0, BODY - 1)
    F_b = Ftop + 30.0 + 12.0 + crown(fb_w(BODY) / 2)
    slope = (Fa + 140.0 - F_b) / (BODY - L_BR)
    Ffb = lambda L: F_b + (BODY - L) * slope

    def fb_ring(L):
        w = fb_w(L) / 2
        pts = [(x, Ffb(L) - crown(x)) for x in [w * (-1 + 2 * i / 14) for i in range(15)]]
        under = Ffb(L) - crown(w) - 12.0
        return [at(x, L, F) for x, F in pts[::-1]] + [at(-w, L, under), at(w, L, under)]

    loft([fb_ring(L_FB + (L_NUT + 2 - L_FB) * i / 40) for i in range(41)], satin, 'fingerboard', sharp=(0, 14, 15, 16))

    def neck_ring(L):
        w = fb_w(L) / 2 - 1.5
        front = Ffb(L) - crown(fb_w(L) / 2) - 12.0
        if L >= 1180:
            d = 38.0 + (L_NUT - L) / (L_NUT - 1180) * 8.0
        else:
            d = 46.0 + (front - fid.back(0, BODY) - 46.0) * ((1180 - L) / (1180 - BODY + 8)) ** 1.5
        return [at(w * math.cos(R(a)), L, front - d * math.sin(R(a))) for a in range(0, 181, 12)]

    loft([neck_ring(BODY - 8 + (L_NUT + 4 - BODY + 8) * i / 50) for i in range(51)], varnish, 'neck')
    nut_top = Ffb(L_NUT) + 1.5
    box((44 * k, 12 * k, 8 * k), at(0, L_NUT + 4, nut_top - 4), m=ebony, bevel=1.5 * k)
    # the pegbox, bent back from the neck, and its scroll
    tilt = R(18)
    dL, dF = math.cos(tilt), -math.sin(tilt)
    nL, nF = -dF, dL
    N_L, N_F = L_NUT + 6, Ffb(L_NUT) - 3

    def PB(x, a, f):
        return at(x, N_L + a * dL + f * nL, N_F + a * dF + f * nF)

    PBL = 228.0

    def pegbox_ring(a):
        t = a / PBL
        w = 31.0 - 6.0 * t
        d = 58.0 - 4.0 * t + 24.0 * max(0.0, (t - 0.65) / 0.35) ** 2
        return [PB(x, a, f) for x, f in ((w, 0), (w, -d + 9), (w - 9, -d), (-w + 9, -d), (-w, -d + 9), (-w, 0))]

    # (its heel: the neck's back flows into the pegbox's)
    loft([pegbox_ring(-6 + (PBL + 6) * i / 18) for i in range(19)], head_varnish, 'pegbox', sharp=(0, 5))
    slot = [PB(x, a, 0.6) for x, a in ((-18, 6), (18, 6), (16, PBL - 12), (-16, PBL - 12))]
    me = bpy.data.meshes.new('slot')
    me.from_pydata([tuple(p) for p in slot], [], [(0, 1, 2, 3)])
    so = bpy.data.objects.new('slot', me)
    bpy.context.collection.objects.link(so)
    so.data.materials.append(mat('pegbox inside', srgb('#060302'), rough=1.0, spec=0.0))
    eye = PB(0, PBL + 22, -62)
    eL, eF = (eye.z - Z0) / k, -(eye.y) / k
    hw = lambda tau: 2.25 * (10.0 - 2.8 * min(tau / 0.35, 1.0) + (5.2 * (tau - 0.35) if tau > 0.35 else 0.0))
    scroll(at, eL, eF, 52.0, head_varnish, phi0=243.0, hw=hw, boss=(8.0, 45.0))
    # the machine heads: a brass plate down each side, two gears on each, their worms out to keys at the
    # back; the rollers across the box between, the strings wound on them
    nickel = mat('roller', srgb('#c8c4bc'), metallic=1.0, rough=0.25)
    rollers = {'E': (-1, 190), 'A': (-1, 100), 'D': (1, 145), 'G': (1, 50)}
    for side in (-1, 1):
        aa = [a for (sd, a) in rollers.values() if sd == side]
        a0, a1 = min(aa) - 26, max(aa) + 26
        wx = side * (31.0 - 6.0 * ((a0 + a1) / 2) / PBL + 1.4)
        plate = [(a0, -6), (a1, -6), (a1 + 4, -14), (a1, -46), (a0, -46), (a0 - 4, -14)]
        o = PB(wx, 0, 0)
        slab([(a * k, f * k) for a, f in plate], o, Vector((0, -dF, dL)), Vector((0, -nF, nL)), 2.5 * k, brass, 'plate', bevel=0.8 * k)
        for a in aa:
            gx = side * (31.0 - 6.0 * a / PBL + 4.5)
            c = PB(gx, a, -24)
            cyl(14 * k, 6.5 * k, c, (0, R(90), 0), brass, verts=40)
            cyl(5.5 * k, 3 * k, PB(gx + side * 4.5, a, -24), (0, R(90), 0), brass, verts=24)
            # (the worm runs back out of the plate, splaying a little outward to its key)
            w0, w1 = PB(gx, a - 13, -40), PB(gx + side * 12, a - 13, -74)
            rod(tuple(w0), tuple(w1), 3.6 * k, brass)
            ax = (w1 - w0).normalized()
            up = (PB(0, 1, 0) - PB(0, 0, 0)).normalized()
            wing = [(0, -5), (8, -7), (20, -14), (30, -12), (34, -4), (34, 4), (30, 12), (20, 14), (8, 7), (0, 5)]
            slab([(u * k, v * k) for u, v in wing], w1, ax, up, 4.5 * k, brass, 'key', bevel=1.4 * k)
            rod(tuple(PB(-31, a, -24)), tuple(PB(31, a, -24)), 6.0 * k, nickel)
            # (seen through the opening: the roller between the cheeks, the string wound on it)
            rod(tuple(PB(-17.5, a, -5.5)), tuple(PB(17.5, a, -5.5)), 6.0 * k, nickel)
    # the bridge on the arching, its height adjusters; the tailpiece, saddle, endpin
    maple = mat('bridge', srgb('#dcc08e'), rough=0.55)
    alu = mat('adjuster', srgb('#cfd2d4'), metallic=1.0, rough=0.3)
    top_arc = lambda x: Fa + 165.0 - x * x / 210.0 - 0.06 * x
    bridge = [(-80, fid.top(-80, L_BR) - 1), (-52, fid.top(-52, L_BR) - 1), (-40, Fa + 22), (-22, Fa + 36), (0, Fa + 40),
              (22, Fa + 36), (40, Fa + 22), (52, fid.top(52, L_BR) - 1), (80, fid.top(80, L_BR) - 1), (74, Fa + 30),
              (60, Fa + 62), (54, Fa + 82), (62, Fa + 96), (70, Fa + 112), (68, Fa + 135), (58, top_arc(58))]
    bridge += [(x, top_arc(x)) for x in (40, 20, 0, -20, -40)] + [(-58, top_arc(-58)), (-68, Fa + 135), (-70, Fa + 112),
                                                                (-62, Fa + 96), (-54, Fa + 82), (-60, Fa + 62), (-74, Fa + 30)]
    slab([(x * k, F * k) for x, F in bridge], at(0, L_BR, 0), (1, 0, 0), (0, -1, 0), 7.0 * k, maple, 'bridge', bevel=1.5 * k)
    for x in (-66, 66):
        cyl(15 * k, 4.5 * k, at(x, L_BR, Fa + 48), (R(90), 0, 0), alu, verts=40)
    L_TP0, L_TP1 = 55.0, L_(1310)

    def tail_hw(L):
        t = (L - L_TP0) / (L_TP1 - L_TP0)
        w = 22.0 + 30.0 * t - 4.0 * math.sin(math.pi * t)
        if L > L_TP1 - 10:
            w *= math.sqrt(max(1 - ((L - L_TP1 + 10) / 10.5) ** 2, 0.02))
        return w

    tail_lift = lambda L: fid.top(0, L) + 6.0 + 22.0 * (L - L_TP0) / (L_TP1 - L_TP0)
    tail_th = lambda L: 9.0 + 5.0 * (L - L_TP0) / (L_TP1 - L_TP0)

    def tail_ring(L):
        w, F0, th = tail_hw(L), tail_lift(L), tail_th(L)
        top = [(w * c, F0 + th - 3.5 * c * c) for c in [-1 + 2 * i / 10 for i in range(11)]]
        return [at(x, L, F) for x, F in top[::-1]] + [at(-w, L, F0), at(w, L, F0)]

    loft([tail_ring(L_TP0 + (L_TP1 - L_TP0) * i / 40) for i in range(41)], ebony, 'tailpiece', sharp=(0, 10, 11, 12))
    box((70 * k, 10 * k, 12 * k), at(0, 4, fid.top(0, 4) + 4), m=ebony, bevel=2 * k)
    steel_wire = mat('tailwire', srgb('#9a9a96'), metallic=1.0, rough=0.35)
    tube([tuple(at(0, 4, fid.top(0, 4) + 10)), tuple(at(0, 30, tail_lift(40) + 2)), tuple(at(0, L_TP0 + 6, tail_lift(L_TP0 + 6) + 3))],
         2.5 * k, steel_wire, name='tail wire')
    # the endpin: its socket, the rod down to the floor, its rubber tip
    lathe([(30 * k, 0), (30 * k, 6 * k), (22 * k, 14 * k), (14 * k, 26 * k), (10 * k, 30 * k)], ebony,
          loc=at(0, 2, mid_of(0)), rot=(R(180), 0, 0), name='endpin socket')
    endpin = mat('endpin', srgb('#d8d8d4'), metallic=1.0, rough=0.2)
    rod(tuple(at(0, -28, 0)), (X0, 0.0, 0.022), 5.0 * k, endpin)
    cyl(9 * k, 24 * k, (X0, 0.0, 0.012), m=mat('rubber', srgb('#151515'), rough=0.8), verts=32)
    # the strings: E, A, D, G from our left, from the tailpiece over the bridge to the nut and the rollers
    steel = mat('strings', srgb('#c8c6c0'), metallic=1.0, rough=0.3)
    silk = mat('silk', srgb('#c89a3a'), rough=0.6)
    radii = [1.5, 1.3, 1.1, 0.95]
    for i, name in enumerate('EADG'):
        xb = (-45.0, -15.0, 15.0, 45.0)[i]
        xt = (-38.0, -12.5, 12.5, 38.0)[i]
        xn = (-15.0, -5.0, 5.0, 15.0)[i]
        Ft = tail_lift(L_TP1 - 14) + tail_th(L_TP1 - 14) + radii[i]
        p_tail = at(xt, L_TP1 - 14, Ft)
        p_br = at(xb, L_BR, top_arc(xb) + radii[i])
        p_nut = at(xn, L_NUT + 4, nut_top + radii[i])
        rod(tuple(p_tail), tuple(p_br), radii[i] * k, steel)
        rod(tuple(p_br), tuple(p_nut), radii[i] * k, steel)
        rod(tuple(p_tail), tuple(at(xt + (xb - xt) * 0.08, L_TP1 + 14, Ft + 2.2)), (radii[i] + 0.8) * k, silk)
        sd, a = rollers[name]
        rod(tuple(p_nut), tuple(PB(xn * 1.4, a, -5.5 + 6.2)), radii[i] * k, steel)
        rod(tuple(PB(xn * 1.4 - 4, a, -5.5)), tuple(PB(xn * 1.4 + 4, a, -5.5)), 7.4 * k, steel)
    # the bow beside it, standing on its button, leaning in toward the bass
    bow((X0 + 0.47, -0.06, 0.004), (-0.13, 0.0, 1.0), (-1.0, -0.4, 0.13), length=712.0, heft=1.45, stick_r=(4.4, 2.9),
        camber_mm=11.0, name='bass bow')
    area('soft', (0.6, -3.5, 3.6), (0, 0, 0.9), 600, 3.0)
    area('gloss', (-2.4, -4.8, 2.4), (X0, 0, 0.9), 420, 2.2)
    studio((0, 0, 0.9), key=420, fill=130, rim=520, spread=1.5)
    camera((1.15, -7.4, 1.45), (0.07, 0.0, 0.93), lens=70)


def sweep(path, section, m, name='sweep', side=(0, -1, 0), caps=True, sharp=(), k=0.001):
    """A long piece along a path (3-D points) with a cross-section (a, b) in millimetres that may change along
    it: `section(i)` gives the outline at the i-th point, a across the path's bend and b along `side`."""
    sd = Vector(side).normalized()
    rings = []
    for i, p in enumerate(path):
        p = Vector(p)
        q0 = Vector(path[max(i - 1, 0)])
        q1 = Vector(path[min(i + 1, len(path) - 1)])
        tng = (q1 - q0).normalized()
        nrm = sd.cross(tng).normalized()
        rings.append([p + (nrm * a + sd * b) * k for a, b in section(i)])
    return loft(rings, m, name, caps=caps, sharp=sharp)


def rounded_rect(ha, hb, r, n=4):
    pts = []
    for (ca, cb, a0) in ((ha - r, hb - r, 0), (-ha + r, hb - r, 90), (-ha + r, -hb + r, 180), (ha - r, -hb + r, 270)):
        for j in range(n + 1):
            a = R(a0 + 90 * j / n)
            pts.append((ca + r * math.cos(a), cb + r * math.sin(a)))
    return pts


def snakeskin(name='skin'):
    """A python skin: pale scales, each edged darker, blotched in brown."""
    m = mat(name, srgb('#a99c80'), rough=0.6)
    nt = m.node_tree
    b = nt.nodes['Principled BSDF']
    tc = nt.nodes.new('ShaderNodeTexCoord')
    vor = nt.nodes.new('ShaderNodeTexVoronoi')
    vor.feature = 'DISTANCE_TO_EDGE'
    vor.inputs['Scale'].default_value = 260
    nt.links.new(tc.outputs['Object'], vor.inputs['Vector'])
    edge = nt.nodes.new('ShaderNodeValToRGB')
    edge.color_ramp.elements[0].color = (*srgb('#4a3a28'), 1)
    edge.color_ramp.elements[1].position = 0.12
    edge.color_ramp.elements[1].color = (*srgb('#b8ab8e'), 1)
    nt.links.new(vor.outputs['Distance'], edge.inputs['Fac'])
    blot = nt.nodes.new('ShaderNodeTexNoise')
    blot.inputs['Scale'].default_value = 45
    blot.inputs['Detail'].default_value = 3
    nt.links.new(tc.outputs['Object'], blot.inputs['Vector'])
    br = nt.nodes.new('ShaderNodeValToRGB')
    br.color_ramp.elements[0].position = 0.45
    br.color_ramp.elements[0].color = (1, 1, 1, 1)
    br.color_ramp.elements[1].position = 0.62
    br.color_ramp.elements[1].color = (*srgb('#4a3420'), 1)
    nt.links.new(blot.outputs['Fac'], br.inputs['Fac'])
    mix = nt.nodes.new('ShaderNodeMix')
    mix.data_type = 'RGBA'
    mix.blend_type = 'MULTIPLY'
    mix.inputs['Factor'].default_value = 1.0
    nt.links.new(edge.outputs['Color'], mix.inputs['A'])
    nt.links.new(br.outputs['Color'], mix.inputs['B'])
    nt.links.new(mix.outputs['Result'], b.inputs['Base Color'])
    bump = nt.nodes.new('ShaderNodeBump')
    bump.inputs['Strength'].default_value = 0.3
    nt.links.new(vor.outputs['Distance'], bump.inputs['Height'])
    nt.links.new(bump.outputs['Normal'], b.inputs['Normal'])
    return m


def erhu():
    """An erhu upright, seen from its side and a little in front, its bow threaded through it: laid out from
    a measured side view of a real one (in that picture's pixels, PX millimetres each: about 810 mm long).
    Its neck rises out of a small round resonator, the snake skin on its front; at the top it bends back to
    a capped tip; two pegs pass through it from behind, their fluted heads at the back and the strings wound
    on their shafts in front. The strings run down over a small bridge on the skin to the foot; the bow's
    hair passes between them, its bamboo stick on our side."""
    PX, YB = 0.524, 1702.0
    neck_front = lambda py: 557 + (py - 310) / 1080 * 15

    def L_(py):
        return (YB - py) * PX

    def F_(px_, py):
        return (px_ - neck_front(py)) * PX

    X0, Y0, Z0, k = -0.02, 0.0, 0.0065, 0.001

    def at(f, L, s=0.0):
        return Vector((X0 + f * k, Y0 - s * k, Z0 + L * k))

    def bat(f, L, s=0.0):
        # (the bow a little higher than in the picture, so its curled end rests on the floor beside the foot)
        return at(f, L + 34.0, s)

    dark = I.wood('erhu neck', '#21160f', '#150d08', scale=10, axis='Z', coat=0.1, rough=0.45)
    peg_wood = I.wood('erhu pegs', '#2a1c14', '#1a110c', scale=10, axis='X', coat=0.3, rough=0.4)
    box_wood = I.wood('erhu resonator', '#55301a', '#462614', scale=9, axis='X', coat=0.15, rough=0.42)
    bone = mat('bone', srgb('#e8e0cc'), rough=0.4, coat=0.2)
    silk = mat('silk', srgb('#e4dcc4'), rough=0.55)
    # the neck: up from its foot, a rounded oblong in section; at the top its head, a flat hook bending back
    # to a slanted face under a bone cap (its outline traced off the picture)
    ND, NW = 21.0, 23.0
    sec = rounded_rect(ND / 2, NW / 2, 3.0)
    sweep([at(-ND / 2, -6 + i * (L_(318) + 6) / 40) for i in range(41)], lambda i: sec, dark, 'neck')
    hook_px = [(557, 330), (557, 250), (556, 212), (548, 184), (532, 166), (508, 157), (482, 155), (430, 202), (446, 207),
               (470, 207), (492, 213), (509, 230), (518, 260), (520, 300), (520, 330)]
    hook = [(F_(x, y), L_(y)) for x, y in hook_px]
    slab([(f * k, L * k) for f, L in hook], at(0, 0, 0), (1, 0, 0), (0, 0, 1), NW * k, dark, 'head', bevel=2.6 * k)
    (fa, La), (fb, Lb) = hook[6], hook[7]
    ux, uz = fb - fa, Lb - La
    ln = math.hypot(ux, uz)
    nx, nz = -uz / ln, ux / ln
    cap = [(fa, La), (fb, Lb), (fb + nx * 2.4, Lb + nz * 2.4), (fa + nx * 2.4, La + nz * 2.4)]
    slab([(f * k, L * k) for f, L in cap], at(0, 0, 0), (1, 0, 0), (0, 0, 1), (NW - 1.0) * k, bone, 'cap', bevel=0.7 * k)
    # the resonator: its body waisted and flared at the open back, a thin rim, the skin on its front
    Lr = L_(1617)
    prof = [(36.0, -97.0), (36.0, -93.0), (33.5, -86.0), (31.0, -72.0), (29.0, -52.0), (29.2, -32.0), (31.0, -14.0),
            (33.6, 0.0), (34.4, 4.0)]
    o = lathe([(r * k, (f + 97.0) * k) for r, f in prof], box_wood, loc=at(-97.0, Lr), rot=(0, R(90), 0), name='resonator')
    o.modifiers['solid'].thickness = 0.004
    cyl(31.5 * k, 1.0 * k, at(-90.0, Lr), (0, R(90), 0), mat('inside', srgb('#1c100a'), rough=0.9), verts=64)
    torus(34.6 * k, 1.1 * k, at(4.6, Lr), (0, R(90), 0), mat('rim', srgb('#c8925a'), rough=0.4))
    cyl(34.2 * k, 2.4 * k, at(5.2, Lr), (0, R(90), 0), snakeskin(), verts=96)
    # the pegs, from behind: fluted heads, shafts through the neck, the strings wound in front
    flute = lambda r: [(r * (1 - 0.13 * (0.5 + 0.5 * math.cos(8 * R(a)))) * math.cos(R(a)),
                        r * (1 - 0.13 * (0.5 + 0.5 * math.cos(8 * R(a)))) * math.sin(R(a))) for a in range(0, 360, 6)]
    for py, wind in ((400, (600, 625)), (524, (612, 630))):
        L = L_(py)
        fs = [-ND - 2 - 64 * i / 14 for i in range(15)]
        rs = [4.2 + 7.8 * (i / 14) ** 1.4 for i in range(15)]
        rings = [[at(f, L + a, b) for a, b in flute(r)] for f, r in zip(fs, rs)]
        loft(rings, peg_wood, 'peg head')
        sphere(1.0, at(fs[-1] - 0.5, L), peg_wood).scale = (1.5 * k, 11.5 * k, 11.5 * k)
        rod(tuple(at(-ND - 3, L)), tuple(at(F_(645, py), L)), 4.0 * k, peg_wood)
        sphere(4.2 * k, at(F_(645, py), L), peg_wood)
        w0, w1 = F_(wind[0], py), F_(wind[1], py)
        rod(tuple(at(w0, L)), tuple(at(w1, L)), 5.6 * k, silk)
    # the bridge on the skin; the strings from the windings over it to the foot
    brw = mat('erhu bridge', srgb('#8a5a32'), rough=0.5)
    box((12 * k, 7 * k, 9 * k), at(12.5, Lr), m=brw, bevel=1.0 * k)
    steel = mat('erhu strings', srgb('#ddd4bc'), metallic=0.4, rough=0.35)
    for (py, fw, s) in ((400, F_(612, 400), -3.2), (524, F_(622, 524), 3.2)):
        top = at(fw, L_(py) - 5.4, 0)
        br = at(17.4, Lr + 1.5, s)
        rod(tuple(top), tuple(br), 0.42 * k, steel)
        rod(tuple(br), tuple(at(1.5, -3.0, s * 0.3)), 0.42 * k, steel)
    tube([tuple(at(-2, -5.0, -6)), tuple(at(3, -6.5, 0)), tuple(at(-2, -5.0, 6))], 1.0 * k, silk, name='tie')
    # the bow: its bamboo stick bending to curled ends, nodes along it; its hair straight between them,
    # between the strings where it crosses them, the stick on our side
    bamboo = mat('bamboo', srgb('#6a4a2a'), rough=0.45, coat=0.3)
    node = mat('node', srgb('#5a3e22'), rough=0.5)
    hairm = mat('erhu hair', srgb('#d6ccb2'), rough=0.7)
    stick_px = [(216, 620), (320, 660), (460, 800), (570, 930), (670, 1060), (770, 1210), (860, 1360), (930, 1500),
                (970, 1600), (1000, 1680), (1040, 1740), (1080, 1760)]
    sk = lambda py: 2.0 + max(0.0, 24.0 * (1 - ((py - 1190) / 600) ** 2))
    stick = [bat(F_(x, y), L_(y), sk(y)) for x, y in stick_px]
    rad = [2.6, 3.2, 3.6, 3.8, 3.9, 4.0, 4.0, 3.9, 3.8, 3.6, 3.4, 3.0]
    tube([tuple(p) for p in stick], 1.0, bamboo, taper=[r * k for r in rad], name='bow stick')
    xs_of = monotone([(yy, x) for x, yy in stick_px])
    for y in (800, 1060, 1290, 1500, 1640):
        c = bat(F_(xs_of(y), y), L_(y), sk(y))
        d = bat(F_(xs_of(y + 8), y + 8), L_(y + 8), sk(y + 8)) - bat(F_(xs_of(y - 8), y - 8), L_(y - 8), sk(y - 8))
        torus(3.9 * k, 1.0 * k, c, Vector((0, 0, 1)).rotation_difference(d.normalized()).to_euler(), node)
    h0, h1 = bat(F_(232, 636), L_(636), 0.0), bat(F_(980, 1655), L_(1655), 0.0)
    rod(tuple(h0), tuple(h1), 1.6 * k, hairm)
    for hp, sp in ((h0, stick[0]), (h1, bat(F_(985, 1662), L_(1662), sk(1662)))):
        tube([tuple(hp), tuple((hp + sp) / 2 + Vector((0, 0, 0.002))), tuple(sp)], 1.2 * k, hairm, name='hair knot')
    area('soft', (0.6, -1.6, 1.4), (0, 0, 0.42), 180, 1.3)
    studio((0, 0, 0.42), key=360, fill=110, rim=420, spread=0.55)
    camera((1.22, -3.25, 0.8), (0.04, 0.0, 0.41), lens=70)


def smooth_closed(pts, steps=6):
    """A closed outline through `pts`, rounded between them (a Catmull-Rom pass)."""
    out = []
    n = len(pts)
    for i in range(n):
        p0, p1, p2, p3 = pts[i - 1], pts[i], pts[(i + 1) % n], pts[(i + 2) % n]
        for j in range(steps):
            t = j / steps
            out.append(tuple(0.5 * ((2 * p1[c]) + (-p0[c] + p2[c]) * t + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t * t
                                    + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * t ** 3) for c in (0, 1)))
    return out


def inset_poly(pts, d):
    """A closed outline moved `d` inward all round."""
    n = len(pts)
    area2 = sum(pts[i][0] * pts[(i + 1) % n][1] - pts[(i + 1) % n][0] * pts[i][1] for i in range(n))
    sgn = 1 if area2 > 0 else -1
    out = []
    for i in range(n):
        tx = pts[(i + 1) % n][0] - pts[i - 1][0]
        tL = pts[(i + 1) % n][1] - pts[i - 1][1]
        ln_ = math.hypot(tx, tL) or 1
        out.append((pts[i][0] - sgn * tL / ln_ * d, pts[i][1] + sgn * tx / ln_ * d))
    return out


def burst(name='burst', center=(0.0, 0.15), radii=(0.17, 0.25), colors=('#c98a24', '#7a2a0c', '#3a1206', '#140804')):
    """A sunburst lacquer: amber in the middle of the body, deepening through red-brown to near black at its
    edges, under a deep clear coat (an ellipse round the lower bout's middle, in the body's own coordinates)."""
    m = mat(name, srgb('#c07a1c'), rough=0.18, coat=1.0)
    nt = m.node_tree
    b = nt.nodes['Principled BSDF']
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(tc.outputs['Object'], sep.inputs['Vector'])
    def axis(out, c, r):
        sub = nt.nodes.new('ShaderNodeMath')
        sub.operation = 'SUBTRACT'
        sub.inputs[1].default_value = c
        nt.links.new(out, sub.inputs[0])
        div = nt.nodes.new('ShaderNodeMath')
        div.operation = 'DIVIDE'
        div.inputs[1].default_value = r
        nt.links.new(sub.outputs[0], div.inputs[0])
        return div.outputs[0]
    comb = nt.nodes.new('ShaderNodeCombineXYZ')
    nt.links.new(axis(sep.outputs['X'], center[0], radii[0]), comb.inputs['X'])
    nt.links.new(axis(sep.outputs['Y'], center[1], radii[1]), comb.inputs['Y'])
    ln = nt.nodes.new('ShaderNodeVectorMath')
    ln.operation = 'LENGTH'
    nt.links.new(comb.outputs['Vector'], ln.inputs[0])
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    els = ramp.color_ramp.elements
    els[0].position, els[0].color = 0.35, (*srgb(colors[0]), 1)
    els[1].position, els[1].color = 1.02, (*srgb(colors[3]), 1)
    e = els.new(0.72)
    e.color = (*srgb(colors[1]), 1)
    e = els.new(0.9)
    e.color = (*srgb(colors[2]), 1)
    nt.links.new(ln.outputs['Value'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], b.inputs['Base Color'])
    return m


def electric_guitar():
    """A solid-body electric guitar on its stand, strung right-handed: laid out from a measured front view of
    a real one (in that picture's pixels, PX millimetres each: a 648 mm scale), its hardware where that one's
    is; its body outline our own, a rounded double cutaway with short horns. Two humbuckers, a fixed bridge,
    a volume and a tone knob with the pickup switch between them, the jack on the face, three tuners a side."""
    Z0, T, k = 0.12, 0.044, 0.001
    L_NUT, L_SAD = 779.0, 129.0
    SCALE = L_NUT - L_SAD

    def at(x, L, F=0.0):
        return Vector((x * k, -F * k, Z0 + L * k))

    finish = burst()
    maple = I.wood('neck', '#cf9e5c', '#bd8a4a', scale=8, axis='Z', coat=0.4, rough=0.32)
    rosewood = I.wood('fingerboard', '#3a2014', '#2a160c', scale=20, axis='Z', coat=0.0, rough=0.55)
    nickel = mat('frets', srgb('#d8d6d0'), metallic=1.0, rough=0.2)
    black = mat('pickups', srgb('#0e0e0e'), rough=0.35, coat=0.3)
    pearl = mat('dots', srgb('#ece6da'), rough=0.3, coat=0.4)
    bone = mat('nut', srgb('#ece4d2'), rough=0.4)
    # the body: our own outline, lacquered, its edges rounded over
    body = [(0, 0), (55, 3), (100, 13), (135, 32), (158, 62), (168, 100), (165, 138), (155, 170), (145, 198), (142, 228),
            (147, 262), (154, 296), (157, 326), (154, 352), (146, 372), (132, 386), (114, 392), (98, 386), (86, 370),
            (76, 350), (64, 334), (48, 326), (30, 326), (-30, 338), (-44, 346), (-60, 362), (-74, 386), (-88, 412),
            (-104, 432), (-122, 442), (-140, 438), (-154, 420), (-161, 392), (-161, 358), (-157, 324), (-152, 292),
            (-150, 262), (-154, 228), (-162, 192), (-168, 150), (-170, 105), (-163, 62), (-142, 30), (-104, 10), (-55, 2)]
    smooth = []
    n = len(body)
    for i in range(n):
        # (a Catmull-Rom pass between the points, for a smooth outline)
        p0, p1, p2, p3 = body[i - 1], body[i], body[(i + 1) % n], body[(i + 2) % n]
        for t in (0.0, 0.25, 0.5, 0.75):
            smooth.append(tuple(0.5 * ((2 * p1[j]) + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t * t
                                       + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t ** 3) for j in (0, 1)))
    o = outline([(x * k, L * k) for x, L in smooth], 0, T, finish, 'body', bevel=0.007)
    o.modifiers['bevel'].segments = 4
    I.upright(o, Z0, T)
    # the neck and its rosewood fingerboard, 22 frets, dots; the nut
    fb_w = lambda L: 42.0 + (L_NUT - L) / (L_NUT - 306) * 14.0
    crown = lambda x: 254.0 - math.sqrt(254.0 ** 2 - x * x)

    def fb_ring(L):
        w = fb_w(L) / 2
        top = [(x, 11.0 - crown(x)) for x in [w * (-1 + 2 * i / 10) for i in range(11)]]
        return [at(x, L, F) for x, F in top[::-1]] + [at(-w, L, 5.0), at(w, L, 5.0)]

    loft([fb_ring(306 + (L_NUT - 306) * i / 20) for i in range(21)], rosewood, 'fingerboard', sharp=(0, 10, 11, 12))

    def neck_ring(L):
        w = fb_w(L) / 2 - 0.3
        d = 15.5 + 2.0 * (L_NUT - L) / (L_NUT - 306)
        return [at(w * math.cos(R(a)), L, 5.0 - d * math.sin(R(a)) ** 0.8) for a in range(0, 181, 12)]

    loft([neck_ring(330 + (L_NUT + 4 - 330) * i / 24) for i in range(25)], maple, 'neck')
    for f in range(1, 23):
        L = L_NUT - SCALE * (1 - 2 ** (-f / 12))
        w = fb_w(L) / 2
        rod(tuple(at(-w + 0.6, L, 11.0 - crown(w) + 0.3)), tuple(at(w - 0.6, L, 11.0 - crown(w) + 0.3)), 0.9 * k, nickel)
    for f in (3, 5, 7, 9, 12, 15, 17, 19, 21):
        La = L_NUT - SCALE * (1 - 2 ** (-(f - 1) / 12))
        Lb = L_NUT - SCALE * (1 - 2 ** (-f / 12))
        for x in ((-9, 9) if f == 12 else (0,)):
            cyl(3.0 * k, 0.6 * k, at(x, (La + Lb) / 2, 11.05), (R(90), 0, 0), pearl, verts=24)
    box((43 * k, 5 * k, 7.5 * k), at(0, L_NUT + 2.5, 9.0), m=bone, bevel=0.8 * k)
    # the headstock, three tuners a side: its tip flared in two shallow lobes either side of a small notch; its
    # face a gloss near-black veneer inside a thin cream binding; the tuners' washers and bushings seated on that
    # face, their posts up through them, their housings behind and the keys out to the sides
    head = [(-21, L_NUT + 4), (-26, 798), (-36, 814), (-40, 846), (-41, 880), (-41, 906), (-44, 928), (-40, 943), (-26, 950),
            (-10, 948), (0, 944), (9, 948), (25, 955), (40, 950), (47, 935), (44, 910), (42, 880), (40, 846), (36, 814),
            (26, 798), (21, L_NUT + 4)]

    shape = smooth_closed(head)
    # (the nut end straight across, where the headstock meets the neck)
    shape = [p for p in shape if p[1] >= L_NUT + 4 - 0.01]
    hs = outline([(x * k, L * k) for x, L in shape], 0, 13 * k, maple, 'headstock', bevel=0.0025)
    hs.rotation_euler = (R(90), 0, 0)
    hs.location = (0, 9 * k, Z0)
    veneer = mat('headstock face', srgb('#120806'), rough=0.2, coat=1.0)
    binding = mat('binding', srgb('#e8dcc0'), rough=0.35, coat=0.6)
    bnd = outline([(x * k, L * k) for x, L in shape], 0, 1.1 * k, binding, 'binding', bevel=0.0004)
    bnd.rotation_euler = (R(90), 0, 0)
    bnd.location = (0, -4.0 * k, Z0)
    vf = outline([(x * k, L * k) for x, L in inset_poly(shape, 1.4) if L >= L_NUT + 5.4], 0, 1.3 * k, veneer, 'face', bevel=0.0004)
    vf.rotation_euler = (R(90), 0, 0)
    vf.location = (0, -4.0 * k, Z0)
    F_FACE = 5.3
    chrome = mat('hardware', srgb('#e4e6e8'), metallic=1.0, rough=0.18)
    posts = {0: (-26, 818), 1: (-27, 855), 2: (-27, 892), 3: (28, 892), 4: (29, 855), 5: (28, 818)}
    for i, (x, L) in posts.items():
        sx = -1 if x < 0 else 1
        cyl(7.0 * k, 0.8 * k, at(x, L, F_FACE + 0.4), (R(90), 0, 0), chrome, verts=32)
        cyl(5.0 * k, 3.0 * k, at(x, L, F_FACE + 2.3), (R(90), 0, 0), chrome, verts=28)
        cyl(3.0 * k, 9.0 * k, at(x, L, F_FACE + 7.5), (R(90), 0, 0), chrome, verts=20)
        cyl(3.4 * k, 0.8 * k, at(x, L, F_FACE + 12.0), (R(90), 0, 0), chrome, verts=20)
        box((12 * k, 16 * k, 12 * k), at(x + sx * 4, L, -15.0), m=chrome, bevel=2.5 * k)
        rod(tuple(at(x + sx * 10, L, -15.0)), tuple(at(sx * 56, L, -15.0)), 2.2 * k, chrome)
        key = sphere(1.0, at(sx * 63, L, -15.0), chrome)
        key.scale = (9.0 * k, 3.6 * k, 8.0 * k)
    # the pickups in their rings, the bridge and its saddles
    for Lp in (290.0, 175.0):
        box((92 * k, 3 * k, 48 * k), at(0, Lp, 1.5), m=black, bevel=1.5 * k)
        for dL in (-9.5, 9.5):
            box((70 * k, 6 * k, 18 * k), at(0, Lp + dL, 5.5), m=black, bevel=1.2 * k)
            for j in range(6):
                cyl(2.1 * k, 1.0 * k, at(-26.0 + j * 10.4, Lp + dL, 8.6), (R(90), 0, 0), nickel, verts=16)
    box((78 * k, 4 * k, 40 * k), at(0, 134, 2.0), m=chrome, bevel=1.5 * k)
    box((78 * k, 10 * k, 6 * k), at(0, 117, 5.0), m=chrome, bevel=1.5 * k)
    for j in range(6):
        box((8.6 * k, 9 * k, 13 * k), at(-26.0 + j * 10.4, L_SAD + 2, 7.5), m=chrome, bevel=1.0 * k)
    # the knobs, the switch between them, the jack on the face, the strap buttons
    knob = mat('knob', srgb('#141414'), rough=0.35, coat=0.4)
    for (x, L) in ((70, 170), (112, 138)):
        cyl(12 * k, 16 * k, at(x, L, 8.0), (R(90), 0, 0), knob, verts=40)
        cyl(10.5 * k, 2 * k, at(x, L, 16.4), (R(90), 0, 0), chrome, verts=40)
    plate = sphere(1.0, at(98, 214, 0.6), chrome)
    plate.scale = (7 * k, 1.0 * k, 22 * k)
    plate.rotation_euler = (0, R(35), 0)
    rod(tuple(at(98, 214, 1)), tuple(at(98 + 4, 214 - 3, 11)), 1.4 * k, chrome)
    sphere(3.2 * k, at(102.5, 210.5, 12), mat('tip', srgb('#ece6da'), rough=0.4))
    jack = sphere(1.0, at(104, 78, 0.4), chrome)
    jack.scale = (34 * k, 3.0 * k, 16 * k)
    jack.rotation_euler = (0, R(-38), 0)
    cyl(5 * k, 6 * k, at(104, 78, 2.5), (R(90), 0, 0), mat('jack', srgb('#0a0a0a'), rough=0.5), verts=24)
    for p in ((0, -3, -22), (-122, 445, -22)):
        sphere(5 * k, at(p[0], p[1], p[2]), chrome)
    # the strings, low E on our left: from the saddles to the nut, then out to their posts
    wound = mat('wound', srgb('#c8c4ba'), metallic=1.0, rough=0.32)
    steel = mat('strings', srgb('#dcdad4'), metallic=1.0, rough=0.25)
    radii = [0.55, 0.48, 0.42, 0.36, 0.3, 0.26]
    for j in range(6):
        xs, xn = -26.0 + j * 10.4, -17.5 + j * 7.0
        m = wound if j < 4 else steel
        p_s = at(xs, L_SAD, 14.0)
        p_n = at(xn, L_NUT + 2.5, 12.9)
        rod(tuple(at(xs, L_SAD - 9, 9.0)), tuple(p_s), radii[j] * k, m)
        rod(tuple(p_s), tuple(p_n), radii[j] * k, m)
        px_, pL = posts[j]
        rod(tuple(p_n), tuple(at(px_, pL, 12.0)), radii[j] * k, m)
    I.guitar_stand(Z0 + 0.5, Z0 + 0.01)
    area('soft', (0.4, -2.2, 2.2), (0, 0, 0.55), 260, 1.8)
    studio((0, 0, 0.55), key=420, spread=0.85)
    camera((0.72, -4.4, 1.0), (0.0, 0.0, 0.555), lens=70)


def veneered_headstock(at, head, L_NUT, wood, k=0.001, thick=13.0, F_top=5.3, name='headstock'):
    """A headstock as the electric guitar's: its wood, a gloss near-black veneer on its face inside a thin
    cream binding (`head` its outline in millimetres, x across and L up, the nut end straight across)."""
    shape = [p for p in smooth_closed(head) if p[1] >= L_NUT + 4 - 0.01]
    o0 = at(0, 0, 0)
    for pts, z0, z1, m, nm in ((shape, F_top - 1.3 - thick, F_top - 1.3, wood, name),
                               (shape, F_top - 1.3, F_top - 0.2, mat('binding', srgb('#e8dcc0'), rough=0.35, coat=0.6), 'binding'),
                               ([p for p in inset_poly(shape, 1.4) if p[1] >= L_NUT + 5.4], F_top - 1.3, F_top,
                                mat('headstock face', srgb('#120806'), rough=0.2, coat=1.0), 'face')):
        o = outline([(x * k, L * k) for x, L in pts], z0 * k, z1 * k, m, nm, bevel=0.0025 if m is wood else 0.0004)
        o.rotation_euler = (R(90), 0, 0)
        o.location = (o0.x, o0.y, o0.z)
    return shape


def tuner(at, x, L, F_face, chrome, k=0.001, big=False):
    """A sealed tuner: its washer and bushing on the face, the post up through them, the housing behind,
    the key out to the side."""
    sx = -1 if x < 0 else 1
    g = 1.35 if big else 1.0
    cyl(7.0 * g * k, 0.8 * k, at(x, L, F_face + 0.4), (R(90), 0, 0), chrome, verts=32)
    cyl(5.0 * g * k, 3.0 * k, at(x, L, F_face + 2.3), (R(90), 0, 0), chrome, verts=28)
    cyl(3.0 * g * k, 9.0 * k, at(x, L, F_face + 7.5), (R(90), 0, 0), chrome, verts=20)
    cyl(3.4 * g * k, 0.8 * k, at(x, L, F_face + 12.0), (R(90), 0, 0), chrome, verts=20)
    box((12 * g * k, 16 * g * k, 12 * g * k), at(x + sx * 4 * g, L, F_face - 20.0), m=chrome, bevel=2.5 * k)
    rod(tuple(at(x + sx * 10 * g, L, F_face - 20.0)), tuple(at(x + sx * 30 * g, L, F_face - 20.0)), 2.2 * g * k, chrome)
    if big:
        # (a bass's key: a broad flat wing)
        wing = [(0, -6), (8, -9), (22, -14), (32, -11), (36, 0), (32, 11), (22, 14), (8, 9), (0, 6)]
        slab([(sx * u * k, v * k) for u, v in wing], at(x + sx * 36, L, F_face - 20.0), (1, 0, 0), (0, 0, 1), 5.0 * k,
             chrome, 'key', bevel=1.5 * k)
    else:
        key = sphere(1.0, at(x + sx * 37, L, F_face - 20.0), chrome)
        key.scale = (9.0 * k, 3.6 * k, 8.0 * k)


def guitar():
    """A steel-string acoustic guitar on its stand, strung right-handed, laid out from a measured front view
    of a real dreadnought (its scale 645 mm, the body joining the neck at the 14th fret, 20 frets in all). Its
    spruce top bound in cream, a rosette round the soundhole, a tortoiseshell pickguard on the treble side, an
    ebony bridge with its saddle and six pins; rosewood back and sides; a 3+3 headstock of our own outline,
    veneered black like the electric guitar's."""
    Z0, k = 0.12, 0.001
    SCALE, L_SAD = 645.0, 221.0
    L_NUT = L_SAD + SCALE
    BODY, DEPTH = 508.0, 112.0

    def at(x, L, F=0.0):
        return Vector((x * k, -F * k, Z0 + L * k))

    # the body: a dreadnought's broad waist and square shoulders, from half-widths up its length
    half = monotone([(0, 0), (1.5, 70), (6, 118), (16, 152), (34, 178), (60, 193), (95, 198.5), (135, 196), (180, 186),
                     (220, 171), (255, 156), (285, 143), (308, 137.5), (330, 139), (358, 144.5), (392, 148), (425, 147),
                     (452, 142), (474, 132), (490, 117), (500, 96), (505.5, 68), (507.6, 36), (508, 0)])
    Ls = [BODY * (1 - math.cos(math.pi * i / 120)) / 2 for i in range(121)]
    right = [(half(L), L) for L in Ls]
    shape = right + [(-x, L) for x, L in reversed(right[1:-1])]
    rosewood = I.wood('back and sides', '#3a1a0e', '#24100a', scale=10, axis='Z', coat=0.8, rough=0.25)
    spruce = I.wood('top', '#9c6c36', '#8e602c', scale=30, axis='Z', coat=0.85, rough=0.24)
    cream = mat('binding', srgb('#e8dcc0'), rough=0.35, coat=0.6)
    dark = mat('purfling', srgb('#1a0e08'), rough=0.4)

    def layer(pts, F0, F1, m, nm, bevel=0.0):
        o = outline([(x * k, L * k) for x, L in pts], F0 * k, F1 * k, m, nm, bevel=bevel)
        o.rotation_euler = (R(90), 0, 0)
        o.location = (0, 0, Z0)
        return o

    layer(shape, -DEPTH, -2.6, rosewood, 'sides', bevel=0.002)
    layer(shape, -2.8, 0.2, cream, 'binding', bevel=0.0012)
    layer(inset_poly(shape, 2.2), -2.0, 0.35, dark, 'purfling')
    layer(inset_poly(shape, 3.2), -1.5, 0.5, spruce, 'top')
    # the soundhole and its rosette
    L_SH, R_SH = 362.0, 50.0
    for r, F, m in ((67.0, 0.55, dark), (64.0, 0.6, cream), (61.5, 0.65, dark), (59.5, 0.7, cream), (57.5, 0.75, spruce)):
        cyl(r * k, 0.3 * k, at(0, L_SH, F), (R(90), 0, 0), m, verts=96)
    cyl(R_SH * k, 0.3 * k, at(0, L_SH, 0.85), (R(90), 0, 0), mat('soundhole', srgb('#070504'), rough=0.95, spec=0.05), verts=96)
    # the pickguard, tortoiseshell, below the soundhole on the treble side, its inner edge following the rosette
    tort = mat('tortoise', srgb('#2a1208'), rough=0.25, coat=0.6)
    nt = tort.node_tree
    nz = nt.nodes.new('ShaderNodeTexNoise')
    nz.inputs['Scale'].default_value = 9
    nz.inputs['Detail'].default_value = 10
    nz.inputs['Distortion'].default_value = 2.5
    rp = nt.nodes.new('ShaderNodeValToRGB')
    rp.color_ramp.elements[0].position = 0.56
    rp.color_ramp.elements[0].color = (*srgb('#0e0503'), 1)
    rp.color_ramp.elements[1].position = 0.78
    rp.color_ramp.elements[1].color = (*srgb('#9a4a14'), 1)
    nt.links.new(nz.outputs['Fac'], rp.inputs['Fac'])
    nt.links.new(rp.outputs['Color'], nt.nodes['Principled BSDF'].inputs['Base Color'])
    inner = [(70 * math.cos(R(a)), L_SH + 70 * math.sin(R(a))) for a in range(40, -31, -10)]
    guard = inner + [(88, 282), (100, 262), (116, 254), (130, 262), (139, 290), (139, 330), (132, 372), (118, 398),
                     (98, 412), (76, 416), (58, 410)]
    layer(smooth_closed(guard, 3), 0.6, 1.1, tort, 'pickguard')
    # the bridge, its saddle and pins
    ebony = mat('ebony', srgb('#0c0a09'), rough=0.33, coat=0.35)
    bridge = [(-82, 206), (-60, 203), (-36, 205), (0, 204), (36, 205), (60, 203), (82, 206), (84, 214), (80, 224), (60, 228),
              (36, 232), (0, 235), (-36, 232), (-60, 228), (-80, 224), (-84, 214)]
    layer(smooth_closed(bridge, 3), 0.5, 9.5, ebony, 'bridge', bevel=0.0025)
    bone = mat('bone', srgb('#efe8d8'), rough=0.35)
    rod(tuple(at(-37, L_SAD + 1.8, 10.5)), tuple(at(37, L_SAD - 1.8, 10.5)), 1.6 * k, bone)
    pin_x = [-27.5 + 11 * i for i in range(6)]
    for x in pin_x:
        cyl(3.0 * k, 2.0 * k, at(x, 210, 10.2), (R(90), 0, 0), bone, verts=20)
        sphere(3.2 * k, at(x, 210, 11.0), bone).scale = (3.2 * k, 1.6 * k, 3.2 * k)
        cyl(1.0 * k, 0.4 * k, at(x, 210, 12.65), (R(90), 0, 0), mat('pin dot', srgb('#2a3a4a'), metallic=0.5, rough=0.2), verts=12)
    # the neck: mahogany, its ebony fingerboard of 20 frets running onto the top to the soundhole, dots
    mahog = I.wood('neck', '#6a3418', '#552812', scale=8, axis='Z', coat=0.6, rough=0.3)
    nickel = mat('frets', srgb('#d8d6d0'), metallic=1.0, rough=0.2)
    pearl = mat('dots', srgb('#ece6da'), rough=0.3, coat=0.4)
    L_FB = L_NUT - SCALE * (1 - 2 ** (-20 / 12)) - 6
    fb_w = lambda L: 44.5 + (L_NUT - L) / (L_NUT - L_FB) * 13.0
    crown = lambda x: 400.0 - math.sqrt(400.0 ** 2 - x * x)

    def fb_ring(L):
        w = fb_w(L) / 2
        top = [(x, 6.6 - crown(x)) for x in [w * (-1 + 2 * i / 10) for i in range(11)]]
        return [at(x, L, F) for x, F in top[::-1]] + [at(-w, L, 0.6), at(w, L, 0.6)]

    loft([fb_ring(L_FB + (L_NUT - L_FB) * i / 24) for i in range(25)], ebony, 'fingerboard', sharp=(0, 10, 11, 12))

    def neck_ring(L):
        w = fb_w(L) / 2 - 0.3
        d = 20.0 + 3.0 * (L_NUT - L) / (L_NUT - BODY)
        if L < BODY + 40:
            d += 70.0 * ((BODY + 40 - L) / 40) ** 2
        return [at(w * math.cos(R(a)), L, 0.6 - d * math.sin(R(a)) ** 0.8) for a in range(0, 181, 12)]

    loft([neck_ring(BODY - 6 + (L_NUT + 4 - BODY + 6) * i / 30) for i in range(31)], mahog, 'neck')
    for f in range(1, 21):
        L = L_NUT - SCALE * (1 - 2 ** (-f / 12))
        w = fb_w(L) / 2
        rod(tuple(at(-w + 0.6, L, 6.6 - crown(w) + 0.3)), tuple(at(w - 0.6, L, 6.6 - crown(w) + 0.3)), 0.9 * k, nickel)
    for f in (3, 5, 7, 9, 12, 15, 17):
        La = L_NUT - SCALE * (1 - 2 ** (-(f - 1) / 12))
        Lb = L_NUT - SCALE * (1 - 2 ** (-f / 12))
        for x in ((-7, 7) if f == 12 else (0,)):
            cyl(2.8 * k, 0.6 * k, at(x, (La + Lb) / 2, 6.65), (R(90), 0, 0), pearl, verts=24)
    box((45 * k, 5 * k, 6 * k), at(0, L_NUT + 2.5, 5.0), m=bone, bevel=0.8 * k)
    # the headstock, of our own outline: a gentle arch across its top, a step at each shoulder
    N = L_NUT
    head = [(-22.5, N + 4), (-28, N + 20), (-39, N + 36), (-43, N + 80), (-44, N + 140), (-46, N + 160), (-43, N + 176),
            (-26, N + 186), (0, N + 190), (26, N + 186), (43, N + 176), (46, N + 160), (44, N + 140), (43, N + 80),
            (39, N + 36), (28, N + 20), (22.5, N + 4)]
    veneered_headstock(at, head, L_NUT, mahog, F_top=5.3)
    chrome = mat('hardware', srgb('#e4e6e8'), metallic=1.0, rough=0.18)
    posts = [(-29, N + 48), (-30, N + 92), (-30, N + 136), (30, N + 136), (30, N + 92), (29, N + 48)]
    for x, L in posts:
        tuner(at, x, L, 5.3, chrome)
    # the strings, low E on our left: bronze for the four wound, steel for the two plain
    bronze = mat('bronze', srgb('#c89a58'), metallic=1.0, rough=0.3)
    steel = mat('strings', srgb('#dcdad4'), metallic=1.0, rough=0.25)
    radii = [0.6, 0.52, 0.45, 0.38, 0.3, 0.26]
    for j in range(6):
        xs, xn = pin_x[j], -18.0 + j * 7.2
        m = bronze if j < 4 else steel
        p_s = at(xs * 0.98, L_SAD + 1.8 - 0.65 * j, 12.1)
        p_n = at(xn, L_NUT + 2.5, 8.2)
        rod(tuple(at(xs, 210, 11.6)), tuple(p_s), radii[j] * k, m)
        rod(tuple(p_s), tuple(p_n), radii[j] * k, m)
        px_, pL = posts[j]
        rod(tuple(p_n), tuple(at(px_, pL, 15.0)), radii[j] * k, m)
    I.guitar_stand(Z0 + 0.62, Z0 + 0.01, back=0.2)
    area('soft', (0.4, -2.4, 2.4), (0, 0, 0.6), 280, 1.9)
    studio((0, 0, 0.6), key=420, spread=0.9)
    camera((0.79, -4.84, 1.08), (0.0, 0.0, 0.615), lens=70)


def bass():
    """A solid-body electric bass on its stand, strung right-handed (its low E on our left), laid out from a
    measured photo of a real one for its anatomy: a 34-inch (864 mm) scale, 24 frets, two bar pickups near the
    bridge, a four-saddle bridge, three knobs. Its body outline is our own, an offset double cutaway with a
    long bass horn; its 2+2 headstock too, veneered black like the electric guitar's, with four big tuners."""
    Z0, T, k = 0.12, 0.044, 0.001
    SCALE, L_SAD = 864.0, 85.0
    L_NUT = L_SAD + SCALE

    def at(x, L, F=0.0):
        return Vector((x * k, -F * k, Z0 + L * k))

    finish = burst('bass burst', center=(0.0, 0.16), radii=(0.18, 0.28), colors=('#9a2a16', '#5a0e0a', '#2a0605', '#120404'))
    maple = I.wood('neck', '#cf9e5c', '#bd8a4a', scale=8, axis='Z', coat=0.4, rough=0.32)
    rosewood = I.wood('fingerboard', '#3a2014', '#2a160c', scale=20, axis='Z', coat=0.0, rough=0.55)
    nickel = mat('frets', srgb('#d8d6d0'), metallic=1.0, rough=0.2)
    black = mat('pickups', srgb('#0e0e0e'), rough=0.35, coat=0.3)
    pearl = mat('dots', srgb('#ece6da'), rough=0.3, coat=0.4)
    bone = mat('nut', srgb('#ece4d2'), rough=0.4)
    chrome = mat('hardware', srgb('#e4e6e8'), metallic=1.0, rough=0.18)
    body = [(0, 0), (60, 4), (110, 16), (145, 40), (165, 75), (170, 115), (163, 155), (148, 190), (138, 220), (137, 250),
            (143, 285), (150, 320), (152, 352), (148, 378), (138, 396), (122, 406), (106, 404), (94, 390), (84, 368),
            (70, 350), (50, 342), (30, 343), (-30, 356), (-44, 366), (-58, 385), (-70, 412), (-82, 442), (-96, 470),
            (-112, 490), (-130, 500), (-147, 496), (-158, 478), (-162, 450), (-160, 416), (-155, 380), (-151, 345),
            (-150, 310), (-155, 272), (-165, 232), (-173, 188), (-176, 140), (-172, 95), (-160, 58), (-136, 28), (-100, 9),
            (-52, 1)]
    o = outline([(x * k, L * k) for x, L in smooth_closed(body, 4)], 0, T, finish, 'body', bevel=0.007)
    o.modifiers['bevel'].segments = 4
    I.upright(o, Z0, T)
    # the neck: maple, its rosewood fingerboard of 24 frets, dots; the nut
    L_FB = L_NUT - SCALE * (1 - 2 ** (-24 / 12)) - 5
    fb_w = lambda L: 38.0 + (L_NUT - L) / (L_NUT - L_FB) * 26.0
    crown = lambda x: 300.0 - math.sqrt(300.0 ** 2 - x * x)

    def fb_ring(L):
        w = fb_w(L) / 2
        top = [(x, 11.0 - crown(x)) for x in [w * (-1 + 2 * i / 10) for i in range(11)]]
        return [at(x, L, F) for x, F in top[::-1]] + [at(-w, L, 5.0), at(w, L, 5.0)]

    loft([fb_ring(L_FB + (L_NUT - L_FB) * i / 24) for i in range(25)], rosewood, 'fingerboard', sharp=(0, 10, 11, 12))

    def neck_ring(L):
        w = fb_w(L) / 2 - 0.3
        d = 16.0 + 3.0 * (L_NUT - L) / (L_NUT - L_FB)
        return [at(w * math.cos(R(a)), L, 5.0 - d * math.sin(R(a)) ** 0.8) for a in range(0, 181, 12)]

    loft([neck_ring(350 + (L_NUT + 4 - 350) * i / 30) for i in range(31)], maple, 'neck')
    for f in range(1, 25):
        L = L_NUT - SCALE * (1 - 2 ** (-f / 12))
        w = fb_w(L) / 2
        rod(tuple(at(-w + 0.6, L, 11.0 - crown(w) + 0.3)), tuple(at(w - 0.6, L, 11.0 - crown(w) + 0.3)), 1.0 * k, nickel)
    for f in (3, 5, 7, 9, 12, 15, 17, 19, 21, 24):
        La = L_NUT - SCALE * (1 - 2 ** (-(f - 1) / 12))
        Lb = L_NUT - SCALE * (1 - 2 ** (-f / 12))
        for x in ((-10, 10) if f in (12, 24) else (0,)):
            cyl(3.2 * k, 0.6 * k, at(x, (La + Lb) / 2, 11.05), (R(90), 0, 0), pearl, verts=24)
    box((39 * k, 5 * k, 8 * k), at(0, L_NUT + 2.5, 9.0), m=bone, bevel=0.8 * k)
    # the headstock, 2+2, of our own outline: one shoulder lifted, its top swept across
    N = L_NUT
    head = [(-21, N + 4), (-27, N + 22), (-41, N + 42), (-47, N + 80), (-47, N + 128), (-40, N + 158), (-21, N + 171),
            (7, N + 176), (30, N + 168), (44, N + 148), (48, N + 110), (46, N + 70), (40, N + 42), (27, N + 22), (21, N + 4)]
    veneered_headstock(at, head, L_NUT, maple, F_top=5.3)
    posts = {'E': (-30, N + 122), 'A': (-30, N + 62), 'D': (31, N + 62), 'G': (31, N + 118)}
    for x, L in posts.values():
        tuner(at, x, L, 5.3, chrome, big=True)
    # the pickups, the bridge and its four saddles
    for Lp in (235.0, 160.0):
        o = outline([(x * k, y * k) for x, y in smooth_closed([(-48, -18), (48, -18), (52, -12), (52, 12), (48, 18), (-48, 18),
                                                                 (-52, 12), (-52, -12)], 3)], 0, 0.009, black, 'pickup', bevel=0.002)
        o.rotation_euler = (R(90), 0, 0)
        o.location = at(0, Lp, 9.0)
        for j in range(4):
            for dx in (-3.5, 3.5):
                cyl(2.2 * k, 0.8 * k, at(-28.5 + j * 19.0 + dx, Lp, 18.1), (R(90), 0, 0), nickel, verts=16)
    box((84 * k, 3 * k, 50 * k), at(0, L_SAD - 5, 1.5), m=chrome, bevel=1.5 * k)
    box((84 * k, 12 * k, 8 * k), at(0, L_SAD - 26, 6.0), m=chrome, bevel=2.0 * k)
    for j in range(4):
        box((14 * k, 11 * k, 18 * k), at(-28.5 + j * 19.0, L_SAD + 1 + (j % 2) * 2.5, 8.0), m=chrome, bevel=1.4 * k)
    # three knobs down the treble side, the jack, the strap buttons
    knob = mat('knob', srgb('#141414'), rough=0.35, coat=0.4)
    for (x, L) in ((92, 150), (108, 118), (124, 86)):
        cyl(12.5 * k, 16 * k, at(x, L, 8.0), (R(90), 0, 0), knob, verts=40)
        cyl(11 * k, 2 * k, at(x, L, 16.4), (R(90), 0, 0), chrome, verts=40)
    cyl(9 * k, 2 * k, at(120, 40, 1.0), (R(90), 0, 0), chrome, verts=32)
    cyl(5 * k, 4 * k, at(120, 40, 2.5), (R(90), 0, 0), mat('jack', srgb('#0a0a0a'), rough=0.5), verts=24)
    for p in ((0, -3, -22), (-131, 503, -22)):
        sphere(5 * k, at(p[0], p[1], p[2]), chrome)
    # the strings, E, A, D, G from our left: from the saddles to the nut, then out to their tuners
    wound = mat('wound', srgb('#c8c4ba'), metallic=1.0, rough=0.32)
    radii = [1.1, 0.95, 0.8, 0.66]
    for j, nm in enumerate('EADG'):
        xs, xn = -28.5 + j * 19.0, -15.75 + j * 10.5
        p_s = at(xs, L_SAD + 1 + (j % 2) * 2.5, 17.5)
        p_n = at(xn, L_NUT + 2.5, 13.0)
        rod(tuple(at(xs, L_SAD - 22, 10.0)), tuple(p_s), radii[j] * k, wound)
        rod(tuple(p_s), tuple(p_n), radii[j] * k, wound)
        px_, pL = posts[nm]
        rod(tuple(p_n), tuple(at(px_, pL, 15.0)), radii[j] * k, wound)
    I.guitar_stand(Z0 + 0.6, Z0 + 0.01)
    area('soft', (0.45, -2.6, 2.6), (0, 0, 0.64), 300, 2.0)
    studio((0, 0, 0.64), key=420, spread=0.95)
    camera((0.84, -5.1, 1.12), (0.0, 0.0, 0.655), lens=70)


def harp():
    """A concert pedal harp in three-quarter view: laid out from a measured view of a real one (its picture's
    pixels turned into millimetres of its own plane: 1.87 m tall, the view's foreshortening taken out). The
    fluted column rises from the base to its crown; the neck sweeps from it in the harmonic curve, high at the
    bass, dipping, rising to a knee and down onto the soundbox, which slopes back to the base. Its 47 strings
    run straight down from the neck to the soundboard's middle, the C strings red and the F strings dark blue,
    the lowest wound in wire; two rows of brass discs along the neck, seven pedals at the base."""
    k = 0.001
    yaw = R(30)
    U = Vector((math.cos(yaw), math.sin(yaw), 0))
    S = Vector((-math.sin(yaw), math.cos(yaw), 0))
    O = Vector((-0.30, 0.0, 0.0))

    def H(u, v, s=0.0):
        return O + U * (u * k) + S * (s * k) + Vector((0, 0, v * k))

    mahog = I.wood('harp', '#3a1012', '#2e0c0e', scale=10, axis='Z', coat=0.8, rough=0.25)
    spruce = I.wood('soundboard', '#d2ae72', '#c29c5e', scale=22, axis='Z', coat=0.5, rough=0.3)
    gold = I.brass_mat()
    # the column: fluted, a carved collar high and low, a foot flaring into the base, its crown at the top
    flutes = 16
    def fl(r, depth=0.06):
        return [(r * (1 - depth * (0.5 + 0.5 * math.cos(flutes * R(a)))) * math.cos(R(a)),
                 r * (1 - depth * (0.5 + 0.5 * math.cos(flutes * R(a)))) * math.sin(R(a))) for a in range(0, 360, 4)]
    col = [(150, 60), (200, 52), (260, 45), (700, 42), (1300, 41), (1420, 43), (1560, 50), (1680, 62), (1745, 72), (1760, 76)]
    rings = []
    for v, r in col:
        rings.append([H(a, v, b) for a, b in fl(r)])
    loft(rings, mahog, 'column')
    # (its collars carved in rings)
    for v0 in (1310, 700):
        for j, (dv, r) in enumerate(((0, 50), (10, 54), (20, 49), (30, 54), (40, 50))):
            cyl(r * k, 10 * k, H(0, v0 + dv), m=mahog, verts=64)
    lathe([(74 * k, 0), (80 * k, 20 * k), (86 * k, 50 * k), (90 * k, 85 * k), (92 * k, 100 * k), (84 * k, 108 * k),
           (72 * k, 112 * k), (40 * k, 116 * k), (0.0, 117 * k)], mahog, loc=H(0, 1755), name='crown')
    torus(91 * k, 4 * k, H(0, 1755 + 96), m=mahog)
    torus(75 * k, 4 * k, H(0, 1752), m=mahog)
    # the neck: a deep piece along the harmonic curve, its centre line traced off the picture
    neck = [(30, 1740), (103, 1735), (180, 1728), (262, 1720), (341, 1693), (387, 1663), (431, 1614), (474, 1538),
            (502, 1482), (544, 1397), (587, 1329), (648, 1286), (714, 1314), (781, 1354), (847, 1383), (887, 1386),
            (926, 1367), (952, 1325), (962, 1280)]
    depth = lambda u: 150.0 - 85.0 * min(u, 950) / 950
    sm = monotone([(u, v) for u, v in neck[:-3]])
    path = [(u, sm(u)) for u in range(30, 900, 10)] + neck[-3:]
    pts = [H(u, v) for u, v in path]

    def sec(i):
        d = depth(path[i][0]) / 2
        return rounded_rect(d, 32.0, 10.0)

    sweep(pts, sec, mahog, 'neck', side=tuple(S))
    lower = lambda u: sm(u) - depth(u) / 2
    # (the action's plate along its side, cream and gilded, where the discs turn)
    us = [100 + 8 * i for i in range(104)]
    band = [(u, lower(u) + 6) for u in us] + [(u, lower(u) + 6 + 0.62 * depth(u)) for u in reversed(us)]
    slab([(u * k, v * k) for u, v in band], H(0, 0, -32.6), tuple(U), (0, 0, 1), 1.2 * k,
         mat('plate', srgb('#e8d8b0'), metallic=0.3, rough=0.3), 'action plate')
    # the soundbox: its soundboard facing the strings, its rounded back behind
    P0, P1 = (262.0, 222.0), (938.0, 1298.0)
    ax = ((P1[0] - P0[0]), (P1[1] - P0[1]))
    ln = math.hypot(*ax)
    au, av = ax[0] / ln, ax[1] / ln
    nu, nv = -av, au
    rings = []
    for i in range(41):
        t = -0.06 + 1.09 * i / 40
        cu, cv = P0[0] + ax[0] * t, P0[1] + ax[1] * t
        W = 170.0 - 122.0 * min(max(t, 0), 1)
        D = 230.0 - 160.0 * min(max(t, 0), 1)
        ring = []
        for a in range(0, 181, 10):
            s_ = W * math.cos(R(a))
            n_ = -D * math.sin(R(a)) ** 0.85
            ring.append(H(cu + nu * n_, cv + nv * n_, s_))
        for j in range(1, 10):
            s_ = -W + 2 * W * j / 10
            n_ = 6.0 * (1 - (s_ / W) ** 2)
            ring.append(H(cu + nu * n_, cv + nv * n_, s_))
        rings.append(ring)
    loft(rings, mahog, 'soundbox back')
    # (the soundboard: a spruce panel over the box's face, a dark rib down its middle for the strings)
    rings = []
    for i in range(41):
        t = -0.02 + 1.03 * i / 40
        cu, cv = P0[0] + ax[0] * t, P0[1] + ax[1] * t
        W = 170.0 - 122.0 * min(max(t, 0), 1) - 10
        row = []
        for j in range(13):
            s_ = -W + 2 * W * j / 12
            n_ = 6.0 * (1 - (s_ / (W + 10)) ** 2) + 1.2
            row.append(H(cu + nu * n_, cv + nv * n_, s_))
        rings.append(row)
    loft(rings, spruce, 'soundboard', caps=False, closed=False)
    rib = []
    for i in range(30):
        t = 1.0 * i / 29
        cu, cv = P0[0] + ax[0] * t, P0[1] + ax[1] * t
        rib.append(H(cu + nu * 8.5, cv + nv * 8.5))
    tube([tuple(p) for p in rib], 1.0, mahog, taper=[(12 - 6 * i / 29) * k for i in range(30)], name='string rib')
    soundboard_v = lambda u: P0[1] + (u - P0[0]) * av / au + 8.0 / au
    # the base, its feet, the column's foot ring; the seven pedals out toward the player
    base_m = mahog
    bo = outline([(x * k, y * k) for x, y in rounded_rect(255, 225, 95, 6)], 0, 0.1, base_m, 'base', bevel=0.012)
    bo.location = H(185, 34)
    bo.rotation_euler = (0, 0, yaw)
    top = outline([(x * k, y * k) for x, y in rounded_rect(240, 212, 88, 6)], 0, 0.014, base_m, 'base top', bevel=0.005)
    top.location = H(185, 134)
    top.rotation_euler = (0, 0, yaw)
    for (u, s_) in ((-40, -180), (-40, 180), (400, -180), (400, 180)):
        sphere(1.0, H(u, 20, s_), mahog).scale = (30 * k, 30 * k, 20 * k)
    felt = mat('felt', srgb('#8a1a1e'), rough=0.85)
    for j, s_ in enumerate((-170, -125, -80, 45, 90, 135, 180)):
        notch = (95, 72, 118, 95, 118, 72, 95)[j]
        box((14 * k, 20 * k, 80 * k), H(441, 92, s_), (0, 0, yaw), felt)
        rod(tuple(H(420, notch, s_)), tuple(H(560, notch - 8, s_)), 8 * k, gold)
        sphere(1.0, H(562, notch - 8, s_), gold).scale = (16 * k, 11 * k, 6 * k)
    # (the base's skirt carved in flutes)
    flute_m = I.wood('harp base', '#3a1012', '#2e0c0e', scale=10, axis='Z', coat=0.6, rough=0.3)
    add_bump(flute_m, scale=260, strength=0.6, kind='wave')
    flute_m.node_tree.nodes['Wave Texture'].wave_type = 'BANDS'
    flute_m.node_tree.nodes['Wave Texture'].bands_direction = 'X'
    skirt = outline([(x * k, y * k) for x, y in rounded_rect(258, 228, 97, 6)], 0, 0.05, flute_m, 'skirt', bevel=0.004)
    skirt.location = H(185, 56)
    skirt.rotation_euler = (0, 0, yaw)
    # the strings: 47, C1 at the column end to G7 at the knee
    wire = mat('wire', srgb('#c8b48a'), metallic=1.0, rough=0.3)
    gut = mat('gut', srgb('#f0e6cc'), rough=0.3, coat=0.4)
    red = mat('c strings', srgb('#d0202a'), rough=0.35, coat=0.3)
    blue = mat('f strings', srgb('#24389a'), rough=0.35, coat=0.3)
    disc = gold
    n = 47
    for i in range(n):
        u = 285.0 + (918.0 - 285.0) * i / (n - 1)
        note = 'CDEFGAB'[i % 7]
        m = wire if i < 12 else red if note == 'C' else blue if note == 'F' else gut
        r = (1.7 - 0.55 * i / 11) if i < 12 else (1.05 - 0.4 * (i - 12) / 34)
        v0, v1 = soundboard_v(u), lower(u) + 4
        rod(tuple(H(u, v0)), tuple(H(u, v1)), r * k, m)
        # (the discs that sharpen each string, in two rows on the neck's plate; its tuning pin on top)
        for dv in (22, 50):
            cyl(5.5 * k, 3 * k, H(u + 4, v1 + dv * depth(u) / 120, -34.0), (0, 0, 0), disc, verts=20).rotation_euler = (R(90), 0, yaw)
        cyl(2.2 * k, 14 * k, H(u, sm(u) + depth(u) / 2 + 4 if u < 900 else lower(u) + 70), m=I.CHROME, verts=12)
    area('soft', (-0.8, -3.0, 2.6), (0, 0, 0.95), 700, 2.2)
    studio((0, 0, 0.95), key=420, fill=130, rim=520, spread=1.45)
    camera((-1.1, -6.9, 1.05), (0.14, 0.0, 0.94), lens=70)


SCENES = {
    'violin': violin,
    'cello': cello,
    'double-bass': double_bass,
    'erhu': erhu,
    'electric-guitar': electric_guitar,
    'guitar': guitar,
    'bass': bass,
    'harp': harp,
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
