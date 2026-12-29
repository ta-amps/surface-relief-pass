import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {
  presets,
  projectedDiameter,
  radialSegments,
  planDetail,
  microMaps,
  coatedMaterial,
  geometryBytes,
  textureBytes
} from './detail.mjs';

test('Studio (0.16 px) and Light (0.48 px) radial error plans bound inscribed polygon sagitta', () => {
  const diameter = 240;
  const studio = planDetail(diameter, { light: false, geometry: true });
  const light = planDetail(diameter, { light: true, geometry: true });
  const studioErr = (diameter * 0.5) * (1 - Math.cos(Math.PI / studio.radial));
  const lightErr = (diameter * 0.5) * (1 - Math.cos(Math.PI / light.radial));

  assert.ok(studioErr <= 0.16, `studio radial error ${studioErr} > 0.16 px`);
  assert.ok(lightErr <= 0.48, `light radial error ${lightErr} > 0.48 px`);
  assert.equal(studio.radial, 64);
  assert.equal(light.radial, 40);
  assert.equal(studio.level, 3);
  assert.equal(studio.tread, true);
  assert.equal(light.tread, false);

  const flat = planDetail(diameter, { geometry: false });
  assert.equal(flat.radial, 12);
  assert.equal(flat.level, 0);
  assert.equal(presets.flat.geometry, false);
  assert.equal(presets.cinematic.post, true);
});

test('radialSegments hysteresis retains prior band across minor camera retreats', () => {
  const close = radialSegments(240, { error: 0.16, min: 16, max: 112, step: 8 });
  assert.equal(close, 64);
  const slightlyFarther = radialSegments(210, { error: 0.16, min: 16, max: 112, step: 8, previous: close });
  assert.equal(slightlyFarther, 64);
  const muchFarther = radialSegments(80, { error: 0.16, min: 16, max: 112, step: 8, previous: close });
  assert.ok(muchFarther < close);
});

test('projectedDiameter, deterministic microMaps, coatedMaterial and VRAM estimators', () => {
  const cam = new T.PerspectiveCamera(50, 16 / 9, 0.1, 1000);
  cam.position.set(0, 0, 10);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();

  const px = projectedDiameter(cam, new T.Vector3(0, 0, 0), 1.0, 1080);
  assert.ok(px > 200 && px < 300);
  assert.equal(projectedDiameter(cam, new T.Vector3(0, 0, 20), 1.0, 1080), 0);

  const mapsA = microMaps({ size: 64, seed: 867, repeat: 2, type: 'asphalt' });
  const mapsB = microMaps({ size: 64, seed: 867, repeat: 2, type: 'asphalt' });
  assert.deepEqual(mapsA.normalMap.image.data, mapsB.normalMap.image.data);
  assert.deepEqual(mapsA.roughnessMap.image.data, mapsB.roughnessMap.image.data);
  assert.equal(textureBytes(mapsA.normalMap), Math.ceil(64 * 64 * 4 * (4 / 3)));

  const mat = coatedMaterial(0x223344, mapsA);
  assert.equal(mat.clearcoat, 1);
  assert.equal(mat.normalMap, mapsA.normalMap);

  const mesh = new T.Mesh(new T.BoxGeometry(1, 1, 1), mat);
  assert.ok(geometryBytes(mesh) > 0);
  mapsA.dispose();
  mapsB.dispose();
  mat.dispose();
  mesh.geometry.dispose();
});
