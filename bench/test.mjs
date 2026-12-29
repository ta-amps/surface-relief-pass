import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {assetHash,inspectBuffer} from './file.mjs';
import {format,indexMeshes,draft,verifyRecipe,applyPlan,installRecipe,treatments} from './recipe.mjs';
import {buildFixtureGlb} from './fixture.mjs';

const source=buildFixtureGlb({meshCount:17,imageWidth:1024,imageHeight:144});
const hash=await assetHash(source);
const copy=structuredClone;
function mutate(fn) {
  const n=new DataView(source).getUint32(12,true);
  const doc=JSON.parse(new TextDecoder().decode(new Uint8Array(source,20,n)));
  fn(doc);
  const data=new TextEncoder().encode(JSON.stringify(doc));
  const size=Math.ceil(data.length/4)*4;
  const result=new ArrayBuffer(source.byteLength+size-n),b=new Uint8Array(result),v=new DataView(result);
  b.set(new Uint8Array(source,0,20));b.fill(32,20,20+size);b.set(data,20);b.set(new Uint8Array(source,20+n),20+size);
  v.setUint32(8,b.length,true);v.setUint32(12,size,true);
  return result;
}
function fixture(){
  const root=new T.Group(),material=new T.MeshStandardMaterial(),a=new T.Mesh(new T.PlaneGeometry(1,1,8,8),material),
  b=a.clone(),c=a.clone(),d=a.clone(),group=new T.Group();
  a.name='Foundation';b.name='Duplicate';c.name=b.name;d.name='Coat';
  d.material=material.clone();d.material.map=new T.Texture();
  group.add(b,c);root.add(a,group,d);
  const plan={format,model:hash,profile:'mobile',entries:[
    draft('$/0',a,'concrete',{reliefMm:6}),
    draft('$/1/0',b,'glass'),
    draft('$/1/1',c,'lens'),
    draft('$/2',d,'glaze')
  ]};
  return {root,a,b,c,d,material,group,plan};
}
test('self-contained GLB, counts and fingerprint',async()=>{
  const r=inspectBuffer(source);assert.equal(r.meshCount,17);assert.equal(r.images,2);
  assert.equal(r.pixels,1024*144*2);assert.match(hash,/^[a-f0-9]{64}$/);
  assert.equal(hash,await assetHash(source.slice()));
});
test('reject incomplete or remote resources before decoding',()=>{
  assert.throws(()=>inspectBuffer(source.slice(0,80)));
  assert.throws(()=>inspectBuffer(mutate(d=>d.buffers[0].uri='relative.bin')),/every image/);
  assert.throws(()=>inspectBuffer(mutate(d=>d.images[0].uri='https://invalid.invalid/test.png')),/every image/);
  assert.throws(()=>inspectBuffer(mutate(d=>d.meshes[0].extensions={KHR_draco_mesh_compression:{}})),/compression/);
});
test('bounded graph traversal, accessor limits and image limits',()=>{
  assert.throws(()=>inspectBuffer(mutate(d=>d.nodes[d.scenes[0].nodes[0]].children=[d.scenes[0].nodes[0]])),/hierarchy/);
  assert.throws(()=>inspectBuffer(mutate(d=>d.accessors[1].count=1e12)),/limits/);
  assert.throws(()=>inspectBuffer(mutate(d=>d.bufferViews[0].byteOffset=5e9)),/range/);
  const modified=source.slice(),v=new Uint8Array(modified);
  const id=v.findIndex((n,i)=>n===137&&v[i+1]===80&&v[i+2]===78&&v[i+3]===71);assert(id>0);
  new DataView(modified).setUint32(id+16,999999);
  assert.throws(()=>inspectBuffer(modified),/Reduce/);
});
test('matching file, distinct paths despite repeated object names, shadow and shader restoration',async()=>{
  const {root,a,b,c,d,material,plan}=fixture(),o=a.geometry,m=d.material;
  b.castShadow=c.castShadow=true;
  const handles=indexMeshes(root);
  assert.equal(handles.get('$/1/1'),c);
  const pass=await installRecipe(root,plan,source);
  pass.level(2);
  assert.notEqual(a.geometry,o);assert(b.material.transparent);assert.equal(b.castShadow,false);
  assert(c.material.transmission>.9);assert.equal(c.material.opacity,1);assert(!c.material.transparent);
  assert.equal(d.material.map,m.map);assert.notEqual(d.material,m);
  const current=a.material;
  assert.throws(()=>pass.original(()=>{assert.equal(a.geometry,o);assert.equal(b.material,material);assert(b.castShadow);throw Error('interrupted')}),/interrupted/);
  assert.equal(a.material,current);
  assert(pass.report().addedVertices>0);assert.equal(pass.report().glazes,1);
  pass.dispose();pass.dispose();
  for(const mesh of [a,b,c])assert.equal(mesh.material,material);
  assert.equal(a.geometry,o);assert.equal(d.material,m);assert(c.castShadow&&b.castShadow);
});
test('different file, removed part and modified name reject before edits',async()=>{
  const {root,a,b,c,material,plan,group}=fixture();
  await assert.rejects(installRecipe(root,plan,source.slice(0,40)),/different GLB/);
  a.name='Other';assert.throws(()=>verifyRecipe(root,plan,hash),/name/);
  a.name='Foundation';group.remove(c);
  assert.throws(()=>applyPlan(root,plan,hash),/path/);assert.equal(a.material,material);assert.equal(b.material,material);
});
test('bad options and unsupported meshes fail before attaching any material',()=>{
  const {root,a,b,c,material,plan}=fixture();
  for(const edit of [
    d=>d.entries[0].values.reliefMm=1e8,d=>d.entries[1].values.opacity=NaN,
    d=>d.entries[1].values.extra=0,d=>d.entries[1].values.role='stone',
    d=>d.entries[1].role='stone',
    d=>d.entries[2].path=d.entries[1].path,d=>d.entries[1].footing=true,d=>d.model='',
    d=>d.entries[3].role='__proto__',d=>d.profile='invalid',d=>d.seed=0
  ]){
    const p=copy(plan);edit(p);
    assert.throws(()=>applyPlan(root,p,hash));assert.equal(a.material,material);
  }
  b.isSkinnedMesh=true;assert.throws(()=>applyPlan(root,plan,hash),/rigid/);b.isSkinnedMesh=false;
  c.material=material.clone();c.material.transparent=true;
  assert.throws(()=>applyPlan(root,plan,hash),/transparency/);assert.equal(a.material,material);
});
test('a budget failure rolls back materials, unchanged custom shader is retained',()=>{
  const root=new T.Group(),entries=[];
  for(let i=0;i<7;i++){
    const o=new T.Mesh(new T.PlaneGeometry(),new T.MeshStandardMaterial());
    root.add(o);entries.push(draft('$/'+i,o,'paint',{wetness:i/10}));
  }
  const src=root.children.map(o=>o.material);
  assert.throws(()=>applyPlan(root,{format,model:hash,entries,profile:'mobile'},hash),/budget/);
  for(let i=0;i<7;i++)assert.equal(root.children[i].material,src[i]);
  src[2].onBeforeCompile=()=>{};
  assert(treatments(root.children[2]).paint.includes('hook'));
});
