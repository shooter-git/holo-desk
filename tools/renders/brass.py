# The low brass and the horn for their windows' stage, each laid out from a measured picture of a real
# one, as the trumpet and the saxophone are: a double horn in its usual side view (its bell down to our
# right, its four rotary valves and their levers by the left hand), a tenor trombone in profile with its
# slide closed, and an upright tuba from the front, standing on the floor.
# blender -b -P brass.py -- NAME OUT.webp [samples]   (NAME: one of SCENES below)
import math
import os
import sys

import bpy
from mathutils import Euler, Matrix, Vector

sys.path.insert(0, os.path.dirname(__file__))
from common import (area, box, camera, cyl, floor_catcher, lathe, look_at, mat, outline, render, reset, rod, sphere,
                    srgb, studio, torus, tube)
import instruments as I

R = math.radians


def aim(v):
    """The rotation that turns +Z toward v."""
    return Vector((0, 0, 1)).rotation_difference(Vector(v).normalized()).to_euler()


def shell(o):
    # (the lathe's 2 mm wall centred on its profile, which sits 1 mm in: its outside where the picture has it)
    o.modifiers['solid'].offset = 0.0
    return o


def turn(before, pivot, rot):
    """Turns everything made since `before` (a set of the objects there were) about a pivot."""
    bpy.context.view_layer.update()
    pv = Vector(pivot)
    M = Matrix.Translation(pv) @ Euler(rot).to_matrix().to_4x4() @ Matrix.Translation(-pv)
    for o in list(bpy.data.objects):
        if o not in before and o.type in ('MESH', 'CURVE'):
            o.matrix_world = M @ o.matrix_world


def band(centers, sides, fronts, radii, a0, a1, m, name='band', n=18):
    """A strip of a tube's wall, as a guard is: round each centre from angle a0 to a1, measured from its
    side vector toward its front vector, at its radius; a thin sheet."""
    import bmesh
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    rows = []
    for c, sd, fr, r in zip(centers, sides, fronts, radii):
        rows.append([bm.verts.new(c + (sd * math.cos(a) + fr * math.sin(a)) * r)
                     for a in (a0 + (a1 - a0) * k / n for k in range(n + 1))])
    for A, B in zip(rows, rows[1:]):
        for i in range(n):
            bm.faces.new((A[i], A[i + 1], B[i + 1], B[i]))
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    sol = o.modifiers.new('solid', 'SOLIDIFY')
    sol.thickness = 0.0012
    sol.offset = 0.0
    o.data.materials.append(m)
    for p in o.data.polygons:
        p.use_smooth = True
    return o


def strip(name, loc, target, energy, w, h, color=(1, 1, 1)):
    """A tall softbox: a polished tube shows it as a long bright band down its length, as studio pictures do."""
    l = area(name, loc, target, energy, w, color)
    l.data.shape = 'RECTANGLE'
    l.data.size_y = h
    return l


def frame(before, lens=85, fill=0.85, elev=4.0, side=0.0, dist=3.0):
    """Puts the camera on what was made since `before`: from in front, `elev` degrees above and turned
    `side` degrees round to our right, its lens filling `fill` of the frame's tighter side, centred."""
    from bpy_extras.object_utils import world_to_camera_view
    scene = bpy.context.scene
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    pts = []
    for o in bpy.data.objects:
        if o in before or o.type not in ('MESH', 'CURVE'):
            continue
        e = o.evaluated_get(dg)
        me = e.to_mesh()
        step = max(1, len(me.vertices) // 400)
        pts += [e.matrix_world @ me.vertices[i].co for i in range(0, len(me.vertices), step)]
        e.to_mesh_clear()
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    target = (lo + hi) / 2
    d = Vector((math.sin(R(side)) * math.cos(R(elev)), -math.cos(R(side)) * math.cos(R(elev)), math.sin(R(elev))))
    cam = camera(target + d * dist, target, lens=lens)
    for _ in range(6):
        bpy.context.view_layer.update()
        uv = [world_to_camera_view(scene, cam, p) for p in pts]
        u0, u1 = min(q.x for q in uv), max(q.x for q in uv)
        v0, v1 = min(q.y for q in uv), max(q.y for q in uv)
        # (re-aim at the middle of what it sees, and step in or out till it fills the frame as asked)
        right = cam.matrix_world.to_3x3() @ Vector((1, 0, 0))
        up = cam.matrix_world.to_3x3() @ Vector((0, 1, 0))
        aspect = scene.render.resolution_y / scene.render.resolution_x
        w = 2 * dist * math.tan(math.atan(18 / lens))
        target = target + right * ((u0 + u1) / 2 - 0.5) * w + up * ((v0 + v1) / 2 - 0.5) * w * aspect
        dist *= max(u1 - u0, v1 - v0) / fill
        cam.location = target + d * dist
        look_at(cam, target)
    return cam, target


def nickel():
    return mat('nickel', srgb('#e8e8e6'), metallic=1.0, rough=0.12)


def trombone():
    """A tenor trombone in profile, its slide closed and toward our right, laid out from a measured side
    view of a real one (in that picture's pixels, S metres each: its bell 20.3 cm across). The bell
    section runs from the tuning slide's bow on our left along the top to the bell; its lower leg, the
    neck, comes forward into the slide's lock. The slide hangs a little lower toward its crook, as the
    picture's does, and passes in front of the bell's rim (the bell section sits behind it, over the
    player's left shoulder). The mouthpiece is in the slide's upper tube, the grip's two braces just
    past it, the bell's brace behind them."""
    brass = I.brass_mat()
    silver = nickel()
    rubber = mat('bumper', srgb('#0a0a0a'), rough=0.7, spec=0.3)
    before = set(bpy.data.objects)
    S, X0, Y0, Z0 = 0.000655, 955, 311, 0.42
    DB = 0.085  # how far behind the slide the bell section's upper leg and bell run

    def P(xp, yp, d=0.0):
        return Vector(((xp - X0) * S, d, Z0 + (Y0 - yp) * S))

    # the slide's two lines in the picture: down 3.4 degrees toward the crook
    m = 0.059

    def up(x, d=0.0):
        return P(x, 337.5 + m * (x - 900), d)

    def lo(x, d=0.0):
        return P(x, 449.5 + m * (x - 900), d)

    u = (up(1000) - up(900)).normalized()
    along = aim(u)

    def bell_d(y):
        """The bell section's depth at a height in the picture: behind at the bell's line, forward at the neck's."""
        return DB * max(0.0, min(1.0, (422 - y) / (422 - 255.5)))

    # the bell: one turned shell from the tuning slide's upper leg to its rim, and the rim's bead
    prof = [(315, 15), (450, 17.5), (560, 20), (650, 21), (700, 23.5), (750, 25.5), (800, 27.5), (850, 30), (900, 34),
            (950, 40), (975, 44), (1000, 50), (1020, 57), (1040, 65), (1060, 78), (1070, 86), (1080, 96), (1090, 108),
            (1097, 125), (1102, 140), (1106, 150), (1110, 155)]
    shell(lathe([(r * S - 0.001, (x - 315) * S) for x, r in prof], brass, loc=P(315, 255.5, DB), rot=(0, R(90), 0), name='bell'))
    torus(153 * S, 3.2 * S, P(1110, 255.5, DB), (0, R(90), 0), brass)

    # the tuning slide: its bow on our left, in a plane leaning back from the neck to the bell's line;
    # nickel outer tubes on both legs with their rings, two braces across (the first with a plain plate)
    bow = []
    for k in range(25):
        t = R(90 + 180 * k / 24)
        x, y = 146 + 84 * math.cos(t), 339 - 83 * math.sin(t)
        bow.append(P(x, y, bell_d(y)))
    tube([P(160, 256, DB)] + bow + [P(160, 422, 0.0)], 13 * S, brass, name='tuning slide')
    for y, r, rings in ((255.5, 15.5, (193, 287)), (422, 13, (280,))):
        cyl(r * S, 160 * S, P(235, y, bell_d(y)), (0, R(90), 0), silver, verts=48)
        for x in (157, 313) + rings:
            cyl((r + 1.3) * S, 7 * S, P(x, y, bell_d(y)), (0, R(90), 0), silver, verts=48)
    for x in (172, 296):
        rod(P(x, 268, DB), P(x, 412, 0.0), 7 * S, brass)
        for y in (283, 397):
            rod(P(x, y - 12, bell_d(y - 12)), P(x, y + 12, bell_d(y + 12)), 9 * S, silver)
    # (the plate an oval disc on the brace's front, turned up a little to the light)
    plate = cyl(1.0, 3.5 * S, P(172, 344, bell_d(344) - 0.004), (R(75), 0, 0), brass, verts=64)
    plate.scale = (23 * S, 27 * S, 1.0)
    torus(1.0, 0.09, P(172, 344, bell_d(344) - 0.0052), (R(75), 0, 0), brass).scale = (22 * S, 26 * S, 22 * S)

    # the neck: the tuning slide's lower leg on into the lock, easing down to the slide's line
    tube([P(310, 422), P(400, 423), P(480, 425.5), lo(560), lo(580)], 12 * S, brass, name='neck')
    # the lock: its sleeve, the knurled nut, the slide's lower stocking and its ferrule
    for x0, x1, r in ((570, 633, 14.5), (633, 650, 17.5), (650, 745, 14), (745, 757, 16)):
        cyl(r * S, (x1 - x0) * S, lo((x0 + x1) / 2), along, silver, verts=48)
    for x in (636, 641, 646):
        torus(17.6 * S, 0.8 * S, lo(x), along, silver)
    # the bell's brace, from under the bell down to the lock's sleeve, nickel at its foot
    rod(P(610, 268, DB), lo(610), 8.5 * S, brass)
    rod(P(610, 382, bell_d(382)), lo(610) + Vector((0, 0, 4 * S)), 10 * S, silver)
    cyl(17 * S, 14 * S, P(610, 255.5, DB), (0, R(90), 0), silver, verts=40)

    # the upper inner slide: the mouthpiece's receiver, the grip's sleeve and the ferrule
    for x0, x1, r in ((655, 662, 17.5), (662, 700, 16.5), (700, 757, 16.5), (757, 770, 17.5)):
        cyl(r * S, (x1 - x0) * S, up((x0 + x1) / 2), along, silver, verts=48)
    torus(17 * S, 1.0 * S, up(700), along, silver)
    # the mouthpiece, its rim to our left
    mp = [(7.5, 0), (8, 20), (9, 33), (12, 36), (17, 41), (21, 46), (24.5, 54), (27, 63), (28.5, 71), (28.5, 79),
          (27.5, 81.5), (25, 82.5), (21, 82), (17, 80), (12, 76)]
    shell(lathe([(r * S - 0.001, h * S) for r, h in mp], silver, loc=up(655), rot=aim(-u), name='mouthpiece'))
    # the grip's brace and the outer slide's, each with nickel fittings at its ends
    for x, r in ((687, 10), (789, 9)):
        rod(up(x), lo(x), r * S, brass)
        for a, b in ((up(x), up(x) + (lo(x) - up(x)) * 0.3), (lo(x), lo(x) + (up(x) - lo(x)) * 0.3)):
            rod(a, b, (r + 1.5) * S, silver)

    # the outer slide: two brass tubes to their ferrules, the nickel crook, its bumper and water key
    tube([up(770), up(1781)], 11 * S, brass, name='slide upper')
    tube([lo(757), lo(1752)], 11 * S, brass, name='slide lower')
    for c, x0, x1 in ((up, 1772, 1790), (lo, 1745, 1760)):
        cyl(13 * S, (x1 - x0) * S, c((x0 + x1) / 2), along, silver, verts=48)
    n = Vector((-u.z, 0, u.x))  # up in the slide's plane
    cc = (up(1788) + lo(1788)) / 2
    rc = (up(1788) - lo(1788)).length / 2
    crook = [up(1781)] + [cc + n * (rc * math.cos(R(t))) + u * (rc * math.sin(R(t))) for t in range(0, 181, 10)] + [lo(1760)]
    tube(crook, 11 * S, silver, name='crook')
    tip = cc + u * (rc + 9 * S)
    cyl(8 * S, 12 * S, tip + u * 4 * S, along, rubber, verts=32)
    wk = cc + n * (rc * math.cos(R(150))) + u * (rc * math.sin(R(150)))
    out = (wk - cc).normalized()
    cyl(6 * S, 6 * S, wk + out * 12 * S, aim(out), silver, verts=24)
    tube([wk + out * 15 * S, lo(1770) - n * 17 * S, lo(1740) - n * 16 * S], 2.5 * S, silver, name='water key')
    cyl(3 * S, 16 * S, lo(1772) - n * 14 * S, along, silver, verts=16)

    # (turned a little, its bell toward us, so its throat shows as a real one's does in a picture)
    turn(before, (0, 0, Z0), (0, 0, R(-8)))
    k = 2.0
    area('soft', (0, -1.2 * k, Z0 + 1.2 * k), (0, 0, Z0), 160 * k * k, 1.2 * k)
    # (a long softbox over it, so its long tubes carry an unbroken line of light down their length)
    strip('strip', (0, -1.6, Z0 + 1.5), (0, 0, Z0), 500, 2.6, 0.35)
    studio((0, 0, Z0), spread=0.45 * k)
    camera((0.0, -3.18, Z0 + 0.21), (0.0, 0.0, Z0 - 0.012), lens=85)


def tuba():
    """An upright tuba from the front, standing on its bottom bow, laid out from a measured front view of
    a real one (in that picture's pixels, S metres each: it stands about a metre tall). The bell rises on
    our left; its branch narrows down into the bottom bow, which comes up on our right as the body and
    arches over the top, back down behind the valves. In front of the body sit the four rotary valves,
    their caps to us, the levers for the right hand's fingers to their left on a spindle; their slides
    stand above them in nickel-legged loops and lie on their sides below them, and the leadpipe comes
    across the bell's branch from the mouthpiece on our left."""
    brass = I.brass_mat()
    silver = nickel()
    S, X0, YB = 0.00058, 474, 1739
    EL = math.sin(R(9))  # the picture looks down 9 degrees, so nearer parts sit lower in it than they are

    def P(xp, yp, d=0.0):
        """A point from the picture at a depth d in its pixels (toward us negative)."""
        return Vector(((xp - X0) * S, d * S, (YB - yp - d * EL) * S))

    def arc(cx, cy, r, a0, a1, d=0.0, step=6):
        """Points round an arc in the picture (degrees, 0 to our right, 90 down)."""
        n = max(2, int(abs(a1 - a0) / step))
        return [P(cx + r * math.cos(R(a0 + (a1 - a0) * k / n)), cy + r * math.sin(R(a0 + (a1 - a0) * k / n)), d) for k in range(n + 1)]

    def pipe(pts, radii, m=None, name='pipe'):
        o = tube(pts, 1.0, m or brass, taper=[r * S for r in radii], name=name, resolution=16)
        return o

    # the bell and its branch, turned round an upright axis; the rolled rim
    prof = [(92, 1393), (94, 1300), (100, 1200), (103, 1100), (108, 1000), (114, 900), (120, 800), (128, 700),
            (137, 600), (147, 500), (160, 400), (180, 300), (195, 250), (219, 200), (261, 150), (300, 107),
            (325, 86), (337, 74), (340, 70)]
    stem = shell(lathe([(r * S - 0.001, (1393 - y) * S) for r, y in prof], brass, segments=128, loc=P(355, 1393), name='bell'))
    # (no rim on the shell's edge where the bottom bow runs into it: it would show as a line round it)
    stem.modifiers['solid'].use_rim = False
    torus(338 * S, 3.5 * S, P(355, 70), m=brass)
    # the bottom bow, widening toward the bell; its guard on the outside of the bell's side
    ts = list(range(0, 181, 6))
    pipe([P(879, 1380)] + arc(617, 1393, 262, 0, 180) + [P(355, 1380)], [72] + [72 + 20 * t / 180 for t in ts[:-1]] + [92.4, 92.4], name='bottom bow')
    gts = list(range(112, 178, 3))
    band([P(617 + 262 * math.cos(R(t)), 1393 + 262 * math.sin(R(t))) for t in gts],
         [Vector((math.cos(R(t)), 0, -math.sin(R(t)))) for t in gts], [Vector((0, -1, 0))] * len(gts),
         [(72 + 20 * t / 180 + 2.2) * S for t in gts], R(-95), R(95), silver, name='bow guard')
    # the body up our right, over the top and back down behind the valves
    body = [P(879, 1400), P(879, 1200), P(879, 1000), P(879, 838)] + arc(740, 838, 139, -6, -174) + [P(601, 838), P(601, 1000), P(601, 1090)]
    pipe(body, [72.6, 66, 60, 47] + [47 - 7 * k / 28 for k in range(len(body) - 7)] + [40, 38, 38], name='body')
    # the nickel bands round the bell's branch and the body
    for x, r in ((355, 100), (879, 66)):
        cyl((r + 2.5) * S, 50 * S, P(x, 1205), m=silver, verts=96)

    # the inner bow behind the valve slides
    pipe([P(619.5, 1090, -62)] + arc(688, 917, 68.5, 180, 360, -62) + [P(756.5, 1090, -62)], [20] * 33, name='inner bow')

    # the four rotary valves: casings toward us, domed caps, the stop arm's hub and crank
    satin = mat('satin nickel', srgb('#e6e6e4'), metallic=1.0, rough=0.24)
    capm = mat('satin brass', srgb('#eac460'), metallic=1.0, rough=0.3)
    rotors = (1078, 1165, 1253, 1337)
    links = (1087, 1176, 1246, 1335)
    for y, yl in zip(rotors, links):
        cyl(31 * S, 80 * S, P(781, y, -95), (R(90), 0, 0), brass, verts=64)
        cyl(33 * S, 10 * S, P(781, y, -137), (R(90), 0, 0), brass, verts=64)
        sphere(1.0, P(781, y, -141), capm, scale=(30 * S, 30 * S, 6 * S)).rotation_euler = (R(90), 0, 0)
        cyl(9 * S, 9 * S, P(781, y, -148), (R(90), 0, 0), silver, verts=24)
        rod(P(781, y, -152), P(770, yl, -152), 3.2 * S, silver)
        sphere(4.5 * S, P(770, yl, -152), silver)
    # the valves' ports and slide tubes, side by side to our left of the caps, each turning back at its
    # end (two run on into the loops above), a nickel ferrule by each casing
    for y, r, m in ((1105, 14, brass), (1196, 14, silver), (1226, 12, brass), (1276, 12, brass)):
        pipe([P(765, y, -95), P(645, y, -95)] + arc(645, y, 30, 180, 180, -95)[:1] + [P(618, y, -80), P(613, y, -55), P(613, y, -30)], [r] * 6, m, name='port')
    # (and the valves' other ports a layer behind, between them)
    for y in (1075, 1168, 1250, 1345):
        pipe([P(765, y, -55), P(630, y, -55), P(605, y, -35), P(600, y, -10)], [15] * 4, name='back port')
    for y, r in ((1105, 14.5), (1140, 15.5), (1196, 15.5), (1226, 13.5), (1276, 13.5), (1314, 15.5), (1375, 13.5)):
        cyl(r * S, 25 * S, P(735, y, -95), (0, R(90), 0), silver, verts=32)

    # the slides standing above the valves: nickel legs, brass bows
    u1 = [P(765, 1314, -95), P(640, 1314, -125)] + arc(597, 1274, 40, 90, 180, -140)[1:] + [P(557, 1000, -140)] + \
        arc(512, 745, 45, 0, -180, -140) + [P(467, 1000, -140), P(467, 1330, -140)] + arc(512, 1330, 45, 180, 90, -140)[1:] + \
        [P(600, 1375, -140), P(700, 1375, -120), P(765, 1375, -100)]
    pipe(u1, [16.5] * len(u1), name='first loop')
    u2 = [P(765, 1045, -100), P(680, 1045, -122)] + arc(680, 1003, 42, 90, 180, -122)[1:] + [P(638, 960, -122)] + \
        arc(615, 733, 23, 0, -180, -122) + [P(592, 1000, -122), P(592, 1106, -122)] + arc(626, 1106, 34, 180, 90, -122)[1:] + \
        [P(700, 1140, -110), P(765, 1140, -100)]
    pipe(u2, [15.5] * len(u2), name='second loop')
    u3 = [P(781, 1050, -105), P(785, 1000, -110), P(787, 850, -110)] + arc(727.5, 779, 59.5, 0, -180, -110) + \
        [P(668, 900, -110), P(668, 990, -110), P(672, 1030, -80)]
    pipe(u3, [16.5] * len(u3), name='third loop')
    # (the main slide's leg behind the first loop, from the top bow down into the valves)
    pipe([P(535, 700, -10), P(512, 760, -60), P(512, 1000, -70), P(512, 1300, -70), P(520, 1345, -50), P(530, 1360, -20)], [17] * 6, name='main slide')
    for x, d, y0, y1, r in ((467, -140, 740, 1330, 18), (557, -140, 740, 1010, 18), (592, -122, 740, 1100, 17),
                            (638, -122, 740, 960, 17), (787, -110, 1005, 1030, 18), (668, -110, 975, 995, 18)):
        cyl(r * S, (y1 - y0) * S, P(x, (y0 + y1) / 2, d), m=silver, verts=40)

    # the slides lying below the valves: a long loop and a shorter one inside it
    big = [P(800, 1395, -100), P(790, 1420, -100), P(750, 1428, -100)] + arc(510, 1509, 81, -90, -270, -100)[1:] + \
        [P(750, 1590, -100), P(850, 1590, -100)] + arc(850, 1530, 60, 90, 0, -100)[1:] + [P(910, 1450, -100), P(880, 1395, -100), P(812, 1337, -95)]
    pipe(big, [13] * len(big), name='fourth slide')
    small = [P(800, 1300, -80), P(800, 1450, -74), P(760, 1462, -72)] + arc(520, 1507, 45, -90, -270, -72)[1:] + \
        [P(760, 1552, -72), P(820, 1545, -74), P(850, 1500, -76), P(840, 1400, -80)]
    pipe(small, [12] * len(small), name='third slide')
    for y, d, r in ((1428, -100, 14.5), (1590, -100, 14.5), (1462, -72, 13.5), (1552, -72, 13.5)):
        cyl(r * S, 220 * S, P(640, y, d), (0, R(90), 0), silver, verts=40)

    # the levers: four paddles on a flat spindle, a coil spring round it at each, a link from each across
    # to its valve's crank
    box((18 * S, 7 * S, 350 * S), P(652, 1217, -160), m=silver, bevel=0.0006)
    for y, yl in zip((1133, 1192, 1251, 1305), links):
        shape = [(22 * math.cos(R(a)), 22 * math.sin(R(a))) for a in range(60, 301, 15)] + [(70, -5), (84, -4), (84, 4), (70, 5)]
        paddle = outline([(x * S, y * S) for x, y in shape], 0, 5 * S, satin, 'lever', bevel=0.0008)
        # (turned up a little, as their ends are, to catch the light)
        paddle.rotation_euler = (R(90 - 28), 0, 0)
        paddle.location = P(568, y, -168)
        rod(P(652, yl, -165), P(770, yl, -153), 2.6 * S, silver)
        cyl(4 * S, 14 * S, P(745, yl, -155), (0, R(90), 0), silver, verts=16)
    for k in range(48):
        y = 1105 + k * 5
        if all(abs(y - yp) > 9 for yp in (1133, 1192, 1251, 1305)):
            torus(11 * S, 1.7 * S, P(652, y, -160), m=silver)
    torus(17 * S, 3 * S, P(504, 1168, -165), (R(90), 0, 0), silver)

    # the leadpipe across the bell's branch from the mouthpiece, into the first loop's leg
    pipe([P(212, 836, -140), P(330, 826, -140), P(440, 820, -140), P(467, 820, -140)], [13, 14.5, 16, 16], name='leadpipe')
    lead = (P(330, 826, -140) - P(212, 836, -140)).normalized()
    cyl(15.5 * S, 22 * S, P(214, 836, -140), aim(lead), silver, verts=40)
    mp = [(9, 0), (10, 15), (11, 27), (15, 32), (21, 39), (26, 47), (30.5, 56), (32.5, 63), (32.5, 68), (30.5, 70.5),
          (26, 71.5), (20, 70.5), (15, 67)]
    shell(lathe([(r * S - 0.001, h * S) for r, h in mp], silver, loc=P(205, 836.5, -140), rot=aim(-lead), name='mouthpiece'))
    # small braces from the slides to the bell's branch and the body
    for y in (880, 1010):
        rod(P(451, y, -140), P(445, y, -70), 3.5 * S, silver)
    rod(P(803, 925, -110), P(845, 925, -30), 3.5 * S, silver)

    target = (0, 0, 0.5)
    area('soft', (0.3, -2.6, 2.6), target, 700, 2.6)
    strip('strip', (-1.9, -2.6, 0.9), (0, 0, 0.5), 900, 0.5, 2.4)
    studio(target, spread=1.1, key=420, top=260)
    camera((0.25, -6.6, 2.0), (0.0, 0.0, 0.49), lens=120)


def french_horn():
    """A double horn in its usual side view, laid out from a measured picture of a real one (in that
    picture's pixels, S metres each: its rotor caps 3 cm across) and then turned as a catalogue shows
    it, the coil up on our left, the levers on top and the bell down to our right. Two hoops run round
    the coil, the outer one spiralling out into the bell's tail, which sweeps off the bottom of the coil
    into the flare; the four rotary valves stand in a column on the coil's right with the levers for
    the left hand beyond them, and the slides run from the valves across the coil as stacked loops,
    with a long loop up top and an S of loops below. The leadpipe runs in round the outside of the
    coil from the mouthpiece."""
    brass = I.brass_mat()
    silver = nickel()
    capm = mat('satin brass', srgb('#eac460'), metallic=1.0, rough=0.3)
    before = set(bpy.data.objects)
    S, X0, Y0, Z0 = 0.00043, 800, 520, 0.42
    CX, CY = 1142, 566  # the coil's centre in the picture

    def P(xp, yp, d=0.0):
        return Vector(((xp - X0) * S, d * S, Z0 + (Y0 - yp) * S))

    def hoop(t, r, d=0.0):
        """A point round the coil: t degrees anticlockwise from its right, r pixels out."""
        return P(CX + r * math.cos(R(t)), CY - r * math.sin(R(t)), d)

    def pipe(pts, radii, m=None, name='pipe'):
        if not isinstance(radii, (list, tuple)):
            radii = [radii] * len(pts)
        return tube(pts, 1.0, m or brass, taper=[r * S for r in radii], name=name, resolution=16)

    def arc(cx, cy, r, a0, a1, d=0.0, step=10):
        """Points round an arc in the picture (degrees, 0 to our right, 90 up)."""
        n = max(2, int(abs(a1 - a0) / step))
        return [P(cx + r * math.cos(R(a0 + (a1 - a0) * k / n)), cy - r * math.sin(R(a0 + (a1 - a0) * k / n)), d) for k in range(n + 1)]

    # the bell: its axis from the throat up our left, leaning toward us (20 degrees in the picture, a little more
    # here, as the camera looks from a little above)
    ax = Vector((-0.775 * math.cos(R(22)), -math.sin(R(22)), 0.631 * math.cos(R(22)))).normalized()
    throat = P(650, 682, -40)
    prof = [(80, 493), (83.5, 479), (88.5, 452), (95, 426), (102, 399), (108.5, 372), (115, 346), (123.5, 319), (135, 293),
            (147, 266), (163, 240), (182, 213), (202, 186), (225, 160), (253, 133), (276, 100), (300, 75), (330, 50),
            (362, 30), (390, 15), (412, 4), (418, 0)]
    # (a little shorter than the picture shows it: its camera stood close, and the bell, nearest it, looks
    # further from the coil there than it is)
    BL = 0.93
    bell = shell(lathe([(r * S - 0.001, (493 - z) * BL * S) for r, z in prof], brass, segments=128, loc=throat, rot=aim(ax), name='bell'))
    # (no rim on the shell's edges: at the throat it would bend the shading where the tail runs in)
    bell.modifiers['solid'].use_rim = False
    torus(416 * S, 4 * S, throat + ax * 493 * BL * S, aim(ax), brass)
    # the outer hoop, spiralling out round the coil from the lower left into the bell's tail
    out_pts, out_r = [], []
    for k in range(60):
        t = 200 - 285 * k / 59
        out_pts.append(hoop(t, 388 + 38 * min(1.0, (200 - t) / 200)))
        out_r.append(14 + 5 * (200 - t) / 285)
    # (its depth easing toward us as it nears the bell, so it runs into the bell's leaning axis without a kink)
    tail = [P(1070, 975, 0), P(974, 905, 0), P(883, 845, -1), P(788, 780, -7), P(694, 716, -21)]
    # (ending on the bell's own axis at the bell's own width, so the two meet without a step, and open
    # there: a cap would sit on the bell's edge and show as a line)
    outer = pipe([hoop(208, 372, 30)] + out_pts + tail + [throat - ax * 10 * S, throat],
                 [14] + out_r + [23, 37, 55, 66, 74, 77.6, 80.0], name='outer hoop')
    outer.data.use_fill_caps = False
    # the inner hoops: one nearly all the way round, another along the bottom
    # (its ends turning in to the first valve at the top and the fourth at the bottom)
    inner = [hoop(t, 370) for t in range(54, 308, 6)]
    pipe([P(1345, 452, -15), P(1378, 405, -12), P(1398, 340, -6), hoop(48, 368, -2)] + inner +
         [hoop(310, 368, -2), P(1372, 875, -6), P(1330, 830, -10), P(1302, 785, -14), P(1290, 745, -15)], 15, name='inner hoop')
    # (its ends tucked in behind the outer hoop)
    pipe([hoop(192, 412, 34), hoop(196, 404, 12)] + [hoop(t, 399, -3) for t in range(200, 335, 6)] + [hoop(337, 404, 12), hoop(340, 412, 34)], 13, name='lower hoop')

    # the leadpipe: down from the mouthpiece outside the coil, round, and in under the hoops
    lead = [P(1532, 70, -5), P(1533, 150, -5), P(1532, 222, -5)] + arc(1488, 240, 44, 0, -110, -5, step=7)[1:] + [P(1455, 262, -4), P(1420, 240, 2), P(1385, 214, 20)]
    pipe(lead, [8.5, 9.5, 10.5] + [11] * (len(lead) - 3), name='leadpipe')
    cyl(12.5 * S, 30 * S, P(1532, 68, -5), m=silver, verts=32)
    mp = [(7, 0), (7.5, 30), (8.5, 55), (11, 62), (15, 68), (20, 75), (24.5, 83), (27, 90), (28, 96), (28, 101), (26, 103.5),
          (21, 104), (16, 102)]
    shell(lathe([(r * S - 0.001, h * S) for r, h in mp], silver, loc=P(1532, 75, -5), rot=aim((0, 0, 1)), name='mouthpiece'))

    # the four rotary valves, a column leaning a little, caps toward us
    rotors = [(1327, 460), (1313, 555), (1293, 643), (1290, 741)]
    for x, y in rotors:
        cyl(33 * S, 50 * S, P(x, y, -15), (R(90), 0, 0), brass, verts=64)
        cyl(37 * S, 8 * S, P(x, y, -44), (R(90), 0, 0), capm, verts=64)
        torus(36 * S, 2.2 * S, P(x, y, -48), (R(90), 0, 0), capm)
        sphere(1.0, P(x, y, -48), capm, scale=(34 * S, 34 * S, 7 * S)).rotation_euler = (R(90), 0, 0)
        torus(22 * S, 1.8 * S, P(x, y, -53), (R(90), 0, 0), capm)
        cyl(8 * S, 8 * S, P(x, y, -56), (R(90), 0, 0), silver, verts=24)

    # the slides: a loop on top that comes down into the first valve, two short loops stacked under it
    sl1 = [P(1325, 430, -18), P(1326, 380, -26), P(1312, 342, -28), P(1285, 330, -28), P(1045, 330, -28)] + \
        arc(1045, 305, 25, 270, 90, -28)[1:-1] + [P(1045, 280, -28), P(1345, 280, -28)] + \
        arc(1345, 330, 50, 90, 0, -28)[1:] + [P(1395, 400, -28), P(1370, 450, -15)]
    pipe(sl1, 14, name='top slide')
    for y0, x0, r in ((472, 1067, 13), (553, 1033, 13)):
        h = 20 if r == 13 else 21
        u = [P(1300, y0 + 2 * h, -28), P(x0, y0 + 2 * h, -28)] + arc(x0, y0 + h, h, 270, 90, -28)[1:-1] + [P(x0, y0, -28), P(1300, y0, -28)]
        pipe(u, r, name='slide')
    # (the double horn's second set of slides, a layer behind the first and a little shorter)
    for y0, x0, h in ((300, 1080, 22), (452, 1100, 19), (490, 1120, 19)):
        u = [P(1300, y0 + 2 * h, 0), P(x0, y0 + 2 * h, 0)] + arc(x0, y0 + h, h, 270, 90, 0)[1:-1] + [P(x0, y0, 0), P(1300, y0, 0)]
        pipe(u, 13, name='second slide')
    for x, y, r in ((1105, 280, 15.5), (1105, 330, 15.5), (1250, 280, 15.5), (1250, 330, 15.5), (1087, 472, 14.5),
                    (1087, 512, 14.5), (1147, 472, 14.5), (1147, 512, 14.5), (1213, 472, 14.5), (1213, 512, 14.5),
                    (1060, 553, 14.5), (1060, 595, 14.5), (1180, 553, 14.5), (1180, 595, 14.5)):
        cyl(r * S, 9 * S, P(x, y, -28), (0, R(90), 0), brass, verts=32)
    # the long loop over the top: out of the first valve, left and up round the coil's upper left, back down
    pre = [P(1300, 428, -10), P(1150, 428, -10), P(1047, 425, -10), P(990, 410, -10), P(935, 393, -10), P(905, 365, -10),
           P(890, 310, -10), P(895, 250, -10), P(922, 207, -10), P(962, 195, -10), P(1003, 206, -10), P(1028, 238, -10),
           P(1036, 285, -10), P(1036, 330, -2), P(1030, 360, 15)]
    pipe(pre, 18, name='long loop')
    # two loops below, one round the other: out of the valves to our left, down round the coil's lower
    # left and back; the inner one doubles back on itself in an S
    outer_loop = [P(1295, 555, -12), P(1100, 554, -12), P(950, 553, -12), P(890, 566, -12), P(852, 600, -12), P(837, 660, -12),
                  P(841, 730, -12), P(864, 790, -12), P(907, 835, -12), P(970, 864, -12), P(1050, 876, -12), P(1128, 868, -12),
                  P(1183, 836, -12), P(1203, 790, -12), P(1197, 742, -12), P(1172, 712, -12), P(1143, 708, -14), P(1124, 735, -16),
                  P(1122, 780, -16), P(1126, 822, -8), P(1132, 846, 12), P(1136, 856, 30)]
    pipe(outer_loop, 19, name='outer loop')
    s_loop = [P(1290, 612, -30), P(1100, 612, -30), P(960, 612, -30), P(912, 624, -30), P(890, 658, -30), P(898, 696, -30),
              P(940, 716, -30), P(1010, 717, -30), P(1060, 724, -30), P(1092, 752, -30), P(1098, 792, -30), P(1078, 826, -30),
              P(1035, 840, -30), P(985, 832, -30), P(961, 800, -26), P(966, 768, -12), P(978, 752, 12), P(985, 746, 30)]
    pipe(s_loop, 19, name='s loop')
    for x, y in ((1150, 555), (1215, 555), (1150, 612), (1215, 612)):
        cyl(21 * S, 9 * S, P(x, y, -12 if y == 555 else -30), (0, R(90), 0), brass, verts=32)
    # the third valve's tube, left and down behind the loops
    pipe([P(1290, 662, -45), P(1180, 662, -45), P(1060, 666, -45), P(1010, 680, -36), P(995, 700, -5), P(992, 712, 30)], 15, name='third tube')
    # inner arcs round the coil's left, inside the hoops
    pipe([hoop(96, 300, 15)] + [hoop(t, 338, -6) for t in range(102, 252, 6)] + [hoop(256, 300, 15)], 15, name='inner arc')
    pipe([hoop(132, 280, 15)] + [hoop(t, 305, -10) for t in range(138, 222, 6)] + [hoop(226, 280, 15)], 14, name='inner arc 2')

    # the levers: a spindle standing off the valves on three posts, its springs, the four levers hung on it
    # (the thumb's, short, on top), each with a root arm reaching back toward its valve; a rod with a ball
    # joint at each end runs from that root to a stop arm on the valve's cap
    mech = mat('lever nickel', srgb('#a8acb0'), metallic=1.0, rough=0.18)
    top, bot = P(1407, 477, -62), P(1373, 673, -62)
    axis = (bot - top).normalized()

    def on_spindle(y):
        return top + (bot - top) * ((y - 477) / (673 - 477))

    rod(top - axis * 6 * S, bot + axis * 6 * S, 5 * S, mech)
    for e in (top - axis * 8 * S, bot + axis * 8 * S):
        sphere(7 * S, e, mech)
    # (the posts: from the spindle's top and middle to the first two valves' casings, and a strap from its
    # foot down to the tube that turns in to the fourth valve, a knuckle round the spindle at each)
    for y, foot in ((481, P(1354, 441, -26)), (575, P(1343, 569, -26)), (667, P(1306, 785, -16))):
        knuckle = on_spindle(y)
        cyl(8.5 * S, 12 * S, knuckle, aim(axis), mech, verts=32)
        rod(knuckle, foot, 4.5 * S, mech)
        sphere(6.5 * S, foot, mech)
    for (rx, ry), y, length in zip(rotors, (505, 550, 600, 655), (78, 118, 118, 116)):
        hub = on_spindle(y)
        hx = 1407 + (1373 - 1407) * (y - 477) / (673 - 477)
        cyl(8 * S, 13 * S, hub, aim(axis), capm, verts=32)
        # (a coil spring above each lever's hub)
        for k in range(4):
            torus(8.5 * S, 1.4 * S, hub - axis * (11 + 3.2 * k) * S, aim(axis), mech)
        shape = [(length + 17 * math.cos(R(a)), 17 * math.sin(R(a))) for a in range(-125, 126, 12)] + [(20, 4.5), (0, 5.5), (0, -5.5), (20, -4.5)]
        paddle = outline([(x * S, yy * S) for x, yy in shape], 0, 4 * S, capm, 'lever', bevel=0.0007)
        paddle.rotation_euler = (R(90 - 15), 0, R(-8))
        paddle.location = P(hx + 4, y, -66)
        # the valve's stop arm on its cap, pointing at the lever; the lever's root arm pointing back at it
        cap = P(rx, ry, -59)
        toward = Vector(((hx - rx), 0, -(y - ry))).normalized()
        arm_end = cap + toward * 25 * S
        root = hub - toward * 19 * S + Vector((0, 3 * S, 0))
        rod(cap, arm_end, 3.6 * S, mech)
        rod(hub, root, 3.6 * S, capm)
        for j in (arm_end, root):
            sphere(4.6 * S, j, mech)
        rod(root, arm_end, 2.9 * S, mech)

    # (turned as a catalogue shows it: the coil up on our left, the bell down to our right)
    rim = throat + ax * 493 * BL * S
    turn(before, (0, 0, Z0), (0, R(-140), 0))
    spin = Euler((0, R(-140), 0)).to_matrix()
    rim, mouth = spin @ (rim - Vector((0, 0, Z0))) + Vector((0, 0, Z0)), spin @ ax
    cam, target = frame(before, lens=135, fill=0.86, elev=5, dist=4.0)
    # (a white card under the bell's mouth, seen only in its reflections, as a studio sets one: without
    # it the inside of a bell turned down shows only the dark room)
    bpy.ops.mesh.primitive_plane_add(size=0.6, location=rim + mouth * 0.16)
    card = bpy.context.object
    card.rotation_euler = aim(-mouth)
    card.visible_camera = False
    card.visible_shadow = False
    card.visible_diffuse = False
    glow = mat('card', (1, 1, 1), emission=(1.0, 0.95, 0.88))
    glow.node_tree.nodes['Principled BSDF'].inputs['Emission Strength'].default_value = 1.15
    card.data.materials.append(glow)
    area('soft', target + Vector((0, -1.6, 1.6)), target, 300, 1.6)
    # (a low light before the bell, so its throat shows lit as in a studio picture, not black)
    area('bell', target + Vector((0.9, -2.6, -0.45)), target + Vector((0.12, 0, -0.1)), 520, 1.8)
    studio(target, spread=0.7)


def mesh_mat(name, color, pitch=0.0016):
    """Woven wire mesh: metal with its weave as a fine crossed ripple, darker where it is seen square on
    (through the holes to the dark inside) and brighter where it turns away (the wires overlap), as a
    microphone's grille looks."""
    m = mat(name, srgb(color), metallic=0.75, rough=0.5)
    nt = m.node_tree
    b = nt.nodes['Principled BSDF']
    tc = nt.nodes.new('ShaderNodeTexCoord')
    waves = []
    for axis in ('X', 'Z'):
        w = nt.nodes.new('ShaderNodeTexWave')
        w.wave_type = 'BANDS'
        w.bands_direction = axis
        w.inputs['Scale'].default_value = 1.0 / pitch
        nt.links.new(tc.outputs['Object'], w.inputs['Vector'])
        waves.append(w)
    mix = nt.nodes.new('ShaderNodeMath')
    mix.operation = 'MULTIPLY'
    nt.links.new(waves[0].outputs['Fac'], mix.inputs[0])
    nt.links.new(waves[1].outputs['Fac'], mix.inputs[1])
    bump = nt.nodes.new('ShaderNodeBump')
    bump.inputs['Strength'].default_value = 0.7
    bump.inputs['Distance'].default_value = 0.0004
    nt.links.new(mix.outputs['Value'], bump.inputs['Height'])
    nt.links.new(bump.outputs['Normal'], b.inputs['Normal'])
    lw = nt.nodes.new('ShaderNodeLayerWeight')
    lw.inputs['Blend'].default_value = 0.35
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].color = (*[c * 0.2 for c in srgb(color)], 1)
    ramp.color_ramp.elements[1].position = 0.85
    ramp.color_ramp.elements[1].color = (*srgb(color), 1)
    nt.links.new(lw.outputs['Facing'], ramp.inputs['Fac'])
    shade = nt.nodes.new('ShaderNodeMixRGB')
    shade.blend_type = 'MULTIPLY'
    shade.inputs['Fac'].default_value = 0.7
    nt.links.new(ramp.outputs['Color'], shade.inputs['Color1'])
    nt.links.new(mix.outputs['Value'], shade.inputs['Color2'])
    nt.links.new(shade.outputs['Color'], b.inputs['Base Color'])
    return m


def mic():
    """A large-diaphragm studio condenser microphone for voices, laid out from measured pictures of real
    ones (its proportions, the elastic mount, the pop filter, the boom stand), its design our own: a
    slim dark body with a satin ring under a woven-mesh head, rounded at its top edge, upright in an
    elastic spider mount at the end of a boom. The boom runs back from the mount to its clutch on the
    stand's pole, a pop filter stands before the mic's front on a gooseneck clamped to the boom, and
    the cable runs from the connector under the mic, in a loose loop, back along the boom and down the
    pole."""
    paint = mat('mic body', srgb('#17181a'), rough=0.42, coat=0.12)
    trim = mat('trim', srgb('#c9ccd0'), metallic=1.0, rough=0.22)
    head = mesh_mat('headbasket', '#c8cbce')
    inner = mat('inner', srgb('#101011'), rough=0.6)
    black = mat('black metal', srgb('#161616'), rough=0.32, coat=0.2)
    rubber = mat('rubber', srgb('#0e0e0e'), rough=0.7, spec=0.3)
    cord = mat('elastic', srgb('#1a1a1a'), rough=0.85)
    gauze = mat('pop mesh', srgb('#26262a'), rough=0.6)
    gauze.node_tree.nodes['Principled BSDF'].inputs['Alpha'].default_value = 0.26
    gauze.blend_method = 'BLEND'
    cable = mat('cable', srgb('#121212'), rough=0.55, coat=0.1)
    up = Vector((0, 0, 1))
    cam_dir = Vector((math.sin(R(10)), -math.cos(R(10)), 0))
    # the mic's front faces 45 degrees to our left of the camera: toward the singer, the pop filter before it
    F = Matrix.Rotation(R(-45), 3, 'Z') @ cam_dir
    B = -F
    SIDE = Vector((-F.y, F.x, 0))
    if SIDE.dot(cam_dir) < 0:
        SIDE = -SIDE

    # the boom: from under the mount back and away to its clutch on the pole
    E = B * 0.085 + up * 1.488
    D = (B + up * -0.42).normalized()
    C = E + D * 0.42
    P = Vector((-D.y, D.x, 0)).normalized()
    if P.dot(cam_dir) < 0:
        P = -P
    # (the stand's pole and the cable down it first: the camera frames what is above them)
    rod(C - up * 0.03, Vector((C.x, C.y, 0.0)), 0.0125, black)
    tube([C + D * 0.03 - up * 0.02, C + D * 0.03 - up * 0.08, C + Vector((0.004, 0.012, -0.3)), Vector((C.x + 0.01, C.y + 0.02, 0.2))], 0.0032, cable, name='cable down')
    before = set(bpy.data.objects)
    rod(C, C + D * 0.2, 0.0115, black)
    cyl(0.0135, 0.035, C + D * 0.2, aim(D), rubber, verts=32)

    # the microphone: its body tapering a little toward the connector, the ring, the head
    Z_HEAD, Z_RING, Z_BODY = 1.592, 1.578, 1.46
    lathe([(0.0, Z_BODY - 0.016), (0.0175, Z_BODY - 0.016), (0.021, Z_BODY - 0.012), (0.023, Z_BODY - 0.006),
           (0.0232, Z_BODY), (0.024, Z_BODY + 0.06), (0.0245, Z_RING - 0.002), (0.0245, Z_RING)], paint, segments=96, name='body')
    lathe([(0.0244, Z_RING), (0.0284, Z_RING + 0.001), (0.0286, Z_HEAD - 0.001), (0.0272, Z_HEAD)], trim, segments=96, name='ring')
    # the head: upright sides, its top edge rounded and its top nearly flat
    hp = [(0.0278, Z_HEAD), (0.028, Z_HEAD + 0.04)]
    hp += [(0.016 + 0.012 * math.cos(R(a)), Z_HEAD + 0.04 + 0.022 * math.sin(R(a))) for a in range(10, 91, 10)]
    hp += [(0.008, Z_HEAD + 0.0635), (0.0, Z_HEAD + 0.064)]
    lathe(hp, head, segments=128, name='headbasket')
    # (the inner basket dark behind the mesh, and the mesh's frame: a band round its foot)
    cyl(0.025, 0.056, up * (Z_HEAD + 0.03), m=inner, verts=64)
    torus(0.0279, 0.0012, up * (Z_HEAD + 0.003), m=trim)
    # the connector under it and the cable's plug: its latch ring, its barrel, the boot
    lathe([(0.0108, 0.0), (0.0108, 0.044), (0.0104, 0.047), (0.0098, 0.049)], black, loc=up * (Z_BODY - 0.065), name='plug')
    cyl(0.0112, 0.006, up * (Z_BODY - 0.02), m=trim, verts=40)
    lathe([(0.0035, -0.035), (0.0045, -0.02), (0.0075, -0.006), (0.0098, 0.0)], rubber, loc=up * (Z_BODY - 0.065), name='boot')

    # the elastic mount: two outer rings joined by struts round the back and sides, two small rings
    # clasping the body, crossed elastic cords between them, arms back to the swivel and its knob
    Z_LO, Z_HI = 1.474, 1.566
    for z in (Z_LO, Z_HI):
        torus(0.05, 0.0026, up * z, m=black)
        torus(0.0262, 0.0022, up * (z + (0.008 if z == Z_LO else -0.008)), m=black)
    # (none across the front: it stays open to the voice)
    for a in (-75, 0, 75):
        d = Matrix.Rotation(R(a), 3, 'Z') @ B
        tube([d * 0.05 + up * Z_LO, d * 0.056 + up * (Z_LO + 0.03), d * 0.056 + up * (Z_HI - 0.03), d * 0.05 + up * Z_HI], 0.0024, black, name='strut')
    # (at each ring the elastic is laced in a zigzag star from the outer ring in to the small one; across
    # the sides it crosses between the levels)
    for z_out, z_in in ((Z_LO, Z_LO + 0.008), (Z_HI, Z_HI - 0.008)):
        for k in range(10):
            a, b = Matrix.Rotation(R(36 * k), 3, 'Z') @ B, Matrix.Rotation(R(36 * k + 18), 3, 'Z') @ B
            tube([a * 0.049 + up * z_out, b * 0.0275 + up * z_in], 0.0011, cord, name='cord')
            tube([b * 0.0275 + up * z_in, Matrix.Rotation(R(36), 3, 'Z') @ a * 0.049 + up * z_out], 0.0011, cord, name='cord')
    for a in (80, 100, 260, 280):
        d = Matrix.Rotation(R(a), 3, 'Z') @ B
        for z_out, z_in in ((Z_HI, Z_LO + 0.008), (Z_LO, Z_HI - 0.008)):
            tube([d * 0.049 + up * z_out, d * 0.0275 + up * z_in], 0.0011, cord, name='cord')
    hinge = B * 0.075 + up * 1.52
    tube([B * 0.05 + up * Z_HI, B * 0.064 + up * 1.546, hinge + up * 0.008], 0.0032, black, name='arm')
    tube([B * 0.05 + up * Z_LO, B * 0.064 + up * 1.494, hinge - up * 0.008], 0.0032, black, name='arm')
    box((0.02, 0.016, 0.026), hinge, (0, 0, math.atan2(B.y, B.x)), black, bevel=0.003)
    cyl(0.013, 0.011, hinge + SIDE * 0.015, aim(SIDE), black, verts=12)
    cyl(0.006, 0.008, hinge + SIDE * 0.0095, aim(SIDE), black, verts=24)
    rod(hinge - up * 0.01, E + D * 0.01, 0.0065, black)

    # the boom up to the clutch: its thin end, the locking collar, the sleeve
    L1 = 0.16
    rod(E, E + D * L1, 0.0082, black)
    cyl(0.0135, 0.022, E + D * L1, aim(D), black, verts=32)
    rod(E + D * L1, C, 0.0105, black)
    # the clutch: a sleeve round the boom on a pivot across it, its T-handle toward us
    cyl(0.0165, 0.07, C, aim(D), black, verts=40)
    cyl(0.02, 0.05, C - up * 0.026, aim(P), black, verts=40)
    rod(C - up * 0.026 + P * 0.025, C - up * 0.026 + P * 0.05, 0.0045, black)
    rod(C - up * 0.026 + P * 0.05 - up * 0.025, C - up * 0.026 + P * 0.05 + up * 0.025, 0.006, rubber)
    cyl(0.016, 0.05, C - up * 0.06, m=black, verts=40)

    # the pop filter: a thin round frame, two layers of gauze, its clamp at the foot, and the gooseneck
    # round to it from a clamp on the boom
    pc = up * 1.622 + F * 0.105
    rot = aim(F)
    torus(0.0765, 0.0038, pc, rot, black)
    for off in (-0.003, 0.003):
        cyl(0.075, 0.0006, pc + F * off, rot, gauze, verts=96)
    foot = pc - up * 0.084
    box((0.016, 0.014, 0.018), foot, (0, 0, math.atan2(F.y, F.x)), black, bevel=0.003)
    clamp = E + D * 0.09 - up * 0.002
    box((0.026, 0.026, 0.032), clamp, (0, 0, math.atan2(D.y, D.x)), black, bevel=0.004)
    cyl(0.008, 0.012, clamp + P * 0.019, aim(P), rubber, verts=24)
    low = (clamp + foot) / 2 - up * 0.07 + SIDE * 0.03
    tube([clamp - up * 0.016, clamp - up * 0.05 + SIDE * 0.01, low, foot - up * 0.05 + SIDE * 0.005, foot - up * 0.008], 0.0045, black, name='gooseneck')

    # the cable from the plug: down in a loose loop and back up to the boom, clipped along under it
    a0 = up * (Z_BODY - 0.1)
    on_boom = lambda t: E + D * t - up * 0.016
    tube([a0, a0 - up * 0.03 + B * 0.005, a0 - up * 0.06 + B * 0.04 + SIDE * 0.01, on_boom(0.1) - up * 0.06, on_boom(0.15) - up * 0.005,
          on_boom(0.22), on_boom(0.33), C + D * 0.03 - up * 0.02], 0.0032, cable, name='cable')
    for t in (0.2, 0.32):
        torus(0.0125, 0.0025, E + D * t - up * 0.004, aim(D), rubber)

    cam, target = frame(before, lens=85, fill=0.84, elev=8, side=10, dist=2.0)
    studio(target, spread=0.45, key=420)
    area('soft', target + Vector((0.3, -1.2, 1.2)), target, 160, 1.2)

SCENES = {
    'french-horn': french_horn,
    'mic': mic,
    'trombone': trombone,
    'tuba': tuba,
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
