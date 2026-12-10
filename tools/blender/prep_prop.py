"""Prepare a static prop (e.g. from Tripo) for Street Brawl.

Run headless:
  blender -b --factory-startup -P tools/blender/prep_prop.py -- IN.glb OUT.glb [--tris 3000] [--tex 512] [--yaw 0]

Steps: import, join every mesh into one, optional turn about the vertical axis, drop it so its
base sits on y = 0 centred on the vertical axis, decimate to the triangle budget, shrink textures
and export a Draco GLB with WebP textures. The game instances the result (js/city.js): one draw
call per material for every copy, scaled to the size the procedural prop had.
"""
import bpy, sys, os, json, math, argparse
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument('src'); ap.add_argument('dst')
ap.add_argument('--tris', type=int, default=3000)
ap.add_argument('--tex', type=int, default=512)
ap.add_argument('--quality', type=int, default=85, help='WebP quality: below ~90 blurs skin and faces up close')
ap.add_argument('--yaw', type=float, default=0.0)
a = ap.parse_args(argv)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=os.path.abspath(a.src))
sc = bpy.context.scene
meshes = [o for o in sc.objects if o.type == 'MESH']
if not meshes:
    raise SystemExit('no meshes')
# bake every transform into the meshes, then join them
for o in sc.objects:
    o.select_set(o.type == 'MESH')
bpy.context.view_layer.objects.active = meshes[0]
bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
if len(meshes) > 1:
    bpy.ops.object.join()
ob = bpy.context.view_layer.objects.active
for o in list(sc.objects):
    if o is not ob:
        bpy.data.objects.remove(o, do_unlink=True)

if a.yaw:
    ob.rotation_mode = 'XYZ'  # glTF imports use quaternions, which ignore rotation_euler
    ob.rotation_euler = (0, 0, math.radians(a.yaw))
    ob.select_set(True)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)

# base on the ground, centred (Blender z up; glTF exports it as y up)
vs = [v.co for v in ob.data.vertices]
lo = Vector((min(v.x for v in vs), min(v.y for v in vs), min(v.z for v in vs)))
hi = Vector((max(v.x for v in vs), max(v.y for v in vs), max(v.z for v in vs)))
shift = Vector((-(lo.x + hi.x) / 2, -(lo.y + hi.y) / 2, -lo.z))
for v in ob.data.vertices:
    v.co += shift

ob.data.calc_loop_triangles()
n = len(ob.data.loop_triangles)
if n > a.tris:
    m = ob.modifiers.new('decimate', 'DECIMATE'); m.ratio = a.tris / n; m.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier='decimate')
for img in bpy.data.images:
    w, h = img.size
    if max(w, h) > a.tex:
        k = a.tex / max(w, h)
        img.scale(max(1, int(w * k)), max(1, int(h * k)))
for act in list(bpy.data.actions):
    bpy.data.actions.remove(act)

os.makedirs(os.path.dirname(os.path.abspath(a.dst)), exist_ok=True)
bpy.ops.export_scene.gltf(
    filepath=os.path.abspath(a.dst), export_format='GLB', export_animations=False,
    export_image_format='WEBP', export_image_quality=a.quality, export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=7,
)
ob.data.calc_loop_triangles()
size = hi - lo
print('PREP ' + json.dumps({'out': a.dst, 'tris': len(ob.data.loop_triangles), 'materials': len(ob.data.materials),
                            'size_m': [round(size.x, 3), round(size.z, 3), round(size.y, 3)], 'kb': round(os.path.getsize(a.dst) / 1024)}))
