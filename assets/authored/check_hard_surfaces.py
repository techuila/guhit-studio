"""Blender-free source audit: contracts, closed meshes and conservative budgets.

This does not replace Blender export. Counts model the helpers' known bevel
settings; flat-box corner counts are conservative. No files are written.
"""
import ast
from collections import Counter, defaultdict
import importlib.util
import math
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace

HERE = Path(__file__).resolve().parent
class Inputs(defaultdict):
    def __init__(self): super().__init__(lambda: SimpleNamespace(default_value=None))
class Mat:
    def __init__(self): self.node_tree = SimpleNamespace(nodes={'Principled BSDF': SimpleNamespace(inputs=Inputs())})
records = []

def record(name, triangles, points):
    obj = SimpleNamespace(location=(0, 0, 0))
    records.append((name, triangles, points, obj))
    return obj

def box(name, location, dimensions, radius, mat, segments=4, subdivision=0):
    assert not subdivision, (name, 'flat panels must not be subdivided')
    assert 0 < radius <= min(dimensions) / 2 + 1e-9, (name, 'bevel exceeds panel half-thickness')
    points = [tuple(location[a] + signs[a] * dimensions[a] / 2 for a in range(3))
              for signs in [(i, j, k) for i in (-1, 1) for j in (-1, 1) for k in (-1, 1)]]
    return record(name, 12 + 24 * segments + 8 * segments * segments, points)

def cylinder(name, start, end, radius, mat, vertices=24, radius_end=None):
    delta = [end[i] - start[i] for i in range(3)]
    length = math.sqrt(sum(v*v for v in delta)); assert length > 0
    radial = [math.sqrt(max(0, 1 - (delta[i]/length)**2)) for i in range(3)]
    points=[]
    for p,r in [(start,radius),(end,radius if radius_end is None else radius_end)]:
        points += [tuple(p[i] + signs[i] * radial[i] * r for i in range(3))
                   for signs in [(a,b,c) for a in (-1,1) for b in (-1,1) for c in (-1,1)]]
    return record(name, 16 * vertices - 4, points)

def pipe(name, points, radius, mat, cyclic=False, resolution=3):
    pairs = list(zip(points, points[1:])) + ([(points[-1], points[0])] if cyclic else [])
    assert all(sum((a[i] - b[i])**2 for i in range(3)) > 1e-14 for a,b in pairs), (name, 'zero-length curve segment')
    sides=4+2*resolution
    bounds=[tuple(p[i]+sign*radius for i in range(3)) for p in points for sign in (-1,1)]
    return record(name, (len(points) if cyclic else len(points)-1)*sides*2 + (0 if cyclic else 2*(sides-2)), bounds)

def mesh(name, vertices, faces, mat, subdivision=0):
    edges=Counter();directed=Counter()
    for face in faces:
        for i,a in enumerate(face):
            b=face[(i+1)%len(face)];edges[tuple(sorted((a,b)))]+=1;directed[a,b]+=1
    assert all(v==2 for v in edges.values()),(name,'nonmanifold edge')
    assert all(directed[a,b]==directed[b,a] for a,b in directed),(name,'winding mismatch')
    assert all(math.isfinite(x) for p in vertices for x in p),name
    volume = 0
    for face in faces:
        a = vertices[face[0]]
        for i in range(1, len(face) - 1):
            b, c = vertices[face[i]], vertices[face[i + 1]]
            cross = (b[1]*c[2]-b[2]*c[1], b[2]*c[0]-b[0]*c[2], b[0]*c[1]-b[1]*c[0])
            volume += sum(a[j]*cross[j] for j in range(3)) / 6
    assert volume > 0, (name, 'inward winding or zero enclosed volume')
    count=2*sum(map(len,faces))*4**(subdivision-1) if subdivision else sum(len(f)-2 for f in faces)
    return record(name,count,vertices)

shared=ModuleType('shared')
for key,value in dict(ROOT=HERE.parents[1], reset_scene=lambda:None, material=lambda *a,**k:Mat(),
                      brushed_metal=lambda *a,**k:Mat(), glazed_ceramic=lambda *a,**k:Mat(),
                      panel_uv=lambda o:None,rounded_box=box,cylinder_between=cylinder,
                      mesh_object=mesh,pipe=pipe,finish=lambda k:None).items(): setattr(shared,key,value)
source=ast.parse((HERE/'shared.py').read_text())
ring=next(n for n in source.body if isinstance(n,ast.FunctionDef) and n.name=='profile_ring')
ns={'math':math,'mesh_object':mesh}
exec(compile(ast.Module(body=[ring],type_ignores=[]),'profile_ring','exec'),ns)
shared.profile_ring=ns['profile_ring']
sys.modules['shared']=shared
for key in sys.argv[1:] or ['refrigerator','washing-machine','range','lavatory']:
    path=HERE/(key+'.py');ast.parse(path.read_text(),filename=str(path))
    records.clear()
    spec=importlib.util.spec_from_file_location(key,path);module=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module);module.build()
    total=sum(n for _,n,_,_ in records)
    points=[tuple(p[i]+obj.location[i] for i in range(3)) for _,_,pts,obj in records for p in pts]
    bounds=[(min(p[i] for p in points),max(p[i] for p in points)) for i in range(3)]
    print(key, 'estimated triangles:',total,'source bounds:',[(round(a,5),round(b,5)) for a,b in bounds])
    assert 0 < total <= 35000,(key,'triangle budget exceeded',total)
print('Source audit passed; applied Blender counts and exported bytes remain unverified.')
