# earthkit

[![npm](https://img.shields.io/npm/v/@earthkit/globe/beta?label=%40earthkit%2Fglobe&color=cb3837)](https://www.npmjs.com/package/@earthkit/globe)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![CI](https://github.com/Romainlg29/earthkit/actions/workflows/ci.yml/badge.svg)](https://github.com/Romainlg29/earthkit/actions/workflows/ci.yml)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)
[![license: MIT](https://img.shields.io/badge/license-MIT-green)](https://github.com/Romainlg29/earthkit/blob/master/LICENSE)

A WebGPU map engine for three.js and React Three Fiber v10: a 3D globe with streaming terrain, raster
imagery composed on the GPU, and a physically based atmosphere. Built to be extended, and built for
coding agents: it ships its own agent skills, units are in every name, and `earth.inspect()` returns
JSON.

> **Beta.** `0.1.0-beta.0` is the first beta, after eight alphas. The 3D globe, the flat map, vector map styles and the
> plugins are usable today, but APIs, defaults and behaviour may still change between `0.1.0-beta.*` releases without a
> deprecation period. Pin an exact version, read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading, and
> [open an issue](https://github.com/Romainlg29/earthkit/issues) when something breaks or feels wrong. See [SPIKE.md](docs/spike/SPIKE.md) for what was measured.

**[Read the docs](https://romainlg29.github.io/earthkit/)**, with live examples, or [try the playground](https://romainlg29.github.io/earthkit/playground/), every example in one page (needs a WebGPU browser; it also runs on phones).

![Mount Fuji with atmosphere](docs/spike/map-atmosphere-on.png)

## Features

- **WebGPU first**, with three's WebGL2 fallback, through `WebGPURenderer` and TSL node materials.
- **Terrain** from quantized-mesh tilesets (Re:Earth Terrain, Cesium World Terrain, self-hosted) or raster-dem
  elevation tiles (Terrarium, Mapbox Terrain-RGB, MapTiler Terrain), streamed by
  [3DTilesRendererJS](https://github.com/NASA-AMMOS/3DTilesRendererJS) within a memory budget.
- **Imagery** from any XYZ raster server, decoded off the main thread and composed onto terrain tiles on
  the GPU within a per-frame time budget. Layers stack and fade at no cost.
- **Atmosphere**: our own TSL port of Bruneton's precomputed scattering. Sky, sunlight, aerial perspective
  and a solar ephemeris, with lookup textures generated on the device (2 to 3 s on a desktop GPU), or loaded from a
  baked file. No network requests of its own.
- **Fast first load**: a stand-in sky, on by default, drawn from the first frame while the real one gets ready, the
  baked default sky from [`@earthkit/baked-atmosphere`](packages/baked-atmosphere), and `useEarthLoaded()` /
  `earth.whenLoaded()` to know when the first view has loaded (or suspend with `useEarthLoaded({ suspend: true })`). See
  [Fast first load](#fast-first-load).
- **No frozen frames**: what changes after the first frame compiles in the background while the map keeps moving:
  imagery layers and terrain shadings added or removed, map style layers (fills, lines, labels, 3D buildings), the
  sea, the clouds and their shadows, scattered objects, the spray, and the frame's composite when the atmosphere or
  the screen effects change. A new haze, the stand-in sky and reloading the atmosphere's textures apply live, keeping
  the sky on screen while the new textures load. Large GeoJSON goes to the worker in pieces, the clouds' noise is
  generated in a worker, and cloud coverage maps load without a main-thread stall.
- **Centimetre precision anywhere on Earth**: the scene is ECEF metres and model-view matrices are computed
  in 64-bit on the CPU.
- **Vector map styles**: MapLibre styles (vector tiles, XYZ, TileJSON, PMTiles, GeoJSON with clusters) draped on the
  terrain, with labels that collide and fade, 3D buildings from `fill-extrusion` layers, heatmaps, hillshade and colour
  relief, and `queryRenderedFeatures` with layer events.
- **3D Tiles**: photogrammetry, buildings, point clouds and Gaussian splats from any tileset or Cesium ion, lit and hazed
  with the terrain, on the globe and the flat map; the camera, picking, drawing, measuring and anchors meet them as ground.
- **Globe and flat map**: a flat 2D Web Mercator map like MapLibre's, a transition between globe and map, and MapLibre's
  camera API (`jumpTo`, `easeTo`, `flyTo`, `fitBounds`) with headless map controls.
- **Cameras**: the globe and flat map controllers are our own, and any `CameraController` plugs into `<EarthControls>`.
  [`@earthkit/controls`](packages/controls) adds walking, drone flight and orbiting a place or a moving object.
- **Anchors**: your own HTML, or three.js children, at a place on the globe and the flat map, unstyled; they sit on the
  terrain, hide behind the horizon and fade behind ridges.
- **React and vanilla are equal**: every component has a three.js class of the same name.
- **Agent-first**: [skills](#agent-skills) shipped in the package, JSON `inspect()`, errors that say the fix.

## Packages

All packages are versioned together: the same version of each works with the others.

| Package | Version | What it does |
| --- | --- | --- |
| [`@earthkit/globe`](packages/react-three-earth) | [![npm](https://img.shields.io/npm/v/@earthkit/globe/beta?label=)](https://www.npmjs.com/package/@earthkit/globe) | The engine: globe and flat map, terrain, imagery, atmosphere, map styles, markers, controls, React components |
| [`@earthkit/draw`](packages/draw) | [![npm](https://img.shields.io/npm/v/@earthkit/draw/beta?label=)](https://www.npmjs.com/package/@earthkit/draw) | Headless drawing and editing of points, lines, polygons and shapes, as GeoJSON |
| [`@earthkit/measure`](packages/measure) | [![npm](https://img.shields.io/npm/v/@earthkit/measure/beta?label=)](https://www.npmjs.com/package/@earthkit/measure) | Headless measuring: geodesic distances, areas and elevation profiles |
| [`@earthkit/geocoder`](packages/geocoder) | [![npm](https://img.shields.io/npm/v/@earthkit/geocoder/beta?label=)](https://www.npmjs.com/package/@earthkit/geocoder) | Headless place search: an accessible combobox hook, Nominatim, Photon, Pelias, MapTiler or your own GeoJSON |
| [`@earthkit/compare`](packages/compare) | [![npm](https://img.shields.io/npm/v/@earthkit/compare/beta?label=)](https://www.npmjs.com/package/@earthkit/compare) | Headless swipe comparison of two imagery layers or map styles |
| [`@earthkit/tracks`](packages/tracks) | [![npm](https://img.shields.io/npm/v/@earthkit/tracks/beta?label=)](https://www.npmjs.com/package/@earthkit/tracks) | Moving objects: ships, aircraft or players from timed positions, live or played back, with trails, by the thousand |
| [`@earthkit/data-layers`](packages/data-layers) | [![npm](https://img.shields.io/npm/v/@earthkit/data-layers/beta?label=)](https://www.npmjs.com/package/@earthkit/data-layers) | Data over the map: wind and current particles, arcs, columns, flow lines, a longitude and latitude grid |
| [`@earthkit/analysis`](packages/analysis) | [![npm](https://img.shields.io/npm/v/@earthkit/analysis/beta?label=)](https://www.npmjs.com/package/@earthkit/analysis) | Terrain analysis in the browser: viewshed, line of sight, hours of sunshine, cut and fill, contour lines |
| [`@earthkit/geotiff`](packages/geotiff) | [![npm](https://img.shields.io/npm/v/@earthkit/geotiff/beta?label=)](https://www.npmjs.com/package/@earthkit/geotiff) | GeoTIFF and COG imagery read straight from a file server or the user's disk, reprojected in a worker |
| [`@earthkit/terrain-style`](packages/terrain-style) | [![npm](https://img.shields.io/npm/v/@earthkit/terrain-style/beta?label=)](https://www.npmjs.com/package/@earthkit/terrain-style) | Stylised terrain: colour by elevation, slope and aspect with MapLibre-style expressions or presets |
| [`@earthkit/water`](packages/water) | [![npm](https://img.shields.io/npm/v/@earthkit/water/beta?label=)](https://www.npmjs.com/package/@earthkit/water) | A physically based sea: optics, FFT waves, foam, surf and shallows; and rivers that flow and lakes from map data |
| [`@earthkit/boats`](packages/boats) | [![npm](https://img.shields.io/npm/v/@earthkit/boats/beta?label=)](https://www.npmjs.com/package/@earthkit/boats) | Boats on the sea: hulls that float on the waves and make real wakes and foam trails |
| [`@earthkit/clouds`](packages/clouds) | [![npm](https://img.shields.io/npm/v/@earthkit/clouds/beta?label=)](https://www.npmjs.com/package/@earthkit/clouds) | A global cloud layer lit and hazed by the atmosphere, procedural or from your coverage data |
| [`@earthkit/scatter`](packages/scatter) | [![npm](https://img.shields.io/npm/v/@earthkit/scatter/beta?label=)](https://www.npmjs.com/package/@earthkit/scatter) | Grass and meadows, and ground scattering: forests, rocks or any instanced object placed on the terrain, with levels of detail, impostors, contact shadows, wind and GPU culling on WebGPU |
| [`@earthkit/weather`](packages/weather) | [![npm](https://img.shields.io/npm/v/@earthkit/weather/beta?label=)](https://www.npmjs.com/package/@earthkit/weather) | One weather setting (clear to storm, rain, snow, fog) driving the clouds, the sea, the haze, the fog and the rain or snow together |
| [`@earthkit/controls`](packages/controls) | [![npm](https://img.shields.io/npm/v/@earthkit/controls/beta?label=)](https://www.npmjs.com/package/@earthkit/controls) | Camera controllers: first-person walking, drone flight, orbiting a place or a moving object, and the helpers to write more |
| [`@earthkit/physics`](packages/physics) | [![npm](https://img.shields.io/npm/v/@earthkit/physics/beta?label=)](https://www.npmjs.com/package/@earthkit/physics) | Solid ground for a physics engine: the terrain around each body as colliders, edits included, with a Rapier adapter |
| [`@earthkit/postprocessing`](packages/postprocessing) | [![npm](https://img.shields.io/npm/v/@earthkit/postprocessing/beta?label=)](https://www.npmjs.com/package/@earthkit/postprocessing) | Screen effects as plugins: bloom, colour grading, vignette, and a base class for your own |
| [`@earthkit/baked-atmosphere`](packages/baked-atmosphere) | [![npm](https://img.shields.io/npm/v/@earthkit/baked-atmosphere/beta?label=)](https://www.npmjs.com/package/@earthkit/baked-atmosphere) | The default sky's lookup textures baked into a 3 MB file, so a first visit skips generating them |

Each package's README has its own quick start, and each ships [agent skills](#agent-skills).

## Install

```sh
pnpm add -E @earthkit/globe@beta three@0.187.0 @react-three/fiber@10.0.0-alpha.6 @react-three/tsl@10.0.0-alpha.6 react react-dom
```

ESM only, ES2024: the packages ship no CommonJS and no polyfills, so use a bundler that handles ES modules and
target ES2024 or newer.

three is pinned to r187 and React Three Fiber to v10. Vanilla three.js only needs `@earthkit/globe`
and `three@0.187.0`.

The `beta` tag installs the latest beta, and `-E` saves its exact version (`"@earthkit/globe": "0.1.0-beta.0"`)
rather than a range: APIs can still change between betas. Keep every `@earthkit/*` package on the same version.

## Quick start (React Three Fiber)

```tsx
import { Canvas, useThree } from '@react-three/fiber'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import { setCameraView } from '@earthkit/globe'
import { Atmosphere, AttributionControl, Earth, EarthProvider, EarthControls, Imagery, QuantizedMeshSource, RasterTileSource, Terrain, RenderPipeline } from '@earthkit/globe/react'
import { useLayoutEffect } from 'react'

/** Starts the camera over Mount Fuji. R3F's default camera sits at the centre of the Earth. */
function InitialView() {
  const camera = useThree(state => state.camera)
  useLayoutEffect(() => {
    setCameraView(camera, { center: [138.7274, 35.3606, 2000], distanceMeters: 60_000, headingDegrees: -40, pitchDegrees: -25 })
  }, [camera])
  return null
}

export function App() {
  return (
    <EarthProvider date={new Date('2026-11-22T07:00:00Z')}>
      <Canvas renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }} camera={{ near: 1, far: 1e8 }} dpr={[1, 2]}>
        <Earth>
          <InitialView />
          <Terrain>
            <QuantizedMeshSource url="https://terrain.reearth.land/cesium-mesh/ellipsoid/" attribution="Terrain: Re:Earth Terrain, Mapterhorn" />
          </Terrain>
          <Imagery>
            <RasterTileSource
              url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
              attribution='© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            />
          </Imagery>
          <RenderPipeline>
            <Atmosphere />
          </RenderPipeline>
          <EarthControls />
          <AttributionControl style={{ position: 'absolute', right: 0, bottom: 0, background: '#fffc' }} />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

The canvas needs a sized parent (`html, body, #root { height: 100%; margin: 0 }`). Every source takes an `attribution`, and `<AttributionControl />` renders them all as unstyled HTML (compact on small screens; place it with a `style` or `className`, the library ships no CSS); tile providers such as OpenStreetMap require visible credit.

## Quick start (vanilla three.js)

```ts
import { AgXToneMapping, PerspectiveCamera, Scene, Timer } from 'three'
import { pass } from 'three/tsl'
import { RenderPipeline, WebGPURenderer } from 'three/webgpu'
import { Atmosphere, Earth, EarthViewControls, Imagery, QuantizedMeshSource, RasterTileSource, Terrain, setCameraView } from '@earthkit/globe'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'

const renderer = new WebGPURenderer({ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() })
renderer.setSize(innerWidth, innerHeight)
document.body.append(renderer.domElement)
await renderer.init()

const scene = new Scene()
const camera = new PerspectiveCamera(60, innerWidth / innerHeight, 1, 1e8)
setCameraView(camera, { center: [138.7274, 35.3606], distanceMeters: 60_000, pitchDegrees: -25 })

const earth = new Earth()
earth.connect(renderer) // 64-bit model-view matrices
scene.add(earth)

const terrain = new Terrain({ sources: [new QuantizedMeshSource({ url: 'https://terrain.reearth.land/cesium-mesh/ellipsoid/' })] })
earth.setTerrain(terrain)
earth.addImagery(new Imagery({ sources: [new RasterTileSource({ url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png' })] }))

const atmosphere = new Atmosphere()
atmosphere.install(renderer)
earth.setAtmosphere(atmosphere)
renderer.toneMapping = AgXToneMapping
renderer.toneMappingExposure = 10
const scenePass = pass(scene, camera)
const pipeline = new RenderPipeline(renderer)
pipeline.outputNode = atmosphere.createAerialPerspective(scenePass.getTextureNode('output'), scenePass.getTextureNode('depth'), camera)

// Pan, zoom and turn on the globe and the flat map, with the keyboard, touch and box zoom.
const controls = new EarthViewControls(earth)
controls.setCamera(camera)
controls.attach(renderer.domElement)

const timer = new Timer()
renderer.setAnimationLoop(() => {
  timer.update()
  controls.update(timer.getDelta())
  earth.update(camera, renderer) // load tiles, aim the sun
  pipeline.render()
})
```

## Fast first load

Out of the box, the atmosphere generates its lookup textures on the device the first time (then caches them in
IndexedDB). Meanwhile a stand-in sky shows from the first frame, then fades into the real one. Two more pieces make
the first visit look finished sooner:

```tsx
import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { Atmosphere, useEarthLoaded, RenderPipeline } from '@earthkit/globe/react'
import { useEffect } from 'react'

/** Removes the page's splash once terrain, imagery, the sky, the plugins and the shaders are ready. */
function HideSplashWhenLoaded() {
  const loaded = useEarthLoaded()
  useEffect(() => {
    if (loaded) document.getElementById('splash')?.remove()
  }, [loaded])
  return null
}

/** Place inside <Earth>. */
export function FastFirstLoad() {
  return (
    <>
      <RenderPipeline>
        <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl} />
      </RenderPipeline>
      <HideSplashWhenLoaded />
    </>
  )
}
```

- `precomputedTextures` loads the default sky's textures from a 3 MB file instead of generating them. The file in
  `@earthkit/baked-atmosphere` serves the default parameters only; for others, write your own with
  `atmosphere.exportTextures()`.
- The stand-in sky is an approximate sky and haze, computed on the CPU in a few milliseconds. It is on by default;
  `standInSky={false}` (or `new Atmosphere({ standInSky: false })`) turns it off, and the sky then appears once its
  textures are ready.
- `useEarthLoaded()` turns true once the first view has loaded; `useEarthLoaded({ suspend: true })` suspends instead,
  for a `<Suspense>` placed inside `<Earth>`. In vanilla, `await earth.whenLoaded()`.

## Tips

- **Terrarium and the sea**: Terrarium on AWS stops holding the seafloor past zoom 10 near most coasts, so
  `@earthkit/water`'s shallows would turn to deep water as the camera comes close. Keep them with
  `<RasterDemSource encoding="terrarium" flattenBelowSeaLevel seafloorMaximumZoom={10} …>`.
- **Clouds and the time of day**: `@earthkit/clouds`' wind follows the earth's date, so scrubbing the time of day moves the
  clouds as far as the wind would carry them, and back again. `windFollowsDate={false}` drifts them by frame time
  only.
- **Your own camera**: `<EarthControls globe={controller}>` takes any `CameraController`, such as the walking, flying
  and orbiting ones from `@earthkit/controls` (`useCameraController` builds one per `<Earth>`).

## API at a glance

| React (`@earthkit/globe/react`) | Vanilla (`@earthkit/globe`) | Role |
| --- | --- | --- |
| `<EarthProvider date>` | `new Earth({ date })`, `connect`, `update`, `inspect` | root; ECEF metres; drives the sun |
| `<Terrain exaggeration errorTargetPixels memoryBudgetBytes material …>` | `new Terrain({ sources, … })` | the ground, one terrain source; `exaggeration` scales heights |
| `<QuantizedMeshSource url attribution>` | `new QuantizedMeshSource({ url, attribution })` | quantized-mesh terrain |
| `<RasterDemSource url encoding flattenBelowSeaLevel seafloorMaximumZoom attribution>` | `new RasterDemSource({ url, encoding, … })` | terrain from raster-dem tiles (Terrarium, Terrain-RGB) |
| `<Imagery opacity>` | `new Imagery({ sources, opacity })` | a raster layer; layers stack |
| `<RasterTileSource url levels tileDimensionPixels projection attribution>` | `new RasterTileSource({ … })` | XYZ raster tiles |
| `<Tileset url position errorTargetPixels ground …>` | `new Tileset({ url, … })`, `earth.addTileset(tileset)`, `earth.pickTileset(screen)` | a 3D Tiles layer |
| `<Atmosphere exposure initialParameters initialPrecomputedTextures>` with `<AtmosphereStars>`, `<AtmosphereHeightFog>`, `<AtmosphereObjectShadows>`, `<AtmosphereLightShafts>`, `<AtmosphereAerialPerspectiveVolume>`, `<AtmosphereStandInSky>`; `useAtmosphere(selector)` | `new Atmosphere({ parameters, precomputedTextures, standInSky })`, `install`, `createAerialPerspective`, `exportTextures` | sky, sun, haze; baked textures; features are children |
| `<EarthControls enableDamping globe flatMap>` with `EarthControlsKeyboard`, `EarthControlsBoxZoom`, `EarthControlsDoubleClickZoom`, `EarthControlsCooperativeGestures` inside; `useEarthControls(selector)` | `new EarthViewControls(earth, { globe, flatMap })`, `GlobeController`, `FlatMapController`, `PointerCameraController` | pan, zoom, turn; bring your own `CameraController` |
| `<AttributionControl className compact customAttribution>`, `useAttributionControl()` | `new AttributionControl({ earth, container, compact })` (`getState`, `subscribe`), `appendAttribution`, `earth.getAttributions()` | credit line, unstyled, compact on small screens |
| `<AnchorHtml position>`, `<Anchor position>`, `useAnchorDrag()` | `new AnchorHtml({ element, position })`, `anchorHtml.addTo(earth, container)`, `earth.createAnchor(position)` | your HTML or three.js objects at a place; unstyled, drag with a hook |
| `useEarth`, `useEarthView`, `useEarthFrame`, `useEarthLoaded` | `earth.whenLoaded()`, `earth.loaded` | hooks; when the first view has loaded |
| | `setCameraView`, `toCartesian`, `AtmosphereParameters` | helpers |

Units are SI and spelled out in names: `heightMeters`, `memoryBudgetBytes`,
`imageryCompositionBudgetMilliseconds`, `longitudeDegrees`.

## Inspect

```ts
earth.inspect()
// {
//   date: '2026-11-22T07:00:00.000Z',
//   terrain: { url, tilesLoaded, tilesVisible, tilesDownloading, tilesParsing, memoryUsedBytes, memoryBudgetBytes,
//              imageryTilesComposited, imageryMainThreadMilliseconds, imageryCompositionsPending, … },
//   imageryLayers: 1,
//   atmosphere: { ready: true, generationTimeMilliseconds: 812 },
// }
```

Plain JSON, cheap to poll: for HUDs, devtools, tests and agents.

## Agent skills

The package ships [Agent Skills](https://agentskills.io) in [`packages/react-three-earth/skills/`](packages/react-three-earth/skills/), versioned with the code and
validated in CI (every TypeScript example is typechecked against the source). Wire them into your agent
(`AGENTS.md`, `CLAUDE.md`, Cursor rules…) with [TanStack Intent](https://github.com/TanStack/intent):

```sh
npx @tanstack/intent@latest install          # once per project
npx @tanstack/intent@latest list             # see the skills of installed packages
npx @tanstack/intent@latest load @earthkit/globe#getting-started
```

| Skill | Use when |
| --- | --- |
| `getting-started` | building a globe from scratch, in React or vanilla |
| `coordinates-and-units` | placing objects or the camera at a longitude, latitude and height |
| `camera-and-events` | MapLibre-style centre and zoom, `jumpTo`, `easeTo` / `flyTo` / `fitBounds`, padding, bounds, project / unproject, clicks with their position, `initialView`, URL hash, events |
| `anchors` | HTML and three.js children at a place, popups the app draws, draggable pins, terrain and horizon occlusion |
| `map-controls` | headless hooks for zoom buttons, compass, scale bar, geolocate, fullscreen, 2D / 3D toggle; translated labels, phone use, keyboard and screen readers |
| `terrain-and-imagery-sources` | choosing terrain (quantized-mesh, raster-dem) and imagery providers, stacking layers, custom sources |
| `edit-terrain` | flattening a runway or a pad into a hillside, raising and lowering ground with a brush |
| `map-styles` | MapLibre vector styles: sources, fonts, sprite patterns, `addImage`, GeoJSON and clusters, `invalidate` after data changes |
| `map-labels` | labels facing the viewer or on the ground, collision, priorities, fades, reading labels in tests |
| `3d-buildings` | 3D buildings from `fill-extrusion` layers: heights, colours, standing on terrain, the flat map |
| `cities-at-night` | lit windows on 3D buildings, city lights imagery and glowing streets on the night side |
| `3d-tiles` | 3D Tiles tilesets: photogrammetry, buildings, point clouds, Gaussian splats, Cesium ion, picking features, placement |
| `heatmap-layers` | point density as a MapLibre heatmap: weight, radius, intensity, colour ramp, heat to points by zoom |
| `satellite-and-relief-styles` | satellite imagery, hillshade and colour relief in a MapLibre style (`raster`, `raster-dem`) |
| `query-features-and-layer-events` | `queryRenderedFeatures`, `querySourceFeatures`, layer click / enter / leave events, cursor, hover feature-state |
| `flat-map-2d` | a flat 2D map (Web Mercator, like MapLibre) and the globe-to-map transition |
| `atmosphere-and-sun` | sky, time of day, exposure, haze, custom post-processing |
| `react-hooks-and-frame-loop` | Earth state in React UI, per-frame code, scheduler order, `frameloop="demand"` |
| `customize-terrain-shading` | custom terrain materials and TSL effects, colouring by elevation, slope and aspect |
| `write-a-plugin` | extending the library with plugins: `createPluginStore` providers, objects that follow the 2D morph, raymarched SDF shapes, custom style layer types, render passes, draped layers |
| `inspect-and-debug` | blank or black globe, missing tiles, performance budgets, browser tests |

The tracks package, `@earthkit/tracks`, ships its own skill:

| Skill | Use when |
| --- | --- |
| `show-moving-objects` | ships, aircraft or players moving from live or recorded positions: playback, trails, following, picking |

The data layers package, `@earthkit/data-layers`, ships its own skills:

| Skill | Use when |
| --- | --- |
| `draw-data-layers` | arcs between places, columns as tall as a value, lines with pulses, a longitude and latitude grid |
| `show-wind-and-currents` | wind or ocean currents as particles, from a grid, a picture or a formula |

The analysis package, `@earthkit/analysis`, ships its own skill:

| Skill | Use when |
| --- | --- |
| `analyse-terrain` | what is in view from a place, line of sight, hours of sunshine, cut and fill, contour lines |

The GeoTIFF package, `@earthkit/geotiff`, ships its own skill:

| Skill | Use when |
| --- | --- |
| `show-geotiff-imagery` | a GeoTIFF or COG file as imagery: orthophotos, satellite scenes, rasters coloured by value |

The terrain style package, `@earthkit/terrain-style`, ships its own skill:

| Skill | Use when |
| --- | --- |
| `style-terrain` | a stylised globe with no imagery: colouring the ground by elevation, slope and aspect with expressions or presets, legends |

The water package, `@earthkit/water`, ships its own skills:

| Skill | Use when |
| --- | --- |
| `water` | a sea that looks real or like a map: colour from the water's optics, gloss and whitecaps from the wind, shallow water, presets |
| `rivers-and-lakes` | rivers that flow and lakes from GeoJSON or vector tiles: direction, speed, silt, rapids, reading the current |

The boats package, `@earthkit/boats`, ships its own skill:

| Skill | Use when |
| --- | --- |
| `boats` | boats or ships on the sea: hulls that float, move on their own or follow a track, and make a Kelvin wake, a foam trail and a breaking bow wave |

The clouds package, `@earthkit/clouds`, ships its own skill:

| Skill | Use when |
| --- | --- |
| `clouds` | clouds over the globe, procedural or from a coverage image or tiles: coverage, height, thickness, wind, lit by the atmosphere's sun and hazed |

The scatter package, `@earthkit/scatter`, ships its own skills:

| Skill | Use when |
| --- | --- |
| `scatter` | many copies of your object on the terrain (forests, rocks): placed by slope, elevation and patches with no data, seeded, thinned with distance |
| `scatter-rendering` | scattered objects that should cost less or look better afar: levels of detail with a dithered crossfade, octahedral impostors, a ground tint to the horizon, contact shadows, wind sway, a foliage material |
| `grass` | grass and meadows: blades around the camera, a shaded meadow to the horizon, wind, only inside a map's meadows |
| `scatter-objects` | reading scattered objects back: objects near a point, tile placed and removed events, a random number per object in materials |

The weather package, `@earthkit/weather`, ships its own skill:

| Skill | Use when |
| --- | --- |
| `weather` | one weather setting (clear, fair, hazy, overcast, storm, rain, snow, foggy) driving the clouds, the sea's wind and foam, the atmosphere's haze and fog, and the rain or snow together |

The postprocessing package, `@earthkit/postprocessing`, ships its own skill:

| Skill | Use when |
| --- | --- |
| `add-screen-effects` | bloom, colour grading, a vignette, or a full-screen effect of your own added and removed at runtime |

The controls package, `@earthkit/controls`, ships its own skill:

| Skill | Use when |
| --- | --- |
| `custom-camera-controller` | a first-person, drone or orbiting camera (following a moving object), from keys, mouse or gamepad, switching cameras, or a camera controller of your own |

The physics package, `@earthkit/physics`, ships its own skill:

| Skill | Use when |
| --- | --- |
| `ground-collision` | cars, characters or crates that stand on the terrain with Rapier or another physics engine |

The baked atmosphere package, `@earthkit/baked-atmosphere`, ships its own skill:

| Skill | Use when |
| --- | --- |
| `use-baked-atmosphere` | the default sky should show on a first visit without generating its lookup textures |

Without Intent, point your agent at `node_modules/@earthkit/globe/skills/<name>/SKILL.md`.

## Inspiration

These projects set the bar for how earthkit should look, and their techniques guide its rendering work.
earthkit ships none of their code.

- [tailfin](https://github.com/felixpy/tailfin) by Felix Yang: a WebGPU flight simulator in the browser, with relit
  satellite imagery, terrain shadows, volumetric clouds and filmic tone mapping.
- [lightweightvk_ai](https://github.com/corporateshark/lightweightvk_ai) by Sergey Kosarevsky: Vulkan samples, including
  an eroded landscape with GPU trees and grass, mountain shadows, skylight on spherical harmonics and volumetric clouds.
- [SmartImposter-WebGPU](https://github.com/SamG-Coder/SmartImposter-WebGPU) by SamG-Coder: forests of millions of trees
  in WebGPU, drawn in bands by distance, from meshes to impostors to points.
- [Cloud Lab](https://github.com/lovisdotio/cloud-lab) by Lovis Odin: a real-time volumetric cloud renderer with a lighting cache,
  several scattering orders, and cloud forms kept apart from their lighting.
- [Volumetric Cloud](https://github.com/shuya-tamaru/volmetric_cloud) by shuya-tamaru: a sea of clouds in three.js,
  with temporal accumulation reprojected by the wind.

## Contributing

Contributions are welcome, from people and from coding agents alike. Every pull request is reviewed before it is
merged. Read [CONTRIBUTING.md](CONTRIBUTING.md) for how to set up, run the checks and add a changeset, and
[AGENTS.md](AGENTS.md) for the repository's layout and rules. Bugs and ideas go in
[issues](https://github.com/Romainlg29/earthkit/issues).

```sh
pnpm install
pnpm dev          # playground on http://localhost:5173 (?fixtures for offline synthetic tiles)
pnpm typecheck
pnpm test         # unit tests (vitest); pnpm test:changed runs only those your branch reaches
pnpm build
```

## License

MIT. Third-party code and dependencies are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
