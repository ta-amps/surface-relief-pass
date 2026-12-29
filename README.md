# surface-relief-pass

MIT-licensed (`$0`, free offline use) reversible Three.js (r180) geometry relief, procedural PBR surface kit, world-space weather glaze shader, and pre-decode GLB security gate. Every edit tracks source geometry, materials, and shadow flags so scenes can be audited, shot-locked, toggled A/B, restored, and disposed without mutating authored assets or leaking GPU memory.

Verified on **2026-12-29** with Node `v22.23.3` and Three.js `0.180.0` (**53/53 passing tests**).

## Quick start

```bash
npm install
npm test
```

Or run the Node built-in test runner directly:

```bash
node --test test.mjs geometry/test.mjs surfaces/test.mjs glaze/test.mjs bench/test.mjs detail/test.mjs
```

## Verified measurements & limits (2026-12-29)

### 1. Reversible detail pass & profile budgets (`detail-pass.mjs`, `geometry/relief.mjs`, `surfaces/surfaces.mjs`)

| Profile | Added triangle budget | Cached geometry budget | Generated mipmapped texture budget | Base map side | Single map-set mip bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| `mobile` | 46,000 | 6 MiB | 5 MiB | 256 px | 1,048,572 bytes (`786,432` CPU bytes) |
| `studio` | 220,000 | 22 MiB | 20 MiB | 512 px | 4,194,300 bytes |

- **Level-3 subdivision proof (`test.mjs`, `geometry/test.mjs`)**: Refining the 320-triangle, 187-vertex reference shelf to level 3 adds **`+10,262` vertices** (`187 -> 10,449`) and **`+20,160` triangles** (`320 -> 20,480`) across `768,788` bytes of cached levels 1–3 (`186,152` bytes through level 2 at `2,665` vertices / `5,120` triangles), with automatic 32-bit index promotion at `65,536` vertices.
- **Priority & budget enforcement (`test.mjs`)**: Under a `20,500`-triangle and `1.08 MB` (`1,080,000`-byte) texture budget, a `priority: 3` hero mesh receives level-3 relief while lower-priority meshes hold at level 0, share identical generated map sets across repeats, and decline over-budget finishes with `Texture budget` without partial mutation.
- **Surface optical separation (`surfaces/surfaces.mjs`)**: Supports 5 roles (`basalt`, `concrete`, `paint`, `glass`, `lens`). Thin blended `glass` uses `transparent: true`, `depthWrite: false`, `castShadow: false`; solid refractive `lens` uses `ior: 1.49`, `transmission > 0.9`, `depthWrite: true`, and `0` allocated texture bytes. Generated tangent-space normals stay within `< 0.007` unit-length error and `< 1.8` periodic edge contrast ratio.

### 2. World-space weather glaze on existing maps (`glaze/glaze.mjs`)

- Adds procedural world-space `wetness`, `grain`, and `dust` onto existing `MeshStandardMaterial` and `MeshPhysicalMaterial` assets with **`0` added triangles** and **`0` added textures**, injecting after `#include <normal_fragment_maps>` and before `#include <lights_physical_fragment>` while preserving packed `aoMap` (`R`), `roughnessMap` (`G`), `metalnessMap` (`B`), secondary `uv1` channels, and original textures.

### 3. Pre-decode GLB security gate (`bench/file.mjs`, `bench/recipe.mjs`)

Before handing an ArrayBuffer to `GLTFLoader`, `inspectBuffer` and `assetHash` enforce strict binary limits and SHA-256 model binding:

| Gate | Enforced threshold |
| --- | --- |
| Max GLB byte size | `64 MiB` (`67,108,864` bytes) |
| Max meshes / nodes / scenes | `2,500` meshes, `5,000` nodes, `40` scenes, `128` max hierarchy depth |
| Max embedded images | `96` images, `8,192 px` per side, `56` megapixels total |
| Max accessor / attribute elements | `12,000,000` per accessor, `64,000,000` total attribute elements |
| Blocked extensions & URIs | Any `uri` field (remote or relative), Draco, Meshopt, BasisU, WebP, AVIF |

- **Verified fixture (`bench/test.mjs`)**: Validates a `17`-mesh, `2`-image (`1024x144` px each = `294,912` pixels) SHA-256-fingerprinted GLB and rejects truncated buffers, remote URIs, Draco compression, cyclic node hierarchies, `1e12` accessor overflows, `5e9` out-of-range bufferViews, and forged `999,999`-px PNG IHDR headers before WebGL decode.

### 4. Sub-pixel silhouette radial error planner (`detail/detail.mjs`)

- `planDetail` and `radialSegments` bound inscribed-polygon sagitta error `R * (1 - cos(pi / n))` to **`0.16 px`** in Studio mode (`64` segments for a `240 px` diameter wheel/cylinder) versus **`0.48 px`** in Light mode (`40` segments for a `240 px` diameter), with `0.86` retreat hysteresis to prevent LOD popping.

## Usage

```js
import * as THREE from 'three';
import { auditScene, createDetailPass, measureFrame } from './detail-pass.mjs';
import { inspectBuffer, assetHash } from './bench/file.mjs';

const info = inspectBuffer(glbArrayBuffer);
const sha256 = await assetHash(glbArrayBuffer);

const pass = createDetailPass(
  [
    {
      mesh: cliffMesh,
      role: 'basalt',
      priority: 3,
      surface: { repeat: [4, 2], wetness: 0.72, weather: 0.6 },
      relief: {
        levels: 3,
        maxVertices: 48000,
        pinEdges: true,
        layers: [
          { wavelength: 1.8, amplitude: 0.07 },
          { wavelength: 0.48, amplitude: 0.016 }
        ]
      }
    },
    { mesh: windowMesh, role: 'glass', surface: { opacity: 0.3 } }
  ],
  {
    profile: 'studio',
    seed: 617,
    budget: { addedTriangles: 20500, geometryBytes: 12 * 1024 ** 2, mapBytes: 1080000 }
  }
);

pass.configure({ geometry: true, surfaces: true, glass: true });
pass.lockShot([startCam, closeCam, endCam], 720);
const stats = measureFrame(renderer, () => renderer.render(scene, closeCam));
pass.restore();
pass.dispose();
```

## Repository layout

- `detail-pass.mjs` — `auditScene`, `createDetailPass`, `measureFrame`
- `geometry/relief.mjs`, `geometry/example.mjs` — watertight 4-way subdivision, masked/pinned displacement, LOD hysteresis
- `surfaces/surfaces.mjs`, `surfaces/patterns.mjs` — procedural PBR map baking, mip-budget tracking, glass vs lens optics
- `glaze/glaze.mjs`, `glaze/proof.mjs` — zero-texture world-space shader weather overlay
- `bench/file.mjs`, `bench/recipe.mjs`, `bench/rig.mjs`, `bench/fixture.mjs` — pre-decode GLB validator, SHA-256 declarative recipe installer
- `detail/detail.mjs` — sub-pixel radial segment planner (`0.16 px` Studio / `0.48 px` Light) and VRAM byte estimators
- `SKILL.md` — concise agent guide for applying reversible Three.js detail passes
- `licenses/three-LICENSE.txt` — Three.js MIT license notice (peer dependency)

## License

MIT License — Copyright (c) 2026 ta-amps. See [LICENSE](LICENSE). Three.js is an external peer dependency distributed under its own MIT license ([licenses/three-LICENSE.txt](licenses/three-LICENSE.txt)).
