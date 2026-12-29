import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {createRelief} from './relief.mjs';
import {makeShelf,shelfStudy,shelfSettings} from './example.mjs';

const close=(a,b,eps=1e-6)=>assert.ok(Math.abs(a-b)<=eps,a+' ≠ '+b);
const meshOf=(geometry=new T.PlaneGeometry(2,2,3,3))=>new T.Mesh(geometry,new T.MeshStandardMaterial());
const unitNormals=geometry=>{
  const n=geometry.attributes.normal;
  const v=new T.Vector3();
  for (let i=0;i<n.count;i++) close(v.fromBufferAttribute(n,i).length(),1);
};
function bytes(g) {
  return g.index.array.byteLength+Object.values(g.attributes).reduce((total,a)=>total+a.array.byteLength,0);
}
function verifyGrid(g,x,y) {
  const p=g.attributes.position;
  const I=g.index.array;
  assert.equal(p.count,(x+1)*(y+1));
  assert.equal(I.length,6*x*y);
  const edges=new Map(), a=new T.Vector3(), b=new T.Vector3(), c=new T.Vector3();
  for (let i=0;i<I.length;i+=3) {
    a.fromBufferAttribute(p,I[i]);
    b.fromBufferAttribute(p,I[i+1]);
    c.fromBufferAttribute(p,I[i+2]);
    assert.ok(b.sub(a).cross(c.sub(a)).z>0,'Positive Z winding');
    for (let j=0;j<3;j++) {
      const v=I[i+j], w=I[i+(j+1)%3];
      const key=Math.min(v,w)*p.count+Math.max(v,w);
      edges.set(key,(edges.get(key)||0)+1);
    }
  }
  assert.equal([...edges.values()].filter(n=>n===1).length,2*(x+y));
  assert.ok([...edges.values()].every(n=>n===1 || n===2));
}
test('Shelf budgets match the actual buffers. All three levels can be prewarmed and restored.',()=>{
  const {mesh,relief}=shelfStudy(), original=mesh.geometry, material=mesh.material;
  const shared=new T.Mesh(original,material), sourcePositions=original.attributes.position.array.slice();
  let disposed=0, released=0, total=0;
  original.addEventListener('dispose',()=>disposed++);
  const seen=[];
  for (let level=1;level<=3;level++) {
    const r=relief.use(level);
    assert.equal(r.ok,true,r.reason);
    assert.equal(r.vertices,(16*2**level+1)*(10*2**level+1));
    assert.equal(r.triangles,320*4**level);
    assert.equal(r.addedVertices,r.vertices-187);
    assert.equal(r.addedTriangles,r.triangles-320);
    assert.equal(r.openEdges,52);
    assert.equal(r.bytes,bytes(mesh.geometry));
    total+=r.bytes;
    assert.equal(r.residentBytes,total);
    assert.equal(mesh.material,material);
    assert.equal(shared.geometry,original);
    assert.ok(mesh.geometry.boundingBox && mesh.geometry.boundingSphere);
    unitNormals(mesh.geometry);
    mesh.geometry.addEventListener('dispose',()=>released++);
    seen.push(mesh.geometry);
    assert.ok(r.maxOffset<=.093 && r.maxOffset>0);
    assert.equal(r.foldScale,1);
    if (level===1) assert.deepEqual(r.layerWeights,[1,0]);
    if (level===3) assert.deepEqual(r.layerWeights,[1,1]);
  }
  assert.equal(total,768788);
  assert.equal(relief.report().plannedBytes,total);
  assert.equal(relief.restore().level,0);
  assert.equal(mesh.geometry,original);
  for (const k of [3,1,2,1,3]) {
    relief.use(k);
    assert.equal(mesh.geometry,seen[k-1]);
  }
  relief.dispose(); relief.dispose();
  assert.equal(released,3);
  assert.equal(disposed,0);
  assert.equal(mesh.geometry,original);
  assert.deepEqual(original.attributes.position.array,sourcePositions);
  assert.equal(relief.report().residentBytes,0);
  assert.equal(relief.use(1).ok,false);
  assert.equal(mesh.geometry,original);
});

test('Regular grid stays watertight, UVs linear, borders pinned, centre displaced',()=>{
  const mesh=meshOf(new T.PlaneGeometry(2,2,3,2));
  const r=createRelief(mesh,{levels:3,direction:'z',layers:[{wavelength:1.25,amplitude:.09}]});
  const result=r.use(3);
  assert.ok(result.ok,result.reason);
  verifyGrid(mesh.geometry,24,16);
  const {position:p,uv}=mesh.geometry.attributes;
  let border=0,interior=0;
  for(let i=0;i<p.count;i++){
    close(uv.getX(i),p.getX(i)/2+.5); close(uv.getY(i),p.getY(i)/2+.5);
    if (Math.abs(p.getX(i))===1 || Math.abs(p.getY(i))===1) {
      assert.equal(p.getZ(i),0);
      border++;
    } else if (Math.abs(p.getZ(i))>1e-6) interior++;
  }
  assert.equal(border,80);
  assert.ok(interior>200);
});

test('A smooth UV split on non-indexed triangles keeps separate charts and coincident shading',()=>{
  const g=new T.PlaneGeometry(2,2,1,1).toNonIndexed();
  for (let i=3;i<6;i++) g.attributes.uv.setX(i,g.attributes.uv.getX(i)+2);
  const mesh=meshOf(g), relief=createRelief(mesh,{levels:3,layers:[{wavelength:2,amplitude:.05}]});
  const r=relief.use(3);
  assert.ok(r.ok,r.reason);
  assert.equal(r.openEdges,4);
  const {position:p,normal:n,uv}=mesh.geometry.attributes;
  const split=new Map();
  for (let i=0;i<p.count;i++) {
    if (p.getX(i)!==p.getY(i)) continue;
    const k=p.getX(i);
    if (!split.has(k)) split.set(k,[]);
    split.get(k).push(i);
  }
  assert.equal(split.size,9);
  let moved=0;
  for (const ids of split.values()) {
    assert.equal(ids.length,2);
    const [a,b]=ids;
    assert.equal(p.getZ(a),p.getZ(b));
    close(Math.abs(uv.getX(a)-uv.getX(b)),2);
    for (let j=0;j<3;j++) close(n.getComponent(a,j),n.getComponent(b,j));
    if (Math.abs(p.getZ(a))>1e-5) moved++;
  }
  assert.equal(moved,7);
});

test('Closed curved seam and crease boundaries survive shared indexing',()=>{
  const sphere=meshOf(new T.SphereGeometry(1,10,6));
  const r=createRelief(sphere,{levels:2}).use(2);
  assert.ok(r.ok,r.reason);
  assert.equal(r.openEdges,0);
  unitNormals(sphere.geometry);
  const {uv,position:p,normal:n}=sphere.geometry.attributes;
  const rows=new Map();
  for (let i=0;i<p.count;i++) {
    const u=uv.getX(i),v=uv.getY(i);
    if ((u!==0 && u!==1) || v<=.17 || v>=.83) continue;
    if (!rows.has(v)) rows.set(v,[]);
    rows.get(v).push(i);
  }
  assert.ok(rows.size>=12);
  for (const ids of rows.values()) {
    assert.equal(ids.length,2);
    const [a,b]=ids;
    for (let j=0;j<3;j++) {
      close(p.getComponent(a,j),p.getComponent(b,j));
      close(n.getComponent(a,j),n.getComponent(b,j));
    }
  }
  const box=meshOf(new T.BoxGeometry()), orig=box.geometry;
  const b=createRelief(box,{levels:3,layers:[]}).use(3);
  assert.equal(b.creaseEdges,12);
  assert.equal(b.openEdges,0);
  assert.deepEqual(box.geometry.attributes.normal.array.slice(0,72),orig.attributes.normal.array);
  assert.deepEqual(box.geometry.groups,orig.groups.map(g=>({...g,start:g.start*64,count:g.count*64})));
});

test('Interleaved positions and secondary UV, normalized vertex colors, synthesized normals',()=>{
  const g=new T.BufferGeometry();
  const interleaved=new T.InterleavedBuffer(new Float32Array([0,0,0,0,0, 1,0,0,1,0, 0,1,0,0,1]),5);
  g.setAttribute('position',new T.InterleavedBufferAttribute(interleaved,3,0));
  g.setAttribute('uv1',new T.InterleavedBufferAttribute(interleaved,2,3));
  g.setAttribute('color',new T.Uint8BufferAttribute([0,0,0,255, 255,0,0,255, 0,255,0,255],4,true));
  const mesh=meshOf(g);
  const r=createRelief(mesh,{levels:2,layers:[]}).use(2);
  assert.ok(r.ok,r.reason);
  assert.equal(r.sourceBytes,72);
  unitNormals(mesh.geometry);
  const {position:p,uv1,color}=mesh.geometry.attributes;
  for (let i=0;i<p.count;i++) {
    close(uv1.getX(i),p.getX(i)); close(uv1.getY(i),p.getY(i));
    close(color.getX(i),p.getX(i)); close(color.getY(i),p.getY(i)); close(color.getW(i),1);
  }
});

test('A complete subdivision must fit each limit independently',()=>{
  for (const [key,value] of [['maxVertices',2665],['maxTriangles',5120],['maxBytes',186152]]) {
    const mesh=makeShelf();
    const r=createRelief(mesh,{...shelfSettings,[key]:value});
    assert.equal(r.maxLevel,2,key);
    const active=r.use(999);
    assert.deepEqual(active.limits,[key]);
    assert.equal(active.vertices,2665);
    assert.equal(active.level,2);
    assert.equal(active.triangles,5120);
    assert.equal(active.residentBytes,186152);
    assert.equal(r.use(-1).level,0);
    r.dispose();
  }
  const tiny=makeShelf(),geometry=tiny.geometry;
  const reject=createRelief(tiny,{maxBytes:10});
  assert.equal(reject.ok,false);
  assert.deepEqual(reject.use(3).limits,['maxBytes']);
  assert.equal(tiny.geometry,geometry);
});

test('Promotion to 32-bit indices at 65,536 vertices preserves the last midpoint',()=>{
  const g=new T.BufferGeometry(), count=65533;
  const p=new Float32Array(count*3), normal=new Float32Array(count*3);
  p[3]=1; p[7]=1;
  for (let i=0;i<count;i++) normal[3*i+2]=1;
  g.setAttribute('position',new T.BufferAttribute(p,3));
  g.setAttribute('normal',new T.BufferAttribute(normal,3));
  g.setIndex([0,1,2]);
  const mesh=meshOf(g), r=createRelief(mesh,{levels:1,maxVertices:65536}).use(1);
  assert.ok(r.ok,r.reason);
  assert.equal(r.vertices,65536);
  assert.equal(r.bytes,bytes(mesh.geometry));
  assert.ok(mesh.geometry.index.array instanceof Uint32Array);
  assert.equal(Math.max(...mesh.geometry.index.array),65535);
});

test('Perspective and orthographic LOD follow screen size, parent scale and the frustum',()=>{
  const mesh=meshOf(), parent=new T.Group(); parent.add(mesh);
  const relief=createRelief(mesh,{targetEdgePx:10,minReliefPx:.2,levels:3});
  const camera=new T.PerspectiveCamera(50,16/9,.1,2000);
  const update=(h=720)=>relief.update(camera,h,{deterministic:true});
  camera.position.set(0,0,4);
  assert.equal(update().level,3);
  camera.position.z=300;
  assert.equal(update().level,0);
  camera.position.z=40;
  const medium=update();
  assert.ok(medium.level>0 && medium.level<3);
  assert.equal(update(1440).level,medium.level+1);
  parent.scale.setScalar(3);
  assert.equal(update().level,3);
  parent.scale.setScalar(1);
  parent.position.x=500;
  assert.equal(update().level,0);
  parent.position.x=0;
  camera.position.z=-4;
  assert.equal(update().level,0);
  const ortho=new T.OrthographicCamera(-2,2,2,-2,.1,2000);
  ortho.position.z=4;
  const a=relief.update(ortho,720);
  ortho.position.z=1200;
  const b=relief.update(ortho,720);
  assert.equal(a.level,3);
  assert.equal(a.level,b.level);
  close(a.projectedEdgePx,b.projectedEdgePx);
  parent.visible=false;
  assert.throws(()=>relief.update(ortho,0),/drawing-buffer/);
  assert.throws(()=>relief.update(new T.Camera(),720),/camera/);
});

test('Hysteresis suppresses small retreats and deterministic seeks ignore prior levels',()=>{
  const mesh=meshOf(new T.PlaneGeometry(6,8,6,8));
  const cam=new T.OrthographicCamera(-5,5,5,-5,.1,500); cam.position.z=10;
  const relief=createRelief(mesh,{targetEdgePx:10,hysteresis:.2,minReliefPx:0});
  const at=(ratio,deterministic=false)=>relief.update(cam,ratio*100/Math.SQRT2,{deterministic}).level;
  assert.equal(at(2.1),2);
  assert.equal(at(1.91),2);
  assert.equal(at(1.49),1);
  assert.equal(at(1.91),1);
  assert.equal(at(2.1),2);
  assert.equal(at(1.91,true),1);
  assert.equal(at(4.2,true),3);
  const after=at(1.91,true);
  relief.restore();
  assert.equal(at(1.91,true),after);
});

test('Guarded slopes retain winding. Suppressed wavelengths and amplitude limits are reported.',()=>{
  const mesh=meshOf(new T.PlaneGeometry(1,1,6,6));
  const r=createRelief(mesh,{direction:'x',layers:[{wavelength:.45,amplitude:5},{wavelength:.0002,amplitude:1}],
                      maxRelief:.8,pinEdges:true,levels:2,seed:1}).use(2);
  assert.ok(r.ok,r.reason);
  close(r.amplitudeScale,.8/6);
  assert.ok(r.foldScale<1 && r.foldScale>0);
  assert.ok(r.maxOffset<=.8*r.foldScale);
  assert.deepEqual(r.layerWeights,[1,0]);
  verifyGrid(mesh.geometry,24,24);
  unitNormals(mesh.geometry);
});
test('Two independent builds with the same seed match, with a different seed only the relief changes',()=>{
  function data(seed) {
    const mesh=meshOf();
    const control=createRelief(mesh,{levels:2,seed});
    const r=control.use(2);
    assert.ok(r.ok,r.reason);
    const g=mesh.geometry;
    return [g.attributes.position.array,g.attributes.normal.array,g.attributes.uv.array,g.index.array];
  }
  const a=data(0),b=data(0),c=data(7);
  assert.deepEqual(a,b);
  assert.notDeepEqual(a[0],c[0]);
  assert.notDeepEqual(a[1],c[1]);
  assert.deepEqual(a.slice(2),c.slice(2));
});
test('A replacement geometry keeps ownership on restore and disposal',()=>{
  const mesh=meshOf();
  const r=createRelief(mesh);
  assert.ok(r.use(2).ok);
  assert.match(createRelief(mesh).reason,/Restore/);
  const other=new T.BoxGeometry();
  mesh.geometry=other;
  assert.match(r.use(0).reason,/outside/);
  r.restore(); r.dispose();
  assert.equal(mesh.geometry,other);
});
test('Unsafe mesh ownership, shader and geometry combinations give actionable skip reasons',()=>{
  function expectSkip(mesh,pattern,options={}) {
    const old=mesh.geometry;
    const r=createRelief(mesh,options);
    assert.equal(r.ok,false,r.reason);
    assert.match(r.reason,pattern);
    assert.equal(r.use(2).ok,false);
    r.update(); r.restore(); r.dispose();
    assert.equal(mesh.geometry,old);
  }
  expectSkip(new T.Group(),/Mesh/);
  expectSkip(new T.SkinnedMesh(new T.BoxGeometry(),new T.MeshStandardMaterial()),/Skinned/);
  expectSkip(new T.InstancedMesh(new T.BoxGeometry(),new T.MeshStandardMaterial(),2),/Instanced/);
  const morph=meshOf();
  morph.geometry.morphAttributes.position=[morph.geometry.attributes.position.clone()];
  expectSkip(morph,/Morph/);
  const alpha=meshOf(); alpha.material.transparent=true;
  expectSkip(alpha,/opaque/);
  const glass=meshOf(); glass.material=new T.MeshPhysicalMaterial({transmission:.5});
  expectSkip(glass,/opaque/);
  const multi=meshOf(); multi.material=[multi.material];
  expectSkip(multi,/one material/);
  const displacement=meshOf(); displacement.material.displacementMap=new T.Texture();
  expectSkip(displacement,/displacement/);
  const shader=meshOf(); shader.material=new T.ShaderMaterial();
  expectSkip(shader,/standard/);
  const tangent=meshOf();
  tangent.geometry.setAttribute('tangent',new T.BufferAttribute(new Float32Array(16*4),4));
  expectSkip(tangent,/tangent/);
  const partial=meshOf(); partial.geometry.setDrawRange(0,3);
  expectSkip(partial,/Partial/);
  const animated=meshOf(); animated.geometry.attributes.position.setUsage(T.DynamicDrawUsage);
  expectSkip(animated,/static/);
  const bad=meshOf(); bad.geometry.attributes.position.setX(1,NaN);
  expectSkip(bad,/Invalid value/);
  const badIndex=meshOf(); badIndex.geometry.index.setX(0,200);
  expectSkip(badIndex,/outside position/);
  const repeat=meshOf(); repeat.geometry.setIndex([0,4,1,4,1,0]);
  expectSkip(repeat,/duplicate/);
  const collapsed=meshOf(); collapsed.geometry.setIndex([0,1,2]);
  expectSkip(collapsed,/Degenerate/);
  const winding=meshOf(); winding.geometry.setIndex([0,4,1,4,1,5]);
  expectSkip(winding,/winding/);
  const edge=meshOf(); edge.geometry.setIndex([0,4,1,4,5,1,4,1,2]);
  expectSkip(edge,/Non-manifold/);
  expectSkip(meshOf(),/maxTriangles/,{maxTriangles:-1});
  expectSkip(meshOf(),/wavelength/,{layers:[{wavelength:0,amplitude:1}]});
  expectSkip(meshOf(),/budget/,{maxVertices:1});
  assert.throws(()=>createRelief(meshOf()).use(.3),/integer/);
});

test('A painted contact zone stays planar and UV seams inherit the stricter mask weight',()=>{
  const mesh=meshOf(new T.PlaneGeometry(2,2,4,2).toNonIndexed());
  const p=mesh.geometry.attributes.position;
  const mask=Float32Array.from({length:p.count},(_,i)=>p.getX(i)<.01?0:1);
  const duplicate=[];
  for (let i=0;i<p.count;i++) if (p.getX(i)===0 && p.getY(i)===0) duplicate.push(i);
  mask[duplicate[0]]=1;
  const relief=createRelief(mesh,{mask,pinEdges:false,direction:'z',layers:[{wavelength:2,amplitude:.1}]});
  mask.fill(1);
  const r=relief.use(3);
  assert.ok(r.ok,r.reason);
  assert.ok(r.protectedVertices>0);
  const refined=mesh.geometry.attributes.position;
  let moved=0;
  for (let i=0;i<refined.count;i++) {
    if (refined.getX(i)<=0) close(refined.getZ(i),0);
    else if (Math.abs(refined.getZ(i))>1e-5) moved++;
  }
  assert.ok(moved>100);
  assert.match(createRelief(meshOf(),{mask:[1]}).reason,/mask/);
  assert.match(createRelief(meshOf(),{mask:new Float32Array(16).fill(-1)}).reason,/Mask/);
});
test('Unresolvable micro detail stays on the base mesh in automatic mode',()=>{
  const mesh=meshOf(), camera=new T.PerspectiveCamera(60,1,.1,500);
  camera.position.z=2;
  const control=createRelief(mesh,{layers:[{wavelength:.001,amplitude:.05}]});
  assert.equal(control.update(camera,2000).level,0);
  assert.equal(control.report().residentBytes,0);
  assert.deepEqual(control.use(3).layerWeights,[0]);
  const custom=meshOf();
  custom.material.onBeforeCompile=()=>{};
  assert.match(createRelief(custom).reason,/shader hook/);
});
