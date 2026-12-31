# Working on earthkit

Guidance for coding agents and contributors changing this repository. To *use* the library in an app,
read the shipped skills in [packages/react-three-earth/skills/](packages/react-three-earth/skills/)
instead.

## Layout

- `packages/react-three-earth`: the library. Names are exported by subpath (`@earthkit/globe`, `/react`, `/nodes`, `/rendering`,
  `/plugin`, `/atmosphere`, `/tiles`, `/vector`, `/geodesy`, `/query`): the entry files are `src/index.ts`, `src/react/index.tsx`, `src/nodes.ts`,
  `src/rendering.ts`, `src/plugin.ts`, `src/atmosphere/index.ts`, `src/tiles/index.ts`, `src/vector/index.ts`, `src/geodesy.ts` and `src/query/index.ts`. A new
  export goes in the entry that fits what it is for. Plugin packages split the same way (`@earthkit/water/physics` and `/nodes`,
  `@earthkit/draw/geometry`, `@earthkit/boats/hull`, `@earthkit/scatter/placement` and `/grass`, `@earthkit/physics/rapier`); an entry is `src/<subpath>.ts` or
  `src/<subpath>/index.ts`, which is where `check:examples` looks for it.
  - `src/core`: vanilla three.js classes (`Earth`, `Terrain`, `Tileset`, `Imagery`, `Atmosphere`, `EarthViewControls` and its camera controllers,
    sources, camera helpers). Exported from `src/index.ts`. `src/core/tileset` holds the 3D Tiles layer's parts (placement on both views, node materials, points, splats).
  - `src/react`: R3F v10 components and hooks wrapping the core classes. Exported from `src/react/index.tsx`.
  - `src/atmosphere`: Bruneton 2017 precomputed scattering in TSL, solar ephemeris.
  - `src/tiles`: 3DTilesRenderer plugins; `src/tiles/imagery` is the GPU imagery compositor.
  - `skills/`: Agent Skills shipped in the npm package (TanStack Intent format).
  - `test/`: vitest unit tests.
- `packages/draw`: `@earthkit/draw`, headless drawing and editing as a plugin, built only on the library's
  public API (`src/modes` for the tools, `src/render` for the draped features and the live overlay). Ships its own
  skills in `packages/draw/skills/`.
- `packages/geocoder`: `@earthkit/geocoder`, headless place search as a plugin on the public API (`src/providers` for
  the services and the in-memory GeoJSON index, `src/react` for the combobox hook). Ships its own skill.
- `packages/measure`: `@earthkit/measure`, headless measuring (geodesic distances and areas, elevation profiles) as a
  plugin on `@earthkit/draw` and the public API. Ships its skill in `packages/measure/skills/`.
- `packages/compare`: `@earthkit/compare`, a headless swipe comparison as a plugin on the public API: `before` and
  `after` imagery layers clipped to either side of a line (`Imagery.screenClip`), with a slider handle. Ships its skill.
- `packages/tracks`: `@earthkit/tracks`, moving objects as a plugin on the public API: tracks smoothed between timed
  samples (`src/Track.ts`), a clock for playback and live data, instanced models (`GeographicInstances`) and GPU trails
  (`GeographicLines`). Ships no model. Ships its skill in `packages/tracks/skills/`.
- `packages/data-layers`: `@earthkit/data-layers`, data drawn over the map as plugins on the public API: `WindParticles` over a
  `VectorField`, `Arcs`, `FlowLines` (both on `src/LineLayer.ts`), `Columns` and the draped `Graticule`. Ships its skills in
  `packages/data-layers/skills/`.
- `packages/analysis`: `@earthkit/analysis`, terrain analysis as plugins on the public API: `Viewshed` and `SunHours` (both on
  `src/GridAnalysis.ts`: heights read and worked on over frames, painted as a draped layer), `LineOfSight`, `Contours` in the terrain's
  shader, and the same as plain functions (`src/compute*.ts`). Ships its skill in `packages/analysis/skills/`.
- `packages/formats`: `@earthkit/formats`, file readers and writers by subpath. `/geojson` reads GeoJSON and newline-delimited
  GeoJSON (a worker cuts the bytes into features, `src/splitRecords.ts`, and the page parses them in small batches) and writes
  either as a Blob; `/geojson-table` reads them as a `ShapeTable`, built in a worker (`@earthkit/globe` an optional peer). `/csv` and `/csv-table` do the same
  for CSV and TSV (`src/csv`), and `/gpx` and `/gpx-table` for GPX (`src/gpx`, on the streaming XML parser in `src/xml`), and `/kml` and `/kml-table` for KML and KMZ (`src/kml`), and `/flatgeobuf` and `/flatgeobuf-table` to read FlatGeobuf (`src/fgb`), and `/shapefile` and `/shapefile-table` to read zipped shapefiles (`src/shp`; the app's `projection` runs on the page, `src/crs`), and `/geoparquet` and `/geoparquet-table` to read GeoParquet (`src/parquet`, over hyparquet, with its own WKB reader in `src/wkb`). `src/features` holds the worker and table plumbing the newer formats share). Ships its skills in `packages/formats/skills/`.
- `packages/geotiff`: `@earthkit/geotiff`, GeoTIFF imagery as an `ImagerySource` on the public API, over geotiff.js: a worker
  (`src/geoTiffWorker.ts`) reads the parts in view (`src/GeoTiffReader.ts`) and reprojects them (`src/tilePlan.ts`). Ships its skill in
  `packages/geotiff/skills/`.
- `packages/terrain-style`: `@earthkit/terrain-style`, stylised terrain: MapLibre-style expressions over elevation, slope
  and aspect compiled to TSL for a terrain material, with presets. Ships its skill in `packages/terrain-style/skills/`.
- `packages/water`: `@earthkit/water`, a physically based sea as a plugin on the public API (a terrain shading over
  `terrainWaterMask`): colour from the water's optics (`src/optics.ts`), gloss and whitecaps from the wind, presets. Its `InlandWater`
  (`src/inland`) draws rivers and lakes from map features through camera-centred flow maps (`flowField.ts`). Ships
  its skills in `packages/water/skills/`.
- `packages/boats`: `@earthkit/boats`, boats on an `@earthkit/water` sea as plugins on the public API: a hull that floats
  (`WaveBuoyancy`), moves on its own, and presses the water with its displaced weight (`WavePressure`), so its wake comes
  from the water's interactive waves (`src/hull.ts` for the hull model). Ships no model. Ships its skill in `packages/boats/skills/`.
- `packages/physics`: `@earthkit/physics`, solid ground for a physics engine as a plugin on the public API: `GroundCollision`
  reads the terrain around each tracked body into patches of heights in a local frame (x east, y north, z up) and reads
  them again as tiles or terrain edits change; the engine sits behind `GroundPhysics` (`src/rapier.ts` for Rapier, whose
  module the app passes in). Ships its skill in `packages/physics/skills/`.
- `packages/stars`: `@earthkit/stars`, the real stars as a plugin on the public API: a catalogue's stars at their apparent
  places of date (`src/astrometry.ts`: precession, nutation, the Earth's rotation, aberration) set as the night sky's
  `starField`. Ships no star data (`scripts/build-catalogue.mjs` writes a file from one the app obtains). Ships its skill.
- `packages/moon`: `@earthkit/moon`, the real Moon as a plugin on the public API: ERFA's `moon98` (`src/moonEphemeris.ts`)
  and the IAU rotation model (`src/moonOrientation.ts`) set as the night sky's `moonEphemeris` and `moonSurface`, with the
  app's map and earthshine. Ships no map. Ships its skill in `packages/moon/skills/`.
- `packages/clouds`: `@earthkit/clouds`, a global cloud layer as a plugin on the public API (a `radiance` render pass that
  meets a shell over the ellipsoid per pixel): procedural coverage from fractal noise by default, lit and hazed by the
  atmosphere. Ships its skill in `packages/clouds/skills/`.
- `packages/scatter`: `@earthkit/scatter`, ground scattering as a plugin on the public API: the app's geometry placed per
  terrain tile (or per mesh of an app's `surface`) in a worker (`src/placementTask.ts`) from a seeded block hierarchy over the globe (`src/placement.ts`),
  drawn instanced per tile and thinned with distance. Ships no objects. Its `<Grass>` (`src/grass`, `@earthkit/scatter/grass`) is a plugin of its own: a
  quadtree of blade chunks around the camera on a `GroundPlane`, stood on the terrain by a top-down map, and a meadow shading past them. Ships its skill in `packages/scatter/skills/`.
- `packages/weather`: `@earthkit/weather`, one weather setting (cloud cover, wind, haze, fog, rain or snow, from presets)
  mapped onto the public settings of `@earthkit/clouds`, `@earthkit/water`, `AtmosphereParameters.fromAerosol` and the
  height fog; the weather installs nothing. Its `Storm` (`src/storms`) gives one storm of `@earthkit/clouds`' `StormClouds` a life, and `src/fronts` moves bands of cloud and a line of storms with a front. Its rain and snow, lightning and lens droplets are `ScreenEffect`s in `src/effects` (`@earthkit/weather/effects`,
  `@earthkit/postprocessing` an optional peer).
  Ships its skill in `packages/weather/skills/`.
- `packages/controls`: `@earthkit/controls`, camera controllers on the public `CameraController` interface:
  `FirstPersonController`, `FlyController`, `OrbitTargetController`, the `LookController` base (pointer look, held keys)
  and helpers (`KeyState`, `PointerLook`, `GamepadInput`, terrain height without a raycast). Ships its skill in `packages/controls/skills/`.
- `packages/postprocessing`: `@earthkit/postprocessing`, screen effects as plugins on the public API: `ScreenEffect` (one
  effect, one render pass, off at no cost) and `Bloom`, `ColorGrading`, `Vignette` built on it. Other packages write their own
  effects on `ScreenEffect`. Ships its skill in `packages/postprocessing/skills/`.
- `packages/baked-atmosphere`: `@earthkit/baked-atmosphere`, the default atmosphere's lookup textures baked into
  `atmosphere.bin.gz` (`bakedAtmosphereTexturesUrl` for `precomputedTextures`). Its test fails when `ATMOSPHERE_PRECOMPUTE_VERSION` or the
  default parameters change: bake it again with `scripts/bake.mjs` (the playground running). Ships its skill.
- `apps/playground`: Vite app on the library source. `?fixtures` serves synthetic tiles, `?test=precision`
  is the centimetre test, `?test=interaction` the interactive waves' GPU step against its CPU reference, `?test=lifecycle` mounts, unmounts and remounts a map counting disposals (add `&strict`), `?atmosphere=0` turns the atmosphere off, `?anchors` adds anchored pins and popups, `?strict`
  renders under React's StrictMode, `?example=<name>` opens a gallery example (`src/examples/`, live data or `?fixtures`); the bare address opens the gallery on `earth`, `?globe` the full demo map, and `?details=0` hides the gallery's sidebar. `tests/run.mjs` drives it in Chromium.
- `apps/docs`: the docs site (Next.js + Fumadocs, static export to GitHub Pages with the playground under `/playground/`).
  Pages are MDX in `content/docs/<package>/`; live examples are self-contained files in `examples/`, registered in
  `components/live.tsx` and shown with `<Example name="…" />` (a Preview and a Code tab). They import the libraries'
  source through webpack aliases in `next.config.ts`. `pnpm --filter docs dev` serves it; CI builds it. The Guides pages are
  written from the packages' skills by `scripts/guides.ts` before each build (not committed): a new skill appears there
  once it is added to that script's `SECTIONS`. The Reference pages are written the same way by `scripts/reference.ts`
  from each package's entry points with the TypeScript compiler: doc comments on exports are what the site shows.
- `tools/oxlint-earthkit`: the local oxlint plugin with the rules no published plugin has (listed under Rules). Rules in
  `rules/`, fixtures and their expected lines in `test/`.
- `docs/spike/SPIKE.md`: what was built and measured so far. Read it before architectural changes.

## Rules

- WebGPU first, with three's WebGL2 fallback: node materials and TSL only, no GLSL or `onBeforeCompile`.
- Full names, no abbreviations. SI units spelled out in public names: `heightMeters`, `memoryBudgetBytes`,
  `imageryCompositionBudgetMilliseconds`.
- `protected`, not `#private`, so classes stay extensible.
- Vanilla is first-class: a React provider wraps the class it is named after (`<EarthProvider>` owns the `Earth`), and each part
  sets a property of its parent's class (`<Terrain>` the earth's terrain); the React layer only wires them to R3F (scheduler,
  render pipeline, context). A component inside `<Canvas>` that needs the instance reads it from the provider.
- Composable JSX: layers hold source components (`<Terrain><QuantizedMeshSource /></Terrain>`).
- Every export of the entry points has a JSDoc description and, for a function, class, component or hook, a fenced `@example` with its imports (`jsdoc-js/require-jsdoc` and `require-example` in `.oxlintrc.json`, per file list: add the files of a package you document). `pnpm check:examples` typechecks them against the source; `@internal` marks an export that is not public.
- Errors and warnings state the fix (`<RasterTileSource> must sit inside <Imagery>`).
- The library makes no network request of its own; every URL comes from the app.
- Performance floor: 60 fps on a Pixel, constant 60 fps on an iPhone. When writing or optimizing hot paths, follow
  [`.claude/skills/optimize-javascript/SKILL.md`](.claude/skills/optimize-javascript/SKILL.md) for JavaScript/TypeScript and
  [`.claude/skills/optimize-webgpu/SKILL.md`](.claude/skills/optimize-webgpu/SKILL.md) for WebGPU and render code.
- three is pinned to r187, 3d-tiles-renderer to 0.5.4 and @mapbox/tiny-sdf to 2.3.0: some code overrides their private APIs
  (`composeRegionsOnGpu.ts`, `ImageOverlayPlugin.ts`, `MapStyleOverlay.setRegionVisible`, `regionVisibility.ts`; `Earth.hasListeners` reads three's `EventDispatcher._listeners`; `releaseFrameBufferTargets` clears `Renderer._frameBufferTargets` and `_quadCache`; `discardMultisampledColor` wraps `copyFramebufferToTexture` and relies on the target's `storeMultisampledColorBuffer`; `createSharedProgramCacheKey` replaces `customProgramCacheKey` on terrain materials; `enableBackgroundCompilation` wraps three's `Pipelines.getForRender`, `_releasePipeline`, `_releaseProgram` and `dispose` and the backend's `destroyPipeline` and `@earthkit/clouds` marks the material of an `RTTNode`'s `_quadMesh`; `src/core/tileset/splatMesh.ts` frees `GaussianSplat`'s `_buffers`, `_sort` and `_sphericalHarmonicsComputeNode`, wraps its two vertex shaders (`_sphericalHarmonicsVertexNode`, `_precomputedSphericalHarmonicsVertexNode`) and reads `_sort.orderRead`, `splatColor.ts` its varying `vSplatColor` and `splatDepth.ts` its `_buffers`; `Tileset` switches 3DTilesRenderer's untyped `accelerateRaycast`; `EarthTilesRenderer` replaces its `usedSet` (`UsedTiles`) and overrides `ensureChildrenArePreprocessed`, `calculateTileViewErrorWithPlugin`, `invokeAllPlugins`, `invokeOnePlugin` and `removeUnusedPendingTiles`, and `UsedTiles` writes `LRUCache.itemSet`; `FailedTextureRetry` calls `ImageOverlayPlugin._fetchTileOverlayTexture`, writes its `tileInfo`, reads `tile.internal.loadingState` and counts on `DataCache` letting go within a few promise turns; `XYZImageryOverlay` replaces `imageSource.fetchData`; `GlyphProvider.drawLocal` sets TinySDF's untyped `ctx.font` for clusters; `releaseRenderObjects` and `@earthkit/scatter`'s `scatterMeshes.ts` dispatch `dispose` on a mesh for three's `RenderObject` listener (`onObjectDispose`); `@earthkit/scatter`'s `gpuOnlyAttribute` sets a storage attribute's GPU buffer in three's WebGPU backend data (`backend.get(attribute).buffer`) before three makes it; `TilesFadePlugin` deletes unloaded tiles from `TilesFadePluginBase._quickFadeTiles`; `@earthkit/water`'s `computeGroupMilliseconds` reads three's compute timestamp pool and its `c:<call>:<ids>:f<frame>` keys; `packedLayerAttributes.ts` empties the layer UV attributes `ImageOverlayPlugin` makes, which only compares them; `releaseUploadedArrays` reads a backend's data for `buffer` or `bufferGPU` and counts on three reading an uploaded attribute's `count` and its array's type alone, once the geometry has its bounding sphere; `splitTileForImagery` copies `ImageOverlayPlugin.expandVirtualChildren`, calls its `_getSplitVectors`, finds its `SPLIT_TILE_DATA`, `SPLIT_HASH`, `ORIGINAL_REFINE` and `ORIGINAL_GEOMETRIC_ERROR` symbols by description (`findSplitKeys`, null unless they are exactly those) and imports `getMeshesCartographicRange` from its sources (the split worker, `tileSplitClipping.ts`, also imports `Ellipsoid` from them and rebuilds `tiles.surface` from its `radius` when its prototype is exactly the exported `Ellipsoid`'s), and `TileSplitClipper` extends `src/three/plugins/utilities/GeometryClipper.js` (its `splitOperations`, `trianglePool` and `splitTriangle`, and reproduces `getVertexHash`, `getVertexData` and `constructMesh`); `clipTileSplitsQuickly` wraps `QuantizedMeshPlugin.parseToMesh` with a copy of its `quantized_tile_split` branch, calls its `expandChildren` and finds its `TILE_SPLIT_SOURCE_SCENE` symbol by description on a probe tile it splits once (a different branch leaves the plugin unwrapped), and `QuantizedTileClipper` extends `src/three/plugins/utilities/QuantizedMeshClipper.js` (reproduces `clipToQuadrant` and `getClippedData`, calls `adjustVertices`); terrain edits wrap `QuantizedMeshPlugin.parseToMesh` for `quantized_tile_split` (`keepTileSplitsOnSourceHeights`), call `TileBoundingVolume.setRegionData` through `tile.engineData.boundingVolume` and read `tile.internal.loadingState` (`TerrainEditTiles`)). Re-check those when bumping.

## Lint

`pnpm lint` (oxlint, type-aware, zero warnings, `.oxlintrc.json`) runs in CI. The local plugin `tools/oxlint-earthkit` enforces
the rules above that a machine can check:

- `no-private-fields`: no `#private`; `no-glsl`: no `onBeforeCompile`, `ShaderMaterial`, `RawShaderMaterial` or glsl templates.
- `no-new-in-render`: no `new` inside `useMemo` or `useState`; make the instance with `useInstance`.
- `no-abbreviations`: no `Ms`, `Deg`, `Rad`, `Lng`, `Lat`, `Pos`, `Opts`, `Cfg` or `Btn` in a name.
- `no-hardcoded-urls`: no URL string in `packages/*/src`.
- `no-dotted-compound-parts`: no `Component.Part = …`; every part is a flat export.
- `no-object-dictionaries`: a `Map`, not `object[key] = …` or `delete object[key]`, for an object declared as a dictionary.
- `comment-length`: a `//` or `/* */` comment over 3 lines, or a JSDoc description over 6 lines (`@example` and tags not counted),
  fails; put the long explanation in a skill or `SPIKE.md` and leave a one-line pointer.
- `no-filler-comments`: no "This function", "Here we", "Note that", "Simply", "Basically", "It's important", "Step 1" openings,
  no banner lines (`// -----`), no emoji.
- `no-allocation-in-hot-code`: in a function tagged `/** @hot */`, in a `useFrame` or `onBeforeRender` callback and in every worker
  task file (`*Task.ts`, `*Tasks.ts`, `*Worker.ts`), no object or array literals, spread, rest, array destructuring, closures, `bind`,
  `map`/`filter`/`reduce`/`forEach`, `Array.from`, `Object.keys`/`entries`, `new Vector3` and the other math types, template
  strings, string concatenation, `JSON.stringify`, `Math.hypot` (several times slower than a square root) or `push`. Tag every per-frame function `@hot`.

No per-file allowlist: a rule that is on holds for every file, except two React overrides the component redesign removes
(`exhaustive-deps` for the wrappers keyed on a value, `no-array-index-key` for `AttributionControl.tsx`). Fix a violation instead of disabling the rule. When a line cannot be fixed (a signature a
third-party API dictates, a dependency list keyed on a value), disable that line only with `oxlint-disable-next-line` and
the reason beside it. Add a rule or change one with a fixture in `tools/oxlint-earthkit/test/fixtures` and its expected lines in
`test/rules.test.mjs` (`pnpm test:lint-plugin`).

### Review checklist for comments

A linter cannot judge what a comment says. In every review, read each new or changed comment and ask:

1. Does it say why (a reason, a constraint, a trap, a measurement), never what the next line already says?
2. Would the code read the same without it? Then delete it.
3. Is it still true after this change (names, numbers, behaviour)?
4. Does a long explanation belong in a skill or `docs/spike/SPIKE.md`, with a one-line pointer here?
5. Is a public export's JSDoc description what a user needs (what it is for, what to pass) rather than how it works inside?

## Releases

The packages publish to npm under the `@earthkit` scope (`@earthkit/globe`, `@earthkit/draw`, …) with changesets. A
pull request that changes a published package adds one (`pnpm changeset`, or `pnpm changeset --empty` when users see no
difference: CI checks), and its text becomes the package's `CHANGELOG.md` and the release notes; see [.changeset/README.md](.changeset/README.md).
Never publish from a local machine.

`pnpm-workspace.yaml` holds the supply chain rules for dependencies: a new version waits 3 days, one published with weaker
proof of origin than before is refused, and no dependency runs a script at install. When one blocks an update, check the
package before adding an exception, and name the exact version. Pin actions to a full commit SHA, and never give a job that
runs dependencies' code `id-token: write`.

## Checks

Run before pushing. CI runs all of these on every pull request except the browser checks, which are local only, so
run them yourself when you change rendering.

```sh
pnpm format      # oxfmt, the one formatter (CI runs `pnpm format:check`); lint adds the blank lines between statements and class members
pnpm typecheck
pnpm lint        # oxlint, type-aware, zero warnings; `pnpm lint --fix` applies the safe fixes
pnpm duplication && pnpm dead-code   # jscpd and knip: fail on a finding the baselines (.jscpd-baseline.json, .knip-baseline.json) do not hold
pnpm test        # about 20 s, every package in one run (vitest.config.ts); `pnpm test:changed` runs only the unit tests the branch's changes reach
pnpm validate:skills   # the skills' frontmatter, size and links
pnpm check:examples    # every @example in the JSDoc and every example in the skills typechecks
pnpm build
pnpm dev &   # then:
xvfb-run -a node apps/playground/tests/run.mjs && node apps/playground/tests/assert-results.mjs
```

`run.mjs` runs only the browser checks a change can reach, and nothing when no change reaches any. Each check
(`labels/webgl2`, `draw/editing-globe-touch`, … 100 of them) records the source lines it ran when it last passed: in
the page, in its workers, in `run.mjs` and its check modules (`tests/checks/`) and in its assertions
(`tests/assertions/`). A check runs again only when one
of those lines changed (or the code around an inserted line ran), when a file coverage cannot see changed (fixtures,
`vite.config.ts`, `public/`, the lockfile), or when it failed last time. Comments, blank lines and types never run
anything. So a fix round reruns the one check you are fixing, not the area, and never a check that already passed
on the same code.

- `run.mjs --list` prints what would run and why, without a browser or dev server. Use it before a run.
  `run.mjs --list --all` prints every check id.
- `run.mjs labels/webgl2` runs one check, `run.mjs labels buildings` named areas (a group name expands to its
  members, `tests/areas.mjs`), whatever changed.
- `run.mjs --all` runs every check (10 to 15 minutes): to refresh the baseline, never for a fix round.
- Always run `assert-results.mjs` after `run.mjs`: `run.mjs` writes `test-results/pending-coverage.json`, and
  `assert-results.mjs` moves the checks that passed into this clone's record (`test-results/check-coverage.json`,
  newer than the committed one) and drops those that failed, so the next run skips exactly the passing ones.
- `tests/check-coverage.json.gz` is the committed starting point for fresh clones. After an `--all` run that passes,
  `assert-results.mjs --save-baseline` refreshes it; commit it only then, in its own commit.

What the selection cannot see, so a periodic `--all` run covers it: a page's popups or its own navigations
(`location.href`), a statement added at the top level of a file that had no runtime code, and Node-side state
one check leaves for the next. A check whose worker was terminated without a stand-in, or whose files were edited
during the run, keeps no record and always runs until it passes cleanly.

Do not rerun checks that passed when nothing they ran changed, and do not run whole areas or `--all` to be safe:
the selection is the safety. Name a check only when you need it to run regardless (for example a flaky result).

Outside the dev sandbox, install Playwright once with `npm i -g playwright@1.63.0 && npx playwright@1.63.0 install chromium`
and run the checks with `NODE_PATH="$(npm root -g)"` in front. The browser checks need a headed Chromium (headless drops the WebGPU device);
the sandbox cannot reach tile hosts, so they use `?fixtures`. They run on SwiftShader, a CPU
rasteriser: they prove correctness, never frame times. On a machine with a GPU (Windows included, no xvfb), set
`BROWSER_CHECKS_GPU=1` to run them on it, about four times faster. Screenshots land in `apps/playground/test-results/`.

`pnpm typecheck`, `check:examples` and the builds' type declarations run tsrs, the Oxc team's Rust port of TypeScript 7
(root `package.json`), about 20 times faster than TypeScript 6; oxlint uses its `tsrs-lint` for the type-aware rules. The
root and the apps keep TypeScript 6 for its compiler API: `check:examples`, `scripts/reference.ts`, Next.js and
editors. When a type error looks wrong, compare with `npx -p typescript@7 tsc --noEmit` in the package's folder. tsdown calls
its tsrs support experimental: when you bump tsrs or tsdown, compare `dist/**/*.d.ts` with a build on `generator: 'tsc'`.

The docs build does not typecheck. CI builds the site on a pull request only when `apps/docs`, a dependency, a package's
`package.json` or a workflow changed, and otherwise only generates its pages from the skills and doc comments
(`pnpm --filter docs generate`). The Pages workflow builds it on every push to master, before it deploys.

## Documenting exports

Every export of a package's entry points has a JSDoc description, and every function, class and component a fenced
`@example` that compiles on its own (imports from the public subpaths, `declare const` for what the app owns; mark a
fence `no-check` only when it cannot). `pnpm lint` requires both in the files listed under the JSDoc override of
`.oxlintrc.json`, and `scripts/reference.ts` fails the docs build for the entry points marked `requireDocumentation`.
An export that is not part of the entry points says `@internal` instead of an example.

## Keeping the skills current

The skills are part of the public API. When you change a public name, a default, a prop or a behaviour:

1. Update every skill that mentions it (`grep -r <name> packages/react-three-earth/skills`). Each skill
   lists the files it is derived from under `sources:` in its frontmatter.
2. Run `pnpm validate:skills` and `pnpm check:examples`: the second typechecks every TypeScript example
   against the source, so a renamed export fails here. Mark a fence `no-check` only when it cannot compile
   on its own (for example a Playwright script).
3. New features that an app developer would ask an agent about get a section in an existing skill, or a
   new `skills/<task-name>/SKILL.md` with a "Use when…" description, Setup / Core Patterns / Common
   Mistakes / Completion sections, under 500 lines. List it in the README's skills table, and keep READMEs short: what it is, a quick start, a link to the docs.
