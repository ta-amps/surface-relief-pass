// Local-space relief for explicitly selected, static Three.js meshes. Three r180.
// No renderer, DOM, shader hooks, timers or edits to the original geometry.
import * as T from 'three';

const pair=(a,b,n)=>a<b ? a*n+b : b*n+a;
const clamp=(v,low,high)=>Math.min(high,Math.max(low,v));
function requireThat(condition,reason) {
  if (!condition) throw new Error(reason);
}
function smooth(x) {
  x=clamp(x,0,1);
  return x*x*(3-2*x);
}
function storage(geometry) {
  if (!geometry?.isBufferGeometry) return 0;
  const buffers=new Set();
  for (const a of [geometry.index,...Object.values(geometry.attributes)]) {
    const buffer=(a?.data||a)?.array?.buffer;
    if (buffer) buffers.add(buffer);
  }
  return [...buffers].reduce((total,b)=>total+b.byteLength,0);
}
function settings(user) {
  const cfg={
    levels:3, maxVertices:64000, maxTriangles:120000, maxBytes:12*1024**2,
    direction:'normal', pinEdges:true, creaseAngle:55, seed:137,
    targetEdgePx:12, minReliefPx:.4, hysteresis:.18, ...user
  };
  for (const key of ['levels','maxVertices','maxTriangles','maxBytes','seed'])
    requireThat(Number.isSafeInteger(cfg[key]) && (key==='seed' || cfg[key]>=0),'Invalid '+key);
  for (const [key,min,max] of [['creaseAngle',0,180],['targetEdgePx',.01,Infinity],
                               ['minReliefPx',0,Infinity],['hysteresis',0,.9]])
    requireThat(Number.isFinite(cfg[key]) && cfg[key]>=min && cfg[key]<=max,'Invalid '+key);
  requireThat(['normal','x','y','z'].includes(cfg.direction),'Choose local x, y, z or normal');
  requireThat(typeof cfg.pinEdges==='boolean','pinEdges must be a boolean');
  requireThat(Number.isSafeInteger(cfg.maxVertices**2),'Vertex budget exceeds exact indexing limits');
  return cfg;
}
function validate(mesh,g,cfg) {
  requireThat(mesh?.isMesh && g?.isBufferGeometry,'Select a triangle Mesh with BufferGeometry');
  requireThat(!(mesh.isSkinnedMesh || mesh.skeleton),'Skinned mesh requires a rig-aware workflow');
  requireThat(!(mesh.isInstancedMesh || mesh.isBatchedMesh || g.isInstancedBufferGeometry),'Instanced or batched geometry requires separate handling');
  requireThat(!g.userData.reliefLevel,'Restore the original before adding another relief controller');
  requireThat(!Object.keys(g.morphAttributes).length,'Morph targets require matching topology');
  const m=mesh.material;
  requireThat(!Array.isArray(m),'Select a mesh with one material');
  requireThat(m?.isMaterial && (m.isMeshStandardMaterial || m.isMeshBasicMaterial || m.isMeshPhongMaterial ||
      m.isMeshLambertMaterial || m.isMeshNormalMaterial || m.isMeshMatcapMaterial || m.isMeshToonMaterial),
      'Use a standard Three.js surface material');
  for (const key of ['onBeforeCompile','customProgramCacheKey','onBeforeRender'])
    requireThat(m[key]===T.Material.prototype[key],'Custom shader hook '+key+' needs a geometry review');
  requireThat(!m.transparent && !m.alphaHash && !(m.transmission>0) && !(m.alphaTest>0) && !m.alphaMap && m.depthWrite,
      'Choose opaque, depth-writing solids for relief');
  requireThat(!m.displacementMap && !m.wireframe,'Remove competing material displacement or wireframe');
  const p=g.attributes.position;
  requireThat(p?.itemSize===3 && p.array instanceof Float32Array && !p.normalized,
      'Expected CPU-readable float32 positions');
  const n=p.count, total=g.index ? g.index.count : n;
  requireThat(Number.isSafeInteger(n) && n>=3 && Number.isSafeInteger(total) && total>=3 && total%3===0,
      'A complete set of triangles is required');
  requireThat(n<=cfg.maxVertices && total/3<=cfg.maxTriangles,'Source exceeds the vertex or triangle budget');
  requireThat(!g.index || (g.index.isBufferAttribute && !g.index.normalized && g.index.itemSize===1 &&
      [Uint8Array,Uint16Array,Uint32Array].some(Type=>g.index.array instanceof Type)),
      'Indices must be unsigned integers');
  requireThat(g.drawRange.start===0 && (g.drawRange.count===Infinity || g.drawRange.count===total),
      'Partial draw range requires a separate mesh');
  for (const {start,count} of g.groups)
    requireThat(start>=0 && count>0 && start+count<=total && start%3===0 && count%3===0,'Incomplete triangle groups');
  for (const [name,a] of Object.entries(g.attributes)) {
    const valid=name==='position'||name==='normal' ? [3] : name==='color' ? [3,4] : /^uv[1-3]?$/.test(name) ? [2] : [];
    requireThat(valid.includes(a.itemSize),'Unsupported attribute '+name+' needs its own interpolation rule');
    requireThat(a.count===n && a.array && !a.isFloat16BufferAttribute && !a.isInstancedBufferAttribute &&
       !a.data?.isInstancedInterleavedBuffer && (a.data||a).usage===T.StaticDrawUsage &&
       (a.array instanceof Float32Array || a.normalized),'Expected static floats or normalized values for '+name);
  }
}

// Area-weighted normals in shading space. Smooth UV splits share a shading id.
// A second set of ids, based on position alone, keeps both sides of a crease joined.
function faceSums(p,index,ids) {
  const sums=new Float64Array(p.length);
  const a=new T.Vector3(), b=new T.Vector3(), c=new T.Vector3();
  for (let i=0;i<index.length;i+=3) {
    a.fromArray(p,index[i]*3);
    b.fromArray(p,index[i+1]*3).sub(a);
    c.fromArray(p,index[i+2]*3).sub(a);
    b.cross(c);
    for (let k=i;k<i+3;k++) {
      const v=(ids?ids[index[k]]:index[k])*3;
      sums[v]+=b.x; sums[v+1]+=b.y; sums[v+2]+=b.z;
    }
  }
  return sums;
}
function readGeometry(g,cfg) {
  const n=g.attributes.position.count;
  const index=g.index ? g.index.array.slice() : Uint32Array.from({length:n},(_,i)=>i);
  for (const j of index) requireThat(j<n,'Index outside position array');
  const attrs={};
  for (const [name,a] of Object.entries(g.attributes)) {
    const out=attrs[name]=new Float32Array(n*a.itemSize);
    for (let i=0;i<n;i++) for (let j=0;j<a.itemSize;j++) {
      out[i*a.itemSize+j]=a.getComponent(i,j);
      requireThat(Number.isFinite(out[i*a.itemSize+j]),'Invalid value in '+name);
    }
  }
  const p=attrs.position;
  const box=new T.Box3().setFromArray(p), size=box.min.distanceTo(box.max);
  requireThat(size>0 && Number.isFinite(size),'Geometry has no measurable size');
  const weld=new Uint32Array(n), positions=new Map(), q=1e9/size;
  // Enough tolerance for the sin(2π) residue on circular seams. Distances below
  // one billionth of the diagonal are treated as numerical noise.
  for (let i=0;i<n;i++) {
    const j=i*3;
    const key=Math.round(p[j]*q)+','+Math.round(p[j+1]*q)+','+Math.round(p[j+2]*q);
    if (!positions.has(key)) positions.set(key,i);
    const source=weld[i]=positions.get(key);
    if (source!==i) for (let k=0;k<3;k++) p[j+k]=p[source*3+k];
  }
  const edges=new Map(), joins=new Map(), unique=new Set();
  const a=new T.Vector3(),b=new T.Vector3(),c=new T.Vector3(),normal=new T.Vector3();
  let longest=0;
  const cosLimit=Math.cos(cfg.creaseAngle*Math.PI/180);
  for (let i=0;i<index.length;i+=3) {
    a.fromArray(p,index[i]*3);
    b.fromArray(p,index[i+1]*3);
    c.fromArray(p,index[i+2]*3);
    longest=Math.max(longest,a.distanceTo(b),a.distanceTo(c),b.distanceTo(c));
    normal.crossVectors(b.sub(a),c.sub(a));
    requireThat(normal.lengthSq()>0,'Degenerate triangle');
    normal.normalize();
    const face=[weld[index[i]],weld[index[i+1]],weld[index[i+2]]].sort((x,y)=>x-y).join(',');
    requireThat(!unique.has(face),'Overlapping duplicate triangle');
    unique.add(face);
    for (let k=0;k<3;k++) {
      const x=index[i+k],y=index[i+(k+1)%3],u=weld[x],v=weld[y];
      const key=pair(u,v,n);
      let edge=joins.get(key);
      if (edge) {
        requireThat(!edge.paired,'Non-manifold edge with more than two faces');
        requireThat(u!==edge.u,'Inconsistent winding across a shared edge');
        edge.paired=true;
        edge.crease=normal.dot(edge.face)<cosLimit-1e-8;
      } else {
        edge={u,v,face:normal.clone(),paired:false,crease:false};
        joins.set(key,edge);
      }
      edges.set(pair(x,y,n),edge);
    }
  }
  const pinned=new Set(), locked=new Set();
  let borders=0,creases=0;
  for (const [edgeId,e] of edges) {
    if ((!e.paired && cfg.pinEdges) || e.crease) {
      locked.add(edgeId); pinned.add(e.u); pinned.add(e.v);
    }
  }
  for (const edge of joins.values()) {
    if (!edge.paired) borders++;
    if (edge.crease) creases++;
  }
  const normals=attrs.normal || (attrs.normal=Float32Array.from(faceSums(p,index)));
  const shade=new Uint32Array(n), shading=new Map();
  const axis=new Float32Array(n*3), weight=new Float32Array(n);
  const sums=faceSums(p,index,weld);
  for (let i=0;i<n;i++) {
    const j=i*3, root=weld[i];
    normal.fromArray(normals,j);
    requireThat(normal.lengthSq()>1e-18,'Missing or zero vertex normals');
    normal.normalize().toArray(normals,j);
    const key=root+','+Math.round(normal.x*1e6)+','+Math.round(normal.y*1e6)+','+Math.round(normal.z*1e6);
    if (!shading.has(key)) shading.set(key,i);
    shade[i]=shading.get(key);
    weight[i]=pinned.has(root)?0:1;
    if (cfg.direction==='normal') normal.fromArray(sums,3*root).normalize().toArray(axis,j);
    else axis[j+'xyz'.indexOf(cfg.direction)]=1;
  }
  // A hand-painted zero reserves a contact surface even when the same
  // position occurs on multiple UV islands with different mask values.
  let mask=null,protectedVertices=0;
  if (cfg.mask!==undefined) {
    requireThat((Array.isArray(cfg.mask)||ArrayBuffer.isView(cfg.mask)) && cfg.mask.length===n,
        'Provide one mask weight per source vertex');
    mask=new Float32Array(n).fill(1);
    for (let i=0;i<n;i++) {
      const value=cfg.mask[i];
      requireThat(Number.isFinite(value) && value>=0 && value<=1,'Mask weights must be between zero and one');
      mask[weld[i]]=Math.min(mask[weld[i]],value);
    }
    for (let i=0;i<n;i++) {
      mask[i]=mask[weld[i]];
      if (mask[i]===0) protectedVertices++;
    }
  }
  const topology={n,attrs,axis,shade,weight,locked,index,mask};
  return {topology,size,longest,borders,creases,protectedVertices,sphere:box.getBoundingSphere(new T.Sphere()),edgeCount:edges.size,
          groups:g.groups.map(row=>({...row})),splitCount:n-positions.size};
}

// A split inserts one render vertex per indexed edge. Separate UV charts retain
// separate midpoints. No per-face T junctions, no seams caused by budgeting.
function plan(data,cfg) {
  const {topology}=data;
  let vertices=topology.n, triangles=topology.index.length/3, edges=data.edgeCount, total=0;
  const stride=Object.values(topology.attrs).reduce((sum,a)=>sum+a.byteLength,0)/vertices;
  const levels=[{vertices,triangles,bytes:data.sourceBytes}];
  const limits=[];
  for (let level=1;level<=cfg.levels;level++) {
    vertices+=edges; edges=2*edges+3*triangles; triangles*=4;
    const bytes=vertices*stride+3*triangles*(vertices<=65535?2:4);
    if (vertices>cfg.maxVertices) limits.push('maxVertices');
    if (triangles>cfg.maxTriangles) limits.push('maxTriangles');
    if (total+bytes>cfg.maxBytes) limits.push('maxBytes');
    if (limits.length) break;
    levels.push({vertices,triangles,bytes}); total+=bytes;
  }
  return {levels,limits,total};
}
function subdivide(base,counts,level) {
  const {n:old,attrs:src,index:indices}=base;
  const {vertices:n,triangles}=counts;
  const attrs={};
  function grow(a) {
    const out=new Float32Array(n*(a.length/old));
    out.set(a);
    return out;
  }
  for (const [name,data] of Object.entries(src)) attrs[name]=grow(data);
  const axis=grow(base.axis), weight=grow(base.weight);
  const mask=base.mask?grow(base.mask):null;
  const arrays=[axis,...Object.values(attrs)];
  if (mask) arrays.push(mask);
  const shade=new Uint32Array(n); shade.set(base.shade);
  const locked=new Set();
  const index=new (n<=65535 ? Uint16Array : Uint32Array)(3*triangles);
  const points=new Map(), normals=new Map();
  let cursor=old;
  function midpoint(a,b) {
    const id=pair(a,b,old);
    if (points.has(id)) return points.get(id);
    const out=cursor++; points.set(id,out);
    for (const data of arrays) {
      const stride=data.length/n;
      for (let k=0;k<stride;k++) data[out*stride+k]=(data[a*stride+k]+data[b*stride+k])*.5;
    }
    const smoothEdge=pair(shade[a],shade[b],old);
    if (!normals.has(smoothEdge)) normals.set(smoothEdge,out);
    shade[out]=normals.get(smoothEdge);
    if (base.locked.has(id)) {
      locked.add(pair(a,out,n)); locked.add(pair(b,out,n));
    } else {
      // Interior diagonals may join pinned endpoints. Soften their contribution
      // near the corners as the spacing between new vertices becomes smaller.
      weight[out]=(weight[a]+weight[b])*.5 || 2**(1-level);
    }
    return out;
  }
  for (let i=0;i<indices.length;i+=3) {
    const a=indices[i], b=indices[i+1], c=indices[i+2];
    const d=midpoint(a,b), e=midpoint(b,c), f=midpoint(c,a);
    index.set([a,d,f,d,b,e,f,e,c,d,e,f],i*4);
  }
  requireThat(cursor===n,'Internal edge count mismatch');
  return {n,attrs,axis,shade,weight,locked,index,mask};
}

// Smooth local noise uses no state from the previously rendered frame.
function corner(x,y,z,seed) {
  let h=seed^Math.imul(x,0x6fd2f5b5)^Math.imul(y,0xb5297a4d)^Math.imul(z,0x1b56c4e9);
  h=Math.imul(h^(h>>>16),0x7feb352d);
  h=Math.imul(h^(h>>>15),0x846ca68b);
  return ((h^(h>>>16))>>>0)/2147483648-1;
}
const lerp=(a,b,w)=>a+(b-a)*w;
function noise(x,y,z,seed) {
  const i=Math.floor(x), j=Math.floor(y), k=Math.floor(z);
  const u=smooth(x-i), v=smooth(y-j), w=smooth(z-k);
  return lerp(
    lerp(lerp(corner(i,j,k,seed),corner(i+1,j,k,seed),u),
         lerp(corner(i,j+1,k,seed),corner(i+1,j+1,k,seed),u),v),
    lerp(lerp(corner(i,j,k+1,seed),corner(i+1,j,k+1,seed),u),
         lerp(corner(i,j+1,k+1,seed),corner(i+1,j+1,k+1,seed),u),v),w);
}
function layersFor(size,cfg) {
  const layers=cfg.layers===undefined ? [
    {wavelength:size*.47,amplitude:size*.009},
    {wavelength:size*.12,amplitude:size*.002}
  ] : cfg.layers;
  requireThat(Array.isArray(layers),'layers must be an array');
  const cap=cfg.maxRelief===undefined ? size*.04 : cfg.maxRelief;
  requireThat(Number.isFinite(Math.fround(cap)) && cap>=0,'Invalid maxRelief');
  let sum=0;
  for (const layer of layers) {
    requireThat(Number.isFinite(layer?.wavelength) && layer.wavelength>size*1e-9 &&
         Number.isFinite(layer.amplitude),'Specify a positive wavelength and a finite amplitude for each layer');
    sum+=Math.abs(layer.amplitude);
  }
  requireThat(Number.isFinite(sum),'Layer amplitudes exceed numeric range');
  const scale=sum>cap ? cap/sum : 1;
  return {
    bound:Math.min(sum,cap),scale,
    layers:layers.map(({wavelength,amplitude},i)=>({
      frequency:1/wavelength, amplitude:amplitude*scale,
      seed:(cfg.seed+Math.imul(i+1,0x9e3779b9))|0
    }))
  };
}

// Local orientation check catches overturned and collapsed triangles. It cannot
// detect intersections between distant pieces of the same shell.
function keepsWinding(src,out,index) {
  const a=new T.Vector3(), b=new T.Vector3(), c=new T.Vector3();
  const before=new T.Vector3(), after=new T.Vector3();
  for (let i=0;i<index.length;i+=3) {
    const x=index[i]*3, y=index[i+1]*3, z=index[i+2]*3;
    a.fromArray(src,x);
    before.crossVectors(b.fromArray(src,y).sub(a),c.fromArray(src,z).sub(a));
    a.fromArray(out,x);
    after.crossVectors(b.fromArray(out,y).sub(a),c.fromArray(out,z).sub(a));
    if (!Number.isFinite(after.lengthSq()) || !(after.dot(before)>1e-4*before.lengthSq())) return false;
  }
  return true;
}
function buildSurface(topology,level,data) {
  const {n,attrs,index,weight,shade,axis,mask}=topology;
  const {layers}=data;
  const src=attrs.position, position=new Float32Array(src.length);
  const normal=new Float32Array(src.length), offsets=new Float32Array(src.length);
  const axisVector=new T.Vector3();
  // Fade a spatial octave in only when triangles can sample it.
  const layerWeights=data.weights[level];
  let maxOffset=0;
  for (let i=0;i<n;i++) {
    if (!weight[i] || mask?.[i]===0) continue;
    const j=i*3;
    let h=0;
    for (let k=0;k<layers.length;k++) {
      if (!layerWeights[k]) continue;
      const {amplitude,frequency:f,seed}=layers[k];
      h+=layerWeights[k]*amplitude*noise(src[j]*f+.27,src[j+1]*f+.79,src[j+2]*f-.11,seed);
    }
    axisVector.fromArray(axis,j).normalize().multiplyScalar(h*smooth(weight[i])*(mask?mask[i]:1)).toArray(offsets,j);
    maxOffset=Math.max(maxOffset,axisVector.length());
  }
  let foldScale=1;
  for (let tries=0;;tries++) {
    if (tries===10) foldScale=0;
    for (let i=0;i<src.length;i++) position[i]=src[i]+offsets[i]*foldScale;
    if (keepsWinding(src,position,index)) break;
    if (foldScale===0) throw new Error('Subdivision collapsed at float32 precision');
    foldScale*=.5;
  }
  // Rotate authored shading by the surface's change in slope. This retains hard
  // seams and custom shading when the displacement is zero or constrained.
  const before=faceSums(src,index,shade),after=faceSums(position,index,shade);
  const a=new T.Vector3(), b=new T.Vector3(), v=new T.Vector3(), rot=new T.Quaternion();
  for (let i=0;i<n;i++) {
    const j=i*3, group=shade[i]*3;
    a.fromArray(before,group).normalize(); b.fromArray(after,group).normalize();
    v.fromArray(attrs.normal,j).normalize();
    if (v.lengthSq()<.5) v.copy(a);
    if (a.lengthSq()>.5 && b.lengthSq()>.5) v.applyQuaternion(rot.setFromUnitVectors(a,b));
    requireThat(v.lengthSq()>.5 && Number.isFinite(v.lengthSq()),'Undefined shading direction');
    v.normalize().toArray(normal,j);
  }
  const geometry=new T.BufferGeometry();
  geometry.name=data.name+' / relief '+level;
  geometry.userData.reliefLevel=level;
  for (const [key,array] of Object.entries({...attrs,position,normal}))
    geometry.setAttribute(key,new T.BufferAttribute(array,array.length/n));
  geometry.setIndex(new T.BufferAttribute(index,1));
  for (const {start,count,materialIndex} of data.groups)
    geometry.addGroup(start*4**level,count*4**level,materialIndex);
  geometry.computeBoundingSphere(); geometry.computeBoundingBox();
  return {geometry,layerWeights,foldScale,maxOffset:maxOffset*foldScale};
}

function skipped(reason,source,limits=[]) {
  const report=()=>({...source,ok:false,reason,level:0,maxLevel:0,
    vertices:source.sourceVertices,triangles:source.sourceTriangles,bytes:source.sourceBytes,
    addedVertices:0,addedTriangles:0,limits:[...limits],residentBytes:0,plannedBytes:0});
  return {ok:false,reason,maxLevel:0,report,use:report,update:report,restore:report,dispose:report};
}

/** Create a controller for one mesh. Construction leaves mesh.geometry untouched. */
export function createRelief(mesh,options={}) {
  const original=mesh?.geometry;
  const sourceVertices=original?.attributes?.position?.count||0;
  const source={sourceVertices,sourceTriangles:(original?.index?.count??sourceVertices)/3,
                sourceBytes:storage(original)};
  let cfg,data,budget;
  try {
    cfg=settings(options);
    validate(mesh,original,cfg);
    const input=readGeometry(original,cfg);
    data={...input,...layersFor(input.size,cfg),name:original.name||mesh.name||'Surface',...source};
    budget=plan(data,cfg);
  } catch (err) {
    return skipped(err.message,source);
  }
  const maxLevel=budget.levels.length-1;
  if (!maxLevel && cfg.levels>0) return skipped('No complete subdivision fits '+budget.limits.join(', '),source,budget.limits);
  data.weights=budget.levels.map((_,l)=>data.layers.map(layer=>
      smooth(((2**l)/(layer.frequency*data.longest)-1.5)/1.5)));
  const cache=[{geometry:original,layerWeights:data.layers.map(()=>0),foldScale:1,maxOffset:0}];
  let level=0, disposed=false, fault='', projectedEdgePx=null, residentBytes=0;
  let next=data.topology; data.topology=null;
  const vp=new T.Matrix4(), frustum=new T.Frustum(), view=new T.Vector3(), world=new T.Sphere();
  function reason() {
    if (disposed) return 'Controller disposed';
    if (mesh.geometry!==cache[level].geometry) return 'Mesh geometry changed outside this controller';
    return fault;
  }
  function report() {
    const cost=budget.levels[level], state=cache[level];
    return {
      ...source,...cost,ok:!reason(),reason:reason(),level,maxLevel,projectedEdgePx,
      addedVertices:cost.vertices-source.sourceVertices,addedTriangles:cost.triangles-source.sourceTriangles,
      limits:[...budget.limits],residentBytes,plannedBytes:budget.total,
      openEdges:data.borders,creaseEdges:data.creases,splitVertices:data.splitCount,protectedVertices:data.protectedVertices,
      maxOffset:state.maxOffset,amplitudeScale:data.scale,foldScale:state.foldScale,
      layerWeights:[...state.layerWeights]
    };
  }
  function use(requested) {
    if (reason()) return report();
    requireThat(Number.isSafeInteger(requested),'Use an integer detail level');
    const target=clamp(requested,0,maxLevel);
    try {
      while (cache.length<=target) {
        const l=cache.length, counts=budget.levels[l];
        next=subdivide(next,counts,l);
        cache.push(buildSurface(next,l,data));
        residentBytes+=counts.bytes;
        if (l===maxLevel) next=null;
      }
      level=target;
      mesh.geometry=cache[level].geometry;
    } catch (err) {
      fault=err.message;
      restore();
    }
    return report();
  }
  function update(camera,height,{deterministic=false}={}) {
    if (reason()) return report();
    requireThat((camera?.isPerspectiveCamera || camera?.isOrthographicCamera) &&
        !camera.isArrayCamera && Number.isFinite(height) && height>0,'Use a camera and positive drawing-buffer height');
    camera.updateWorldMatrix(true,false);
    mesh.updateWorldMatrix(true,false);
    vp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(vp,camera.coordinateSystem,camera.reversedDepth);
    world.copy(data.sphere); world.radius+=data.bound; world.applyMatrix4(mesh.matrixWorld);
    projectedEdgePx=0;
    if (!frustum.intersectsSphere(world)) return use(0);
    view.copy(world.center).applyMatrix4(camera.matrixWorldInverse);
    const depth=camera.isPerspectiveCamera ? Math.max(camera.near,-view.z-world.radius) : 1;
    const unitPx=height*.5*Math.abs(camera.projectionMatrix.elements[5])*mesh.matrixWorld.getMaxScaleOnAxis()/depth;
    projectedEdgePx=unitPx*data.longest;
    const hold=deterministic?1:1-cfg.hysteresis;
    if (!data.bound || data.bound*unitPx<cfg.minReliefPx*(level?hold:1)) return use(0);
    const ratio=projectedEdgePx/cfg.targetEdgePx;
    let wanted=clamp(Math.ceil(Math.log2(Math.max(1,ratio))),0,maxLevel);
    if (hold<1 && wanted<level && ratio>=hold*2**(level-1)) wanted=level;
    if (data.protectedVertices===sourceVertices || !data.weights[wanted].some((w,i)=>w && data.layers[i].amplitude))
      return use(0);
    return use(wanted);
  }
  function restore() {
    if (!disposed && mesh.geometry===cache[level].geometry) {
      level=0; mesh.geometry=original; projectedEdgePx=null;
    }
    return report();
  }
  function dispose() {
    if (disposed) return report();
    restore(); level=0; disposed=true;
    for (let i=1;i<cache.length;i++) cache[i].geometry.dispose();
    cache.length=1; residentBytes=0; next=null;
    return report();
  }
  return {get ok(){return !reason()},get reason(){return reason()},maxLevel,use,update,report,restore,dispose};
}
