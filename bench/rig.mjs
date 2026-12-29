import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {measureFrame} from '../detail-pass.mjs';
import {inspectBuffer,assetHash} from './file.mjs';

export async function parseModel(bytes){
  const info=inspectBuffer(bytes);
  const manager=new T.LoadingManager();
  manager.setURLModifier(url=>{
    if(!url.startsWith('blob:'))throw Error('Only embedded textures are allowed');
    return url;
  });
  let failed=false;
  manager.onError=()=>{failed=true};
  const gltf=await new GLTFLoader(manager).parseAsync(bytes,'');
  if(failed){release(gltf);throw Error('An embedded image could not be decoded')}
  const root=gltf.scene,box=new T.Box3().setFromObject(root);
  const center=box.getCenter(new T.Vector3()),radius=box.getBoundingSphere(new T.Sphere()).radius;
  const meshes=[];
  root.traverse(o=>{
    if(o.isLight)o.visible=false;
    if(!o.isMesh)return;
    const mats=[o.material].flat();
    o.castShadow=mats.every(m=>!m.transparent&&!m.transmission);
    o.receiveShadow=true;
    meshes.push(o);
  });
  if(!meshes.length||box.isEmpty()||!Number.isFinite(radius)||radius<.00001||radius>1e6){
    release(gltf);
    throw Error('Choose a model with visible meshes and finite dimensions');
  }
  return {root,box,radius,center,info,meshes,hash:await assetHash(bytes),dispose:()=>release(gltf)};
}
function release(gltf){
  const items=new Set(),images=new Set();
  for(const scene of gltf.scenes)scene.traverse(o=>{
    if(o.geometry)items.add(o.geometry);
    if(o.skeleton)items.add(o.skeleton);
    for(const m of [o.material].flat().filter(Boolean)){
      items.add(m);
      for(const tex of Object.values(m))if(tex?.isTexture){items.add(tex);images.add(tex.image)}
    }
  });
  for(const item of items)item.dispose?.();
  for(const img of images)img?.close?.();
}
const looks={
  soft:{top:0x80989d,floor:0xd6d3c1,edge:0x839295,key:0xfff4dd,power:2.22,dir:[-2.4,5.6,2.35],fill:0xb7dfef,bounce:.86,rim:1.9,env:.84,exposure:1.01},
  rake:{top:0x403944,floor:0xa79d91,edge:0x44474d,key:0xffcf80,power:3.65,dir:[-5,.9,-1.5],fill:0x91cbff,bounce:.55,rim:2.4,env:.57,exposure:.95},
  night:{top:0x060e1a,floor:0x253a48,edge:0x111e29,key:0x7893ed,power:1.35,dir:[2.4,4,-2.5],fill:0x52d0ed,bounce:.3,rim:3.3,env:.35,exposure:.85}
};
const vec=a=>new T.Vector3().fromArray(a);
export function createRig(canvas,onMove) {
  const renderer=new T.WebGLRenderer({canvas,antialias:true,preserveDrawingBuffer:true,powerPreference:'low-power'});
  renderer.toneMapping=T.ACESFilmicToneMapping;
  renderer.shadowMap.enabled=true;
  renderer.shadowMap.type=T.VSMShadowMap;
  renderer.shadowMap.autoUpdate=false;
  renderer.debug.onShaderError=(g,program,vs,fs)=>{
    throw Error([g.getProgramInfoLog(program),g.getShaderInfoLog(vs),g.getShaderInfoLog(fs)].join(' ').slice(0,900));
  };
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(36,1,.01,1000);
  const controls=new OrbitControls(camera,canvas);
  controls.screenSpacePanning=true;
  controls.enableDamping=false;
  controls.rotateSpeed=.6;
  controls.zoomSpeed=.85;
  controls.addEventListener('change',onMove);
  const env=new T.PMREMGenerator(renderer),room=new RoomEnvironment();
  const target=env.fromScene(room,.038);
  room.dispose();env.dispose();
  scene.environment=target.texture;
  const key=new T.DirectionalLight(),fill=new T.HemisphereLight(0xffffff,0x806c58),back=new T.DirectionalLight();
  key.castShadow=true;
  key.shadow.mapSize.set(1024,1024);
  key.shadow.bias=-.00013;
  key.shadow.radius=6;key.shadow.blurSamples=8;
  const mat=new T.ShaderMaterial({
    uniforms:{zenith:{value:new T.Color()},low:{value:new T.Color()},edge:{value:new T.Color()}},
    vertexShader:'varying vec2 vUv; void main(){vUv=uv;gl_Position=vec4(position.xy,1.,1.);}',
    fragmentShader:`
      varying vec2 vUv; uniform vec3 zenith, low, edge;
      void main(){
        float d=length((vUv-vec2(.46,.38))*vec2(1.,.92));
        vec3 c=mix(low,zenith,smoothstep(.28,1.01,vUv.y));
        c=mix(c,edge,smoothstep(.14,.89,d)*.91);
        c*=.98+.04*fract(dot(gl_FragCoord.xy,vec2(.754877666,.569840286)));
        gl_FragColor=vec4(c,1.);
        #include <colorspace_fragment>
      }`,
    depthTest:false,depthWrite:false
  });
  const wall=new T.Mesh(new T.PlaneGeometry(2,2),mat);
  wall.frustumCulled=false;wall.renderOrder=-100;
  const floor=new T.Mesh(new T.PlaneGeometry(1,1),new T.ShadowMaterial({opacity:.38,depthWrite:false}));
  floor.rotation.x=-Math.PI*.5;floor.receiveShadow=true;
  const shade=new T.Mesh(new T.PlaneGeometry(1,1),new T.ShaderMaterial({
    transparent:true,depthWrite:false,
    vertexShader:'varying vec2 p;void main(){p=2.0*uv-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:'varying vec2 p;void main(){float v=dot(p,p);gl_FragColor=vec4(.04,.055,.06,.46*exp(-2.45*v)*(1.-smoothstep(.5,1.,v)));}'
  }));
  shade.rotation.x=floor.rotation.x;shade.renderOrder=-2;floor.renderOrder=-1;
  scene.add(wall,floor,shade,key,key.target,fill,back,back.target);
  const pick=new T.Raycaster();
  let model=null,studio=true,look='soft';
  function relight(id){
    if(!model)return;
    look=id;
    const {radius:r,center}=model,opts=looks[id];
    for(const [u,name] of [['zenith','top'],['low','floor'],['edge','edge']])mat.uniforms[u].value.setHex(opts[name]);
    key.position.copy(center).addScaledVector(vec(opts.dir).normalize(),4*r);
    key.target.position.copy(center);
    key.color.setHex(opts.key);key.intensity=opts.power;
    const a=key.shadow.camera;
    Object.assign(a,{near:1.5*r,far:9*r,top:r*1.22,bottom:-1.22*r,left:-1.22*r,right:1.22*r});
    a.updateProjectionMatrix();key.shadow.normalBias=r*.00095;
    back.position.copy(center).addScaledVector(new T.Vector3(2.7,1.88,-2.9),r);
    back.target.position.copy(center);
    back.intensity=opts.rim;back.color.setHex(opts.fill);
    fill.color.copy(back.color);fill.intensity=opts.bounce;
    scene.environmentIntensity=opts.env;
    scene.environmentRotation.y=id==='night'?-1.14:id==='rake'?.89:.22;
    renderer.toneMappingExposure=opts.exposure;
    floor.material.opacity=id==='soft'?.41:.53;
    renderer.shadowMap.needsUpdate=true;
  }
  function resize(high){
    studio=high;
    const box=canvas.getBoundingClientRect(),max=high?1840:1056;
    const dpr=Math.min(max/Math.max(1,box.width,box.height),high?Math.max(1.35,devicePixelRatio):1.0);
    const w=Math.max(2,Math.round(box.width*dpr)),h=Math.max(2,Math.round(box.height*dpr));
    if(w!==canvas.width||h!==canvas.height) renderer.setSize(w,h,false);
    camera.aspect=w/h;camera.updateProjectionMatrix();
    if('transmissionResolutionScale' in renderer)renderer.transmissionResolutionScale=high?1:.55;
  }
  function restore(view){
    const {eye,target}=view;
    camera.position.fromArray(eye);controls.target.fromArray(target);
    controls.update();camera.updateMatrixWorld();
  }
  function fit(part=null){
    const box=part?new T.Box3().setFromObject(part):model.box;
    if(box.isEmpty())return;
    if(model.example&&!part&&camera.aspect>.85){
      restore({eye:[1.50,1.38,2.61],target:[0,.64,0]});return;
    }
    const target=box.getCenter(new T.Vector3());
    const dir=part?camera.position.clone().sub(controls.target).normalize():new T.Vector3(.5,.275,.88).normalize();
    const tan=Math.tan(T.MathUtils.degToRad(camera.fov*.5));
    const side=new T.Vector3().crossVectors(camera.up,dir).normalize();
    if(!side.length())side.set(1,0,0);
    const vert=new T.Vector3().crossVectors(dir,side);
    let distance=.014*model.radius;
    for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z]){
      const p=new T.Vector3(x,y,z).sub(target);
      const f=Math.max(Math.abs(p.dot(side))/camera.aspect,Math.abs(p.dot(vert)));
      distance=Math.max(distance,p.dot(dir)+1.155*f/tan);
    }
    restore({eye:target.clone().addScaledVector(dir,distance).toArray(),target:target.toArray()});
  }
  function attach(m){
    if(model)scene.remove(model.root);
    model=m;
    const {root,box,radius:r,center}=model;
    scene.add(root);
    controls.minDistance=r*.012;controls.maxDistance=r*18;
    camera.near=r*.0006;camera.far=r*48;
    floor.position.set(center.x,box.min.y-r*.0004,center.z);
    floor.scale.setScalar(r*32);
    const size=box.getSize(new T.Vector3());
    shade.scale.set(Math.max(size.x*1.65,r*.3),Math.max(size.z*1.65,r*.3),1);
    shade.position.copy(floor.position);shade.position.y+=r*.0003;
    resize(studio);relight(look);fit();
  }
  function snapshot(){
    return {eye:camera.position.toArray(),target:controls.target.toArray(),width:canvas.width,height:canvas.height};
  }
  function makeCam(view){
    const c=camera.clone();
    c.aspect=view.width/view.height;c.position.fromArray(view.eye);
    c.lookAt(vec(view.target));c.updateMatrixWorld();c.updateProjectionMatrix();return c;
  }
  function draw(){
    renderer.shadowMap.needsUpdate=true;
    return measureFrame(renderer,()=>renderer.render(scene,camera));
  }
  function ray(x,y){
    const b=canvas.getBoundingClientRect();
    pick.setFromCamera({x:2*(x-b.left)/b.width-1,y:1-2*(y-b.top)/b.height},camera);
    return pick.intersectObjects(model.meshes,false)[0]?.object;
  }
  function dispose(){
    target.dispose();controls.dispose();key.shadow.dispose();
    for(const o of [wall,shade,floor]){o.material.dispose();o.geometry.dispose()}
    renderer.dispose();
  }
  return {attach,resize,fit,restore,draw,snapshot,makeCam,relight,ray,camera,dispose};
}
