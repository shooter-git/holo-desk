# Shared helpers for HO[LO]'s instrument renders: materials, primitives, a camera, a studio's lights,
# a shadow-catching floor, and rendering to a transparent WebP.
import math
import bpy


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    prefs = bpy.context.preferences.addons['cycles'].preferences
    try:
        prefs.compute_device_type = 'OPTIX'
        prefs.get_devices()
        for d in prefs.devices:
            d.use = d.type == 'OPTIX'
        scene.cycles.device = 'GPU'
    except Exception:
        scene.cycles.device = 'CPU'
    scene.cycles.samples = 160
    scene.cycles.use_denoising = True
    scene.render.film_transparent = True
    scene.view_settings.view_transform = 'AgX'
    scene.view_settings.look = 'AgX - Medium High Contrast'
    world = bpy.data.worlds.new('World')
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes['Background']
    bg.inputs[0].default_value = (0.18, 0.18, 0.2, 1)
    bg.inputs[1].default_value = 0.35
    return scene


def mat(name, color, metallic=0.0, rough=0.5, coat=0.0, emission=None, spec=0.5):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Metallic'].default_value = metallic
    b.inputs['Roughness'].default_value = rough
    b.inputs['Coat Weight'].default_value = coat
    b.inputs['Specular IOR Level'].default_value = spec
    if emission:
        b.inputs['Emission Color'].default_value = (*emission, 1)
        b.inputs['Emission Strength'].default_value = 2.0
    return m


def srgb(hexstr):
    """#rrggbb as linear RGB."""
    def lin(c):
        c = c / 255
        return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    h = hexstr.lstrip('#')
    return tuple(lin(int(h[i:i + 2], 16)) for i in (0, 2, 4))


def add_bump(m, scale=200.0, strength=0.05, kind='noise'):
    nt = m.node_tree
    b = nt.nodes['Principled BSDF']
    tex = nt.nodes.new('ShaderNodeTexNoise' if kind == 'noise' else 'ShaderNodeTexWave')
    if kind == 'noise':
        tex.inputs['Scale'].default_value = scale
        tex.inputs['Detail'].default_value = 8
    else:
        tex.wave_type = 'RINGS'
        tex.inputs['Scale'].default_value = scale
    if kind != 'noise':
        # (rings around the object's own center: a cymbal's lathe marks)
        coord = nt.nodes.new('ShaderNodeTexCoord')
        nt.links.new(coord.outputs['Object'], tex.inputs['Vector'])
    bump = nt.nodes.new('ShaderNodeBump')
    bump.inputs['Strength'].default_value = strength
    nt.links.new(tex.outputs['Fac'], bump.inputs['Height'])
    nt.links.new(bump.outputs['Normal'], b.inputs['Normal'])
    return m


def obj_done(o, m=None, smooth=True):
    if m:
        o.data.materials.append(m)
    if smooth and hasattr(o.data, 'polygons'):
        for p in o.data.polygons:
            p.use_smooth = True
    return o


def cyl(r, depth, loc, rot=(0, 0, 0), m=None, verts=96):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=depth, location=loc, rotation=rot)
    o = bpy.context.object
    bev = o.modifiers.new('bevel', 'BEVEL')
    bev.width = min(r, depth) * 0.04
    bev.segments = 3
    return obj_done(o, m)


def torus(R, r, loc, rot=(0, 0, 0), m=None):
    bpy.ops.mesh.primitive_torus_add(major_radius=R, minor_radius=r, location=loc, rotation=rot,
                                     major_segments=128, minor_segments=16)
    return obj_done(bpy.context.object, m)


def cone(r1, r2, depth, loc, rot=(0, 0, 0), m=None, verts=128):
    bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=r1, radius2=r2, depth=depth, location=loc, rotation=rot)
    return obj_done(bpy.context.object, m)


def sphere(r, loc, m=None, scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=64, ring_count=32, radius=r, location=loc)
    o = bpy.context.object
    o.scale = scale
    return obj_done(o, m)


def box(size, loc, rot=(0, 0, 0), m=None, bevel=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    o = bpy.context.object
    o.scale = size
    if bevel:
        b = o.modifiers.new('bevel', 'BEVEL')
        b.width = bevel
        b.segments = 3
    return obj_done(o, m, smooth=False)


def rod(a, b, r, m):
    """A cylinder from point a to point b."""
    ax, ay, az = a
    bx, by, bz = b
    dx, dy, dz = bx - ax, by - ay, bz - az
    L = math.sqrt(dx * dx + dy * dy + dz * dz)
    o = cyl(r, L, ((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2), m=m, verts=24)
    o.rotation_mode = 'QUATERNION'
    from mathutils import Vector
    o.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(Vector((dx, dy, dz)).normalized())
    return o


def floor_catcher(size=40):
    bpy.ops.mesh.primitive_plane_add(size=size, location=(0, 0, 0))
    p = bpy.context.object
    p.is_shadow_catcher = True
    # (unseen in reflections: a lacquered case mirrors its surroundings, not a white floor)
    p.visible_glossy = False
    m = bpy.data.materials.new('floor')
    m.use_nodes = True
    m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.03, 0.03, 0.035, 1)
    p.data.materials.append(m)
    return p


def area(name, loc, target, energy, size, color=(1, 1, 1)):
    bpy.ops.object.light_add(type='AREA', location=loc)
    l = bpy.context.object
    l.name = name
    l.data.energy = energy
    # (round lights: a gloss surface shows a softbox's shape, and a square reads as a window)
    l.data.shape = 'DISK'
    l.data.size = size
    l.data.color = color
    look_at(l, target)
    return l


def look_at(o, target):
    from mathutils import Vector
    d = Vector(target) - o.location
    o.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()


def camera(loc, target, lens=50):
    bpy.ops.object.camera_add(location=loc)
    c = bpy.context.object
    c.data.lens = lens
    look_at(c, target)
    bpy.context.scene.camera = c
    return c


def render(path, w=1120, h=630, samples=None):
    s = bpy.context.scene
    s.render.resolution_x = w
    s.render.resolution_y = h
    s.render.resolution_percentage = 100
    if samples:
        s.cycles.samples = samples
    s.render.image_settings.file_format = 'WEBP'
    s.render.image_settings.color_mode = 'RGBA'
    s.render.image_settings.quality = 88
    s.render.filepath = path
    bpy.ops.render.render(write_still=True)


def lathe(profile, m, segments=96, loc=(0, 0, 0), rot=(0, 0, 0), name='lathe'):
    """A body turned on a lathe: `profile` is (radius, height) points from bottom to top, spun round Z."""
    import bmesh
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    rings = []
    for k in range(segments):
        a = 2 * math.pi * k / segments
        rings.append([bm.verts.new((r * math.cos(a), r * math.sin(a), z)) for r, z in profile])
    for k in range(segments):
        a, b = rings[k], rings[(k + 1) % segments]
        for i in range(len(profile) - 1):
            bm.faces.new((a[i], b[i], b[i + 1], a[i + 1]))
    # (each face is laid round the axis and up the profile, so it faces outward: an open shell has no
    # inside for a recalculation to find, and one can turn it all inward)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.location = loc
    o.rotation_euler = rot
    s = o.modifiers.new('solid', 'SOLIDIFY')
    s.thickness = 0.002
    return obj_done(o, m)


def tube(points, radius, m, taper=None, name='tube', resolution=24):
    """A tube along a path (a list of (x, y, z)), round in section; `taper` (radii along it) narrows or widens it."""
    cu = bpy.data.curves.new(name, 'CURVE')
    cu.dimensions = '3D'
    cu.bevel_depth = radius
    cu.bevel_resolution = 6
    cu.resolution_u = resolution
    cu.use_fill_caps = True
    sp = cu.splines.new('NURBS')
    sp.points.add(len(points) - 1)
    for p, (x, y, z) in zip(sp.points, points):
        p.co = (x, y, z, 1)
    sp.use_endpoint_u = True
    sp.order_u = min(4, len(points))
    if taper:
        for p, t in zip(sp.points, taper):
            p.radius = t
    o = bpy.data.objects.new(name, cu)
    bpy.context.collection.objects.link(o)
    o.data.materials.append(m)
    return o


def outline(points, z0, z1, m, name='outline', bevel=0.004, inset=0.0):
    """A flat outline (x, y points round it) raised from z0 to z1, its edges eased."""
    import bmesh
    if inset:
        cx = sum(p[0] for p in points) / len(points)
        cy = sum(p[1] for p in points) / len(points)
        points = [(cx + (x - cx) * (1 - inset), cy + (y - cy) * (1 - inset)) for x, y in points]
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    vs = [bm.verts.new((x, y, z0)) for x, y in points]
    face = bm.faces.new(vs)
    ext = bmesh.ops.extrude_face_region(bm, geom=[face])
    for v in ext['geom']:
        if isinstance(v, bmesh.types.BMVert):
            v.co.z = z1
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    o.data.materials.append(m)
    if bevel:
        b = o.modifiers.new('bevel', 'BEVEL')
        b.width = bevel
        b.segments = 3
        b.limit_method = 'ANGLE'
    return o


def keyboard(x0, y0, z0, width, whites, white_m, black_m, start='C', depth=0.15, tilt=0.0):
    """
    A keyboard along +x from (x0, y0, z0), its keys' fronts at y0 toward -y (the player): `whites` white
    keys from `start` up, each with its black key after it where a keyboard has one (C# D# F# G# A#).
    """
    order = 'CDEFGAB'
    sharp = {'C': 1, 'D': 1, 'E': 0, 'F': 1, 'G': 1, 'A': 1, 'B': 0}
    w = width / whites
    first = order.index(start)
    for i in range(whites):
        box((w * 0.94, depth, 0.02), (x0 + w / 2 + i * w, y0 + depth / 2, z0), (tilt, 0, 0), white_m, bevel=0.0012)
    for i in range(whites - 1):
        if sharp[order[(first + i) % 7]]:
            # (a sharp stands about a centimetre over the naturals, as on a real keyboard)
            box((w * 0.56, depth * 0.6, 0.014), (x0 + (i + 1) * w, y0 + depth * 0.7, z0 + 0.013), (tilt, 0, 0), black_m, bevel=0.002)
    return w


def studio(target, key=520, fill=140, rim=600, top=0, spread=1.0):
    """Three soft lights round `target`: a warm key from the front left, a cool fill from the right, a rim behind."""
    tx, ty, tz = target
    # (closer lights for a smaller thing, dimmer by the square of how much closer, and smaller too)
    k = spread * spread
    area('key', (tx - 2.2 * spread, ty - 2.8 * spread, tz + 2.4 * spread), target, key * k, 2.5 * spread, (1.0, 0.95, 0.88))
    area('fill', (tx + 2.8 * spread, ty - 2.2 * spread, tz + 1.0 * spread), target, fill * k, 3.0 * spread, (0.85, 0.9, 1.0))
    area('rim', (tx + 0.5 * spread, ty + 3.4 * spread, tz + 2.2 * spread), target, rim * k, 2.0 * spread)
    if top:
        area('top', (tx, ty, tz + 3.5 * spread), target, top * k, 2.5 * spread)
