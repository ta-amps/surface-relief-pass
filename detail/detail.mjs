// Reusable, scene-independent detail controls for Three.js r180. Distances in metres.
import * as T from 'three';

export const presets = Object.freeze({
  flat:      { geometry:false, surfaces:false, lighting:false, glass:false, reflections:false, atmosphere:false, post:false },
  physical:  { geometry:true,  surfaces:true,  lighting:true,  glass:true,  reflections:true,  atmosphere:false, post:false },
  cinematic: { geometry:true,  surfaces:true,  lighting:true,  glass:true,  reflections:true,  atmosphere:true,  post:true  }
});
export const clamp=(n,lo=0,hi=1)=>Math.max(lo,Math.min(hi,n));
export const mix=(a,b,t)=>a+(b-a)*t;
export const smooth=(a,b,t)=>{ const x=clamp((t-a)/(b-a)); return x*x*(3-2*x); };

// The object origin must be in world space. Pass drawing buffer height, not CSS height.
export function projectedDiameter(camera, worldCentre, radius, height) {
  if (!(height>0 && radius>0)) return 0;
  const depth=-worldCentre.clone().applyMatrix4(camera.matrixWorldInverse).z;
  if (depth+radius<camera.near || depth-radius>camera.far) return 0;
  const focal=height*Math.abs(camera.projectionMatrix.elements[5]);
  return radius*focal/(camera.isPerspectiveCamera?Math.max(camera.near,depth-radius):1);
}

// An inscribed polygon has maximum radial error R*(1-cos(pi/n)).
// Quantise upwards for cache reuse and retain the old band on small retreats.
export function radialSegments(diameter,{error=.22, min=12, max=112, step=8, previous=0}={}) {
  const r=Math.max(0,diameter*.5);
  if (r===0) return min;
  const n=Math.PI/Math.acos(clamp(1-error/r,-1,1));
  if (previous>=min && previous<=max && n<=previous && n>.86*(previous-step)) return previous;
  return clamp(Math.ceil(n/step)*step,min,max);
}

export function planDetail(diameter,{light=false,geometry=true,previous=0}={}) {
  const radial=geometry ? radialSegments(diameter,{error:light?.48:.16,min:16,max:light?48:112,previous}) : 12;
  const level=geometry ? radial>=48 ? 3 : radial>=32 ? 2 : 1 : 0;
  return {
    radial,level, arch:Math.max(6,radial/2), loft:[4,8,14,20][level],
    milling:level>=2, tread:level>=3&&!light, profile:[4,7,10,16][level],
    key:[radial,level,+light].join('/')
  };
}

export function seeded(seed=1) {
  let state=seed>>>0;
  return ()=>((state=(Math.imul(1664525,state)+1013904223)>>>0)/4294967296);
}

// Build periodic, lattice-interpolated fBm on a torus. Frequencies divide size.
export function field(size,seed=1,first=4,falloff=.56) {
  const random=seeded(seed),out=new Float32Array(size*size);
  let total=0,amp=1;
  for(let n=first;n<=size;n*=2) {
    const grid=Float32Array.from({length:n*n},()=>random()*2-1);
    for(let y=0;y<size;y++) {
      const fy=y*n/size,j=fy|0,row0=j*n,row1=((j+1)%n)*n,v=smooth(0,1,fy-j);
      for(let x=0;x<size;x++) {
        const fx=x*n/size,i=fx|0,k=(i+1)%n,u=smooth(0,1,fx-i);
        out[x+y*size]+=amp*mix(mix(grid[row0+i],grid[row0+k],u),mix(grid[row1+i],grid[row1+k],u),v);
      }
    }
    total+=amp; amp*=falloff;
  }
  for(let i=0;i<out.length;i++)out[i]/=total;
  return out;
}

function texture(data,size,repeat) {
  const t=new T.DataTexture(data,size,size,T.RGBAFormat);
  t.wrapS=t.wrapT=T.RepeatWrapping;
  t.repeat.setScalar(repeat);
  t.generateMipmaps=true;
  t.anisotropy=4;
  t.minFilter=T.LinearMipmapLinearFilter;
  t.magFilter=T.LinearFilter;
  t.needsUpdate=true;
  return t;
}

// Linear data maps. RGBA in mask = aggregate, roughness, wetness, height.
// A signed normal comes from central differences of the same periodic height.
export function microMaps({size=256,seed=867,repeat=1,type='paint'}={}) {
  const noise=field(size,seed,4,.61), grain=seeded(seed+49);
  const height=new Float32Array(size*size),normal=new Uint8Array(size*size*4),mask=new Uint8Array(normal.length);
  const asphalt=type==='asphalt',rubber=type==='rubber',brushed=type==='metal';
  for (let i=0;i<height.length;i++) {
    const g=grain()-.5,off=i*4;
    const wet=asphalt?smooth(-.07,.20,noise[i]+.05*g):0;
    const scratch=brushed?.15*Math.sin((Math.floor(i/size)*2*Math.PI/size)*83):0;
    const aggregate=asphalt?.15+.44*noise[i]+.22*g+.58*Math.pow(Math.max(0,g*2),6):.5+.44*g;
    height[i]=clamp(.5+scratch+.45*noise[i]+(asphalt?.67:rubber?.32:.14)*g);
    mask[off]=255*clamp(aggregate);
    mask[off+1]=255*clamp((asphalt?.88:rubber?.83:.78)+.26*noise[i]+.27*g+scratch-wet*.72,.07,1);
    mask[off+2]=255*wet;
    mask[off+3]=255*height[i];
  }
  for (let y=0;y<size;y++)for(let x=0;x<size;x++){
    const k=4*(x+y*size);
    const dx=height[(x+size-1)%size+y*size]-height[(x+1)%size+y*size];
    const dy=height[x+((y+size-1)%size)*size]-height[x+((y+1)%size)*size];
    const scale=127.5/Math.hypot(dx,dy,1);
    normal[k]=Math.round(127.5+dx*scale);
    normal[k+1]=Math.round(127.5+dy*scale);
    normal[k+2]=Math.round(127.5+scale);
    normal[k+3]=255;
  }
  const normalMap=texture(normal,size,repeat),roughnessMap=texture(mask,size,repeat);
  normalMap.name=type+' • tangent normal';roughnessMap.name=type+' • linear mask';
  return {normalMap,roughnessMap,dispose(){normalMap.dispose();roughnessMap.dispose();}};
}

export function coatedMaterial(color,maps,options={}) {
  const {strength=.16,...physical}=options;
  return new T.MeshPhysicalMaterial({
    color, metalness:.67, roughness:.32, clearcoat:1, clearcoatRoughness:.12,
    ...(maps?{normalMap:maps.normalMap,roughnessMap:maps.roughnessMap,
      normalScale:new T.Vector2(strength,strength)}:{}), ...physical
  });
}

// A true second view of above-ground objects. The receiver is hidden while rendering.
// Objects below y=plane must live in the exclusion list. Clip-space projection accounts
// for camera roll and position. This helper never consumes the host's shadow update.
export function makeReflection(renderer,width,height,{plane=0,scale=.5,type=T.HalfFloatType}={}) {
  const target=new T.WebGLRenderTarget(1,1,{type,minFilter:T.LinearFilter,magFilter:T.LinearFilter});
  const reflected=new T.PerspectiveCamera(), projection=new T.Matrix4();
  const look=new T.Vector3(), above=new T.Vector3();
  const resize=(w,h)=>target.setSize(Math.max(1,Math.ceil(w*scale)),Math.max(1,Math.ceil(h*scale)));
  resize(width,height);
  function draw(scene,camera,hide) {
    camera.updateWorldMatrix(true,false);
    camera.getWorldPosition(reflected.position);
    camera.getWorldDirection(look);
    above.setFromMatrixColumn(camera.matrixWorld,1);
    reflected.position.y=2*plane-reflected.position.y;
    look.y*=-1;above.y*=-1;
    reflected.up.copy(above);
    reflected.lookAt(look.add(reflected.position));
    reflected.near=camera.near;reflected.far=camera.far;
    reflected.projectionMatrix.copy(camera.projectionMatrix);
    reflected.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    reflected.updateMatrixWorld();
    projection.multiplyMatrices(reflected.projectionMatrix,reflected.matrixWorldInverse);
    const old=renderer.getRenderTarget(), state=hide.map(o=>o.visible);
    const shadow=renderer.shadowMap;
    const [auto,dirty]=[shadow.autoUpdate,shadow.needsUpdate];
    try {
      shadow.autoUpdate=false;
      shadow.needsUpdate=false;
      hide.forEach(o=>o.visible=false);
      renderer.setRenderTarget(target);
      renderer.render(scene,reflected);
    } finally {
      renderer.setRenderTarget(old);
      hide.forEach((o,i)=>o.visible=state[i]);
      shadow.autoUpdate=auto;shadow.needsUpdate=dirty;
    }
  }
  return {target,texture:target.texture,projection,draw,resize,dispose:()=>target.dispose()};
}

export function geometryBytes(root) {
  const buffers=new Set();
  root.traverseVisible(o=>{
    if(!o.isMesh)return;
    for(const a of [...Object.values(o.geometry.attributes),o.geometry.index,o.instanceMatrix,o.instanceColor]){
      if(a)buffers.add((a.data||a).array.buffer);
    }
  });
  return [...buffers].reduce((t,b)=>t+b.byteLength,0);
}

export function textureBytes(texture) {
  const info=texture.image;
  if(!info || !info.width)return 0;
  const bytes=texture.type===T.HalfFloatType?2:(texture.type===T.FloatType?4:1);
  const channels=texture.format===T.RedFormat?1:texture.format===T.RGFormat?2:4;
  return Math.ceil(info.width*info.height*bytes*channels*(texture.generateMipmaps?4/3:1));
}

export function targetBytes(target) {
  if(!target)return 0;
  const n=target.width*target.height,s=Math.max(1,target.samples||0);
  return (target.depthBuffer?4*s*n:0)+textureBytes(target.texture)*(target.samples?1+s:1);
}
