"""Render a contact sheet of models to check which way each one faces before prepping it.

Run headless:
  blender -b --factory-startup -P tools/blender/contact_sheet.py -- OUT.png A.glb B.glb ...

Every model is scaled to fit a 1 m cell and laid out in a grid, seen from slightly above on the
side the game treats as the front (glTF +Z, Blender −Y). A model whose front shows faces +Z and
needs no --yaw; one showing its back needs --yaw 180, its left side --yaw -90, its right --yaw 90.
A small red cone in each cell points at the camera (the +Z front) for reference.
"""
import bpy, sys, os, math
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
out, files = argv[0], argv[1:]
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
cols = max(1, math.ceil(math.sqrt(len(files) * 1.6)))
for k, f in enumerate(files):
    before = set(sc.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.abspath(f))
    new = [o for o in sc.objects if o not in before]
    meshes = [o for o in new if o.type == 'MESH']
    if not meshes:
        continue
    bpy.ops.object.select_all(action='DESELECT')
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if len(meshes) > 1:
        bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    for o in new:
        if o is not ob and o.name in bpy.data.objects:
            bpy.data.objects.remove(o, do_unlink=True)
    vs = [v.co for v in ob.data.vertices]
    lo = Vector((min(v.x for v in vs), min(v.y for v in vs), min(v.z for v in vs)))
    hi = Vector((max(v.x for v in vs), max(v.y for v in vs), max(v.z for v in vs)))
    s = 1.0 / max(hi - lo)
    c = (lo + hi) / 2
    col, row = k % cols, k // cols
    ob.scale = (s, s, s)
    ob.location = (col * 1.5 - c.x * s, -c.y * s, -row * 1.7 - lo.z * s)
    # label
    bpy.ops.object.text_add(location=(col * 1.5 - 0.6, -0.8, -row * 1.7 - 0.25))
    t = bpy.context.object
    t.data.body = os.path.splitext(os.path.basename(f))[0]
    t.data.size = 0.13
    t.rotation_euler = (math.radians(90), 0, 0)
    # a cone pointing at the camera (-Y), at the cell's foot
    bpy.ops.mesh.primitive_cone_add(radius1=0.06, depth=0.2, location=(col * 1.5 + 0.55, -0.6, -row * 1.7 - 0.2), rotation=(math.radians(90), 0, 0))
    cone = bpy.context.object
    m = bpy.data.materials.new('red'); m.diffuse_color = (1, 0, 0, 1); cone.data.materials.append(m)

rows = math.ceil(len(files) / cols)
cam = bpy.data.cameras.new('cam'); cam.type = 'ORTHO'
cam.ortho_scale = max(cols * 1.5, rows * 1.7) + 0.6
co = bpy.data.objects.new('cam', cam); sc.collection.objects.link(co)
cx, cz = (cols - 1) * 1.5 / 2, -(rows - 1) * 1.7 / 2 + 0.4
co.location = (cx, -20, cz + 20 * math.tan(math.radians(18)))
co.rotation_euler = (math.radians(90 - 18), 0, 0)
sc.camera = co
sc.render.engine = 'BLENDER_WORKBENCH'
sc.display.shading.color_type = 'TEXTURE'
sc.display.shading.light = 'STUDIO'
sc.render.resolution_x = 220 * cols
sc.render.resolution_y = int(220 * cols * (rows * 1.7 + 0.6) / (cols * 1.5 + 0.6))
sc.render.filepath = os.path.abspath(out)
bpy.ops.render.render(write_still=True)
print('SHEET', out, len(files))
