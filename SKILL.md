---
name: threejs-detail-pass
description: Improve realism in an existing Three.js scene or film with camera-based geometry budgets, displacement, layered PBR materials, correct glazing, lighting and controlled atmospheric effects. Use for detailed environments, vehicles, WebGL scene audits, quality tiers, aliasing fixes and measurable before-and-after reviews.
---

# Guided Three.js detail pass

Work in the target project while retaining its installed Three.js engine and existing art direction. Core modules live in this repository (`detail-pass.mjs`, `geometry/relief.mjs`, `surfaces/surfaces.mjs`, `glaze/glaze.mjs`, `bench/file.mjs`, `bench/recipe.mjs`, `detail/detail.mjs`) and target Three.js r180 ES modules. Check compatibility before reusing them with another revision.

1. Identify the hero subject, scale in metres, focal length or FOV, delivery size, and frame budget. Choose a wide shot, near silhouette, raking light, and moving pass. Save the same camera, light, time, and random seed for comparisons. Record draw calls and submitted triangles across all passes by resetting `renderer.info` once per complete frame via `measureFrame`.
2. Establish light and contact. Set exposure before changing albedo. Align sky direction, sun, contact shadows, and reflection source. Keep the working space linear, color textures sRGB, and masks, normals, and roughness as data.
3. Add geometry where an outline, contact point, self-shadow, or parallax will change at screen size. Give hero silhouettes a radial sagitta budget under `0.16 px` (Studio) or `0.48 px` (Light): for projected radius `R` pixels and error `e`, choose `n` such that `R * (1 - cos(pi / n)) <= e` via `radialSegments` / `planDetail`. Lock a stable level across a film shot with `pass.lockShot(cameras, height)`.
4. For selected rigid stone, terrain, or concrete meshes, use `createRelief` in `geometry/relief.mjs` to refine indexed or non-indexed triangles. Set local-unit amplitudes and wavelengths, pin edges, set zero masks at contact zones, budget all cached levels (`maxVertices`, `maxTriangles`, `maxBytes`), and inspect `report()`. Skip skinned, morphed, instanced, transparent, or custom-shader meshes with explicit reasons.
5. Inspect each target mesh through `createSurfaceKit().inspect` before opting it into a procedural surface treatment (`basalt`, `concrete`, `paint`, `glass`, `lens`). Keep thin blended glass distinct from a solid refractive transmission lens. For already-mapped meshes, attach a reversible world-space shader weather layer with `applyGlaze` (`glaze/glaze.mjs`) without duplicating source textures.
6. Before decoding user-supplied GLB assets in WebGL, run `inspectBuffer` and `assetHash` (`bench/file.mjs`) to reject remote URIs, compressed extensions, cyclic node graphs, oversized textures (`> 8,192 px` per side or `> 56 MP` total), and accessor overflows (`> 12,000,000` count) before `GLTFLoader` runs.
7. Run `npm test` (or `node --test test.mjs geometry/test.mjs surfaces/test.mjs glaze/test.mjs bench/test.mjs detail/test.mjs`) to verify seams, UVs, memory limits, material behavior, mask protection, restoration, and GLB security gates.
