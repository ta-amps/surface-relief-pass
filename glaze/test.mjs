import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {inspectGlaze, applyGlaze} from './glaze.mjs';

function fixture(physical = false) {
  const geo = new T.BoxGeometry(1, .4, .7);
  const packed = new T.DataTexture(new Uint8Array([231, 149, 37, 255]), 1, 1);
  const map = new T.Texture();
  map.colorSpace = T.SRGBColorSpace;
  map.repeat.set(2.1, 7.8);
  map.rotation = .4;
  const Material = physical ? T.MeshPhysicalMaterial : T.MeshStandardMaterial;
  const mat = new Material({
    color: 0x8b7040, roughness: .75, metalness: .45, map, roughnessMap: packed, metalnessMap: packed, aoMap: packed,
    normalMap: new T.Texture(), normalScale: new T.Vector2(.42, .78), side: T.DoubleSide, shadowSide: T.BackSide
  });
  mat.allowOverride = false;
  mat.userData = {source: 'granite', detail: {unit: 'm'}};
  if (physical) {
    mat.clearcoat = .4;
    mat.clearcoatMap = new T.Texture();
    mat.clearcoatNormalMap = new T.Texture();
    mat.clearcoatNormalScale.set(.37, .42);
    mat.specularIntensity = .61;
    mat.ior = 1.47;
  }
  const mesh = new T.Mesh(geo, mat);
  mesh.castShadow = true;
  return mesh;
}
function compile(material) {
  const library = material.isMeshPhysicalMaterial ? T.ShaderLib.physical : T.ShaderLib.standard;
  const shader = {fragmentShader: library.fragmentShader, vertexShader: library.vertexShader, uniforms: {}};
  material.onBeforeCompile(shader);
  return shader;
}

test('inspection is side-effect free and counts one packed map once', () => {
  const mesh = fixture();
  const original = mesh.material;
  mesh.position.x = 47;
  const matrix = mesh.matrixWorld.clone();
  const audit = inspectGlaze(mesh);
  assert.equal(audit.ok, true, audit.reason);
  assert.equal(audit.reason, null);
  assert.equal(audit.options.seed, 617);
  assert.equal(audit.options.metresPerUnit, 1);
  assert.equal(audit.addedTriangles, 0);
  assert.equal(audit.addedTextures, 0);
  assert.equal(audit.sharedMaps, 3);
  assert.deepEqual(audit.mapSlots.sort(), ['aoMap', 'map', 'metalnessMap', 'normalMap', 'roughnessMap']);
  assert.equal(mesh.material, original);
  assert.deepEqual(mesh.matrixWorld, matrix);
});

for (const physical of [false, true]) {
  test((physical ? 'Physical' : 'Standard') + ' clone retains maps, transforms and properties', () => {
    const mesh = fixture(physical);
    const source = mesh.material, geometry = mesh.geometry, sibling = new T.Mesh(geometry, source);
    const oldVersion = source.version, oldMapVersion = source.map.version;
    const handle = applyGlaze(mesh);
    assert.equal(handle.ok, true, handle.reason);
    const next = handle.material;
    assert.notEqual(next, source);
    assert.equal(mesh.material, next);
    assert.equal(sibling.material, source);
    assert.equal(mesh.geometry, geometry);
    assert.equal(mesh.castShadow, true);
    for (const slot of handle.mapSlots) assert.equal(next[slot], source[slot]);
    for (const property of ['color', 'metalness', 'roughness', 'normalScale', 'side', 'shadowSide', 'allowOverride',
      'userData', 'clearcoat', 'specularIntensity', 'clearcoatNormalScale', 'ior']) assert.deepEqual(next[property], source[property]);
    assert.deepEqual(next.map.repeat.toArray(), [2.1, 7.8]);
    assert.equal(next.map.rotation, .4);
    assert.equal(next.map.colorSpace, T.SRGBColorSpace);
    assert.equal(next.aoMap.colorSpace, T.NoColorSpace);
    assert.equal(next.aoMap, next.roughnessMap);
    assert.equal(next.aoMap, next.metalnessMap);
    assert.notEqual(next.color, source.color);
    assert.notEqual(next.userData, source.userData);
    assert.equal(source.version, oldVersion);
    assert.equal(source.map.version, oldMapVersion);
    handle.restore();
    assert.equal(mesh.material, source);
    assert.equal(source.version, oldVersion);
  });
  test((physical ? 'Physical' : 'Standard') + ' shader adds a world-space layer after stock maps', () => {
    const mesh = fixture(physical), source = mesh.material;
    const handle = applyGlaze(mesh);
    const {vertexShader:v, fragmentShader:f} = compile(handle.material);
    assert.match(v, /modelMatrix \* vec4\(transformed, 1\.0\)/);
    assert.equal((f.match(/vec4 atlasGlazeField\(/g) ?? []).length, 1);
    const pos = f.indexOf('float pools = atlasGlazeField');
    assert.ok(pos > f.indexOf('#include <normal_fragment_maps>'));
    assert.ok(pos < f.indexOf('#include <lights_physical_fragment>'));
    assert.ok(f.includes('dFdx(p)') && f.includes('dFdy(p)'));
    assert.doesNotMatch(f, /metalnessFactor\s*=|ambientOcclusion\s*=|gl_FragColor\s*=|discard\s*;/);
    assert.equal((f.match(/#include <aomap_fragment>/g) ?? []).length, 1);
    assert.match(T.ShaderChunk.aomap_fragment, /vAoMapUv \)\.r/);
    assert.match(T.ShaderChunk.roughnessmap_fragment, /texelRoughness\.g/);
    assert.match(T.ShaderChunk.metalnessmap_fragment, /texelMetalness\.b/);
    assert.deepEqual(f.match(/#include <\w+>/g), compile(source).fragmentShader.match(/#include <\w+>/g));
    assert.throws(() => handle.material.onBeforeCompile({vertexShader: v, fragmentShader: '', uniforms:{}}), /stock/);
    assert.notEqual(handle.material.customProgramCacheKey(), source.customProgramCacheKey());
    handle.restore();
  });
}

test('seed, physical units and effect weights are deterministic uniforms', () => {
  const options = {wetness: .7, grain: .15, dust: .1, metresPerUnit: .01, patchSize: .5, seed: 500};
  const a = applyGlaze(fixture(), options);
  const b = applyGlaze(fixture(), options);
  options.seed++;
  const c = applyGlaze(fixture(), options);
  const u = compile(a.material).uniforms, v = compile(b.material).uniforms, w = compile(c.material).uniforms;
  assert.deepEqual(u, v);
  assert.notEqual(u.uAtlasGlazeSpace.value, v.uAtlasGlazeSpace.value);
  assert.notDeepEqual(u, w);
  assert.equal(u.uAtlasGlazeSpace.value.w, .02);
  assert.deepEqual(u.uAtlasGlazeAmount.value.toArray(), [.7, .15, .1]);
  assert.equal(a.options.seed, 500);
  assert.equal(a.material.customProgramCacheKey(), c.material.customProgramCacheKey());
  for (const x of [a,b,c]) x.restore();
});

test('A/B switching reuses one clone and restoration releases only that clone', () => {
  const mesh = fixture(), source = mesh.material;
  let textures = 0, coats = 0, originals = 0;
  const layer = applyGlaze(mesh);
  for (const key of layer.mapSlots) source[key].addEventListener('dispose', () => textures++);
  layer.material.addEventListener('dispose', () => coats++);
  source.addEventListener('dispose', () => originals++);
  assert.equal(layer.active, true);
  assert.equal(applyGlaze(mesh).ok, false);
  assert.throws(() => layer.setEnabled('yes'), /boolean/);
  for (let i = 0; i < 3; i++) {
    assert.equal(layer.setEnabled(false), true);
    assert.equal(mesh.material, source);
    assert.equal(inspectGlaze(mesh).ok, false);
    assert.equal(layer.active, false);
    assert.equal(layer.setEnabled(true), true);
    assert.equal(mesh.material, layer.material);
  }
  assert.equal(layer.restore(), true);
  assert.equal(layer.dispose(), false);
  assert.equal(layer.setEnabled(true), false);
  assert.equal(mesh.material, source);
  assert.equal(coats, 1);
  assert.equal(textures + originals, 0);
  assert.equal(inspectGlaze(mesh).ok, true);
});

test('later edits win whether or not the layer is currently enabled', () => {
  for (const enabled of [false, true]) {
    const mesh = fixture(), layer = applyGlaze(mesh);
    layer.setEnabled(enabled);
    const foreign = new T.MeshStandardMaterial();
    mesh.material = foreign;
    assert.equal(layer.setEnabled(!enabled), false);
    assert.equal(layer.active, false);
    layer.restore();
    assert.equal(mesh.material, foreign);
  }
});

test('invalid controls leave the material untouched', () => {
  const mesh = fixture(), source = mesh.material;
  for (const input of [null, 0, [], {wet: 1}, {wetness: 2}, {grain: NaN}, {dust: null},
    {grain: -.01}, {patchSize: .0001}, {seed: 2 ** 33}, {seed: 1.2}, {metresPerUnit: Infinity}]) {
    const r = applyGlaze(mesh, input);
    assert.equal(r.ok, false);
    assert.equal(typeof r.reason, 'string');
    assert.equal(mesh.material, source);
  }
});

test('rejects special materials and meshes before edits', () => {
  for (const change of [
    x => x.material.transparent = true,
    x => x.material.opacity = .7,
    x => x.material.alphaTest = .01,
    x => x.material.alphaHash = true,
    x => x.material.alphaMap = new T.Texture(),
    x => x.material.transmission = .5,
    x => x.material.blending = T.AdditiveBlending,
    x => x.material.defines.FILM = '',
    x => x.material.onBeforeCompile = () => {},
    x => x.material.customProgramCacheKey = () => 'foreign',
    x => x.onBeforeRender = () => {},
    x => x.material.stencilWrite = true,
    x => x.material.roughnessMap.isVideoTexture = true,
    x => x.material.sheen = .18,
    x => x.material.emissive.setHex(0xffffff),
    x => x.material.displacementMap = new T.Texture(),
    x => x.material = [x.material],
    x => x.material = new T.MeshStandardMaterial(),
    x => x.material = new T.ShaderMaterial(),
    x => x.geometry.deleteAttribute('normal'),
    x => x.geometry.deleteAttribute('uv'),
    x => x.geometry.morphAttributes.position = [x.geometry.attributes.position],
    x => x.isInstancedMesh = true,
    x => x.isSkinnedMesh = true,
    x => x.isBatchedMesh = true
  ]) {
    const mesh = fixture(true);
    change(mesh);
    const source = mesh.material;
    assert.equal(applyGlaze(mesh).ok, false, String(change));
    assert.equal(mesh.material, source);
  }
});

test('preserves secondary packed UV channels and declines missing channels', () => {
  const mesh = fixture();
  mesh.material.aoMap.channel = 1;
  assert.equal(inspectGlaze(mesh).ok, false);
  mesh.geometry.setAttribute('uv1', mesh.geometry.attributes.uv.clone());
  const coat = applyGlaze(mesh);
  assert.equal(coat.ok, true);
  assert.equal(coat.material.roughnessMap.channel, 1);
  coat.restore();
});

test('a failed metadata copy preserves the original and does not reserve a mesh', () => {
  const mesh = fixture(), source = mesh.material;
  source.userData.circular = source.userData;
  const r = applyGlaze(mesh);
  assert.equal(r.ok, false);
  assert.match(r.reason, /metadata/);
  assert.equal(mesh.material, source);
  delete source.userData.circular;
  applyGlaze(mesh).restore();
});
