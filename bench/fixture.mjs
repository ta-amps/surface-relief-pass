// Synthesize a minimal, spec-compliant self-contained glTF 2.0 binary (.glb)
// with 17 rigid meshes and 2 embedded 1024x144 PNG textures (294,912 pixels)
// for deterministic pre-decode validation tests without shipping multi-MB blobs.
import { deflateSync } from 'node:zlib';

const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[i] = c >>> 0;
}

function u32be(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
}

function pngChunk(type, payload) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), payload]);
  let c = 0xffffffff;
  for (const byte of body) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return Buffer.concat([u32be(payload.length), body, u32be((~c) >>> 0)]);
}

function makeSolidPng(width, height, rgb) {
  const row = Buffer.alloc(1 + width * 3);
  row[0] = 0;
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = rgb[0];
    row[2 + x * 3] = rgb[1];
    row[3 + x * 3] = rgb[2];
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  const ihdr = Buffer.concat([u32be(width), u32be(height), Buffer.from([8, 2, 0, 0, 0])]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

export function buildFixtureGlb({ meshCount = 17, imageWidth = 1024, imageHeight = 144 } = {}) {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const indices = new Uint16Array([0, 1, 2]);
  const pngA = makeSolidPng(imageWidth, imageHeight, [120, 136, 148]);
  const pngB = makeSolidPng(imageWidth, imageHeight, [182, 168, 142]);

  const chunks = [];
  const bufferViews = [];
  let offset = 0;
  const appendView = (bytes, target) => {
    const u8 = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const pad = (4 - (u8.byteLength % 4)) % 4;
    const viewIndex = bufferViews.length;
    const view = { buffer: 0, byteOffset: offset, byteLength: u8.byteLength };
    if (target) view.target = target;
    bufferViews.push(view);
    chunks.push(u8);
    if (pad) chunks.push(new Uint8Array(pad));
    offset += u8.byteLength + pad;
    return viewIndex;
  };

  const posView = appendView(positions, 34962);
  const idxView = appendView(indices, 34963);
  const imgAView = appendView(pngA);
  const imgBView = appendView(pngB);

  const meshes = Array.from({ length: meshCount }, (_, i) => ({
    name: `Part_${i}`,
    primitives: [{ attributes: { POSITION: 0 }, indices: 1 }]
  }));
  const nodes = meshes.map((m, i) => ({ name: m.name, mesh: i }));
  const doc = {
    asset: { version: '2.0', generator: 'surface-relief-pass-fixture' },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    images: [
      { mimeType: 'image/png', bufferView: imgAView },
      { mimeType: 'image/png', bufferView: imgBView }
    ],
    accessors: [
      { bufferView: posView, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: idxView, componentType: 5123, count: 3, type: 'SCALAR', min: [0], max: [2] }
    ],
    bufferViews,
    buffers: [{ byteLength: offset }]
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(doc));
  const jsonPad = (4 - (jsonBytes.byteLength % 4)) % 4;
  const jsonLen = jsonBytes.byteLength + jsonPad;
  const totalLen = 12 + 8 + jsonLen + 8 + offset;

  const out = new ArrayBuffer(totalLen);
  const outU8 = new Uint8Array(out);
  const view = new DataView(out);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  view.setUint32(12, jsonLen, true);
  view.setUint32(16, 0x4e4f534a, true);
  outU8.fill(0x20, 20, 20 + jsonLen);
  outU8.set(jsonBytes, 20);

  const binHeader = 20 + jsonLen;
  view.setUint32(binHeader, offset, true);
  view.setUint32(binHeader + 4, 0x004e4942, true);
  let cursor = binHeader + 8;
  for (const part of chunks) {
    outU8.set(part, cursor);
    cursor += part.byteLength;
  }
  return out;
}
