// Drop-in material passes for Three.js r180. Does not edit geometry, scene or renderer state.
import * as T from 'three';
import { bakeMaps } from './patterns.mjs';

export const surfaceRoles = Object.freeze(['basalt','concrete','paint','glass','lens']);
const settings = {
  basalt:   { color:0xffffff, wetness:.67, weather:.78 },
  concrete: { color:0xffffff, wetness:.49, weather:.63 },
  paint:    { color:0xd04721, wetness:.80, weather:.28 },
  glass:    { color:0x769aac, opacity:.29 },
  lens:     { color:0xc0e6eb, thickness:.014 }
};
const mapped = role => role !== 'glass' && role !== 'lens';
const recipe = (role,opt) => [role,opt.wetness,opt.weather].join('/');

function checkKeys(obj,accepted) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw TypeError('Expected options object');
  for (const key of Object.keys(obj)) {
    if (!accepted.includes(key)) throw TypeError('Unknown option '+key);
  }
}

function range(name,n,low,high) {
  if (!Number.isFinite(n) || n<low || n>high) throw RangeError(name+' must be '+low+' to '+high);
  return n;
}

function tint(value) {
  if (value?.isColor && [value.r,value.g,value.b].every(x=>Number.isFinite(x) && x>=0)) return value.clone();
  if ((Number.isInteger(value) && value>=0 && value<=0xffffff) ||
      (typeof value==='string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value))) return new T.Color(value);
  throw TypeError('Use a Three.js Color, hexadecimal integer or #rgb or #rrggbb color');
}

function prepare(role,options,base) {
  if (!surfaceRoles.includes(role)) throw RangeError('Unknown surface role '+String(role));
  const defaults = settings[role];
  const accepted = mapped(role) ? ['wetness','weather','repeat','relief'] :
    role==='glass' ? ['opacity'] : ['thickness'];
  checkKeys(options,['color',...accepted]);
  const color = tint(options.color ?? (role==='paint' ? base?.color : undefined) ?? defaults.color);
  if (role==='glass') return {color,opacity:range('opacity',options.opacity??defaults.opacity,.01,.99)};
  if (role==='lens') return {color,thickness:range('thickness',options.thickness??defaults.thickness,.0001,10)};
  const tile = options.repeat ?? 1;
  const repeat = Array.isArray(tile) ? tile.slice() : [tile,tile];
  if (repeat.length!==2) throw TypeError('repeat must be a number or [u,v]');
  for (const value of repeat) range('repeat',value,.001,10000);
  const wetness = range('wetness',options.wetness??defaults.wetness,0,1);
  const weather = range('weather',options.weather??defaults.weather,0,1);
  const relief = range('relief',options.relief??1,0,2);
  return {color,wetness,weather,repeat,relief};
}

// Check the source conservatively. Refusing leaves state and resource counts unchanged.
function refusal(mesh,role) {
  if (!mesh?.isMesh || mesh.isBatchedMesh) return 'Select a single mesh';
  if (mesh.isInstancedMesh && !mapped(role)) return 'Use a separate mesh for each glass element';
  if (mesh.onBeforeRender!==T.Object3D.prototype.onBeforeRender ||
      mesh.onAfterRender!==T.Object3D.prototype.onAfterRender) return 'Custom mesh render hook';
  const src = mesh.material;
  if (Array.isArray(src)) return 'Split the multi-material mesh into explicit surfaces first';
  if (!src || (src.constructor!==T.MeshStandardMaterial && src.constructor!==T.MeshPhysicalMaterial)) {
    return 'Expected a stock MeshStandardMaterial or MeshPhysicalMaterial';
  }
  if (src.userData?.atlasSurface) return 'Restore the current surface before applying another';
  for (const name of ['onBeforeCompile','customProgramCacheKey','onBeforeRender']) {
    if (src[name]!==T.Material.prototype[name]) return 'Custom shader hook '+name;
  }
  const flags = Object.keys(src.defines||{});
  if (flags.length!==(src.isMeshPhysicalMaterial?2:1) || src.defines?.STANDARD!=='' ||
      (src.isMeshPhysicalMaterial && src.defines?.PHYSICAL!=='')) return 'Custom shader defines';
  for (const [key,value] of Object.entries(src)) if (value?.isTexture) return 'Existing texture '+key;
  if (src.blending!==T.NormalBlending || src.transparent || src.opacity!==1 || src.alphaTest ||
      src.alphaHash || src.alphaToCoverage || src.transmission || src.wireframe || src.premultipliedAlpha ||
      src.stencilWrite || !src.depthWrite || !src.depthTest || !src.colorWrite || src.clippingPlanes?.length) {
    return 'Existing transparency, clipping or special render state';
  }
  if (src.emissive.getHex() || src.sheen || src.iridescence || src.anisotropy || src.dispersion) {
    return 'Existing emissive or specialty material';
  }
  if (!mapped(role) && (mesh.customDepthMaterial || mesh.customDistanceMaterial)) {
    return 'Custom shadow material on a glass target';
  }
  const {position,normal,uv} = mesh.geometry?.attributes || {};
  if (!position?.count || position.itemSize!==3 || normal?.itemSize!==3 || normal.count!==position.count) {
    return 'Need surface geometry with a normal per vertex';
  }
  if (!mapped(role)) return null;
  if (!uv || uv.itemSize!==2 || uv.count!==position.count || uv.isGLBufferAttribute) {
    return 'Need CPU-readable UVs on uv for a mapped surface';
  }
  const index = mesh.geometry.index;
  if (index?.isGLBufferAttribute) return 'Need a CPU-readable triangle index';
  const count = index?.count ?? uv.count;
  let valid = false;
  for (let i=0; i+2<count; i+=3) {
    const a = index?index.getX(i):i, b = index?index.getX(i+1):i+1, c = index?index.getX(i+2):i+2;
    const u = uv.getX(a), v = uv.getY(a);
    const area = (uv.getX(b)-u)*(uv.getY(c)-v) - (uv.getX(c)-u)*(uv.getY(b)-v);
    if (!Number.isFinite(area)) return 'Invalid UVs or indices';
    if (area!==0) valid = true;
  }
  return valid ? null : 'No triangle with usable UV area';
}

function map(data,size,label,srgb) {
  const texture = new T.DataTexture(data,size,size,T.RGBAFormat);
  texture.name = label;
  texture.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace;
  texture.wrapS = texture.wrapT = T.RepeatWrapping;
  texture.minFilter = T.LinearMipmapLinearFilter;
  texture.magFilter = T.LinearFilter;
  texture.anisotropy = size===512 ? 4 : 2;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

function makeSet(role,size,seed,opt) {
  const images = bakeMaps(role,size,seed,opt.wetness,opt.weather);
  const textures = {
    color: map(images.color,size,role+' albedo',true),
    normal: map(images.normal,size,role+' tangent normal',false),
    mask: map(images.mask,size,role+' coat / roughness / metal / water',false)
  };
  return {textures,variants:new Map(),refs:0};
}

// Texture transforms live on the texture, so share a wrapper only for equal repeats.
// A different repeat still references the same pixel data and Three.js Source.
function variant(group,[u,v]) {
  const key = u+','+v;
  if (!group.variants.has(key)) {
    const textures = {};
    for (const [name,base] of Object.entries(group.textures)) {
      const t = group.variants.size===0 ? base : base.clone();
      t.repeat.set(u,v);
      textures[name] = t;
    }
    group.variants.set(key,{textures,key,refs:0});
  }
  const entry = group.variants.get(key);
  entry.refs++;
  return entry;
}

function disposeVariant(group,entry) {
  for (const t of Object.values(entry.textures)) t.dispose();
  group.variants.delete(entry.key);
}

function surface(role,opt,textures,studio) {
  if (role==='glass') return new T.MeshStandardMaterial({
    color:opt.color, metalness:0, roughness:.125, opacity:opt.opacity, transparent:true,
    depthWrite:false, forceSinglePass:true
  });
  if (role==='lens') return new T.MeshPhysicalMaterial({
    color:0xffffff, metalness:0, roughness:.065, ior:1.49,
    transmission:.975, thickness:opt.thickness, attenuationDistance:.21,
    attenuationColor:opt.color, opacity:1, transparent:false
  });
  const paint = role==='paint';
  const params = {
    color:opt.color, map:textures.color,
    normalMap:textures.normal, normalScale:new T.Vector2(opt.relief,opt.relief),
    roughness:1, roughnessMap:textures.mask,
    metalness:paint?1:0, metalnessMap:paint?textures.mask:null
  };
  if (!studio || (!paint && opt.wetness===0)) return new T.MeshStandardMaterial(params);
  const strength = opt.relief*(paint?1.12:.53);
  return new T.MeshPhysicalMaterial({
    ...params, clearcoat:1, clearcoatMap:textures.mask,
    clearcoatRoughness:paint ? .39 : .28, clearcoatRoughnessMap:textures.mask,
    clearcoatNormalMap:textures.normal, clearcoatNormalScale:new T.Vector2(strength,strength)
  });
}

/** Create one kit per scene or quality tier. Materials are independent, maps are shared. */
export function createSurfaceKit(config={}) {
  checkKeys(config,['profile','seed']);
  const {profile='mobile',seed=617} = config;
  if (profile!=='studio' && profile!=='mobile') throw RangeError('profile must be mobile or studio');
  if (!Number.isInteger(seed) || seed<0 || seed>0xffffffff) throw RangeError('seed must be a uint32');
  const studio = profile==='studio', size = studio?512:256;
  let pixels = 0;
  for (let level=size; level>=1; level/=2) pixels += level*level;
  const groups = new Map(), owned = new Map(), assigned = new Map();
  let closed = false;
  const ensure = () => { if (closed) throw Error('Surface kit already disposed'); };

  function trim(limit=0) {
    let idle = 0;
    for (const group of groups.values()) if (group.refs===0) idle++;
    for (const [key,group] of groups) {
      if (idle<=limit) break;
      if (group.refs) continue;
      for (const entry of group.variants.values()) disposeVariant(group,entry);
      groups.delete(key);
      idle--;
    }
  }

  function create(role,opt,base) {
    let group = null;
    if (mapped(role)) {
      const key = recipe(role,opt);
      group = groups.get(key) || makeSet(role,size,seed,opt);
      groups.delete(key);
      groups.set(key,group);
    }
    const entry = group && variant(group,opt.repeat);
    const m = surface(role,opt,entry?.textures,studio);
    m.name = (base?.name ? base.name+' · ' : '')+'Atlas '+role;
    m.userData.atlasSurface = {role,profile,seed};
    if (base) {
      for (const key of ['side','shadowSide','vertexColors','flatShading','envMapIntensity','fog',
          'depthFunc','precision','polygonOffset','polygonOffsetFactor','polygonOffsetUnits',
          'dithering','toneMapped','visible']) m[key] = base[key];
      m.envMapRotation.copy(base.envMapRotation);
    }
    if (group) group.refs++;
    owned.set(m,{group,entry,managed:Boolean(base)});
    return m;
  }

  function free(m) {
    const handle = owned.get(m);
    if (!handle) return false;
    owned.delete(m);
    const {entry,group} = handle;
    if (group) {
      group.refs--;
      entry.refs--;
      if (entry.refs===0 && group.variants.size>1) disposeVariant(group,entry);
    }
    m.dispose();
    trim(3);
    return true;
  }

  function material(role,options={}) {
    ensure();
    return create(role,prepare(role,options));
  }

  function release(m) {
    if (owned.get(m)?.managed) throw Error('Use restore() for an applied material');
    return free(m);
  }

  function inspect(mesh,role,options={}) {
    ensure();
    if (!surfaceRoles.includes(role)) throw RangeError('Unknown surface role '+String(role));
    const reason = assigned.has(mesh) ? 'Restore this mesh before reapplying' : refusal(mesh,role);
    if (reason) return {ok:false,reason};
    const opt = prepare(role,options,mesh.material);
    const fresh = mapped(role) && !groups.has(recipe(role,opt));
    const pass = role==='glass' ? 'blended' : role==='lens' ? 'transmission' : 'opaque';
    return {ok:true,role,profile,pass,newImageBytes:fresh?size*size*12:0,
      newMipBytes:fresh?pixels*12:0};
  }

  function apply(mesh,role,options={}) {
    const check = inspect(mesh,role,options);
    if (!check.ok) return {...check,restore:()=>false};
    const original = mesh.material, cast = mesh.castShadow;
    const next = create(role,prepare(role,options,original),original);
    mesh.material = next;
    if (!mapped(role)) mesh.castShadow = false;
    function undo() {
      if (assigned.get(mesh)!==undo) return false;
      assigned.delete(mesh);
      // A later edit to the mesh material always wins.
      if (mesh.material===next) mesh.material = original;
      if (!mapped(role) && mesh.castShadow===false) mesh.castShadow = cast;
      return free(next);
    }
    assigned.set(mesh,undo);
    return {ok:true,material:next,restore:undo};
  }

  function restore(mesh) {
    if (mesh!==undefined) return assigned.get(mesh)?.() ?? false;
    const count = assigned.size;
    for (const undo of assigned.values()) undo();
    return count;
  }

  function clearUnused() { trim(0); }

  function report() {
    let textures=0,activeSets=0,lenses=0,thinGlass=0;
    for (const group of groups.values()) {
      textures += group.variants.size*3;
      if (group.refs) activeSets++;
    }
    for (const m of owned.keys()) {
      if (m.transmission) lenses++;
      if (m.transparent) thinGlass++;
    }
    return {profile,seed,size,applied:assigned.size,materials:owned.size,lenses,thinGlass,
      activeSets,cachedSets:groups.size-activeSets,textures,
      cpuImageBytes:groups.size*3*size*size*4, mipBytes:groups.size*3*pixels*4,
      maxMipBytes:textures*pixels*4,disposed:closed};
  }

  function dispose() {
    if (closed) return;
    closed = true;
    restore();
    for (const m of owned.keys()) free(m);
    clearUnused();
  }

  return Object.freeze({inspect,material,release,apply,restore,clearUnused,report,dispose});
}
