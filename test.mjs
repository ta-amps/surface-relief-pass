import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {makeShelf} from './geometry/example.mjs';
import {auditScene,createDetailPass,measureFrame} from './detail-pass.mjs';
const camera=d=>{const c=new T.PerspectiveCamera(54,16/9,.08,2000);c.position.set(0,d*.68,d);c.lookAt(0,0,0);c.updateProjectionMatrix();return c};
const entry=(mesh,role='basalt')=>({mesh,role,relief:{levels:3,pinEdges:true,direction:'y',layers:[{wavelength:1.9,amplitude:.081},{wavelength:.43,amplitude:.024}]}});
test('audit inspects only visible meshes, keeps authored materials and reports the active camera',()=>{
  const root=new T.Group(),a=makeShelf(),b=makeShelf(),c=makeShelf();
  a.name='base';b.name='outside';b.position.x=130;c.visible=false;
  a.material.map=new T.Texture();const orig=a.geometry,mat=a.material;
  root.add(a,b,c);
  const out=auditScene(root,camera(8),720);
  assert.equal(out.rows.length,2);assert.equal(out.textures,1);
  assert.equal(out.rows[0].name,'base');assert.ok(out.rows[0].diameterPx>180);
  assert.equal(out.rows[1].diameterPx,0);assert.ok(out.rows[0].notes.includes('Preserve existing maps'));
  assert.equal(a.geometry,orig);assert.equal(a.material,mat);
});
test('casting, originals and profile toggles round-trip, including a second pass',()=>{
  const s=makeShelf(),g=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshStandardMaterial());
  const geo=s.geometry,m=s.material,n=g.material;g.castShadow=true;
  const p=createDetailPass([entry(s),{mesh:g,role:'glass'}]);
  assert.equal(s.geometry,geo);assert.equal(s.material,m);
  for(let i=0;i<2;++i){
    p.configure();p.level(3);
    const out=p.report();
    assert.equal(out.addedVertices,10449-187);assert.equal(out.addedTriangles,20480-320);
    assert.ok(s.material.map);assert.ok(g.material.transparent);assert.equal(g.castShadow,false);
    p.configure({geometry:false,surfaces:true,glass:false});
    assert.equal(s.geometry,geo);assert.ok(s.material.map);assert.equal(g.material,n);assert.equal(g.castShadow,true);
    p.restore();assert.equal(s.material,m);assert.equal(s.geometry,geo);
  }
  p.dispose();p.dispose();assert.equal(p.report().geometryBytes,0);
  assert.equal(p.report().texture.textures,0);assert.throws(()=>p.update(camera(8),540));
});
test('the maximum projected level is stable when a shot is sampled in either direction',()=>{
  const s=makeShelf(),p=createDetailPass([entry(s)]),a=camera(9),b=camera(600);
  p.configure({surfaces:false});p.update(b,720,{deterministic:true});const low=p.report().addedVertices;
  p.update(a,720,{deterministic:true});const high=p.report().addedVertices;
  assert.ok(high>low);
  for(const pair of [[a,b],[b,a]]){
    const r=p.lockShot(pair,720);assert.equal(r.addedVertices,high);
    p.update(b,720);assert.equal(p.report().addedVertices,high);
    p.unlock();p.update(b,720,{deterministic:true});assert.equal(p.report().addedVertices,low);
  }
  p.dispose();
});
test('global budgets prioritize hero geometry and allow the same map set to be shared',()=>{
  const a=makeShelf(),b=makeShelf(),c=makeShelf();
  a.name='first';b.name='hero';c.name='remote';
  const p=createDetailPass([entry(a),{...entry(b),priority:3},entry(c,'concrete')],{budget:{addedTriangles:20500,mapBytes:1080000}});
  p.configure();
  const r=p.level(3);
  assert.equal(r.rows[0].name,'hero');assert.equal(r.rows[0].level,3);
  assert.equal(r.rows[1].level,0);assert.equal(r.rows[2].level,0);
  assert.equal(a.material.map,b.material.map);
  assert.equal(r.rows[2].material,false);assert.ok(r.rows[2].notes.includes('Texture budget'));
  assert.ok(r.addedTriangles<=r.budget.addedTriangles && r.geometryBytes<=r.budget.geometryBytes && r.texture.mipBytes<=r.budget.mapBytes);
  p.dispose();
});
test('opt-in targets never overwrite a later artist edit or ignore authored maps',()=>{
  const a=makeShelf(),b=makeShelf();b.material.map=new T.Texture();const old=b.material;
  const p=createDetailPass([entry(a),entry(b)]);
  p.configure();p.level(2);
  assert.equal(b.material,old);
  const alt=new T.MeshStandardMaterial(),replacement=new T.BoxGeometry();
  a.material=alt;a.geometry=replacement;p.restore();p.configure();p.dispose();
  assert.equal(a.material,alt);assert.equal(a.geometry,replacement);
  assert.throws(()=>createDetailPass([entry(a),entry(a)]));
  assert.throws(()=>createDetailPass([entry(b,'glass')]));
  assert.throws(()=>createDetailPass([entry(b)],{budget:{mapBytes:-10}}));
});
test('multi-pass measurements reset once, and restore the reset policy on errors',()=>{
  const renderer={info:{autoReset:true,render:{calls:90,triangles:12},memory:{textures:1,geometries:8},reset(){this.render.calls=0}}};
  const frame=measureFrame(renderer,()=>{assert.equal(renderer.info.autoReset,false);renderer.info.render.calls+=12});
  assert.equal(frame.calls,12);assert.equal(renderer.info.autoReset,true);
  assert.throws(()=>measureFrame(renderer,()=>{throw Error('render failed')}));
  assert.equal(renderer.info.autoReset,true);
});
