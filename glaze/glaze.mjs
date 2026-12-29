// Weather for selected mapped, stationary meshes in Three.js r180 WebGLRenderer.
// No texture sampling or render targets beyond the authored material.
import * as T from 'three';

const attached = new WeakSet();
const defaults = Object.freeze({
  wetness: .42, grain: .4, dust: 0, patchSize: .45, metresPerUnit: 1, seed: 617
});
const marker = {
  vertex: '#include <project_vertex>',
  fragment: '#include <normal_fragment_maps>'
};
const refusal = reason => ({ok: false, reason});

function checkOptions(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return refusal('Use an options object');
  for (const k of Object.keys(input)) if (!Object.hasOwn(defaults, k)) return refusal('Unknown option ' + k);
  const options = Object.freeze({...defaults, ...input});
  for (const k of ['wetness', 'grain', 'dust']) {
    if (!Number.isFinite(options[k]) || options[k] < 0 || options[k] > 1) return refusal(k + ' must be in [0, 1]');
  }
  if (!Number.isFinite(options.patchSize) || options.patchSize < .01 || options.patchSize > 100) {
    return refusal('patchSize must be between 0.01 and 100 metres');
  }
  if (!Number.isFinite(options.metresPerUnit) || options.metresPerUnit < .00001 || options.metresPerUnit > 10000) {
    return refusal('metresPerUnit must be between 0.00001 and 10000');
  }
  if (!Number.isInteger(options.seed) || options.seed < 0 || options.seed > 0xffffffff) {
    return refusal('seed must be an unsigned 32-bit integer');
  }
  return {ok: true, reason: null, options};
}

/** Inspect a selected mesh without allocating any Three resources or changing its transforms. */
export function inspectGlaze(mesh, options = {}) {
  const config = checkOptions(options);
  if (!config.ok) return config;
  if (T.REVISION !== '180' || !T.ShaderLib.physical?.vertexShader.includes(marker.vertex) ||
      !T.ShaderLib.physical?.fragmentShader.includes(marker.fragment)) return refusal('Expected the stock Three.js r180 WebGL shaders');
  if (!mesh?.isMesh || mesh.isSkinnedMesh || mesh.isInstancedMesh || mesh.isBatchedMesh ||
      Object.keys(mesh.geometry?.morphAttributes ?? {}).length) return refusal('Select one rigid static mesh without morphs, batches or instances');
  if (attached.has(mesh)) return refusal('Restore the previous glaze first');
  if (mesh.onBeforeRender !== T.Object3D.prototype.onBeforeRender || mesh.onAfterRender !== T.Object3D.prototype.onAfterRender) {
    return refusal('Custom mesh render callbacks');
  }
  const m = mesh.material;
  if (!m || Array.isArray(m) || !(m.constructor === T.MeshStandardMaterial || m.constructor === T.MeshPhysicalMaterial)) {
    return refusal('Select a single stock MeshStandardMaterial or MeshPhysicalMaterial');
  }
  if (m.clone !== T.Material.prototype.clone || m.copy !== m.constructor.prototype.copy) return refusal('Preserve custom cloning logic');
  if (m.precision && m.precision !== 'highp') return refusal('Glaze requires high precision in the fragment shader');
  for (const hook of ['onBeforeCompile', 'customProgramCacheKey', 'onBeforeRender']) {
    if (m[hook] !== T.Material.prototype[hook]) return refusal('Preserve custom shader hook ' + hook);
  }
  if (Object.keys(m.defines ?? {}).length !== (m.isMeshPhysicalMaterial ? 2 : 1) ||
      m.defines?.STANDARD !== '' || (m.isMeshPhysicalMaterial && m.defines?.PHYSICAL !== '')) return refusal('Preserve custom shader defines');
  if (m.transparent || m.opacity !== 1 || m.transmission || m.transmissionMap || m.alphaTest || m.alphaMap || m.alphaHash ||
      m.alphaToCoverage || m.premultipliedAlpha || m.blending !== T.NormalBlending) return refusal('Preserve alpha, transmission or special blending');
  if (m.wireframe || m.stencilWrite || !m.depthTest || !m.depthWrite || !m.colorWrite || m.clippingPlanes?.length ||
      m.displacementMap || m.iridescence || m.sheen || m.anisotropy || m.dispersion || m.emissiveMap ||
      (m.emissiveIntensity && (m.emissive.r || m.emissive.g || m.emissive.b))) return refusal('Preserve specialized material or render state');
  const a = mesh.geometry?.attributes;
  if (!a?.position?.count || a.position.itemSize !== 3 || a.normal?.itemSize !== 3 || a.normal.count !== a.position.count) {
    return refusal('Need positions and matching vertex normals');
  }
  const slots = Object.keys(m).filter(k => (k === 'map' || k.endsWith('Map')) && k !== 'envMap' && m[k]?.isTexture);
  if (!slots.length) return refusal('Choose an existing mapped surface');
  for (const key of slots) {
    const map = m[key];
    if (map.isVideoTexture || map.isRenderTargetTexture) return refusal('Preserve dynamic map ' + key);
    const uv = map.channel === 0 ? 'uv' : 'uv' + map.channel;
    if (a[uv]?.itemSize !== 2 || a[uv].count !== a.position.count) return refusal(key + ' requires matching ' + uv + ' coordinates');
  }
  return {...config, mapSlots: slots, sharedMaps: new Set(slots.map(k => m[k])).size, addedTextures: 0, addedTriangles: 0};
}

// A seeded field in world metres. All layers use the same coordinate on both sides of UV seams.
// The scalar and its analytic derivative use the same eight corner samples. Each cell is
// filtered to its mean before it becomes smaller than a pixel in either screen direction.
const shader = /* glsl */`
varying vec3 vAtlasGlazeWorld;
uniform vec4 uAtlasGlazeSpace;
uniform vec3 uAtlasGlazeAmount;

vec4 atlasGlazeValues( uvec4 h ) {
  h ^= h >> 16u;
  h *= 2246822519u;
  h ^= h >> 13u;
  h *= 3266489917u;
  h ^= h >> 16u;
  return vec4( h >> 8u ) * (1.0 / 16777216.0);
}
vec4 atlasGlazeField( vec3 p, float footprint ) {
  float visibility = 1.0 - smoothstep(0.18, 0.65, footprint);
  if ( visibility <= 0.0 ) return vec4(0.0, 0.0, 0.0, 0.5);
  uvec3 cell = uvec3(ivec3(floor(p)));
  const uint sx = 73856093u;
  const uint sy = 19349663u;
  const uint sz = 83492791u;
  uvec4 corners = uvec4( cell.x*sx + cell.y*sy + cell.z*sz ) + uvec4(0u, sx, sy, sx+sy);
  vec4 lo = atlasGlazeValues(corners);
  vec4 hi = atlasGlazeValues(corners + sz);
  vec3 t = fract(p);
  vec3 b = t*t*(3.0-2.0*t);
  vec3 db = 6.0*t*(1.0-t);
  vec4 v = mix(lo, hi, b.z);
  vec2 x = mix(v.xz, v.yw, b.x);
  vec4 dz = hi - lo;
  vec2 z = mix(dz.xz, dz.yw, b.x);
  vec3 slope = db * vec3(mix(v.y-v.x, v.w-v.z, b.y), x.y-x.x, mix(z.x, z.y, b.y));
  float height = mix(x.x, x.y, b.y);
  return vec4(visibility * slope, mix(0.5, height, visibility));
}
`;

const weather = /* glsl */`
if (any(greaterThan(uAtlasGlazeAmount, vec3(0.0)))) {
  vec3 p = vAtlasGlazeWorld * uAtlasGlazeSpace.w + uAtlasGlazeSpace.xyz;
  float footprint = max(length(dFdx(p)), length(dFdy(p)));
  float pools = atlasGlazeField(p, footprint).w;
  float flecks = atlasGlazeField(p * 4.7 + vec3(23.0, 6.0, 44.0), footprint * 4.7).w;
  vec4 pores = atlasGlazeField(p * 31.0, footprint * 31.0);
  vec3 upNormal = inverseTransformDirection(nonPerturbedNormal, viewMatrix);
  float upward = smoothstep(0.12, 0.96, upNormal.y);
  float exposed = smoothstep(-0.8, 0.28, upNormal.y);
  float pattern = 0.64 * pools + 0.29 * flecks + 0.07 * pores.w;
  float film = smoothstep(0.30, 0.71, pattern + (uAtlasGlazeAmount.x - 0.5) * 0.19);
  float wet = uAtlasGlazeAmount.x * exposed * (0.61 + 0.39 * upward) * (0.12 + 0.88 * film);
  float dust = uAtlasGlazeAmount.z * upward * (1.0 - wet) * (0.16 + 0.84 * smoothstep(0.24, 0.68, 1.0 - pattern));
  float grain = uAtlasGlazeAmount.y * (1.0 - 0.81 * wet);

  // Alter only linear diffuse and roughness after the stock maps have been decoded.
  // A metallic substrate retains the artist’s specular tint. Its roughness can still vary.
  float dielectric = 1.0 - clamp(metalnessFactor, 0.0, 1.0);
  diffuseColor.rgb *= 1.0 - dielectric * wet * 0.25;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.325, 0.217), dielectric * dust * 0.27);
  float polished = min(roughnessFactor, max(0.15, 0.34 * roughnessFactor));
  roughnessFactor = mix(roughnessFactor, polished, wet);
  roughnessFactor = mix(roughnessFactor, max(roughnessFactor, 0.78), 0.65 * dust);
  roughnessFactor = clamp(roughnessFactor + (pores.w - 0.5) * grain * 0.14, 0.0, 1.0);

  // A tangential slope supplements the authored shading normal. The silhouette,
  // geometric normal, clear-coat normal and packed occlusion channel are unchanged.
  vec3 slope = mat3(viewMatrix) * pores.xyz;
  vec3 tangentSlope = slope - normal * dot(normal, slope);
  if (grain > 0.0) normal = normalize(normal - tangentSlope * (0.095 * grain));
}
`;

function uniforms({wetness, grain, dust, patchSize, metresPerUnit, seed}) {
  let state = seed;
  function phase() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state / 4294967296) * 103.7;
  }
  return {
    uAtlasGlazeAmount: {value: new T.Vector3(wetness, grain, dust)},
    uAtlasGlazeSpace: {value: new T.Vector4(phase(), phase(), phase(), metresPerUnit / patchSize)}
  };
}

/** Attach a private clone. Only the selected mesh switches material. Always call restore() at retirement. */
export function applyGlaze(mesh, options = {}) {
  const check = inspectGlaze(mesh, options);
  if (!check.ok) return check;
  const original = mesh.material;
  let material;
  try {
    material = original.clone();
    material.allowOverride = original.allowOverride; // r180 copy() omits this field.
  } catch {
    return refusal('Cannot safely clone material metadata');
  }
  const values = uniforms(check.options);
  material.customProgramCacheKey = () => 'atlas-glaze-r180-v1';
  material.onBeforeCompile = program => {
    if (!program.vertexShader.includes(marker.vertex) || !program.fragmentShader.includes(marker.fragment)) {
      throw new Error('Expected stock Three.js r180 WebGL shader chunks');
    }
    Object.assign(program.uniforms, values);
    program.vertexShader = 'varying vec3 vAtlasGlazeWorld;\n' + program.vertexShader.replace(marker.vertex,
      marker.vertex + '\n vAtlasGlazeWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    program.fragmentShader = shader + program.fragmentShader.replace(marker.fragment, marker.fragment + '\n' + weather);
  };
  attached.add(mesh);
  mesh.material = material;
  let enabled = true, retired = false;
  function setEnabled(next) {
    if (typeof next !== 'boolean') throw new TypeError('Use a boolean for setEnabled');
    if (retired || mesh.material !== (enabled ? material : original)) return false;
    mesh.material = next ? material : original;
    enabled = next;
    return true;
  }
  function restore() {
    if (retired) return false;
    retired = true;
    if (mesh.material === material) mesh.material = original;
    attached.delete(mesh);
    material.dispose(); // The source material owns its textures.
    return true;
  }
  return Object.freeze({...check, material, setEnabled, restore, dispose: restore,
    get active() {return !retired && enabled && mesh.material === material;}
  });
}
