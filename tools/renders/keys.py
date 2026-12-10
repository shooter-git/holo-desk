# The keyboard and mallet instruments' pictures for their windows' stage: an upright piano, a piano
# accordion, a concert marimba and a vibraphone. Each was laid out from a measured photo of a real one
# (the sizes in metres, the camera where a buyer would stand) and is placed as a player would find it:
# the low notes to the player's left, the naturals' row of bars nearest the player.
# blender -b -P keys.py -- NAME OUT.webp [samples]   (NAME: one of SCENES below)
import math
import os
import sys

import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(__file__))
from common import (area, box, camera, cone, cyl, floor_catcher, keyboard, lathe, mat, outline, render, reset,
                    rod, sphere, srgb, studio, tube)
import instruments as I

R = math.radians


# ---- helpers ----

def side_outline(points, x0, x1, m, name='side', bevel=0.004):
    """A flat outline drawn in (y, z), the depth and height of a part seen from its side, raised along x from x0 to x1."""
    o = outline(points, x0, x1, m, name, bevel=bevel)
    # (the outline's own x, y and z become the world's y, z and x)
    o.rotation_euler = Matrix(((0, 0, 1), (1, 0, 0), (0, 1, 0))).to_euler()
    return o


def front_outline(points, y0, y1, m, name='front', bevel=0.004):
    """A flat outline drawn in (x, z), as a part is seen from the front, raised back along y from y0 to y1."""
    o = outline(points, -y1, -y0, m, name, bevel=bevel)
    o.rotation_euler = (R(90), 0, 0)
    return o


def taper_leg(top, bottom, z0, z1, x, y, m):
    """A square leg narrowing from `top` wide at z1 to `bottom` wide at z0, its faces square to the case."""
    o = cone(top / math.sqrt(2), bottom / math.sqrt(2), z1 - z0, (x, y, (z0 + z1) / 2), (0, 0, R(45)), m, verts=4)
    o.rotation_euler = (math.pi, 0, R(45))
    for p in o.data.polygons:
        p.use_smooth = False
    b = o.modifiers.new('bevel', 'BEVEL')
    b.width = 0.003
    b.segments = 2
    return o


def arc_pts(cy, cz, r, a0, a1, n=8):
    """Points round an arc in a side outline's (y, z), its angles in degrees."""
    return [(cy + r * math.cos(R(a0 + (a1 - a0) * k / n)), cz + r * math.sin(R(a0 + (a1 - a0) * k / n))) for k in range(n + 1)]


def card(loc, target, w, h, strength, fade=1.5, color=(1, 1, 1)):
    """A softbox only reflections see: a glowing card facing `target`, brightest along its top edge and
    fading down it (`fade` the power of the fall), as a studio's diffusers draw long soft gradients on
    lacquer and polished metal."""
    bpy.ops.mesh.primitive_plane_add(size=1, location=loc)
    o = bpy.context.object
    o.scale = (w, h, 1)
    o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('Z', 'Y').to_euler()
    m = bpy.data.materials.new('card')
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    pw = nt.nodes.new('ShaderNodeMath')
    pw.operation = 'POWER'
    pw.inputs[1].default_value = fade
    mul = nt.nodes.new('ShaderNodeMath')
    mul.operation = 'MULTIPLY'
    mul.inputs[1].default_value = strength
    em = nt.nodes.new('ShaderNodeEmission')
    em.inputs['Color'].default_value = (*color, 1)
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    nt.links.new(tc.outputs['Generated'], sep.inputs['Vector'])
    nt.links.new(sep.outputs['Y'], pw.inputs[0])
    nt.links.new(pw.outputs[0], mul.inputs[0])
    nt.links.new(mul.outputs[0], em.inputs['Strength'])
    nt.links.new(em.outputs[0], out.inputs['Surface'])
    o.data.materials.append(m)
    o.visible_camera = False
    o.visible_shadow = False
    o.visible_diffuse = False
    return o


# ---- the upright piano ----

def upright_piano():
    """An upright piano, three-quarters from its treble side, laid out from a measured photo of a real one
    (its case 1.52 m wide and 1.32 m tall, 0.66 m deep at its arms): the lid closed over the top, the
    upper panel, the music desk leaning back with its ledge, the fallboard folded back under it on its
    long brass hinge, the 88 keys between the two arms, each arm on a console leg standing on its toe
    block, the knee board behind them, and three brass pedals through the toe rail. Its case is black
    lacquer; its casters brass."""
    gloss = mat('lacquer', srgb('#070707'), rough=0.1, coat=1.0)
    satin = mat('lacquer dark', srgb('#060606'), rough=0.3, coat=0.6)
    brass = mat('brass', srgb('#d6ad55'), metallic=1.0, rough=0.22)
    felt = mat('felt', srgb('#8a1420'), rough=0.9)
    keytop = mat('keys', srgb('#f4f0e6'), rough=0.3, coat=0.3)
    sharps = mat('sharps', srgb('#0b0b0b'), rough=0.3, coat=0.4)
    W, X = 1.52, 0.76            # the case's width; its sides' outer faces
    XI = 0.725                   # the sides' inner faces
    # the sides, the lid over them, the upper panel and the moulding under it
    for s in (-1, 1):
        box((X - XI, 0.42, 1.27), (s * (X + XI) / 2, 0.19, 0.665), m=gloss, bevel=0.01)
    box((W + 0.03, 0.455, 0.026), (0, 0.1825, 1.313), m=gloss, bevel=0.009)
    box((2 * XI, 0.02, 0.255), (0, 0.01, 1.1725), m=gloss, bevel=0.003)
    box((2 * XI, 0.05, 0.026), (0, -0.012, 1.033), m=gloss, bevel=0.008)
    # the music desk leaning back, its ledge, and the fallboard folded under it on its hinge
    box((2 * XI - 0.04, 0.024, 0.17), (0, -0.062, 0.945), (R(-16), 0, 0), gloss, bevel=0.006)
    box((0.86, 0.05, 0.016), (0, -0.103, 0.861), m=gloss, bevel=0.005)
    box((0.86, 0.008, 0.012), (0, -0.124, 0.872), m=gloss, bevel=0.003)
    # (behind it all, the case's inside: dark, so nothing shows through between the boards)
    box((2 * XI, 0.02, 0.42), (0, 0.03, 0.83), m=satin)
    box((2 * 0.69, 0.075, 0.012), (0, -0.094, 0.79), (R(-58), 0, 0), satin, bevel=0.003)
    box((2 * 0.665, 0.004, 0.016), (0, -0.124, 0.77), (R(-20), 0, 0), brass, bevel=0.001)
    cyl(0.0032, 2 * 0.665, (0, -0.126, 0.762), (0, R(90), 0), brass, verts=16)
    for i in range(23):
        sphere(0.0015, (-0.64 + i * (1.28 / 22), -0.127, 0.773), satin)
    # the fallboard's cheeks at each end, curving from the arm up to the moulding
    cheek = [(-0.135, 0.8), (0.0, 0.8), (0.0, 1.046), (-0.022, 1.046)] + arc_pts(-0.022, 1.006, 0.04, 90, 160, 5)[1:] + [
        (-0.095, 0.93), (-0.125, 0.85)]
    for s in (-1, 1):
        x0 = s * 0.69
        side_outline(cheek, min(x0, x0 + s * 0.022), max(x0, x0 + s * 0.022), gloss, 'cheek', bevel=0.004)
    # the arms, rounded over at the front, from the case out past the key slip
    arm = [(-0.292, 0.635), (0.0, 0.635), (0.0, 0.806)] + arc_pts(-0.242, 0.756, 0.05, 90, 180, 8)
    for s in (-1, 1):
        side_outline(arm, min(s * 0.69, s * X), max(s * 0.69, s * X), gloss, 'arm', bevel=0.008)
    # the key bed, its front, the key slip across it, the key blocks at each end and the 88 keys
    box((1.38, 0.29, 0.045), (0, -0.14, 0.6625), m=gloss)
    box((1.38, 0.022, 0.046), (0, -0.282, 0.707), m=gloss, bevel=0.005)
    for s in (-1, 1):
        box((0.076, 0.16, 0.046), (s * 0.652, -0.19, 0.7355), m=gloss, bevel=0.006)
    keyboard(-0.611, -0.27, 0.724, 1.222, 52, keytop, sharps, start='A', depth=0.15)
    # the console legs, their brackets under the arms, the toe blocks and their casters
    # (a console under each arm: straight down at the front into the leg, a deep curve behind it)
    bracket = [(-0.292, 0.636), (-0.12, 0.636), (-0.12, 0.618)] + [
        (-0.12 - 0.108 * math.sin(R(a)), 0.618 - 0.09 * (1 - math.cos(R(a)))) for a in range(10, 91, 10)] + [
        (-0.228, 0.5), (-0.284, 0.5), (-0.284, 0.58)] + [
        (-0.284 - 0.008 * math.sin(R(a)), 0.58 + 0.05 * (1 - math.cos(R(a)))) for a in range(15, 91, 15)]
    for s in (-1, 1):
        xl = s * 0.722
        side_outline(bracket, xl - 0.031, xl + 0.031, gloss, 'bracket', bevel=0.006)
        taper_leg(0.056, 0.04, 0.12, 0.505, xl, -0.256, gloss)
        box((0.07, 0.33, 0.095), (xl, -0.15, 0.0725), m=gloss, bevel=0.008)
        caster(xl, -0.285, brass)
        caster(s * 0.735, 0.37, brass)
    # the knee board between the legs with its stiles, the toe rail at the foot
    box((2 * XI, 0.02, 0.51), (0, 0.012, 0.385), m=gloss, bevel=0.003)
    for s in (-1, 1):
        box((0.03, 0.02, 0.51), (s * 0.708, -0.004, 0.385), m=gloss, bevel=0.004)
    box((2 * XI, 0.05, 0.1), (0, -0.004, 0.08), m=gloss, bevel=0.008)
    # three pedals through their felt-lined slots in the toe rail
    for x in (-0.105, -0.015, 0.075):
        box((0.03, 0.005, 0.022), (x, -0.0305, 0.072), m=felt)
        box((0.022, 0.12, 0.009), (x, -0.088, 0.072), (R(5), 0, 0), brass, bevel=0.003)
        sphere(1.0, (x, -0.148, 0.075), brass)
        bpy.context.object.scale = (0.026, 0.034, 0.0055)
    # (black lacquer wants dark surroundings and narrow lights: its highlights draw its shape)
    bpy.context.scene.world.node_tree.nodes['Background'].inputs[1].default_value = 0.12
    T = (0.0, 0.1, 0.68)
    area('key', (-2.4, -3.0, 2.8), T, 360, 2.0, (1.0, 0.96, 0.9))
    area('strip', (3.6, -1.2, 1.9), (0.7, 0.0, 0.7), 180, 0.45)
    area('top', (0.4, -0.6, 3.6), T, 140, 1.4)
    area('rim', (-2.0, 3.2, 2.2), T, 220, 1.5)
    # (soft gradients in the lacquer, where a studio's white walls and floor would show in it)
    card((-2.6, -2.6, 1.3), (0, 0, 1.0), 2.4, 2.0, 2.2, fade=1.4)
    card((-1.6, -1.8, 0.03), (0, 0, 0.45), 2.4, 1.0, 2.2, fade=0.7)
    card((2.5, 2.6, 0.8), (0.76, 0.2, 0.7), 2.0, 2.4, 2.6, fade=1.6)
    camera((3.95, -3.9, 2.05), (0.02, 0.06, 0.6), lens=60)


def caster(x, y, m):
    """A brass caster: its wheel and the fork over it."""
    cyl(0.0135, 0.014, (x, y, 0.0135), (0, R(90), 0), m, verts=32)
    box((0.022, 0.02, 0.01), (x, y, 0.028), m=m, bevel=0.003)


# ---- the accordion ----

def rig(objs, pivot, rot):
    """Hangs objects on a pivot and turns them round it together."""
    bpy.ops.object.empty_add(location=pivot)
    e = bpy.context.object
    for o in objs:
        o.parent = e
        o.matrix_parent_inverse = e.matrix_world.inverted()
    e.rotation_euler = rot
    return e


def made(fn):
    """The objects a builder adds."""
    before = set(bpy.data.objects)
    fn()
    return [o for o in bpy.data.objects if o not in before]


def bellows(x0, x1, hy, zc, hz, folds, depth, mats):
    """An accordion's bellows from x0 to x1 round a box `2 hy` deep and `2 hz` tall: its pleats as rings,
    each fold a flat ridge, a slope down into the valley and a slope back up; mats = (ridge, slope out,
    slope back, valley)."""
    import bmesh
    pitch = (x1 - x0) / folds
    rings = []  # (x, inset, material of the faces after it)
    for k in range(folds):
        a = x0 + k * pitch
        rings += [(a, 0.0, 0), (a + pitch * 0.36, 0.0, 1), (a + pitch * 0.56, depth, 3), (a + pitch * 0.7, depth, 2)]
    rings.append((x1, 0.0, 0))
    me = bpy.data.meshes.new('bellows')
    bm = bmesh.new()
    loops = []
    for x, d, _ in rings:
        # (corners clipped a little, as the folds' corner pieces round them)
        c = 0.006
        py, pz = hy - d, hz - d
        pts = [(py - c, pz), (-py + c, pz), (-py, pz - c), (-py, -pz + c), (-py + c, -pz), (py - c, -pz), (py, -pz + c), (py, pz - c)]
        loops.append([bm.verts.new((x, y, zc + z)) for y, z in pts])
    for i in range(len(loops) - 1):
        a, b = loops[i], loops[i + 1]
        n = len(a)
        for j in range(n):
            f = bm.faces.new((a[j], a[(j + 1) % n], b[(j + 1) % n], b[j]))
            f.material_index = rings[i][2]
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new('bellows', me)
    bpy.context.collection.objects.link(o)
    for m in mats:
        o.data.materials.append(m)
    return o, pitch


def ribbon(points, width, thick, m, name='strap'):
    """A flat strap along a path, `width` across in y, lying flat to a face that looks along x."""
    import bmesh
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    rows = [(bm.verts.new((x, y - width / 2, z)), bm.verts.new((x, y + width / 2, z))) for x, y, z in points]
    for (a, b), (c, d) in zip(rows, rows[1:]):
        bm.faces.new((a, b, d, c))
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.data.materials.append(m)
    s = o.modifiers.new('solid', 'SOLIDIFY')
    s.thickness = thick
    o.modifiers.new('smooth', 'SUBSURF').levels = 1
    for p in o.data.polygons:
        p.use_smooth = True
    return o


def accordion():
    """A piano accordion standing on its feet, seen from the front and a little from its treble end,
    laid out from a measured photo of a real full-size one (41 keys, 120 basses; its keyboard 47 cm
    long, its white keys 14 cm). The treble end on our left carries the keyboard along its front edge,
    turned outward toward the player's right hand, the register switches along its inner side and the
    grille beside them; the bellows stand a little open, black with pale paper in their folds and nickel
    corners; the bass end on our right carries the six rows of bass buttons on its front edge, turned
    outward, and the bass strap along its outer side. The bellows strap lies unbuttoned over the top."""
    cell = mat('celluloid', srgb('#0b0b0c'), rough=0.12, coat=1.0)
    cloth = mat('bellows', srgb('#141414'), rough=0.7)
    paper = mat('bellows paper', srgb('#d9d1bf'), rough=0.8)
    nickel = mat('nickel', srgb('#d7d9db'), metallic=1.0, rough=0.18)
    mesh = mat('grille mesh', srgb('#3a3c40'), metallic=1.0, rough=0.45)
    keytop = mat('keys', srgb('#f3eee3'), rough=0.28, coat=0.4)
    sharps = mat('sharps', srgb('#0c0c0c'), rough=0.25, coat=0.5)
    pearl = mat('buttons', srgb('#f1ece2'), rough=0.25, coat=0.6)
    leather = mat('leather', srgb('#1a1512'), rough=0.55, coat=0.15)
    HY, Z0, Z1 = 0.095, 0.022, 0.512      # the boxes' half depth; their foot and top
    ZC, HZ = (Z0 + Z1) / 2, (Z1 - Z0) / 2
    TX0, TX1 = -0.14, -0.006              # the treble box, outer face to its bellows frame
    BX0, BX1 = 0.126, 0.216               # the bass box
    # the treble body: seen from above, square at the bellows, its front slanting back at the keyboard to
    # the outer side where the right thumb rests; its bellows frame, its front: the grille and a band
    KA = R(30)
    KL = 0.162
    kx, ky = TX0 - KL * math.cos(KA), -HY + KL * math.sin(KA)
    o = outline([(TX1, -HY), (TX0, -HY), (kx, ky), (kx, HY), (TX1, HY)], Z0, Z1, cell, 'treble body', bevel=0.016)
    o.modifiers['bevel'].segments = 5
    box((0.006, 2 * HY + 0.002, Z1 - Z0 + 0.002), (TX1 + 0.003, 0, ZC), m=cell, bevel=0.002)
    gx0, gx1, gz0, gz1 = TX0 + 0.016, -0.05, Z0 + 0.03, Z1 - 0.03
    box((gx1 - gx0, 0.004, gz1 - gz0), ((gx0 + gx1) / 2, -HY - 0.0005, ZC), m=mesh)
    # (its slats: straight up from the foot, a band across, then arching over at the top)
    for i in range(9):
        x = gx0 + 0.007 + i * (gx1 - gx0 - 0.014) / 8
        top = gz1 - 0.01 - 0.0025 * abs(i - 4) ** 1.5
        rod((x, -HY - 0.004, gz0 + 0.01), (x, -HY - 0.004, top), 0.0026, nickel)
        sphere(0.0026, (x, -HY - 0.004, top), nickel)
        sphere(0.0026, (x, -HY - 0.004, gz0 + 0.01), nickel)
    rod((gx0 + 0.004, -HY - 0.006, Z0 + 0.17), (gx1 - 0.004, -HY - 0.006, Z0 + 0.17), 0.0026, nickel)
    for (a, b) in (((gx0, gz0), (gx1, gz0)), ((gx0, gz1), (gx1, gz1)), ((gx0, gz0), (gx0, gz1)), ((gx1, gz0), (gx1, gz1))):
        rod((a[0], -HY - 0.003, a[1]), (b[0], -HY - 0.003, b[1]), 0.002, nickel)
    for x in (-0.04, -0.014):
        box((0.0016, 0.002, Z1 - Z0 - 0.03), (x, -HY - 0.0008, ZC), m=nickel)

    # the keyboard along the treble box's front edge: 41 keys, F to A, the low notes at the top; its
    # frame round them, the register switches along its inner side; all turned outward round that edge
    def keys():
        kx0, kx1 = TX0 - 0.162, TX0
        box((kx1 - kx0, 0.036, Z1 - Z0 + 0.014), ((kx0 + kx1) / 2, -HY + 0.018, ZC), m=cell, bevel=0.006)
        whites = 24
        w = (Z1 - Z0 - 0.026) / whites
        top = Z1 - 0.013
        order = 'FGABCDE'
        for i in range(whites):
            z = top - w * (i + 0.5)
            box((0.14, 0.012, w * 0.94), (kx0 + 0.009 + 0.07, -HY - 0.006, z), m=keytop, bevel=0.002)
            if i < whites - 1 and order[i % 7] in 'FGACD':
                box((0.086, 0.012, w * 0.56), (kx1 - 0.012 - 0.043, -HY - 0.014, top - w * (i + 1)), m=sharps, bevel=0.002)
        # (the frame's lip along the keys' ends, its caps at the top and the foot)
        box((0.008, 0.03, Z1 - Z0 + 0.014), (kx0 + 0.002, -HY - 0.0, ZC), m=cell, bevel=0.003)
        for z in (Z1 - 0.004, Z0 + 0.004):
            box((kx1 - kx0, 0.032, 0.014), ((kx0 + kx1) / 2, -HY - 0.0, z), m=cell, bevel=0.005)
        for k in range(11):
            z = Z1 - 0.07 - k * 0.034
            box((0.012, 0.012, 0.024), (kx1 + 0.001, -HY - 0.009, z), (0, 0, R(30)), cell, bevel=0.003)
            box((0.0016, 0.0005, 0.008), (kx1 + 0.0035, -HY - 0.0155, z), (0, 0, R(30)), nickel)
    rig(made(keys), (TX0, -HY, ZC), (0, 0, -KA))

    # the bellows, a little open between the boxes; their corner pieces at each fold
    _, pitch = bellows(TX1 + 0.006, BX0 - 0.006, HY, ZC, HZ, 16, 0.016, (cloth, cloth, cloth, paper))
    for k in range(17):
        x = TX1 + 0.006 + k * pitch
        for sy in (-1, 1):
            for sz in (-1, 1):
                box((0.003, 0.013, 0.013), (x + 0.0012, sy * (HY - 0.004), ZC + sz * (HZ - 0.004)), m=nickel, bevel=0.0012)
    # the bass box, its front-outer corner cut back on a slant for the button board; its frame, its band
    CH = 0.062
    o = outline([(BX0, -HY), (BX1 - CH, -HY), (BX1, -HY + CH * 0.8), (BX1, HY), (BX0, HY)], Z0, Z1, cell, 'bass box', bevel=0.016)
    o.modifiers['bevel'].segments = 5
    box((0.006, 2 * HY + 0.002, Z1 - Z0 + 0.002), (BX0 - 0.003, 0, ZC), m=cell, bevel=0.002)
    for x in (BX0 + 0.008, BX0 + 0.016):
        box((0.0016, 0.002, Z1 - Z0 - 0.03), (x, -HY - 0.0008, ZC), m=nickel)
    # 120 buttons in six rows on the slant, each row a little lower than the one before it
    ang = math.atan2(CH * 0.8, CH)
    u = Vector((math.cos(ang), math.sin(ang), 0))      # along the slant, outward
    n = Vector((math.sin(ang), -math.cos(ang), 0))     # out of it
    c0 = Vector((BX1 - CH, -HY, 0))
    span = math.hypot(CH, CH * 0.8)
    for col in range(20):
        for row in range(6):
            p = c0 + u * (span * (0.1 + row * 0.16)) + Vector((0, 0, Z1 - 0.045 - col * 0.0206 - row * 0.0069))
            o = cyl(0.0056, 0.01, p + n * 0.002, (0, 0, 0), pearl, verts=24)
            o.rotation_euler = Vector((0, 0, 1)).rotation_difference(n).to_euler()
            sphere(0.0056, p + n * 0.007, pearl, scale=(1, 1, 0.3))
            bpy.context.object.rotation_euler = Vector((0, 0, 1)).rotation_difference(n).to_euler()

    # the bass strap along the outer side, its adjuster at the top; the air button behind it
    pts = [(BX1 + 0.004, -0.045, Z1 - 0.03)] + [(BX1 + 0.006 + 0.024 * math.sin(math.pi * t), -0.045 + 0.01 * math.sin(math.pi * t), Z1 - 0.03 - t * (Z1 - Z0 - 0.07)) for t in (0.12, 0.3, 0.5, 0.7, 0.88)] + [(BX1 + 0.004, -0.045, Z0 + 0.04)]
    ribbon(pts, 0.05, 0.006, leather, 'bass strap')
    cyl(0.016, 0.012, (BX1 + 0.006, -0.045, Z1 - 0.022), (0, R(90), 0), nickel, verts=32)
    box((0.008, 0.05, 0.02), (BX1 + 0.004, -0.045, Z0 + 0.04), m=nickel, bevel=0.003)
    cyl(0.009, 0.01, (BX1 + 0.004, 0.05, Z1 - 0.05), (0, R(90), 0), nickel, verts=24)
    # the bellows strap, unbuttoned, lying over the top folds from the bass box, its snap on the end
    top = Z1 + 0.003
    strap = mat('strap', srgb('#2a1c14'), rough=0.7)
    ribbon([(BX0 + 0.05, -0.02, top), (BX0 + 0.0, -0.02, top + 0.003), (BX0 - 0.05, -0.022, top + 0.004), (BX0 - 0.085, -0.026, top + 0.003)], 0.032, 0.004, strap, 'bellows strap')
    cyl(0.007, 0.004, (BX0 - 0.08, -0.026, top + 0.007), m=nickel, verts=24)
    cyl(0.006, 0.006, (BX0 + 0.045, -0.02, top + 0.004), m=nickel, verts=24)
    # feet
    for x, y in ((TX0 + 0.02, -HY + 0.025), (TX1 - 0.02, -HY + 0.025), (BX0 + 0.02, -HY + 0.025), (BX1 - 0.025, -HY + 0.07),
                 (kx + 0.025, HY - 0.025), (TX1 - 0.02, HY - 0.025), (BX0 + 0.02, HY - 0.025), (BX1 - 0.02, HY - 0.025)):
        cyl(0.01, Z0, (x, y, Z0 / 2), m=mat('rubber', srgb('#1a1a1a'), rough=0.8), verts=24)
    T = (-0.02, 0.0, ZC)
    bpy.context.scene.world.node_tree.nodes['Background'].inputs[1].default_value = 0.1
    area('key', (-1.0, -1.1, 0.9), T, 80, 0.8, (1.0, 0.96, 0.9))
    area('fill', (1.0, -0.9, 0.6), T, 30, 1.0, (0.85, 0.9, 1.0))
    area('rim', (0.7, 1.0, 0.35), T, 50, 0.6)
    area('rim2', (-0.9, 0.8, 0.35), T, 35, 0.6)
    # (soft gradients in the celluloid: a white floor in front, a wall to the left)
    card((0.25, -0.75, 0.005), T, 1.4, 1.0, 2.4, fade=0.8)
    card((-0.8, -0.8, 0.45), T, 0.9, 0.8, 1.8, fade=1.2)
    camera((-0.5, -1.45, 0.98), (-0.01, 0.0, ZC - 0.02), lens=50)


# ---- the marimba and the vibraphone ----

NATURAL = {0, 2, 4, 5, 7, 9, 11}


def bar_layout(first, count, w0, w1, gap0, gap1):
    """Where each bar of a keyboard of bars lies along x, from note `first` (semitones above C) for
    `count` notes: the naturals side by side in the front row, each sharp over the gap between its two
    naturals. Returns (note index, is natural, x, width) for each, and the naturals' outer edges."""
    notes = list(range(first, first + count))
    nats = [n for n in notes if n % 12 in NATURAL]
    out, x, prev = [], 0.0, None
    k = 0
    edges = []
    for i, n in enumerate(notes):
        if n % 12 in NATURAL:
            t = k / max(1, len(nats) - 1)
            w = w0 + (w1 - w0) * t
            g = gap0 + (gap1 - gap0) * t
            if prev is not None:
                x += g
            out.append((i, True, x + w / 2, w))
            edges.append((x, x + w))
            x += w
            prev = (x, g, w)
            k += 1
        else:
            t = k / max(1, len(nats) - 1)
            out.append((i, False, x + (gap0 + (gap1 - gap0) * t) / 2, None))
    # (a sharp is as wide as the naturals round it, a little narrower)
    for j, (i, nat, cx, w) in enumerate(out):
        if not nat:
            out[j] = (i, False, cx, 0.95 * 0.5 * (out[j - 1][3] + out[j + 1][3]))
    shift = x / 2
    return [(i, nat, cx - shift, w) for i, nat, cx, w in out], (edges[0][0] - shift, edges[-1][1] - shift)


def beam(a, b, z0, z1, thick, m, bevel=0.004):
    """A rail from a to b (points in x, y), standing from z0 to z1, `thick` through."""
    dx, dy = b[0] - a[0], b[1] - a[1]
    L = math.hypot(dx, dy)
    return box((L, thick, z1 - z0), ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (z0 + z1) / 2), (0, 0, math.atan2(dy, dx)), m, bevel=bevel)


def mallet(a, b, head_r, shaft_m, head_m, shaft_r=0.0045):
    """A mallet lying from its handle's end a to its head at b."""
    rod(a, b, shaft_r, shaft_m)
    sphere(head_r, b, head_m)


def yarn(color):
    """Wound yarn: matte, a soft sheen at its edges, a fine fuzz."""
    m = mat('yarn', srgb(color), rough=1.0, spec=0.2)
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Sheen Weight'].default_value = 1.0
    b.inputs['Sheen Roughness'].default_value = 0.4
    b.inputs['Sheen Tint'].default_value = (*srgb(color), 1)
    from common import add_bump
    return add_bump(m, scale=1400, strength=0.6)


def marimba():
    """A five-octave concert marimba, three-quarters from the player's side at its treble end, laid out
    from a measured photo of a real one (2.45 m long, its bars' tops 0.92 m up): 61 rosewood bars, the
    naturals in the front row and the sharps raised a little behind them, each wider and longer toward
    the bass, strung on cord between posts along their nodes; under every bar its black resonator tube,
    longer toward the bass until the longest stop just above the floor. The wooden rails and end blocks
    sit on a black tube frame: two legs at each end on casters, cross tubes between them, a stretcher
    along its length with a brace up to it. A pair of yarn mallets lies across the middle."""
    rose = I.wood('rosewood', '#542619', '#421d13', scale=12, axis='Y', coat=0.25, rough=0.42)
    rail = I.wood('rails', '#843c20', '#72331b', scale=8, axis='X', coat=0.4, rough=0.34)
    block = I.wood('end blocks', '#843c20', '#72331b', scale=8, axis='Y', coat=0.2, rough=0.4)
    tubes = mat('resonators', srgb('#151515'), rough=0.5, coat=0.1)
    from common import add_bump
    add_bump(tubes, scale=900, strength=0.15)
    steel = mat('frame', srgb('#121212'), rough=0.4, coat=0.2)
    rubber = mat('caster', srgb('#1a1a1a'), rough=0.6)
    nickel = mat('posts', srgb('#c8cacc'), metallic=1.0, rough=0.25)
    cord = mat('cord', srgb('#2a2a2a'), rough=0.7)
    ZT = 0.92                                     # the naturals' tops
    bars, (x0, x1) = bar_layout(0, 61, 0.064, 0.040, 0.010, 0.006)

    def length(n):
        return 0.18 + (0.50 - 0.18) * (1 - n / 60) ** 1.5

    def thick(n):
        return 0.024 - 0.005 * n / 60

    GAP, RISE = 0.016, 0.026                      # between the rows; how much higher the sharps sit
    rows = {True: [], False: []}
    for n, nat, cx, w in bars:
        L, t = length(n), thick(n)
        cy = 0.0 if nat else (length(n) + GAP)
        top = ZT + (0 if nat else RISE)
        box((w, L, t), (cx, cy, top - t / 2), m=rose, bevel=0.003)
        rows[nat].append((n, cx, cy, w, L, top - t))
        # its resonator below it: a quarter wave long, but no lower than a hand above the floor
        f = 65.41 * 2 ** (n / 12)
        Lr = max(0.1, min(343 / (4 * f) - 0.03, top - 0.08 - 0.13))
        r = min(w * 0.47, 0.031)
        cyl(r, Lr, (cx, cy, top - t - 0.07 - Lr / 2), m=tubes, verts=40)
    # posts between the bars along each row's two node lines, the cord through them, the rails under them
    for nat, row in rows.items():
        for side in (-1, 1):
            pts = []
            for n, cx, cy, w, L, under in row:
                y = cy + side * 0.276 * L
                pts.append((cx, y, under + 0.008))
            tube(pts, 0.0018, cord, name='cord')
            for (a, b) in zip(row, row[1:]):
                xm = (a[1] + a[3] / 2 + b[1] - b[3] / 2) / 2
                y = (a[2] + side * 0.276 * a[4] + b[2] + side * 0.276 * b[4]) / 2
                cyl(0.0022, 0.03, (xm, y, a[5] + 0.006), m=nickel, verts=12)
            for (a, b) in zip(row, row[1:]):
                beam((a[1], a[2] + side * 0.276 * a[4]), (b[1], b[2] + side * 0.276 * b[4]), a[5] - 0.03, a[5] - 0.008, 0.022, steel, 0.002)
    # the wooden rails, front and back, and the end blocks; their edges follow the rows inward to the treble
    lo, hi = rows[True][0], rows[True][-1]
    slo, shi = rows[False][0], rows[False][-1]
    fy0, fy1 = -lo[4] / 2 - 0.045, -hi[4] / 2 - 0.045
    by0, by1 = slo[2] + slo[4] / 2 + 0.05, shi[2] + shi[4] / 2 + 0.05
    ex0, ex1 = x0 - 0.05, x1 + 0.05
    RZ0, RZ1 = ZT - 0.13, ZT - 0.034
    beam((ex0, fy0), (ex1, fy1), RZ0, RZ1, 0.024, rail)
    beam((ex0, by0), (ex1, by1), RZ0, RZ1 + RISE, 0.024, rail)
    for x, ya, yb in ((ex0, fy0, by0), (ex1, fy1, by1)):
        box((0.075, yb - ya + 0.03, RZ1 + RISE - RZ0 + 0.01), (x, (ya + yb) / 2, (RZ0 + RZ1 + RISE) / 2), m=block, bevel=0.008)
    # the frame: two legs at each end on casters, cross tubes, a stretcher along it and a brace up to it
    legs = {}
    for x, ya, yb in ((ex0, fy0, by0), (ex1, fy1, by1)):
        for y in (ya + 0.06, yb - 0.06):
            rod((x, y, 0.085), (x, y, RZ0), 0.019, steel)
            for z in (RZ0 - 0.04, 0.52, 0.14):
                cyl(0.026, 0.035, (x, y, z), m=steel, verts=24)
            cyl(0.04, 0.03, (x, y, 0.04), (0, R(90), 0), rubber, verts=32)
            box((0.035, 0.05, 0.03), (x, y, 0.085), m=steel, bevel=0.005)
            legs[(x, y > 0)] = (x, y)
        for z in (0.52, 0.14):
            rod((x, ya + 0.06, z), (x, yb - 0.06, z), 0.015, steel)
    ym = 0.5 * (legs[(ex0, True)][1] + legs[(ex0, False)][1]) + 0.12
    ym1 = 0.5 * (legs[(ex1, True)][1] + legs[(ex1, False)][1]) + 0.05
    rod((ex0, ym, 0.52), (ex1, ym1, 0.52), 0.016, steel)
    rod((ex1, ym1, 0.14), ((ex0 + ex1) / 2 + 0.2, (ym + ym1) / 2, 0.51), 0.013, steel)
    # a pair of mallets resting on the naturals, their handles out over the front rail toward the player
    birch = mat('birch', srgb('#d9b98a'), rough=0.45, coat=0.2)
    head = yarn('#3b4a66')
    for hx, hy, a in ((0.36, 0.02, -14), (0.46, 0.05, -4)):
        ang = R(-90 + a)
        L = 0.37
        tip = (hx + L * math.cos(ang), hy + L * math.sin(ang), ZT + 0.0058)
        mallet(tip, (hx, hy, ZT + 0.019), 0.019, birch, head, shaft_r=0.0042)
    T = (0.0, 0.25, 0.55)
    studio(T, key=480, fill=120, rim=0, spread=1.3)
    # (the rim low behind: up high, it would mirror in the bars' and end blocks' tops)
    area('rim', (0.8, 4.4, 1.3), T, 650, 2.4)
    area('soft', (1.0, -2.2, 3.0), (0, 0.2, 0.8), 170, 2.5)
    camera((2.1, -3.4, 1.72), (-0.13, 0.2, 0.4), lens=50)


def vibraphone():
    """A three-octave vibraphone, three-quarters from the player's side at its bass end, laid out from
    measured photos of real ones (1.4 m long, its bars' tops 0.86 m up): 37 satin aluminium bars, F to
    F, the naturals in front and the sharps behind, strung on cord between posts; between the rows the
    damper's felt pressing up under them; under every bar its aluminium resonator, the fans on their two
    axles turning in the tubes' mouths, driven by a belt from the small motor at the treble end. The black
    rails and end plates sit on legs with casters; the damper pedal lies on its bar at the front, its rod
    rising to the damper."""
    alu = mat('bars', srgb('#aeb2b7'), metallic=1.0, rough=0.32)
    res = mat('resonators', srgb('#d2cfc8'), metallic=1.0, rough=0.42)
    black = mat('frame', srgb('#141414'), rough=0.45, coat=0.25)
    felt = mat('damper felt', srgb('#6a1a1e'), rough=0.95)
    nickel = mat('posts', srgb('#d0d2d4'), metallic=1.0, rough=0.2)
    rubber = mat('caster', srgb('#1a1a1a'), rough=0.6)
    cord = mat('cord', srgb('#e4ddd0'), rough=0.7)
    fan = mat('fan', srgb('#9a9c9e'), metallic=1.0, rough=0.4)
    ZT = 0.86
    bars, (x0, x1) = bar_layout(5, 37, 0.056, 0.040, 0.012, 0.009)

    def length(i):
        return 0.2 + (0.37 - 0.2) * (1 - i / 36) ** 1.3

    T_, GAP, RISE = 0.013, 0.028, 0.01
    rows = {True: [], False: []}
    for i, nat, cx, w in bars:
        L = length(i)
        cy = 0.0 if nat else L + GAP
        top = ZT + (0 if nat else RISE)
        box((w, L, T_), (cx, cy, top - T_ / 2), m=alu, bevel=0.0035)
        rows[nat].append((i, cx, cy, w, L, top - T_))
        # its resonator, open at the top where its fan turns; a quarter wave long, never too short to see
        f = 174.61 * 2 ** (i / 12)
        Lr = max(0.2, 343 / (4 * f) - 0.03)
        r = min(w * 0.47, 0.027)
        zt = top - T_ - 0.035
        lathe([(r, -Lr), (r, 0.0)], res, segments=48, loc=(cx, cy, zt), name='resonator')
        cyl(r, 0.003, (cx, cy, zt - Lr + 0.0015), m=res, verts=48)
        cyl(r * 0.82, 0.0015, (cx, cy, zt - 0.018), (0, R(70), 0), fan, verts=32)
    # the fans' axles through the tubes' mouths, a pulley on each at the treble end
    for nat, row in rows.items():
        pts = [(cx, cy, under - 0.035 - 0.018) for _, cx, cy, _, _, under in row]
        pts.append((x1 + 0.03, pts[-1][1], pts[-1][2]))
        tube(pts, 0.003, nickel, name='axle')
        cyl(0.02, 0.01, (x1 + 0.02, pts[-1][1], pts[-1][2]), (0, R(90), 0), nickel, verts=32)
    # posts between the bars along each row's node lines, the cord through them, the rails under them
    for nat, row in rows.items():
        for side in (-1, 1):
            pts = [(cx, cy + side * 0.276 * L, under + 0.005) for _, cx, cy, _, L, under in row]
            tube(pts, 0.0015, cord, name='cord')
            for (a, b) in zip(row, row[1:]):
                xm = (a[1] + a[3] / 2 + b[1] - b[3] / 2) / 2
                y = (a[2] + side * 0.276 * a[4] + b[2] + side * 0.276 * b[4]) / 2
                cyl(0.002, 0.026, (xm, y, a[5] + 0.004), m=nickel, verts=12)
                beam((a[1], a[2] + side * 0.276 * a[4]), (b[1], b[2] + side * 0.276 * b[4]), a[5] - 0.022, a[5] - 0.006, 0.018, black, 0.002)
    # the damper: felt on a bar under the rows' inner ends, all along
    nat, shp = rows[True], rows[False]
    for (a, b) in zip(nat, nat[1:]):
        beam((a[1], a[4] / 2 + GAP / 2), (b[1], b[4] / 2 + GAP / 2), a[5] - 0.012, a[5] - 0.0005, 0.04, felt, 0.002)
    # the rails and end plates, black, their edges following the rows in toward the treble
    lo, hi, slo, shi = nat[0], nat[-1], shp[0], shp[-1]
    fy0, fy1 = -lo[4] / 2 - 0.04, -hi[4] / 2 - 0.04
    by0, by1 = slo[2] + slo[4] / 2 + 0.04, shi[2] + shi[4] / 2 + 0.04
    ex0, ex1 = x0 - 0.04, x1 + 0.04
    RZ0, RZ1 = ZT - 0.115, ZT - 0.026
    beam((ex0, fy0), (ex1, fy1), RZ0, RZ1, 0.02, black)
    beam((ex0, by0), (ex1, by1), RZ0, RZ1 + RISE, 0.02, black)
    for x, ya, yb in ((ex0, fy0, by0), (ex1, fy1, by1)):
        box((0.03, yb - ya + 0.02, RZ1 + RISE - RZ0 + 0.03), (x, (ya + yb) / 2, (RZ0 + RZ1 + RISE) / 2 - 0.01), m=black, bevel=0.006)
    # the legs on casters, a cross tube at each end, the stretcher along the back
    # (each end's two legs splay a little toward the floor, for a wider stance than the rails)
    for x, ya, yb in ((ex0, fy0, by0), (ex1, fy1, by1)):
        for y, s in ((ya + 0.06, -1), (yb - 0.06, 1)):
            rod((x, y, RZ0 + 0.01), (x, y + s * 0.05, 0.075), 0.017, black)
            cyl(0.028, 0.022, (x, y + s * 0.05, 0.03), (0, R(90), 0), rubber, verts=32)
            box((0.03, 0.04, 0.02), (x, y + s * 0.05, 0.065), m=black, bevel=0.004)
        rod((x, ya + 0.06 - 0.042, 0.14), (x, yb - 0.06 + 0.042, 0.14), 0.012, black)
    rod((ex0, (fy0 + by0) / 2 + 0.05, 0.14), (ex1, (fy1 + by1) / 2 + 0.05, 0.14), 0.013, black)
    # the damper pedal on its bar along the front at the foot, its rod up to the damper
    rod((ex0, fy0 + 0.02, 0.075), (ex1, fy1 + 0.02, 0.075), 0.011, black)
    px, py = (ex0 + ex1) / 2 - 0.05, (fy0 + fy1) / 2 + 0.02
    box((0.075, 0.24, 0.018), (px, py - 0.1, 0.055), (R(6), 0, 0), black, bevel=0.006)
    box((0.065, 0.16, 0.004), (px, py - 0.13, 0.066), (R(6), 0, 0), rubber, bevel=0.002)
    rod((px, py + 0.0, 0.07), (px, py + 0.0, ZT - 0.04), 0.006, nickel)
    # the motor at the treble end, hung under the front rail before the last tubes, its speed knob to the
    # player; the belt from its pulley round the two axles' pulleys inside the end plate; its cord
    px1 = x1 + 0.02
    mx, my, mz = x1 - 0.025, fy1 + 0.065, RZ0 - 0.045
    box((0.075, 0.075, 0.07), (mx, my, mz), m=black, bevel=0.01)
    cyl(0.012, 0.014, (mx - 0.012, my - 0.044, mz + 0.008), (R(90), 0, 0), nickel, verts=24)
    rod((mx + 0.03, my, mz + 0.01), (px1 + 0.008, my, mz + 0.01), 0.004, nickel)
    cyl(0.014, 0.01, (px1, my, mz + 0.01), (0, R(90), 0), nickel, verts=24)
    ya, za = nat[-1][2], nat[-1][5] - 0.053
    yb, zb = shp[-1][2], shp[-1][5] - 0.053
    tube([(px1, my - 0.012, mz + 0.01), (px1, ya - 0.02, za), (px1, ya, za + 0.02), (px1, yb, zb + 0.02), (px1, yb + 0.02, zb), (px1, my + 0.012, mz)], 0.0025, rubber, name='belt')
    tube([(mx, my + 0.03, mz - 0.035), (mx + 0.02, my + 0.06, mz - 0.25), (mx + 0.0, my + 0.12, 0.004), (mx - 0.12, my + 0.2, 0.004)], 0.003, rubber, name='cord')
    T = (0.0, 0.2, 0.45)
    studio(T, key=420, fill=110, rim=0, spread=1.0)
    # (the rim low behind: up high, it would mirror in every bar's top and wash the aluminium white)
    area('rim', (0.6, 3.2, 1.0), T, 260, 1.5)
    card((-0.3, 1.4, 2.0), (0, 0.2, 0.86), 2.2, 1.0, 0.7, fade=1.5)
    card((-1.6, -1.6, 0.9), T, 1.2, 1.2, 1.5, fade=1.0)
    camera((-0.6, -2.55, 1.8), (0.02, 0.2, 0.38), lens=44)


SCENES = {
    'upright-piano': upright_piano,
    'accordion': accordion,
    'marimba': marimba,
    'vibraphone': vibraphone,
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
