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


# ---- the grand piano ----

def spline(points, n=6):
    """A smooth open path through points (Catmull-Rom), n steps between each pair."""
    out = []
    P = [points[0]] + list(points) + [points[-1]]
    for i in range(1, len(P) - 2):
        p0, p1, p2, p3 = P[i - 1], P[i], P[i + 1], P[i + 2]
        for k in range(n):
            t = k / n
            out.append(tuple(0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t ** 3)
                             for a, b, c, d in zip(p0, p1, p2, p3)))
    out.append(points[-1])
    return out


def inset(pts, d):
    """A closed outline (counter-clockwise) moved inward by d all round."""
    n = len(pts)
    out = []
    for i in range(n):
        (x0, y0), (x1, y1), (x2, y2) = pts[i - 1], pts[i], pts[(i + 1) % n]
        e1 = Vector((x1 - x0, y1 - y0)).normalized()
        e2 = Vector((x2 - x1, y2 - y1)).normalized()
        n1, n2 = Vector((-e1.y, e1.x)), Vector((-e2.y, e2.x))
        m = (n1 + n2)
        m = m.normalized() if m.length > 1e-6 else n1
        k = d / max(0.3, m.dot(n1))
        out.append((x1 + m.x * k, y1 + m.y * k))
    return out


def ccw(pts):
    """The same outline, wound counter-clockwise."""
    area2 = sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(pts, pts[1:] + pts[:1]))
    return list(pts) if area2 > 0 else list(reversed(pts))


def wall(pts, z0, z1, thick, m, name='rim'):
    """A closed outline's edge raised into a wall from z0 to z1, `thick` through, inward of the outline."""
    import bmesh
    outer = ccw(pts)
    inner = inset(outer, thick)
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    rings = [[bm.verts.new((x, y, z)) for x, y in ring] for ring, z in ((outer, z0), (outer, z1), (inner, z1), (inner, z0))]
    n = len(outer)
    for r in range(4):
        a, b = rings[r], rings[(r + 1) % 4]
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((a[i], a[j], b[j], b[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.data.materials.append(m)
    bv = o.modifiers.new('bevel', 'BEVEL')
    bv.width = 0.006
    bv.segments = 3
    bv.limit_method = 'ANGLE'
    return o


def grand_piano():
    """A concert grand, three-quarters from its treble side, laid out from measured photos of a real one
    (2.74 m long with its keys, 1.57 m wide, its rim's top 1.0 m up, its keys 0.72 m): the long straight
    spine on the bass side, the bentside curving in toward the rounded tail; inside, the spruce
    soundboard, the gold plate with its holes and struts, the strings fanning back from the tuning pins
    with the dampers across them; the lid hinged on the spine and up on its long prop, its front flap
    folded back on it; the music desk; 88 keys between the cheek blocks; three square legs on brass
    double casters, and the lyre with three pedals and its braces."""
    gloss = mat('lacquer', srgb('#070707'), rough=0.1, coat=1.0)
    satin = mat('lacquer dark', srgb('#060606'), rough=0.3, coat=0.6)
    brass = mat('brass', srgb('#d6ad55'), metallic=1.0, rough=0.22)
    gold = mat('plate', srgb('#b8893e'), metallic=0.85, rough=0.32)
    spruce = I.wood('soundboard', '#d8b47c', '#c9a167', scale=30, axis='Y', coat=0.2, rough=0.5)
    steel = mat('strings', srgb('#dcdfe2'), metallic=1.0, rough=0.22)
    copper = mat('bass strings', srgb('#b5703e'), metallic=1.0, rough=0.3)
    felt = mat('felt', srgb('#7a1420'), rough=0.9)
    damper = mat('dampers', srgb('#141414'), rough=0.6)
    keytop = mat('keys', srgb('#f4f0e6'), rough=0.3, coat=0.3)
    sharps = mat('sharps', srgb('#0b0b0b'), rough=0.3, coat=0.4)
    ZB, ZT = 0.62, 1.0                     # the case's bottom and the rim's top
    # the case seen from above: spine at x=-0.785, the bentside from the treble cheek round to the tail
    bent = spline([(0.785, 0.3), (0.765, 0.52), (0.7, 0.78), (0.6, 1.05), (0.48, 1.33), (0.36, 1.6), (0.25, 1.84),
                   (0.15, 2.05), (0.04, 2.24), (-0.08, 2.38), (-0.22, 2.48), (-0.4, 2.54), (-0.58, 2.56), (-0.72, 2.54),
                   (-0.785, 2.49)], 5)
    case = ccw([(-0.785, 0.0), (0.785, 0.0)] + bent)
    outline(case, ZB, ZB + 0.06, gloss, 'bottom', bevel=0.006)
    wall(case, ZB + 0.02, ZT, 0.05, gloss)
    inner = inset(case, 0.05)
    outline(inner, ZB + 0.06, 0.8, spruce, 'soundboard', bevel=0.0)
    # the plate: gold over the soundboard but for a margin, its big holes and the struts between them
    plate = [(x, y) for x, y in inset(case, 0.09) if y > 0.12]
    outline(plate, 0.8, 0.83, gold, 'plate', bevel=0.004)
    for x, y, r in ((-0.35, 1.25, 0.11), (0.05, 1.15, 0.1), (0.38, 0.95, 0.08), (-0.4, 1.85, 0.1), (-0.1, 1.8, 0.07)):
        cyl(r, 0.008, (x, y, 0.828), m=mat('hole', srgb('#3a2a14'), rough=0.6), verts=48)
    for a, b in (((-0.55, 0.3), (-0.5, 2.3)), ((-0.15, 0.3), (-0.2, 2.1)), ((0.2, 0.3), (0.0, 1.9)), ((0.55, 0.3), (0.25, 1.5))):
        beam(a, b, 0.83, 0.85, 0.035, gold, 0.004)
    beam((-0.7, 0.36), (0.7, 0.36), 0.83, 0.86, 0.05, gold, 0.004)
    # the tuning pins in their rows, the strings back to the hitch pins, the felt and the dampers
    for i in range(44):
        x = -0.69 + i * 0.032
        for dy in (0.18, 0.22, 0.26):
            cyl(0.0035, 0.03, (x + (dy - 0.22) * 0.04, dy, 0.85), m=steel, verts=10)
    box((1.4, 0.03, 0.008), (0, 0.13, 0.836), m=felt)
    for i in range(88):
        t = i / 87
        x = -0.68 + 1.38 * t
        # (where this string meets the case: the tail for the bass, the bentside for the treble)
        ends = [p for p in inner if abs(p[0] - (x + (0.18 * (1 - t) if t < 0.3 else 0))) < 0.05 and p[1] > 0.4]
        yend = (max(p[1] for p in ends) if ends else 2.4) - 0.08
        xend = x + (0.18 * (1 - t) if t < 0.3 else 0)
        rod((x, 0.26, 0.87), (xend, yend, 0.858), 0.0028 if t < 0.3 else 0.0011, copper if t < 0.3 else steel)
    for i in range(70):
        x = -0.68 + i * (1.38 * 69 / 87) / 69
        box((0.012, 0.05, 0.022), (x, 0.4, 0.892), m=damper, bevel=0.002)
    box((1.12, 0.012, 0.01), (-0.12, 0.43, 0.906), m=mat('damper rail', srgb('#2a1a10'), rough=0.5))

    # the key bed and key slip, the cheek blocks, 88 keys, the fallboard's edge behind them
    box((1.44, 0.26, 0.06), (0, -0.07, 0.65), m=gloss)
    box((1.44, 0.022, 0.05), (0, -0.205, 0.69), m=gloss, bevel=0.005)
    for s in (-1, 1):
        cheek = [(-0.215, 0.64), (0.02, 0.64), (0.02, 0.8)] + arc_pts(-0.165, 0.75, 0.05, 90, 180, 8)
        side_outline(cheek, min(s * 0.715, s * 0.785), max(s * 0.715, s * 0.785), gloss, 'cheek', bevel=0.008)
    keyboard(-0.611, -0.195, 0.71, 1.222, 52, keytop, sharps, start='A', depth=0.15)
    box((1.43, 0.035, 0.08), (0, -0.02, 0.76), m=gloss, bevel=0.004)
    box((1.4, 0.04, 0.012), (0, -0.04, 0.799), m=satin, bevel=0.003)
    # the music desk on its rails, leaning back
    desk = [(-0.42, 0.0), (0.42, 0.0), (0.42, 0.24), (0.36, 0.3), (-0.36, 0.3), (-0.42, 0.24)]
    d = front_outline(desk, 0.0, 0.02, gloss, 'desk', bevel=0.004)
    d.location = (0, 0.17, ZT + 0.02)
    d.rotation_euler = (R(90 - 14), 0, 0)
    box((0.86, 0.06, 0.02), (0, 0.15, ZT + 0.02), m=gloss, bevel=0.005)
    box((0.86, 0.012, 0.02), (0, 0.124, ZT + 0.04), m=gloss, bevel=0.003)

    # the lid, hinged along the spine and up on its prop; its front flap folded back over it
    theta = R(36)

    def lid():
        lp = [(-0.785, 0.3), (0.785, 0.3)] + [p for p in bent[1:]]
        outline(lp, ZT, ZT + 0.025, gloss, 'lid', bevel=0.006)
        flap = [(-0.785, 0.3), (0.785, 0.3), (0.784, 0.58), (-0.785, 0.58)]
        outline(flap, ZT + 0.025, ZT + 0.048, gloss, 'flap', bevel=0.005)
        for y in (0.7, 1.4, 2.1):
            box((0.03, 0.08, 0.012), (-0.78, y, ZT + 0.012), m=brass, bevel=0.002)
    rig(made(lid), (-0.785, 0, ZT), (0, -theta, 0))
    xp = 0.3
    rod((0.64, 1.0, ZT), (xp, 1.0, ZT + (xp + 0.785) * math.tan(theta) - 0.005), 0.011, gloss)

    # three legs on brass double casters, the lyre and its pedals, its braces back to the case
    def leg(x, y):
        box((0.15, 0.15, 0.07), (x, y, ZB - 0.035), m=gloss, bevel=0.01)
        taper_leg(0.12, 0.085, 0.1, ZB - 0.07, x, y, gloss)
        box((0.11, 0.11, 0.05), (x, y, 0.085), m=gloss, bevel=0.008)
        for dx in (-0.025, 0.025):
            cyl(0.03, 0.02, (x + dx, y, 0.03), (0, R(90), 0), brass, verts=32)
        box((0.07, 0.04, 0.012), (x, y, 0.062), m=brass, bevel=0.003)
    leg(-0.66, 0.08)
    leg(0.66, 0.08)
    leg(-0.32, 2.28)
    box((0.26, 0.11, 0.07), (0, 0.06, 0.1), m=gloss, bevel=0.012)
    for dx in (-0.075, 0.075):
        box((0.04, 0.05, ZB - 0.14), (dx, 0.06, (ZB + 0.14) / 2), m=gloss, bevel=0.006)
    for dx in (-0.02, 0.02):
        rod((dx, 0.06, 0.14), (dx, 0.06, ZB), 0.004, brass)
    for dx in (-0.07, 0.07):
        rod((dx, 0.1, 0.12), (dx * 1.6, 0.65, ZB), 0.008, gloss)
    for dx in (-0.065, 0.0, 0.065):
        box((0.026, 0.13, 0.01), (dx, -0.04, 0.085), (R(-4), 0, 0), brass, bevel=0.003)
        sphere(1.0, (dx, -0.1, 0.087), brass)
        bpy.context.object.scale = (0.024, 0.032, 0.006)

    # (black lacquer: dark surroundings, narrow lights and soft cards for its highlights)
    bpy.context.scene.world.node_tree.nodes['Background'].inputs[1].default_value = 0.12
    T = (0.0, 1.0, 0.8)
    area('key', (-1.8, -2.6, 3.2), T, 420, 2.0, (1.0, 0.96, 0.9))
    area('strip', (3.6, 0.4, 2.2), (0.6, 1.0, 0.9), 200, 0.5)
    area('top', (0.4, 0.8, 3.8), T, 260, 1.6)
    area('rim', (-2.6, 3.6, 2.0), T, 260, 1.6)
    card((3.0, 0.5, 0.03), (0.5, 0.9, 0.8), 3.0, 2.0, 2.4, fade=0.8)
    card((3.4, 1.6, 1.0), (0.4, 1.2, 0.8), 1.0, 2.2, 2.6, fade=1.0)
    card((1.8, -2.4, 0.04), (0.3, 0.4, 0.6), 2.4, 1.2, 1.8, fade=0.7)
    camera((4.6, -1.5, 1.7), (-0.08, 1.0, 0.86), lens=38)


# ---- the electric pianos and the clavichord-type keyboard ----

def stand_leg(top, foot, r, m, foot_m):
    """A screw-in leg from its socket under the case to its rubber foot."""
    rod(top, foot, r, m)
    cyl(r * 1.6, 0.02, (top[0], top[1], top[2] - 0.01), m=m, verts=24)
    cyl(r * 1.25, 0.018, (foot[0], foot[1], foot[2] + 0.009), m=foot_m, verts=24)


def sustain_pedal(x, y, top, m, rod_m=None, cable=None):
    """A sustain pedal on the floor: its base and hinged foot plate; a rod up to the case, or a cable."""
    box((0.085, 0.27, 0.022), (x, y, 0.011), m=m, bevel=0.006)
    box((0.07, 0.2, 0.012), (x, y - 0.02, 0.034), (R(-6), 0, 0), m, bevel=0.004)
    box((0.06, 0.15, 0.003), (x, y - 0.03, 0.042), (R(-6), 0, 0), mat('pedal rubber', srgb('#262626'), rough=0.8), bevel=0.001)
    box((0.085, 0.06, 0.05), (x, y + 0.11, 0.035), m=m, bevel=0.01)
    if rod_m is not None:
        rod((x, y + 0.11, 0.06), top, 0.005, rod_m)
    if cable is not None:
        tube([(x, y + 0.14, 0.03), (x + 0.02, y + 0.3, 0.01), cable[0], cable[1]], 0.0035, mat('cable', srgb('#111111'), rough=0.5), name='cable')


def ep_tine():
    """A tine electric piano on its four chrome legs, laid out from measured photos of a real 73-key
    stage model (its case 1.14 m wide, 0.56 deep, its keys 0.74 m up): a black tolex case, its keys
    from E across the front between the end blocks, a brushed name rail with no name and two knobs at
    its left, the flat lid over the harp behind, a metal trim under the lid's edge; the sustain pedal on
    the floor under the case, its foot plate reaching toward the player under the keys, its rod rising
    plumb from its heel into the sustain cup in the case's back half; the two cross bars from a collar
    low on each back leg up to their knob in the case's centre hole."""
    tol = I.tolex('#0f0f0f')
    lidm = I.tolex('#121212')
    alu = mat('rail', srgb('#c9ccd0'), metallic=1.0, rough=0.28)
    ink = mat('rail band', srgb('#111111'), rough=0.4)
    rubber = mat('rubber', srgb('#151515'), rough=0.8)
    W, D = 1.14, 0.56
    ZB = 0.64
    # the case: its bottom shell, the walls round the harp behind the keys, the end blocks by the keys
    box((W, D, 0.075), (0, 0, ZB + 0.0375), m=tol, bevel=0.012)
    box((W, 0.39, 0.09), (0, 0.085, ZB + 0.115), m=tol, bevel=0.008)
    for s in (-1, 1):
        box((0.06, D, 0.16), (s * (W / 2 - 0.03), 0, ZB + 0.08), m=tol, bevel=0.016)
    # the keys (73, from E), the felt strip behind them, the name rail tipped back over their ends
    keyboard(-0.505, -0.27, ZB + 0.088, 1.01, 43, I.IVORY, I.EBONY, start='E', depth=0.165)
    box((1.01, 0.012, 0.01), (0, -0.098, ZB + 0.1), m=mat('felt', srgb('#7a1420'), rough=0.9))
    box((W - 0.12, 0.012, 0.062), (0, -0.106, ZB + 0.13), (R(-14), 0, 0), alu, bevel=0.003)
    box((0.62, 0.002, 0.034), (0.05, -0.113, ZB + 0.13), (R(-14), 0, 0), ink)
    for x in (-0.44, -0.39):
        cyl(0.012, 0.014, (x, -0.118, ZB + 0.132), (R(76), 0, 0), I.BLACK, verts=32)
        cyl(0.003, 0.002, (x, -0.125, ZB + 0.134), (R(76), 0, 0), alu, verts=12)
    # the flat lid over the harp, its edge rounded, a metal trim under it
    box((W + 0.006, 0.405, 0.075), (0, 0.08, ZB + 0.197), m=lidm, bevel=0.018)
    box((W - 0.02, 0.006, 0.012), (0, -0.121, ZB + 0.165), m=alu, bevel=0.002)
    # four chrome legs splayed a little; the pedal under the case, its rod straight up from its heel
    for sx in (-1, 1):
        for sy in (-1, 1):
            stand_leg((sx * 0.5, sy * 0.2, ZB), (sx * 0.55, sy * 0.25, 0.0), 0.0115, I.CHROME, rubber)
    # the cross bars: from a collar low on each back leg up to the brace knob in the case's centre hole
    cyl(0.02, 0.016, (0.0, 0.0, ZB - 0.008), m=I.CHROME, verts=32)
    for sx in (-1, 1):
        top, foot = Vector((sx * 0.5, 0.2, ZB)), Vector((sx * 0.55, 0.25, 0.0))
        at = foot + (top - foot) * (0.12 / ZB)
        cyl(0.0165, 0.022, tuple(at), m=I.CHROME, verts=24)
        rod(tuple(at), (sx * 0.012, 0.004, ZB - 0.016), 0.0045, I.CHROME)
    px, py = -0.04, 0.01
    sustain_pedal(px, py, (px, py + 0.11, ZB), I.BLACK, rod_m=I.CHROME)
    T = (0, 0, 0.5)
    studio(T, key=360, spread=0.8)
    card((-1.4, -1.4, 0.9), (0, 0, 0.75), 1.4, 1.0, 1.6, fade=1.2)
    card((-1.0, -0.6, 0.35), (0, 0, 0.3), 0.5, 1.1, 2.5, fade=0.3)
    camera((1.55, -2.35, 1.55), (0.02, -0.02, 0.42), lens=44)


def rounded_rect(w, d, r, n=6):
    """A rectangle w by d with its corners rounded to r, centred, counter-clockwise."""
    pts = []
    for cx, cy, a0 in ((w / 2 - r, -d / 2 + r, -90), (w / 2 - r, d / 2 - r, 0), (-w / 2 + r, d / 2 - r, 90), (-w / 2 + r, -d / 2 + r, 180)):
        for k in range(n + 1):
            a = R(a0 + 90 * k / n)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    return pts


def ep_reed():
    """A reed electric piano in its moulded pale cream shell on four chrome legs, laid out from measured
    photos of a real 64-key model (its shell 1.04 m wide, 0.49 deep, its keys 0.71 m up): the base
    with two chrome lines along its front lip, the keys from A between the moulded end cheeks, and over
    the reeds behind them the lid: upright at the front, rounding over its crown and curving down to
    the back. On its front face a small metal panel with two knobs between two speaker grilles; the
    pedal on the floor on its cable. The shell's outline is our own."""
    shell = mat('shell', srgb('#ddd0b0'), rough=0.32, coat=0.4)
    grille = mat('grille', srgb('#4a4640'), metallic=0.6, rough=0.55)
    from common import add_bump
    add_bump(grille, scale=900, strength=0.5)
    alu = mat('panel', srgb('#c2c5c8'), metallic=1.0, rough=0.3)
    rubber = mat('rubber', srgb('#151515'), rough=0.8)
    W, D, ZB = 1.04, 0.49, 0.62
    # the base, its corners rounded, the two chrome lines along its front
    o = outline(rounded_rect(W, D, 0.05), ZB, ZB + 0.075, shell, 'base', bevel=0.014)
    o.modifiers['bevel'].segments = 4
    for z in (ZB + 0.018, ZB + 0.026):
        box((W - 0.06, 0.003, 0.0025), (0, -D / 2 - 0.001, z), m=I.CHROME)
    # the end cheeks beside the keys, rounded over at the front
    cheek = [(-0.245, ZB + 0.07), (-0.07, ZB + 0.07), (-0.07, ZB + 0.12)] + arc_pts(-0.205, ZB + 0.085, 0.035, 90, 180, 6)
    for s in (-1, 1):
        o = side_outline(cheek, min(s * 0.43, s * 0.515), max(s * 0.43, s * 0.515), shell, 'cheek', bevel=0.012)
    # 64 keys from A, the felt behind them
    keyboard(-0.4275, -0.235, ZB + 0.082, 0.855, 38, I.IVORY, I.EBONY, start='A', depth=0.15)
    box((0.855, 0.012, 0.01), (0, -0.08, ZB + 0.094), m=mat('felt', srgb('#7a1420'), rough=0.9))
    # the lid: upright at the front, over its crown, down to the back
    prof = [(-0.088, ZB + 0.07), (D / 2 - 0.004, ZB + 0.07), (D / 2 - 0.002, ZB + 0.1)] + [
        (0.245 - 0.12 * (1 - math.cos(R(a))), ZB + 0.1 + 0.085 * math.sin(R(a))) for a in range(10, 91, 10)] + [
        (0.06, ZB + 0.188), (-0.02, ZB + 0.186), (-0.055, ZB + 0.178), (-0.075, ZB + 0.16), (-0.086, ZB + 0.12)]
    o = side_outline(prof, -W / 2 + 0.004, W / 2 - 0.004, shell, 'lid', bevel=0.03)
    o.modifiers['bevel'].segments = 5
    # its front face: two grilles and the panel with its knobs between them
    tilt = R(-8)
    for s in (-1, 1):
        box((0.27, 0.004, 0.06), (s * 0.34, -0.089, ZB + 0.127), (tilt, 0, 0), grille, bevel=0.012)
    box((0.36, 0.004, 0.06), (0, -0.0895, ZB + 0.127), (tilt, 0, 0), alu, bevel=0.004)
    for x in (-0.14, -0.095):
        cyl(0.013, 0.016, (x, -0.097, ZB + 0.127), (R(82), 0, 0), I.BLACK, verts=32)
        cyl(0.004, 0.002, (x, -0.106, ZB + 0.128), (R(82), 0, 0), alu, verts=12)
    box((0.14, 0.002, 0.004), (0.06, -0.093, ZB + 0.14), (tilt, 0, 0), mat('panel line', srgb('#2a2a2a'), rough=0.5))
    # four tapered chrome legs, the pedal on its cable
    for sx in (-1, 1):
        for sy in (-1, 1):
            a, b = (sx * 0.45, sy * 0.17, ZB), (sx * 0.47, sy * 0.19, 0.0)
            lathe([(0.009, 0.0), (0.011, 0.3), (0.0145, ZB - 0.01), (0.016, ZB)], I.CHROME, segments=32, loc=b,
                  rot=Vector((0, 0, 1)).rotation_difference(Vector(a) - Vector(b)).to_euler(), name='leg')
            cyl(0.011, 0.014, (b[0], b[1], 0.007), m=rubber, verts=24)
    sustain_pedal(0.02, -0.38, None, I.BLACK, cable=((0.15, 0.05, 0.004), (0.25, 0.12, ZB - 0.002)))
    T = (0, 0, 0.5)
    studio(T, key=360, spread=0.8)
    card((-1.4, -1.4, 0.9), (0, 0, 0.75), 1.4, 1.0, 1.6, fade=1.2)
    card((-1.0, -0.6, 0.35), (0, 0, 0.3), 0.5, 1.1, 2.5, fade=0.3)
    camera((1.45, -2.2, 1.45), (0.02, -0.02, 0.4), lens=44)


def ep_clav():
    """An amplified clavichord-type keyboard on four screw-in legs, laid out from measured photos of a
    real 60-key one (its case 0.96 m wide, 0.37 deep, its keys 0.75 m up): a wooden case with a black
    band along its front, the keys from F in a well at the front, the hinged wooden lid closed over the
    strings behind them with the slot for a music rest along it, a little panel of rocker switches and a
    slider at the left end, a slider in the wooden block at the right."""
    teak = I.wood('teak', '#9a6236', '#7e4c28', scale=7, axis='X', coat=0.35, rough=0.38)
    tol = I.tolex('#141414')
    rubber = mat('rubber', srgb('#151515'), rough=0.8)
    cream = mat('tabs', srgb('#ece6d6'), rough=0.35, coat=0.3)
    W, D, ZB = 0.96, 0.37, 0.64
    # the case: its bottom and back in wood, the black band along the front under the keys
    box((W, D, 0.07), (0, 0, ZB + 0.035), m=teak, bevel=0.008)
    box((W, 0.012, 0.075), (0, -D / 2 - 0.002, ZB + 0.037), m=tol, bevel=0.004)
    box((W, 0.2, 0.05), (0, 0.085, ZB + 0.095), m=teak, bevel=0.004)
    for s in (-1, 1):
        box((0.085, 0.17, 0.05), (s * (W / 2 - 0.0425), -0.1, ZB + 0.095), m=teak, bevel=0.006)
    # 60 keys from F, the felt behind them
    keyboard(-0.39375, -0.18, ZB + 0.087, 0.7875, 35, I.IVORY, I.EBONY, start='F', depth=0.15)
    box((0.7875, 0.01, 0.01), (0, -0.022, ZB + 0.093), m=mat('felt', srgb('#7a1420'), rough=0.9))
    # the lid closed over the back, its hinge and its slot for the music rest
    box((W + 0.004, 0.205, 0.018), (0, 0.084, ZB + 0.129), m=teak, bevel=0.005)
    box((0.62, 0.006, 0.004), (0.02, 0.06, ZB + 0.137), m=mat('slot', srgb('#120c08'), rough=0.8))
    for x in (-0.3, 0.3):
        box((0.05, 0.012, 0.006), (x, 0.183, ZB + 0.128), m=I.CHROME, bevel=0.002)
    # the switch panel at the left end, a slider at the right
    box((0.07, 0.1, 0.004), (-W / 2 + 0.042, -0.1, ZB + 0.121), m=I.BLACK, bevel=0.002)
    for k in range(4):
        box((0.011, 0.024, 0.009), (-W / 2 + 0.018 + k * 0.016, -0.075, ZB + 0.126), (R(8 if k % 2 else -8), 0, 0), cream, bevel=0.002)
    cyl(0.011, 0.012, (-W / 2 + 0.042, -0.125, ZB + 0.128), m=cream, verts=32)
    box((0.006, 0.07, 0.003), (W / 2 - 0.042, -0.1, ZB + 0.121), m=I.BLACK)
    box((0.016, 0.012, 0.012), (W / 2 - 0.042, -0.115, ZB + 0.128), m=cream, bevel=0.002)
    # four chrome legs screwed in under the corners
    for sx in (-1, 1):
        for sy in (-1, 1):
            stand_leg((sx * 0.42, sy * 0.13, ZB), (sx * 0.445, sy * 0.16, 0.0), 0.011, I.CHROME, rubber)
    T = (0, 0, 0.5)
    studio(T, key=380, spread=0.8)
    card((-1.4, -1.4, 0.9), (0, 0, 0.75), 1.4, 1.0, 1.4, fade=1.2)
    card((-1.0, -0.6, 0.35), (0, 0, 0.3), 0.5, 1.1, 2.5, fade=0.3)
    camera((1.25, -1.95, 1.4), (0.02, -0.02, 0.4), lens=42)


# ---- the console organ ----

def manual(x0, y0, z0, m_white, m_black, preset_w=0.165):
    """An organ manual: its octave of reverse-coloured preset keys at the left, then 61 keys from C."""
    keyboard(x0 + preset_w, y0, z0, 0.846, 36, m_white, m_black, start='C', depth=0.14)
    keyboard(x0, y0, z0, preset_w, 7, m_black, m_white, start='C', depth=0.14)


def organ():
    """A two-manual console tonewheel organ with its bench, laid out from measured photos of a real one
    (its cabinet 1.24 m wide, 0.73 deep, its lid 0.99 m up; its manuals' keys 0.79 and 0.88 m): two
    61-key manuals stepped one above and behind the other, each with its octave of reverse-coloured
    preset keys at the left; behind the upper manual the drawbars in their sets, pulled out to their
    registrations; tab switches at each end; the hinged lid with its music rest; four tapered legs, the
    25-note pedalboard under the front with the swell pedal over it, and the bench before it all. The
    cabinet's shapes are our own, in a plain cherry."""
    cherry = I.wood('cherry', '#68321c', '#552916', scale=6, axis='X', coat=0.35, rough=0.38)
    cherry_v = I.wood('cherry v', '#68321c', '#552916', scale=6, axis='Z', coat=0.35, rough=0.38)
    dark = mat('inside', srgb('#1a0f0a'), rough=0.6)
    W, YF, YB = 1.24, -0.33, 0.42                  # width; the front and back of the console
    ZL, ZU, ZT = 0.79, 0.88, 0.99                  # the manuals' key tops; the lid
    # the console: its floor under the manuals, its closed back, the two cheeks shaped round the manuals,
    # the deep apron across the front under the lower manual
    ZA = 0.55
    box((W - 0.08, YB - YF, 0.04), (0, (YF + YB) / 2, ZA + 0.02), m=cherry, bevel=0.004)
    box((W - 0.08, 0.03, ZT - 0.12), (0, YB - 0.015, (ZT + 0.12) / 2), m=cherry)
    cheek = [(YF - 0.02, ZA), (YB, ZA), (YB, ZT), (YF + 0.26, ZT), (YF + 0.2, 0.95), (YF + 0.1, 0.885),
             (YF + 0.02, 0.84), (YF - 0.02, 0.8), (YF - 0.035, 0.74), (YF - 0.035, ZA + 0.03)]
    for s in (-1, 1):
        side_outline(cheek, min(s * (W / 2 - 0.045), s * W / 2), max(s * (W / 2 - 0.045), s * W / 2), cherry_v, 'cheek', bevel=0.008)
    box((W - 0.09, 0.025, 0.2), (0, YF - 0.005, ZA + 0.1), m=cherry, bevel=0.005)
    box((W - 0.12, 0.01, 0.15), (0, YF - 0.018, ZA + 0.1), m=cherry_v, bevel=0.01)
    # the two manuals on their key beds, the lower in front, the upper higher and further back
    box((1.08, 0.2, 0.03), (0, YF + 0.09, ZL - 0.027), m=dark)
    manual(-0.5055, YF + 0.015, ZL - 0.01, I.IVORY, I.EBONY)
    box((1.1, 0.03, 0.05), (0, YF + 0.0, ZL - 0.035), m=cherry, bevel=0.004)
    box((1.1, 0.22, 0.09), (0, YF + 0.235, ZU - 0.065), m=cherry, bevel=0.004)
    manual(-0.5055, YF + 0.125, ZU - 0.01, I.IVORY, I.EBONY)
    # the drawbars: two sets for the upper manual, two for the pedals, two for the lower, in a dark panel
    tilt = R(-25)
    box((1.1, 0.09, 0.02), (0, YF + 0.3, ZU + 0.03), (tilt, 0, 0), dark, bevel=0.003)
    colours = {'b': mat('bar brown', srgb('#5a2e1a'), rough=0.3, coat=0.5), 'w': mat('bar white', srgb('#efe8da'), rough=0.3, coat=0.5),
               'k': mat('bar black', srgb('#111111'), rough=0.3, coat=0.5)}
    nine = 'bbwwkwkkw'
    sets = [(-0.47, nine, '888000000'), (-0.3, nine, '008740000'), (-0.04, 'bb', '53'), (0.1, nine, '006876540'), (0.27, nine, '888800000')]
    for x0, cols, pulls in sets:
        for i, (c, p) in enumerate(zip(cols, pulls)):
            x = x0 + i * 0.019
            out = 0.012 + int(p) * 0.0065
            base = Vector((x, YF + 0.285, ZU + 0.034))
            tipc = base + Vector((0, -out * math.cos(R(25)), out * math.sin(R(25))))
            rod(tuple(base), tuple(tipc), 0.003, I.CHROME)
            box((0.0155, 0.022, 0.024), tuple(tipc), (tilt, 0, 0), colours[c], bevel=0.005)
    # tab switches at the right end, the start and run switches at the left
    for k in range(4):
        box((0.014, 0.026, 0.008), (0.43 + k * 0.022, YF + 0.29, ZU + 0.04), (tilt, 0, 0), colours['w'], bevel=0.002)
    for k in range(2):
        box((0.014, 0.026, 0.008), (-0.55 + k * 0.022, YF + 0.2, ZL + 0.025), m=colours['k'], bevel=0.002)
    # the lid on its hinges, the music rest standing on it
    box((W + 0.02, YB - YF - 0.3, 0.025), (0, (YF + 0.32 + YB) / 2 + 0.01, ZT + 0.0125), m=cherry, bevel=0.006)
    for x in (-0.4, 0.4):
        box((0.06, 0.008, 0.022), (x, YF + 0.32, ZT + 0.006), m=mat('hinge', srgb('#c9a24a'), metallic=1.0, rough=0.25), bevel=0.002)
    rest = [(-0.32, 0.0), (0.32, 0.0), (0.32, 0.2), (0.28, 0.24), (-0.28, 0.24), (-0.32, 0.2)]
    d = front_outline(rest, 0.0, 0.018, cherry, 'music rest', bevel=0.004)
    d.location = (0, 0.16, ZT + 0.025)
    d.rotation_euler = (R(90 - 12), 0, 0)
    box((0.66, 0.05, 0.02), (0, 0.14, ZT + 0.035), m=cherry, bevel=0.004)
    # four tapered legs, a back panel between the back pair, stretchers low between the ends
    for sx in (-1, 1):
        for y in (YF + 0.04, YB - 0.05):
            taper_leg(0.075, 0.05, 0.0, ZA, sx * (W / 2 - 0.06), y, cherry_v)
        rod((sx * (W / 2 - 0.06), YF + 0.04, 0.12), (sx * (W / 2 - 0.06), YB - 0.05, 0.12), 0.014, cherry)
    box((W - 0.16, 0.025, 0.4), (0, YB - 0.05, 0.33), m=cherry, bevel=0.004)
    # the pedalboard: 25 pedals in their frame, the naturals long and pale, the sharps black and raised
    birch = mat('pedals', srgb('#cfa978'), rough=0.45, coat=0.25)
    px0, pw = -0.41, 0.82
    box((pw + 0.08, 0.64, 0.03), (0, -0.58, 0.015), m=cherry, bevel=0.004)
    nat = 'CDEFGABCDEFGABC'
    for i in range(15):
        x = px0 + (i + 0.5) * pw / 15
        box((0.032, 0.6, 0.03), (x, -0.6, 0.045), m=birch, bevel=0.004)
        if i < 14 and nat[i] in 'CDFGA':
            box((0.026, 0.16, 0.035), (px0 + (i + 1) * pw / 15, -0.38, 0.075), m=I.EBONY, bevel=0.004)
    box((pw + 0.08, 0.05, 0.06), (0, -0.3, 0.06), m=cherry, bevel=0.005)
    # the swell pedal above the pedals' toes
    box((0.11, 0.07, 0.06), (0.1, -0.2, 0.12), m=dark, bevel=0.006)
    box((0.1, 0.26, 0.03), (0.1, -0.3, 0.2), (R(-14), 0, 0), mat('swell', srgb('#151515'), rough=0.6), bevel=0.008)
    # the bench before it: its seat, apron and four legs
    by = -1.3
    box((1.0, 0.38, 0.05), (0, by, 0.655), m=cherry, bevel=0.012)
    box((0.94, 0.33, 0.07), (0, by, 0.6), m=cherry, bevel=0.004)
    for sx in (-1, 1):
        for sy in (-1, 1):
            taper_leg(0.055, 0.04, 0.0, 0.565, sx * 0.44, by + sy * 0.14, cherry_v)
    T = (0.0, -0.3, 0.6)
    studio(T, key=420, fill=120, rim=0, spread=1.0)
    area('rim', (0.8, 3.0, 1.2), T, 380, 1.8)
    card((-1.8, -1.8, 1.2), T, 1.6, 1.2, 1.4, fade=1.2)
    camera((2.6, -5.6, 2.9), (0.0, -0.45, 0.48), lens=56)


def bezier(p0, p1, p2, p3, n=16):
    """Points along a cubic curve from p0 to p3, its pulls p1 and p2."""
    out = []
    for k in range(n + 1):
        t = k / n
        a, b, c, d = (1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3
        out.append((a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]))
    return out


def ep_grand():
    """An electric grand: strings with pickups in a short grand's case, in two parts that lift apart for
    the road, laid out from measured photos of a real 88-key stage model (its case 1.42 m wide, 1.04
    deep at the bass, 0.60 at the treble, its keys 0.73 m up). The keyboard case below, black tolex
    with aluminium trim, its 88 keys from A between end blocks; on it the harp case, its flat lid
    seamed across, long on the bass side and curving round to its tail; on the harp case's face over
    the keys, a recessed panel of knobs at the left and an aluminium strip along its foot. Four splayed
    chrome legs with thin braces up to the case, and the sustain pedal on the floor under the keys on
    its cable. The outline and the panel are our own; no name."""
    tol = I.tolex('#101010')
    lid = I.tolex('#141414')
    alu = mat('trim', srgb('#c4c7ca'), metallic=1.0, rough=0.3)
    panel = mat('panel', srgb('#0b0b0c'), rough=0.55)
    rubber = mat('rubber', srgb('#151515'), rough=0.8)
    W, F = 1.42, -0.30
    ZB, ZK, ZT = 0.60, 0.70, 0.905
    # the case's outline from above: square at the front and the treble side, the bentside curving back
    # to the tail at the bass side
    edge = [(-W / 2, F), (W / 2, F), (W / 2, F + 0.60)]
    edge += bezier((W / 2, F + 0.60), (0.40, F + 0.63), (0.02, F + 0.98), (-0.44, F + 1.04))[1:]
    # (the tail: a quarter round from the bentside's end to the bass side)
    edge += [(-0.44 - 0.27 * math.sin(R(t)), F + 0.86 + 0.18 * math.cos(R(t))) for t in range(10, 91, 10)]
    # the keyboard case: its bottom shell the whole outline, its keys and their end blocks at the front
    outline(edge, ZB, ZK, tol, 'keyboard case', bevel=0.012)
    box((W - 0.004, 0.006, 0.014), (0, F - 0.002, ZB + 0.03), m=alu)
    keyboard(-0.611, F + 0.035, ZK + 0.012, 1.222, 52, I.IVORY, I.EBONY, start='A', depth=0.16)
    box((1.222, 0.012, 0.01), (0, F + 0.2, ZK + 0.024), m=mat('felt', srgb('#7a1420'), rough=0.9))
    for s in (-1, 1):
        box((W / 2 - 0.613, 0.24, 0.07), (s * (W / 2 + 0.613) / 2, F + 0.12, ZK + 0.035), m=tol, bevel=0.01)
    # the power switch, square in the bass end block
    box((0.05, 0.05, 0.004), (-(W / 2 + 0.613) / 2, F + 0.06, ZK + 0.071), m=panel, bevel=0.002)
    box((0.022, 0.03, 0.008), (-(W / 2 + 0.613) / 2, F + 0.06, ZK + 0.074), m=I.BLACK, bevel=0.002)
    # aluminium strips along the seam between the two cases, down each side
    for s, d in ((-1, 0.86), (1, 0.60)):
        box((0.004, d, 0.014), (s * (W / 2 + 0.002), F + d / 2, ZK), m=alu)
    # the harp case on it, from behind the keys to the tail, its face over their ends
    harp = [(x, max(y, F + 0.19)) for x, y in edge]
    outline(harp, ZK, ZT, tol, 'harp case', bevel=0.012)
    outline(harp, ZT - 0.002, ZT + 0.012, lid, 'lid', bevel=0.008, inset=0.004)
    box((W - 0.06, 0.004, 0.003), (0, F + 0.55, ZT + 0.013), m=mat('lid seam', srgb('#060606'), rough=0.6))
    # its face: an aluminium strip along its foot, a recessed panel of knobs and two jacks at the left
    box((W - 0.01, 0.006, 0.018), (0, F + 0.187, ZK + 0.06), m=alu, bevel=0.002)
    box((0.42, 0.008, 0.07), (-0.38, F + 0.188, ZK + 0.13), m=panel, bevel=0.004)
    for k in range(6):
        x = -0.54 + 0.055 * k + (0.03 if k >= 4 else 0)
        cyl(0.011, 0.016, (x, F + 0.18, ZK + 0.128), (R(90), 0, 0), alu, verts=32)
        cyl(0.004, 0.003, (x, F + 0.171, ZK + 0.132), (R(90), 0, 0), mat('mark', srgb('#222222'), rough=0.4), verts=12)
    for x in (-0.24, -0.215):
        cyl(0.006, 0.006, (x, F + 0.183, ZK + 0.128), (R(90), 0, 0), I.BLACK, verts=24)
    # four chrome legs splayed out from under the ends, thin braces from their feet up to the case
    feet = []
    for sx in (-1, 1):
        for top, foot in (((sx * 0.62, F + 0.12, ZB), (sx * 0.68, F - 0.03, 0.0)),
                          ((sx * 0.62, F + 0.62, ZB), (sx * 0.68, F + 0.80, 0.0))):
            stand_leg(top, foot, 0.012, I.CHROME, rubber)
            feet.append(foot)
            rod((foot[0] * 0.98, foot[1], 0.03), (sx * 0.3, F + 0.38, ZB), 0.0035, I.CHROME)
    # the sustain pedal under the keys, its cable back along the floor and up to the case
    sustain_pedal(0.06, F - 0.03, None, I.BLACK, cable=((0.2, F + 0.35, 0.004), (0.24, F + 0.4, ZB - 0.002)))
    T = (0, F + 0.4, 0.5)
    studio(T, key=380, spread=0.95)
    card((-1.5, -1.6, 1.0), (0, 0, 0.8), 1.5, 1.0, 1.6, fade=1.2)
    # (the low card kept clear of the floor, or its edge shows in the floor's shadow)
    card((-1.0, -0.8, 0.75), (0, 0, 0.45), 0.6, 1.0, 2.5, fade=0.3)
    camera((1.8, -2.65, 1.75), (0.0, 0.06, 0.45), lens=43)


SCENES = {
    'upright-piano': upright_piano,
    'accordion': accordion,
    'marimba': marimba,
    'vibraphone': vibraphone,
    'grand-piano': grand_piano,
    'ep-tine': ep_tine,
    'ep-grand': ep_grand,
    'ep-reed': ep_reed,
    'ep-clav': ep_clav,
    'organ': organ,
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
