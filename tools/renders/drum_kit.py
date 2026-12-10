# A five-piece drum kit on a rug, rendered for the kit window's stage. It is laid out as a right-handed
# drummer plays it, and its sizes and hardware were checked against photos of real kits: a 22 by 18 inch
# kick with its spurs, pedal and the tom holder on it, 10 and 12 inch rack toms over it, a 16 inch floor
# tom on its legs, a 14 inch snare on its stand, the hi-hat on its pedal stand, a crash and a ride on boom
# stands, the throne behind, all on a drum rug.
# blender -b -P drum_kit.py -- OUT.webp [samples]
import math
import os
import sys

import bpy
from mathutils import Euler, Vector

sys.path.insert(0, os.path.dirname(__file__))
from common import add_bump, area, box, camera, cyl, floor_catcher, lathe, mat, render, reset, rod, sphere, srgb, torus, tube
import instruments as I
import percussion as P

R = math.radians


def drum(r, depth, loc, rot, lugs, shell, head, steel, bottom=None):
    """A tom or snare along its own axis, its batter head up the axis: shell, flanged hoops, lugs and rods;
    placed with its middle at `loc`, turned by `rot`."""
    g = P.gather(lambda: P.drum_body(r, depth, shell, head, steel, lugs=lugs, head_under=bottom, vent=True))
    e = Euler(rot)
    g.rotation_euler = e
    g.location = Vector(loc) - e.to_matrix() @ Vector((0, 0, depth / 2))
    return g, e


def kick_body(Rr, depth, shell, batter, front, steel):
    """The kick along local Z: the batter head at 0 (toward the drummer), the front head at `depth`; hoops
    lacquered like the shell; ten claws and T-rods each side, from the hoop to lugs on the shell."""
    lathe([(Rr, 0.003), (Rr, depth - 0.003)], shell, name='shell')
    for z, up, m in ((depth, 1, front), (0.0, -1, batter)):
        flat = [(Rr * f, z + up * 0.005) for f in (0.0, 0.3, 0.6, 0.85, 0.95)]
        P.weld(lathe((flat + [(Rr - 0.006, z + up * 0.005), (Rr + 0.004, z - up * 0.004), (Rr + 0.005, z - up * 0.02)])[::up], m, name='head'))
        lathe([(Rr + 0.004, z - up * 0.028), (Rr + 0.03, z - up * 0.028), (Rr + 0.032, z - up * 0.024), (Rr + 0.032, z + up * 0.01),
               (Rr + 0.028, z + up * 0.014), (Rr + 0.008, z + up * 0.014), (Rr + 0.004, z + up * 0.009)][::up], shell, name='hoop')
        # (a thin chrome inlay round the hoop's face)
        lathe([(Rr + 0.0325, z - up * 0.012), (Rr + 0.0325, z - up * 0.004)], steel, name='inlay')
    at = P.ring_at(0, 0, 0)
    rods = 10
    for k in range(rods):
        for z, up in ((depth, 1), (0.0, -1)):
            a = 2 * math.pi * (k + 0.5) / rods
            tang = Vector((-math.sin(a), math.cos(a), 0))
            P.bar([at(a, Rr + 0.024, z + up * 0.014), at(a, Rr + 0.036, z + up * 0.015), at(a, Rr + 0.038, z - up * 0.024),
                   at(a, Rr + 0.046, z - up * 0.034)], 0.016, 0.004, steel, across=tuple(tang), name='claw', bevel=0.0012)
            rod(at(a, Rr + 0.046, z + up * 0.006), at(a, Rr + 0.026, z - up * 0.12), 0.0035, steel)
            box((0.016, 0.014, 0.045), at(a, Rr + 0.012, z - up * 0.12), (0, 0, a), steel, bevel=0.005)
            p = Vector(at(a, Rr + 0.0465, z + up * 0.01))
            rod(tuple(p - tang * 0.017), tuple(p + tang * 0.017), 0.0042, steel)


def cymbal(r, loc, tilt, bronze, felt, steel, upside_down=False):
    """A cymbal on its stand's top: the felts above and below it, the post through it and the wing nut
    (bell down for a hi-hat's bottom cymbal, which sits on the stand's cup)."""
    e = Euler(tilt)
    up = e.to_matrix() @ Vector((0, 0, 1))
    c = Vector(loc)
    if upside_down:
        P.cymbal_disc(r, tuple(c + up * (r * 0.21)), (tilt[0] + math.pi, tilt[1], tilt[2]), bronze, bell=r * 0.3, bell_h=r * 0.11, drop=r * 0.1)
        return up
    P.cymbal_disc(r, tuple(c), tilt, bronze, bell=r * 0.3, bell_h=r * 0.11, drop=r * 0.1)
    cyl(0.019, 0.012, tuple(c - up * 0.007), tilt, felt, verts=32)
    cyl(0.019, 0.012, tuple(c + up * (r * 0.21 + 0.008)), tilt, felt, verts=32)
    rod(tuple(c - up * 0.02), tuple(c + up * (r * 0.21 + 0.05)), 0.004, steel)
    box((0.042, 0.008, 0.016), tuple(c + up * (r * 0.21 + 0.03)), tilt, steel, bevel=0.003)
    return up


def tripod(x, y, top, steel, rubber, spread=0.27, collar=0.3, legs=(90, 210, 330), brace=True):
    """A stand's tripod: its tube up from the leg collar, three double-braced legs to rubber feet."""
    rod((x, y, 0.1), (x, y, top), 0.0125, steel)
    cyl(0.02, 0.035, (x, y, collar), m=steel, verts=32)
    cyl(0.02, 0.03, (x, y, 0.1), m=steel, verts=32)
    for d in legs:
        a = R(d)
        tang = Vector((-math.sin(a), math.cos(a), 0))
        foot = Vector((x + math.cos(a) * spread, y + math.sin(a) * spread, 0.016))
        for s in (-1, 1):
            rod(Vector((x + math.cos(a) * 0.02, y + math.sin(a) * 0.02, collar)) + tang * 0.006 * s, foot + tang * 0.006 * s, 0.0042, steel)
            if brace:
                mid = Vector((x, y, collar)).lerp(foot, 0.55)
                rod(Vector((x + math.cos(a) * 0.02, y + math.sin(a) * 0.02, 0.1)) + tang * 0.005 * s, mid + tang * 0.006 * s, 0.0032, steel)
        cyl(0.012, 0.028, tuple(foot - Vector((0, 0, 0.002))), m=rubber, verts=24)


def boom(x, y, h, to, steel):
    """A stand's top: the height clamp, the tilter at the tube's top, the boom arm out to the cymbal."""
    cyl(0.019, 0.03, (x, y, h - 0.22), m=steel, verts=32)
    rod((x, y, h - 0.24), (x, y, h), 0.0095, steel)
    sphere(0.018, (x, y, h), steel)
    rod((x, y, h), to, 0.0085, steel)
    rod((x + 0.018, y, h), (x + 0.045, y, h), 0.003, steel)
    box((0.004, 0.014, 0.03), (x + 0.047, y, h), m=steel, bevel=0.001)


def kit(out, samples):
    reset()
    I.common_materials()
    steel = I.CHROME

    # ---- materials ----
    lacquer = mat('lacquer', srgb('#3a0710'), metallic=0.25, rough=0.3, coat=1.0)
    add_bump(lacquer, scale=900, strength=0.03)  # (a sparkle finish's fleck)
    # (a coat a little soft, so the studio's lights spread on the shells instead of standing as dots)
    lacquer.node_tree.nodes['Principled BSDF'].inputs['Coat Roughness'].default_value = 0.14
    coated = mat('coated', srgb('#e8e2d2'), rough=0.6, spec=0.3)
    add_bump(coated, scale=400, strength=0.08)
    clear = mat('clear head', srgb('#d8d4c8'), rough=0.25, coat=0.3)
    black_head = mat('black head', srgb('#111111'), rough=0.35, coat=0.6)
    bronze = P.bronze_mat()
    felt = mat('felt', srgb('#2a2a2c'), rough=0.95)
    rubber = mat('rubber', srgb('#151515'), rough=0.8)
    black = mat('black', srgb('#131315'), rough=0.38, spec=0.35)
    logo = mat('logo', srgb('#e9e1cc'), rough=0.5)

    # ---- the rug: deep red, a woven medallion pattern, a navy border with a gold line ----
    rug = mat('rug', srgb('#4a1512'), rough=0.97)
    nt = rug.node_tree
    pat = nt.nodes.new('ShaderNodeTexNoise')
    pat.inputs['Scale'].default_value = 7
    pat.inputs['Detail'].default_value = 6
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].position = 0.35
    ramp.color_ramp.elements[0].color = (*srgb('#36100e'), 1)
    ramp.color_ramp.elements[1].position = 0.7
    ramp.color_ramp.elements[1].color = (*srgb('#5a2218'), 1)
    nt.links.new(pat.outputs['Fac'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], nt.nodes['Principled BSDF'].inputs['Base Color'])
    add_bump(rug, scale=1400, strength=0.3)
    # (a drum rug is about two metres by one and three quarters: room for every leg and the throne)
    RX, RY, CY = 2.1, 1.85, 0.6
    bpy.ops.mesh.primitive_plane_add(size=1, location=(0, CY, 0.004))
    r = bpy.context.object
    r.scale = (RX, RY, 1)
    r.data.materials.append(rug)
    bord = mat('rug border', srgb('#151a2c'), rough=0.97)
    add_bump(bord, scale=1400, strength=0.3)
    gold = mat('rug line', srgb('#8a6a32'), rough=0.9)
    hx, hy = RX / 2, RY / 2
    for sx, sy, lx, ly in ((RX, 0.1, 0, CY - hy + 0.05), (RX, 0.1, 0, CY + hy - 0.05), (0.1, RY, -hx + 0.05, CY), (0.1, RY, hx - 0.05, CY)):
        box((sx, sy, 0.002), (lx, ly, 0.006), m=bord)
    for sx, sy, lx, ly in ((RX - 0.22, 0.012, 0, CY - hy + 0.115), (RX - 0.22, 0.012, 0, CY + hy - 0.115), (0.012, RY - 0.22, -hx + 0.115, CY), (0.012, RY - 0.22, hx - 0.115, CY)):
        box((sx, sy, 0.002), (lx, ly, 0.0065), m=gold)
    floor_catcher()

    # ---- the kit: a right-handed five-piece, seen from the front (the drummer's left is our right) ----
    # The drummer sits at y=1.05 facing us; x>0 is their left, x<0 their right.

    # the throne: a round padded seat on a threaded post and a double-braced tripod
    TH = (0.0, 1.1)
    tripod(TH[0], TH[1], 0.46, steel, rubber, spread=0.26, collar=0.3)
    cyl(0.03, 0.06, (TH[0], TH[1], 0.47), m=steel, verts=32)
    seat = mat('seat', srgb('#161616'), rough=0.6, spec=0.3)
    add_bump(seat, scale=500, strength=0.1)
    cyl(0.17, 0.035, (TH[0], TH[1], 0.515), m=black, verts=64)
    s = cyl(0.175, 0.075, (TH[0], TH[1], 0.57), m=seat, verts=64)
    s.modifiers['bevel'].width = 0.03
    s.modifiers['bevel'].segments = 6

    # the kick: 22 by 18 inches, its front head to us, the batter head to the pedal
    KR, KD, KY = 0.2794, 0.457, 0.22
    KZ = KR + 0.032
    g = P.gather(lambda: kick_body(KR, KD, lacquer, coated, black_head, steel))
    g.rotation_euler = (R(90), 0, 0)
    g.location = (0, KY + KD / 2, KZ)
    front = KY - KD / 2 - 0.006
    bpy.ops.object.text_add(location=(0, front - 0.002, KZ + 0.02), rotation=(R(90), 0, 0))
    t = bpy.context.object
    t.data.body = 'HO[LO]'
    t.data.align_x = 'CENTER'
    t.data.size = 0.11
    t.data.extrude = 0.0006
    t.data.materials.append(logo)
    torus(0.05, 0.006, (0.13, front - 0.003, KZ - 0.13), (R(90), 0, 0), steel)
    cyl(0.05, 0.004, (0.13, front - 0.001, KZ - 0.13), (R(90), 0, 0), mat('port', srgb('#020202'), rough=0.9))
    # its spurs: out from brackets low on each side near the front, down to rubber tips on the rug
    for sx in (-1, 1):
        b = Vector((sx * (KR + 0.02) * math.cos(R(25)), KY - 0.1, KZ - (KR + 0.02) * math.sin(R(25))))
        box((0.03, 0.05, 0.04), tuple(b), (0, R(-25 * sx), 0), steel, bevel=0.006)
        tip = Vector((sx * (KR + 0.14), KY - 0.2, 0.02))
        rod(tuple(b), tuple(tip), 0.0075, steel)
        cyl(0.011, 0.03, tuple(tip), tuple(P.aim(tip - b)), rubber, verts=24)
    # the tom holder: a block on the shell's top, its post, an arm out to each tom's bracket
    TOPZ = KZ + KR
    box((0.07, 0.1, 0.03), (0, KY + 0.02, TOPZ + 0.01), m=steel, bevel=0.008)
    rod((0, KY + 0.02, TOPZ + 0.02), (0, KY + 0.02, TOPZ + 0.11), 0.012, steel)
    cyl(0.022, 0.04, (0, KY + 0.02, TOPZ + 0.085), m=steel, verts=32)

    # the rack toms: the 10 inch over the kick to the drummer's left, the 12 inch to their right, each tipped
    # toward the drummer and turned in toward the middle
    for x, rr, dp, ry in ((0.152, 0.127, 0.203, R(-9)), (-0.172, 0.152, 0.229, R(9))):
        rot = (R(-18), ry, 0)
        c = Vector((x, KY + 0.08, TOPZ + 0.035 + dp / 2 + rr * math.sin(R(18))))
        _, e = drum(rr, dp, tuple(c), rot, 6, lacquer, coated, steel, bottom=clear)
        # its mount bracket on the shell's side toward the middle, the arm to it from the holder's post
        side = e.to_matrix() @ Vector((-math.copysign(1, x), 0, 0))
        mount = c + side * (rr + 0.012)
        box((0.03, 0.03, 0.05), tuple(mount), rot, steel, bevel=0.006)
        elbow = Vector((x * 0.35, KY + 0.03, TOPZ + 0.1))
        rod((0, KY + 0.02, TOPZ + 0.1), tuple(elbow), 0.01, steel)
        rod(tuple(elbow), tuple(mount), 0.01, steel)
        sphere(0.016, tuple(elbow), steel)

    # the floor tom at the drummer's right knee, its head a little under the snare's, on three legs
    FT = (-0.52, 0.74)
    FR, FD = 0.2032, 0.406
    fz = 0.62 - FD / 2
    drum(FR, FD, (FT[0], FT[1], fz), (0, 0, R(20)), 8, lacquer, coated, steel, bottom=clear)
    for d in (100, 220, 340):
        a = R(d)
        b = (FT[0] + math.cos(a) * (FR + 0.03), FT[1] + math.sin(a) * (FR + 0.03), fz + 0.06)
        box((0.035, 0.03, 0.05), (FT[0] + math.cos(a) * (FR + 0.012), FT[1] + math.sin(a) * (FR + 0.012), fz + 0.06), (0, 0, a), steel, bevel=0.006)
        foot = (FT[0] + math.cos(a) * (FR + 0.1), FT[1] + math.sin(a) * (FR + 0.1), 0.02)
        rod((b[0], b[1], b[2] + 0.04), foot, 0.0065, steel)
        cyl(0.012, 0.03, foot, m=rubber, verts=24)

    # the snare between the drummer's knees, a little to their left, its head at 65 cm tipped toward them,
    # in its stand's basket
    SN = (0.21, 0.68)
    SZ = 0.585
    drum(0.1778, 0.14, (SN[0], SN[1], SZ), (R(-7), R(-4), 0), 10, steel, coated, steel, bottom=clear)
    tripod(SN[0], SN[1], SZ - 0.13, steel, rubber, spread=0.25, collar=0.28, legs=(30, 150, 270))
    hub = Vector((SN[0], SN[1], SZ - 0.1))
    sphere(0.02, tuple(hub - Vector((0, 0, 0.03))), steel)
    for d in (90, 210, 330):
        a = R(d)
        rod(tuple(hub + Vector((math.cos(a) * 0.02, math.sin(a) * 0.02, 0))), tuple(hub + Vector((math.cos(a) * 0.17, math.sin(a) * 0.17, 0.02))), 0.005, steel)
        cyl(0.008, 0.05, tuple(hub + Vector((math.cos(a) * 0.185, math.sin(a) * 0.185, 0.035))), m=rubber, verts=20)

    # the kick pedal at the batter head, under the drummer's right foot: its footboard and heel plate, the
    # frame with the beater shaft up to the felt beater against the head, its spring, the hoop clamp
    BY = KY + KD / 2 + 0.03
    box((0.11, 0.07, 0.006), (0, BY + 0.31, 0.006), m=black, bevel=0.002)
    P.bar([Vector((0, BY + 0.28, 0.02)), Vector((0, BY + 0.04, 0.1))], 0.085, 0.008, steel, across=(1, 0, 0), name='footboard', bevel=0.003)
    box((0.15, 0.06, 0.008), (0, BY + 0.02, 0.006), m=black, bevel=0.002)
    for sx in (-1, 1):
        rod((sx * 0.06, BY + 0.02, 0.01), (sx * 0.06, BY + 0.02, 0.2), 0.009, black)
    rod((-0.06, BY + 0.02, 0.19), (0.06, BY + 0.02, 0.19), 0.006, steel)
    tube([(0.07, BY + 0.02, 0.06), (0.075, BY + 0.02, 0.1), (0.07, BY + 0.02, 0.14)], 0.006, steel, name='spring')
    rod((0, BY + 0.02, 0.19), (0, KY + KD / 2 + 0.035, 0.36), 0.0045, steel)
    cyl(0.03, 0.05, (0, KY + KD / 2 + 0.03, 0.36), (R(90), 0, 0), mat('beater', srgb('#e8e2d4'), rough=0.9), verts=32)
    box((0.06, 0.03, 0.02), (0, KY + KD / 2 + 0.01, 0.025), m=black, bevel=0.003)

    # the hi-hat at the drummer's left, by their left foot: its pedal stand, the bottom cymbal bell down on the
    # tube's cup, the top one bell up on the clutch, the pull rod through both, the footboard toward the drummer
    HH = (0.6, 0.78)
    HZ = 0.92
    tripod(HH[0], HH[1], HZ, steel, rubber, spread=0.27, collar=0.28, legs=(0, 120, 240), brace=False)
    rod((HH[0], HH[1], HZ), (HH[0], HH[1], HZ + 0.14), 0.004, steel)
    cyl(0.016, 0.015, (HH[0], HH[1], HZ + 0.002), m=felt, verts=32)
    cymbal(0.1778, (HH[0], HH[1], HZ + 0.01 - 0.1778 * 0.21), (0, R(-2), 0), bronze, felt, steel, upside_down=True)
    cymbal(0.1778, (HH[0], HH[1], HZ + 0.045), (0, 0, 0), bronze, felt, steel)
    cyl(0.012, 0.03, (HH[0], HH[1], HZ + 0.08), m=steel, verts=24)
    P.bar([Vector((HH[0], HH[1] + 0.33, 0.02)), Vector((HH[0], HH[1] + 0.07, 0.1))], 0.08, 0.008, steel, across=(1, 0, 0), name='hh footboard', bevel=0.003)
    box((0.1, 0.07, 0.006), (HH[0], HH[1] + 0.36, 0.006), m=black, bevel=0.002)
    box((0.12, 0.08, 0.008), (HH[0], HH[1] + 0.03, 0.006), m=black, bevel=0.002)
    for sx in (-1, 1):
        rod((HH[0] + sx * 0.035, HH[1] + 0.02, 0.01), (HH[0] + sx * 0.012, HH[1], 0.3), 0.006, steel)

    # the crash over the hi-hat and the small tom, the ride over the floor tom, on boom stands, each tipped
    # toward the drummer
    CR = Vector((0.44, 0.3, 1.15))
    tripod(0.82, 0.32, 0.74, steel, rubber, spread=0.3, collar=0.32)
    boom(0.82, 0.32, 0.96, tuple(CR - Vector((0, 0, 0.03))), steel)
    cymbal(0.2286, tuple(CR), (R(-16), R(-9), 0), bronze, felt, steel)
    RI = Vector((-0.66, 0.42, 1.03))
    tripod(-0.98, 0.5, 0.72, steel, rubber, spread=0.3, collar=0.32)
    boom(-0.98, 0.5, 0.94, tuple(RI - Vector((0, 0, 0.03))), steel)
    cymbal(0.2667, tuple(RI), (R(-12), R(10), 0), bronze, felt, steel)

    # ---- light and camera ----
    P.reflections(top=0.75, bottom=0.12)
    area('key', (-2.2, -2.6, 3.0), (0, 0.45, 0.6), 520, 2.5, (1.0, 0.95, 0.88))
    area('fill', (2.8, -2.2, 1.6), (0, 0.45, 0.6), 140, 3.0, (0.85, 0.9, 1.0))
    area('rim', (0.5, 3.6, 2.8), (0, 0.45, 0.8), 600, 2.0)
    area('soft', (0, -1.8, 2.6), (0, 0.4, 0.7), 160, 1.8)
    camera((0.6, -4.1, 1.95), (0.0, 0.5, 0.46), lens=50)
    render(out, samples=samples)


if __name__ == '__main__':
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    out = argv[0] if argv else 'drum-kit.webp'
    samples = int(argv[1]) if len(argv) > 1 else None
    kit(out, samples)
