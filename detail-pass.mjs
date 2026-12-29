// Reversible, explicit choices for a Three.js scene. No renderer, camera or project globals.
import * as T from 'three';
import { createRelief } from './geometry/relief.mjs';
import { createSurfaceKit, surfaceRoles } from './surfaces/surfaces.mjs';

const MiB = 1024 * 1024;
const mapped = r => ['basalt','concrete','paint'].includes(r);
const solid = r => ['basalt','concrete'].includes(r);
const countTriangles = g => Math.floor((g?.index?.count ?? g?.attributes?.position?.count ?? 0)/3);
const limits = {
  mobile:{addedTriangles:46000,geometryBytes:6*MiB,mapBytes:5*MiB},
  studio:{addedTriangles:220000,geometryBytes:22*MiB,mapBytes:20*MiB}
};
function checks(camera,height) {
  if ((!camera?.isPerspectiveCamera && !camera?.isOrthographicCamera) || camera.isArrayCamera ||
      !(Number.isFinite(height)&&height>0)) throw TypeError('Use a perspective or orthographic camera and a positive drawing buffer height');
  camera.updateWorldMatrix(true,false);
}

// Report a conservative projected size before making changes. No shader or geometry edits.
export function auditScene(root,camera,height) {
  checks(camera,height);
  root.updateWorldMatrix(true,true);
  const projection = new T.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
  const frustum = new T.Frustum().setFromProjectionMatrix(projection,camera.coordinateSystem,camera.reversedDepth);
  const box=new T.Box3(),sphere=new T.Sphere(),v=new T.Vector3();
  const rows=[]; const active=new Set();
  root.traverseVisible(o=>{
    const p=o.geometry?.attributes?.position;
    if (!o.isMesh || !o.layers.test(camera.layers) || !p) return;
    const materials=[o.material].flat().filter(m=>m?.visible);
    if (!materials.length)return;
    const special=o.isSkinnedMesh||o.isBatchedMesh||o.isInstancedMesh||Object.keys(o.geometry.morphAttributes).length>0;
    const notes=[];
    const textures=new Set();
    for(const m of materials)for(const value of Object.values(m))if(value?.isTexture){textures.add(value);active.add(value)}
    let pixels=null;
    if(special||p.isGLBufferAttribute||!p.count)notes.push('Dynamic, instanced or GPU geometry. Inspect manually.');
    else {
      box.setFromBufferAttribute(p).getBoundingSphere(sphere).applyMatrix4(o.matrixWorld);
      if (!Number.isFinite(sphere.radius)) notes.push('Bounds unavailable');
      else {
        v.copy(sphere.center).applyMatrix4(camera.matrixWorldInverse);
        const depth=camera.isPerspectiveCamera?Math.max(camera.near,-v.z-sphere.radius):1;
        pixels=frustum.intersectsSphere(sphere)?Math.ceil(height*sphere.radius*Math.abs(camera.projectionMatrix.elements[5])/depth):0;
      }
    }
    if (textures.size) notes.push('Preserve existing maps');
    if (materials.some(m=>m.transparent||m.transmission||m.alphaTest||m.alphaHash)) notes.push('Preserve authored transparency');
    if (materials.some(m=>m.isShaderMaterial||m.onBeforeCompile!==T.Material.prototype.onBeforeCompile)) notes.push('Custom shader');
    if (!o.geometry.attributes.uv) notes.push('No UV channel');
    if (Array.isArray(o.material)) notes.push('Multiple materials');
    if (pixels!==null && pixels<3) notes.push('Too small for extra geometry in this view');
    rows.push({name:o.name||'(unnamed)',id:o.id,diameterPx:pixels,
      sourceVertices:p.count,sourceTriangles:countTriangles(o.geometry),instances:o.isInstancedMesh?o.count:1,
      textureSlots:textures.size,castsShadow:!!o.castShadow,notes});
  });
  rows.sort((a,b)=>(b.diameterPx??-1)-(a.diameterPx??-1));
  return {height,textures:active.size,rows};
}

// Explicit entries have the form {mesh,role,surface,relief,priority}. Higher priority reserves first.
// Profile limits apply to *additions*. Reported storage excludes JavaScript bookkeeping and GPU render targets.
export function createDetailPass(entries,{profile='mobile',seed=617,budget={}}={}) {
  if (!Object.hasOwn(limits,profile)||!Array.isArray(entries)) throw TypeError('Use a list of chosen meshes and a mobile or studio profile');
  const cap={...limits[profile],...budget};
  for (const [k,v] of Object.entries(cap))if(!Object.hasOwn(limits.mobile,k)||!Number.isSafeInteger(v)||v<0)
    throw RangeError('Invalid resource budget '+k);
  const seen=new Set();
  for (const e of entries) {
    if (!e?.mesh?.isMesh || seen.has(e.mesh)) throw TypeError('Select each mesh once');
    seen.add(e.mesh);
    if (!surfaceRoles.includes(e.role)) throw RangeError('Choose a supported surface role');
    if (!Number.isFinite(e.priority??0))throw TypeError('Use finite numeric priorities');
    if(e.relief && !solid(e.role)) throw TypeError('Restrict displacement to selected basalt or concrete');
  }
  const kit=createSurfaceKit({profile,seed});
  let remaining=cap.addedTriangles,free=cap.geometryBytes,closed=false;
  const items=[...entries].sort((a,b)=>(b.priority??0)-(a.priority??0)).map((e,index)=>{
    const mesh=e.mesh, role=e.role, surface=e.surface===false?false:{...e.surface};
    const notes=[];
    const base=mesh.material,source=mesh.geometry;
    let geo=null;
    const triangles=countTriangles(source);
    if (e.relief){
      const options=e.relief===true?{}:e.relief;
      const allowed=Math.min(remaining+triangles,options.maxTriangles??120000);
      const g=createRelief(mesh,{seed:seed+index,...options,maxTriangles:allowed,maxBytes:Math.min(free,options.maxBytes??12*MiB)});
      if(!g.ok) notes.push('Geometry • '+g.reason);
      else{
        geo=g;
        remaining-=triangles*(4**g.maxLevel-1);
        free-=g.report().plannedBytes;
      }
    }
    if (surface!==false){
      try{const check=kit.inspect(mesh,role,surface);if(!check.ok)notes.push('Material • '+check.reason)}
      catch(err){notes.push('Material • '+err.message)}
    }
    return {name:mesh.name||role+' '+(index+1),mesh,role,surface,geo,notes,base,source,handle:null,reason:'',pinned:null};
  });
  let flags={geometry:false,surfaces:false,glass:false};
  function alive(){if(closed)throw Error('Detail pass has been disposed')}
  function coat(item,enabled){
    if (!enabled){
      if (item.handle) item.handle.restore();
      item.handle=null;item.reason='';return;
    }
    if (item.handle || item.surface===false || item.notes.some(n=>n.startsWith('Material')))return;
    if(item.base!==item.mesh.material){item.reason='External material edit';return}
    const probe=kit.inspect(item.mesh,item.role,item.surface);
    const used=kit.report().mipBytes;
    if(!probe.ok){item.reason=probe.reason;return}
    if(used+probe.newMipBytes>cap.mapBytes){item.reason='Texture budget';return}
    const h=kit.apply(item.mesh,item.role,item.surface);
    if(!h.ok){item.reason=h.reason;return}
    item.handle=h;item.reason='';
  }
  function configure({geometry=true,surfaces=true,glass=true}={}){
    alive();
    flags={geometry:!!geometry,surfaces:!!surfaces,glass:!!glass};
    const wants=i=>mapped(i.role)?flags.surfaces:flags.glass;
    for(const i of items) {
      if(!wants(i))coat(i,false);
      if(!flags.geometry)i.geo?.restore();
      else if(i.pinned!==null)i.geo?.use(i.pinned);
    }
    kit.clearUnused();
    for(const i of items)if(wants(i))coat(i,true);
    return report();
  }
  function update(camera,height,{deterministic=false}={}){
    alive();checks(camera,height);
    if(flags.geometry)for(const i of items)if(i.geo && i.pinned===null)i.geo.update(camera,height,{deterministic});
  }
  function lockShot(cameras,height){
    alive();
    if(!Array.isArray(cameras)||!cameras.length)throw Error('Pass representative beginning, middle and end cameras');
    for (const cam of cameras)checks(cam,height);
    for (const i of items)if(i.geo){
      let peak=0;
      for(const cam of cameras)peak=Math.max(peak,i.geo.update(cam,height,{deterministic:true}).level);
      i.pinned=peak;i.geo.use(flags.geometry?peak:0);
    }
    return report();
  }
  function unlock(){alive();for(const i of items)i.pinned=null}
  function level(n){
    alive();
    if(!Number.isInteger(n)||n<0)throw RangeError('Use a nonnegative integer level');
    for(const i of items)if(i.geo){i.pinned=Math.min(n,i.geo.maxLevel);i.geo.use(flags.geometry?i.pinned:0)}
    return report();
  }
  function report(){
    const result={profile,disposed:closed,enabled:{...flags},budget:{...cap},geometryBytes:0,addedVertices:0,addedTriangles:0,
      texture:kit.report(),rows:[]};
    for (const i of items){
      const r=i.geo?.report(),notes=[...i.notes];
      if(i.reason)notes.push(i.reason);
      if(r && !r.ok && !closed)notes.push(r.reason);
      if(i.handle && i.mesh.material!==i.handle.material)notes.push('External material edit');
      const attached=r?.ok && i.mesh.geometry!==i.source;
      if(attached){result.addedVertices+=r.addedVertices;result.addedTriangles+=r.addedTriangles}
      result.geometryBytes+=r?.residentBytes??0;
      result.rows.push({name:i.name,role:i.role,material:!!i.handle&&i.mesh.material===i.handle.material,
        level:attached?r.level:0,lock:i.pinned,maxLevel:r?.maxLevel??0,limits:r?.limits??[],notes});
    }
    return result;
  }
  function restore(){
    alive();unlock();
    return configure({geometry:false,surfaces:false,glass:false});
  }
  function dispose(){
    if(closed)return;
    restore();for(const i of items)i.geo?.dispose();
    kit.dispose();closed=true;
  }
  return Object.freeze({configure,update,lockShot,unlock,level,report,restore,dispose});
}

export function measureFrame(renderer,draw) {
  const info=renderer.info,automatic=info.autoReset;
  info.autoReset=false;
  try{
    info.reset();draw();
    return {calls:info.render.calls,triangles:info.render.triangles,
      textures:info.memory.textures,geometries:info.memory.geometries};
  }finally{info.autoReset=automatic}
}
