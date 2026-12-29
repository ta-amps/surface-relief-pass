// Visual fixture for proof.py. The shader module itself does not import any examples or scans.
import * as T from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { applyGlaze } from './glaze.mjs';

const W = 352, H = 216;
function check(value, message) { if (!value) throw Error(message); }
function delta(a, b) {
  let changed = 0, max = 0, sum = 0;
  for (let i = 0; i < a.length; i += 4) {
    let peak = 0;
    for (let j = 0; j < 3; j++) {
      const d = Math.abs(a[i + j] - b[i + j]);
      peak = Math.max(peak, d);
      sum += d;
    }
    if (peak > 0) changed++;
    max = Math.max(peak, max);
  }
  return {changed, max, mean: +(sum / (W * H * 3)).toFixed(4)};
}

export async function prove(images) {
  const renderer = new T.WebGLRenderer({antialias: true, preserveDrawingBuffer: true});
  renderer.setSize(W, H);
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.22;
  const gl = renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const report = {revision:T.REVISION, size:[W,H],
    gpu:gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER), rows:[]};
  const board = document.createElement('canvas');
  board.width = 3 * W + 4;
  board.height = 2 * (H + 29) + 2;
  const pen = board.getContext('2d');
  pen.fillStyle = '#0c161b';
  pen.fillRect(0, 0, board.width, board.height);
  pen.font = 'bold 13px system-ui';
  pen.fillStyle = '#e7f1ee';
  const sample = document.createElement('canvas');
  sample.width = W; sample.height = H;
  const ctx = sample.getContext('2d', {willReadFrequently: true});

  const scene = new T.Scene();
  scene.background = new T.Color(0x1e292e);
  const camera = new T.PerspectiveCamera(32, W/H, .01, 50);
  const overcast = new T.HemisphereLight(0xc8e2ff, 0x564130, 1.45);
  const sunlight = new T.DirectionalLight(0xffe8be, 3.5);
  sunlight.position.set(-1.6, 1.85, -3.8);
  const rim = new T.DirectionalLight(0x91dfff, .85);
  rim.position.set(1.5, 1.2, .6);
  scene.add(overcast, sunlight, rim);
  const loader = new T.TextureLoader();
  const [map, normalMap] = await Promise.all(images.map(uri => loader.loadAsync(uri)));
  map.colorSpace = T.SRGBColorSpace;
  const packed = new T.DataTexture(new Uint8Array([236, 220, 36, 255]), 1, 1);
  packed.channel = 1;
  packed.needsUpdate = true;
  const surface = {map, normalMap, normalScale: new T.Vector2(.34,.34), roughness: .88, metalness: .2,
    aoMap: packed, roughnessMap: packed, metalnessMap: packed};
  const geo = new RoundedBoxGeometry(2.96, .38, 1.94, 3, .07);
  geo.setAttribute('uv1', geo.attributes.uv.clone());
  const objects = [new T.MeshStandardMaterial(surface), new T.MeshPhysicalMaterial({...surface, clearcoat:.09,clearcoatRoughness:.43})];

  for (const [row, material] of objects.entries()) {
    const mesh = new T.Mesh(geo, material);
    scene.add(mesh);
    function snap(step = 0, column = -1, label = '') {
      camera.position.set(1.52 + .085 * step, row ? 3.2 : 1.79, row ? 2.26 : 3.66);
      camera.lookAt(0, .10, 0);
      renderer.render(scene, camera);
      // Compare WebGL output bytes directly. A 2D compositor readback can switch
      // paths and round display colors differently during repeated sampling.
      const bytes=new Uint8Array(W*H*4);
      gl.readPixels(0,0,W,H,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
      check(gl.getError()===gl.NO_ERROR,'WebGL readback failed');
      ctx.drawImage(renderer.domElement, 0, 0);
      if (column >= 0) {
        const x = column * (W + 2), y = row * (H + 31);
        pen.drawImage(sample, x, y);
        pen.fillText((row ? 'Physical' : 'Standard') + '   /   ' + label, x + 10, y + H + 19);
      }
      return bytes;
    }
    const original = snap(0, 0, 'Source');
    const counters = () => ({calls:renderer.info.render.calls, triangles:renderer.info.render.triangles,
      textures:renderer.info.memory.textures, geometries:renderer.info.memory.geometries});
    const reading = {material:material.type, original:counters()};
    const wet = applyGlaze(mesh, {wetness:.86, grain:.46, patchSize:.68});
    check(wet.ok, wet.reason);
    const changed = snap(0, 1, 'After rain');
    reading.glaze = counters();
    check(JSON.stringify(reading.original) === JSON.stringify(reading.glaze), 'Geometry or resource count changed');
    reading.wet = delta(original, changed);
    check(reading.wet.changed > W * H * .02, 'Wetness not visible');
    const next = snap(1);
    snap(2);
    reading.seek = delta(next, snap(1));
    check(!reading.seek.changed && !delta(changed, snap(0)).changed, 'Camera seek changed the finish');
    wet.setEnabled(false);
    check(!delta(original, snap()).changed, 'Disabled layer differs from source');
    wet.setEnabled(true);
    check(!delta(changed, snap()).changed, 'Re-enabled layer differs');
    wet.restore();
    const dry = applyGlaze(mesh, {wetness:0, grain:.35, dust:.74, patchSize:.62});
    check(dry.ok, dry.reason);
    reading.dust = delta(original, snap(0, 2, 'Dry deposition'));
    check(reading.dust.changed > W * H * .02, 'Dust not visible');
    dry.restore();
    const pores = applyGlaze(mesh, {wetness:0, grain:.9, patchSize:1.1});
    reading.grain = delta(original, snap());
    check(reading.grain.changed > W * H * .02, 'Grain not visible');
    pores.restore();
    const none = applyGlaze(mesh, {wetness:0, grain:0});
    reading.zero = delta(original, snap());
    check(reading.zero.max <= 1, 'Zero settings differ visibly');
    none.restore();
    reading.restored = delta(original, snap());
    check(!reading.restored.changed && mesh.material === material, 'Restored image differs from source '+JSON.stringify(reading));
    report.rows.push(reading);
    scene.remove(mesh);
    material.dispose();
  }
  for (const item of [geo, packed, map, normalMap]) item.dispose();
  report.final = {textures:renderer.info.memory.textures, geometries:renderer.info.memory.geometries};
  check(!report.final.textures && !report.final.geometries, 'Material resources remain');
  renderer.dispose();
  return {report, jpeg:board.toDataURL('image/jpeg', .96)};
}
