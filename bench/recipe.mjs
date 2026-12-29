// Portable, declarative material and geometry plans. Resolve against the unmodified GLTFLoader scene.
import * as T from 'three';
import {createDetailPass} from '../detail-pass.mjs';
import {createSurfaceKit} from '../surfaces/surfaces.mjs';
import {applyGlaze,inspectGlaze} from '../glaze/glaze.mjs';
import {assetHash} from './file.mjs';

export const format='Atlas detail 1';
export const options=Object.freeze({
  paint:    {wetness:[0,1,.58],weather:[0,1,.32],repeat:[.05,24,2]},
  concrete: {wetness:[0,1,.42],weather:[0,1,.58],repeat:[.05,24,1],reliefMm:[0,12,0]},
  basalt:   {wetness:[0,1,.72],weather:[0,1,.63],repeat:[.05,24,1],reliefMm:[0,60,0]},
  glass:    {opacity:[.05,.95,.27]},
  lens:     {thicknessMm:[1,90,12]},
  glaze:    {wetness:[0,1,.56],grain:[0,1,.39],dust:[0,1,.04],patchSize:[.01,12,.28]}
});
const valid=(yes,why)=>{if(!yes)throw Error(why)};
const exact=(value,names)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(k=>names.includes(k));
export function indexMeshes(root){
  valid(root?.isObject3D,'Use the original glTF scene as the root');
  const index=new Map();
  function add(o,path){
    if(o.isMesh)index.set(path,o);
    o.children.forEach((child,i)=>add(child,path+'/'+i));
  }
  add(root,'$');
  return index;
}
export function draft(path,mesh,role,overrides={}){
  valid(Object.hasOwn(options,role),'Unknown treatment');
  return {path,name:mesh.name,role,values:{...Object.fromEntries(Object.entries(options[role]).map(([k,v])=>[k,v[2]])),...overrides}};
}
export function verifyRecipe(root,plan,hash){
  valid(typeof hash==='string'&&/^[a-f0-9]{64}$/.test(hash)&&plan?.model===hash,'This recipe belongs to a different GLB');
  valid(exact(plan,['format','model','profile','entries'])&&plan.format===format,'Unknown recipe format');
  valid(['mobile','studio'].includes(plan.profile),'Choose a mobile or studio profile');
  const index=indexMeshes(root),seen=new Set();
  valid(Array.isArray(plan.entries)&&plan.entries.length<=128,'Choose at most 128 unique meshes');
  for(const e of plan.entries){
    valid(exact(e,['path','name','role','values','footing'])&&index.has(e.path)&&!seen.has(e.path),'Missing or repeated mesh path');
    const obj=index.get(e.path);
    seen.add(e.path);
    valid(obj.name===e.name,'Mesh name does not match its path');
    valid(typeof e.role==='string'&&Object.hasOwn(options,e.role),'Unsupported treatment');
    valid(!obj.isSkinnedMesh&&!obj.isBatchedMesh&&!obj.isInstancedMesh&&!Object.keys(obj.geometry.morphAttributes??{}).length,'Choose a rigid, static mesh');
    valid(e.footing===undefined||(e.footing===true&&e.role==='concrete'&&e.name==='Foundation'),'Invalid footing protection');
    const limits=options[e.role];
    valid(exact(e.values,Object.keys(limits)),'Unknown surface settings');
    for(const [k,[min,max]] of Object.entries(limits)){
      const v=e.values[k];
      valid(Number.isFinite(v)&&v>=min&&v<=max,'Invalid '+k);
    }
  }
  return index;
}
function scaleFor(mesh){
  mesh.updateWorldMatrix(true,false);
  const v=mesh.getWorldScale(new T.Vector3());
  return Math.max(.000001,Math.abs(v.x),Math.abs(v.y),Math.abs(v.z));
}
function entry(e,mesh){
  const {thicknessMm,reliefMm,...style}=e.values;
  const unit=scaleFor(mesh);
  if(thicknessMm!==undefined)style.thickness=thicknessMm/(1000*unit);
  let relief=false;
  if(reliefMm>0){
    const a=mesh.geometry.attributes.position;
    const amp=reliefMm/(1000*unit);
    const lambda=Math.max(amp*12,(e.role==='concrete'?.19:.38)/unit);
    relief={levels:3,maxVertices:60000,pinEdges:true,
      layers:[{wavelength:lambda,amplitude:amp*.75},{wavelength:lambda*.41,amplitude:amp*.25}]};
    if(e.footing){
      const ramp=T.MathUtils.smoothstep;
      relief.mask=Float32Array.from({length:a.count},(_,i)=>{
        const r=Math.hypot(a.getX(i),a.getZ(i));
        return ramp(a.getY(i),.018,.06)*ramp(r,.28,.37);
      });
    }
  }
  return {mesh,role:e.role,surface:style,relief};
}
export function treatments(mesh){
  const kit=createSurfaceKit();
  const out={};
  try {
    for(const role of Object.keys(options)){
      if(mesh.isSkinnedMesh||mesh.isBatchedMesh||mesh.isInstancedMesh||Object.keys(mesh.geometry.morphAttributes??{}).length){
        out[role]='Rigged, morphed or instanced mesh';continue;
      }
      const probe=role==='glaze'?inspectGlaze(mesh):kit.inspect(mesh,role);
      out[role]=probe.ok?null:probe.reason;
    }
    return out;
  }finally{kit.dispose()}
}
// Pass a digest computed once via assetHash for an interactive session, or use installRecipe.
export function applyPlan(root,plan,hash){
  const index=verifyRecipe(root,plan,hash);
  const kit=createSurfaceKit({profile:plan.profile}),details=[],weather=[],saved=[];
  try {
    for(const e of plan.entries){
      const mesh=index.get(e.path);
      const probe=e.role==='glaze'?inspectGlaze(mesh,e.values):kit.inspect(mesh,e.role);
      valid(probe.ok,e.name+' • '+probe.reason);
      saved.push({mesh,geometry:mesh.geometry,material:mesh.material,castShadow:mesh.castShadow});
      if(e.role==='glaze')weather.push({mesh,values:e.values});
      else details.push(entry(e,mesh));
    }
  }finally{kit.dispose()}
  const pass=createDetailPass(details,{profile:plan.profile,seed:617});
  const coats=[];
  let done=false;
  function dispose(){
    if(done)return;
    for(const c of coats)c.restore();
    pass.dispose();
    done=true;
  }
  try{
    const results=pass.configure();
    valid(results.rows.every(r=>r.material),'A surface would exceed this texture budget. Use fewer unique finishes or change profile.');
    for(const w of weather){
      const handle=applyGlaze(w.mesh,w.values);
      valid(handle.ok,handle.reason);
      coats.push(handle);
    }
  }catch(error){dispose();throw error}
  function original(fn){
    valid(!done,'Pass has been released');
    const now=saved.map(({mesh})=>({mesh,material:mesh.material,geometry:mesh.geometry,castShadow:mesh.castShadow}));
    const show=rows=>{for(const {mesh,material,geometry,castShadow} of rows)Object.assign(mesh,{geometry,material,castShadow})};
    try{show(saved);return fn()}finally{show(now)}
  }
  return Object.freeze({update:pass.update,lockShot:pass.lockShot,unlock:pass.unlock,level:pass.level,
    report:()=>({...pass.report(),glazes:coats.length}),original,dispose});
}
export async function installRecipe(root,plan,bytes){
  return applyPlan(root,plan,await assetHash(bytes));
}
