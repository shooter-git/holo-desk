# The pieces every instrument module shares (its materials, a guitar's stand, standing a body up) and the
# two pictures drawn here: the trumpet and the saxophone. The other instruments live in a module for each
# kind (strings.py, winds.py, brass.py, keys.py, percussion.py, world.py, synths.py), each laid out from a
# measured photo of a real one; render-all.sh makes them all.
# blender -b -P instruments.py -- NAME OUT.webp [samples]   (NAME: one of SCENES below)
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(__file__))
from common import (add_bump, area, box, camera, cyl, floor_catcher, lathe, mat, render, reset, rod, sphere, srgb,
                    studio, torus, tube)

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


# ---- a body stood up, a guitar's stand ----


def upright(o, base_z, y=0.0):
    """Stands a flat outline (drawn in x, y, thick in z) up: its height up, its front toward us."""
    o.rotation_euler = (R(90), 0, 0)
    o.location = (0, y, base_z)
    return o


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


# ---- the trumpet and the saxophone ----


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


SCENES = {
    'trumpet': trumpet,
    'sax': sax,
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
