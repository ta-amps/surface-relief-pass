import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {createSurfaceKit,surfaceRoles} from './surfaces.mjs';
import {bakeMaps} from './patterns.mjs';

const mesh = () => new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial({color:0xee471c}));
function mean(bytes,channel) {
  let sum = 0;
  for (let i=channel;i<bytes.length;i+=4) sum += bytes[i];
  return sum*4/bytes.length;
}

test('the dry run checks cost and optics without baking or editing',()=>{
  const kit = createSurfaceKit({profile:'studio'});
  const m = mesh(), before = m.material;
  assert.equal(kit.inspect(m,'basalt').newMipBytes,4194300);
  assert.equal(kit.inspect(m,'glass').pass,'blended');
  assert.equal(kit.inspect(m,'lens').pass,'transmission');
  assert.equal(kit.inspect(m,'lens').newMipBytes,0);
  m.material.map=new T.Texture();
  assert.equal(kit.inspect(m,'concrete').ok,false);
  assert.equal(kit.report().materials,0);
  assert.equal(kit.report().textures,0);
  assert.equal(m.material,before);
  kit.dispose();
});

test('one independent material per target and shared pixel data across repeats',()=>{
  const kit = createSurfaceKit({profile:'mobile',seed:9});
  const a = mesh(), b = mesh(), c = mesh();
  b.material = c.material = a.material;
  a.material.side = T.DoubleSide;
  a.material.envMapIntensity = .42;
  const before = a.material, original = before.toJSON();
  const first = kit.apply(a,'paint',{repeat:[2,3]});
  assert.equal(kit.inspect(b,'paint',{repeat:4}).newMipBytes,0);
  assert.equal(kit.inspect(b,'paint',{weather:.3}).newMipBytes,1048572);
  const second = kit.apply(b,'paint',{repeat:[2,3],color:'#002cee'});
  const third = kit.apply(c,'paint',{repeat:1});
  assert.ok(first.ok && second.ok && third.ok);
  assert.notEqual(a.material,b.material);
  assert.equal(a.material.side,T.DoubleSide);
  assert.equal(a.material.envMapIntensity,.42);
  assert.equal(a.material.color.getHex(),before.color.getHex());
  assert.equal(b.material.color.getHex(),0x002cee);
  assert.equal(a.material.map,b.material.map);
  assert.notEqual(a.material.map,c.material.map);
  assert.equal(a.material.map.source,c.material.map.source);
  assert.deepEqual(a.material.map.repeat.toArray(),[2,3]);
  assert.deepEqual(c.material.map.repeat.toArray(),[1,1]);
  const stats = kit.report();
  assert.equal(stats.applied,3);
  assert.equal(stats.textures,6);
  assert.equal(stats.activeSets,1);
  assert.equal(stats.cpuImageBytes,786432);
  assert.equal(stats.mipBytes,1048572);
  assert.equal(stats.maxMipBytes,2*stats.mipBytes);
  assert.deepEqual(before.toJSON(),original);
  assert.throws(()=>kit.release(a.material),/restore/);
  assert.equal(kit.apply(a,'paint').ok,false);
  assert.ok(first.restore());
  assert.equal(first.restore(),false);
  assert.equal(a.material,before);
  assert.equal(kit.restore(b),true);
  assert.equal(kit.report().textures,3);
  assert.equal(kit.restore(),1);
  assert.equal(kit.report().cachedSets,1);
  kit.clearUnused();
  assert.equal(kit.report().textures,0);
  assert.deepEqual(before.toJSON(),original);
  kit.dispose();
});

test('a later editor change wins and original assets are never disposed',()=>{
  const kit = createSurfaceKit();
  const a = mesh(), source = a.material;
  let sourceDisposals = 0;
  source.addEventListener('dispose',()=>sourceDisposals++);
  a.castShadow=true;
  const h = kit.apply(a,'glass');
  assert.ok(h.ok);
  const override = new T.MeshStandardMaterial();
  a.material = override;
  kit.dispose();
  kit.dispose();
  assert.equal(a.material,override);
  assert.equal(a.castShadow,true);
  assert.equal(kit.report().materials,0);
  assert.equal(kit.report().disposed,true);
  assert.equal(sourceDisposals,0);
  assert.equal(h.restore(),false);
  assert.throws(()=>kit.apply(a,'glass'),/disposed/);
  assert.throws(()=>kit.material('paint'),/disposed/);
});

test('thin glazing and solid lens use distinct depth and optical models',()=>{
  const kit = createSurfaceKit();
  const a=mesh();
  a.geometry.deleteAttribute('uv');
  a.castShadow=true;
  const thin = kit.apply(a,'glass',{opacity:.4,color:0xccffff});
  assert.ok(thin.ok);
  assert.equal(a.material.opacity,.4);
  assert.equal(a.material.transparent,true);
  assert.equal(a.material.depthWrite,false);
  assert.equal(a.material.forceSinglePass,true);
  assert.equal(a.castShadow,false);
  assert.equal(kit.report().thinGlass,1);
  assert.ok(thin.restore());
  assert.equal(a.castShadow,true);
  const solid = kit.apply(a,'lens',{thickness:.023});
  assert.ok(solid.ok);
  assert.equal(a.material.ior,1.49);
  assert.ok(a.material.transmission>.9);
  assert.equal(a.material.opacity,1);
  assert.equal(a.material.transparent,false);
  assert.equal(a.material.depthWrite,true);
  assert.equal(a.material.thickness,.023);
  assert.equal(kit.report().lenses,1);
  assert.equal(kit.report().textures,0);
  kit.dispose();
});

test('unsafe targets return specific advice without baking or mutating',()=>{
  const kit=createSurfaceKit();
  const cases=[
    [m=>m.material=[m.material],/multi-material/],
    [m=>m.material=new T.ShaderMaterial(),/stock/],
    [m=>m.material=new(class extends T.MeshStandardMaterial {})(),/stock/],
    [m=>m.material.map=new T.Texture(),/texture map/],
    [m=>m.material.normalMap=new T.Texture(),/texture normalMap/],
    [m=>m.material.envMap=new T.Texture(),/texture envMap/],
    [m=>m.material.onBeforeCompile=()=>{},/shader hook/],
    [m=>m.material.customProgramCacheKey=()=>'',/shader hook/],
    [m=>m.onBeforeRender=()=>{},/mesh render hook/],
    [m=>m.material.defines.CUSTOM='',/defines/],
    [m=>m.material.transparent=true,/transparency/],
    [m=>m.material.alphaHash=true,/transparency/],
    [m=>m.material.emissive.set(0x010101),/emissive/],
    [m=>m.material=new T.MeshPhysicalMaterial({transmission:.5}),/transparency/],
    [m=>m.geometry.deleteAttribute('normal'),/normal per/],
    [m=>m.geometry.deleteAttribute('uv'),/UVs/],
    [m=>m.geometry.attributes.uv.array.fill(0),/UV area/],
    [m=>m.geometry.attributes.uv.array[4]=NaN,/Invalid UVs/],
    [m=>m.geometry.index.setX(32,65534),/Invalid UVs/]
  ];
  for (const [edit,pattern] of cases) {
    const m = mesh();
    edit(m);
    const original=m.material;
    const status=kit.apply(m,'basalt');
    assert.equal(status.ok,false);
    assert.match(status.reason,pattern);
    assert.equal(status.restore(),false);
    assert.equal(m.material,original);
  }
  const instanced = new T.InstancedMesh(new T.BoxGeometry(),new T.MeshStandardMaterial(),4);
  assert.equal(kit.apply(instanced,'glass').ok,false);
  assert.equal(kit.report().materials,0);
  assert.equal(kit.report().textures,0);
  kit.dispose();
});

test('parameter errors are never silently accepted',()=>{
  assert.deepEqual(surfaceRoles,['basalt','concrete','paint','glass','lens']);
  assert.throws(()=>createSurfaceKit({profile:'ultra'}),/profile/);
  assert.throws(()=>createSurfaceKit({seed:-4}),/seed/);
  const kit = createSurfaceKit();
  for(const bad of [{weather:1.1},{wetness:NaN},{relief:-.1},{repeat:0},{repeat:[1]},
                    {color:'bogus'},{color:Infinity},{colour:'#ffffff'}]) {
    assert.throws(()=>kit.material('paint',bad));
  }
  assert.throws(()=>kit.material('glass',{wetness:.4}),/wetness/);
  assert.throws(()=>kit.material('glass',{opacity:1}),/opacity/);
  assert.throws(()=>kit.material('lens',{thickness:0}),/thickness/);
  assert.throws(()=>kit.material('unknown'),/role/);
  assert.equal(kit.report().materials,0);
  kit.dispose();
});

test('studio maps, clear coat, physical cost and disposal',()=>{
  const kit = createSurfaceKit({profile:'studio',seed:37});
  const a = kit.material('basalt',{repeat:2,wetness:.9,relief:.7});
  assert.ok(a.isMeshPhysicalMaterial);
  assert.equal(a.clearcoat,1);
  assert.equal(a.roughnessMap,a.clearcoatMap);
  assert.equal(a.normalMap,a.clearcoatNormalMap);
  assert.equal(a.normalScale.x,.7);
  assert.equal(a.map.colorSpace,T.SRGBColorSpace);
  assert.equal(a.normalMap.colorSpace,T.NoColorSpace);
  assert.equal(a.roughnessMap.colorSpace,T.NoColorSpace);
  let disposal = 0;
  for(const map of [a.map,a.normalMap,a.roughnessMap]) {
    assert.equal(map.image.width,512);
    assert.equal(map.image.height,512);
    assert.equal(map.generateMipmaps,true);
    assert.equal(map.minFilter,T.LinearMipmapLinearFilter);
    assert.equal(map.wrapS,T.RepeatWrapping);
    assert.equal(map.wrapT,T.RepeatWrapping);
    assert.equal(map.anisotropy,4);
    assert.deepEqual(map.repeat.toArray(),[2,2]);
    map.addEventListener('dispose',()=>disposal++);
  }
  assert.equal(kit.report().mipBytes,4194300);
  assert.equal(kit.release(a),true);
  assert.equal(kit.release(a),false);
  assert.equal(disposal,0);
  kit.clearUnused();
  assert.equal(disposal,3);
  kit.dispose();
  assert.equal(disposal,3);
});

test('repeat changes do not accumulate texture wrappers, idle recipe limit is three',()=>{
  const kit = createSurfaceKit();
  const fixed = kit.material('paint');
  for(let i=0;i<50;i++) {
    const temp = kit.material('paint',{repeat:i+2});
    assert.equal(kit.report().textures,6);
    kit.release(temp);
    assert.equal(kit.report().textures,3);
  }
  for(let i=0;i<5;i++) {
    const temp = kit.material('paint',{wetness:i/10});
    kit.release(temp);
    assert.ok(kit.report().cachedSets<=3);
  }
  kit.clearUnused();
  assert.equal(kit.report().textures,3);
  kit.release(fixed);
  kit.dispose();
  assert.equal(kit.report().textures,0);
});

test('all maps are deterministic and wetness changes co-located reflectance',()=>{
  for (const role of ['paint','basalt','concrete']) {
    const a = bakeMaps(role,128,174,.92,.46);
    const b = bakeMaps(role,128,174,.92,.46);
    assert.deepEqual(a,b);
    const shifted = bakeMaps(role,128,175,.92,.46);
    assert.notDeepEqual(a.color,shifted.color);
    const dry = bakeMaps(role,128,174,0,.46);
    assert.ok(mean(a.mask,3)>mean(dry.mask,3));
    assert.ok(mean(a.mask,0)>mean(dry.mask,0));
    assert.ok(mean(a.mask,1)<mean(dry.mask,1));
    assert.equal(mean(dry.mask,3),0);
    let maxError=0;
    for(let i=0;i<a.normal.length;i+=4) {
      const x=a.normal[i]/127.5-1,y=a.normal[i+1]/127.5-1,z=a.normal[i+2]/127.5-1;
      maxError=Math.max(maxError,Math.abs(Math.sqrt(x*x+y*y+z*z)-1));
      assert.ok(z>0);
      assert.equal(a.normal[i+3],255);
      assert.equal(a.color[i+3],255);
      if(role!=='paint') assert.equal(a.mask[i+2],0);
    }
    assert.ok(maxError<.007,role+' normal length error '+maxError);
  }
});

test('repeated texture edges have ordinary neighbor contrast',()=>{
  const n=256;
  for (const role of ['paint','basalt','concrete']) {
    const {color,mask,normal} = bakeMaps(role,n,617,.67,.7);
    for (const map of [color,mask,normal]) {
      let all=0,edge=0;
      for (let y=0;y<n;y++) for(let x=0;x<n;x++) {
        const i = 4*(x+y*n);
        const ix = 4*((x+1)%n+y*n), iy = 4*(x+((y+1)%n)*n);
        for(let c=0;c<3;c++) {
          const dx=Math.abs(map[i+c]-map[ix+c]), dy=Math.abs(map[i+c]-map[iy+c]);
          all += dx+dy;
          if(x===n-1) edge+=dx;
          if(y===n-1) edge+=dy;
        }
      }
      assert.ok(edge*n/all<1.8,role+' repeat contrast ratio '+edge*n/all);
    }
  }
});
