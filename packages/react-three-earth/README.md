# @earthkit/globe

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
> [open an issue](https://github.com/Romainlg29/earthkit/issues) when something breaks or feels wrong. See [SPIKE.md](https://github.com/Romainlg29/earthkit/blob/master/docs/spike/SPIKE.md) for what was measured.

**[Read the docs](https://romainlg29.github.io/earthkit/)**, with live examples, or [try the playground](https://romainlg29.github.io/earthkit/playground/) (needs a WebGPU browser; it also runs on phones).

![Mount Fuji with atmosphere](https://raw.githubusercontent.com/Romainlg29/earthkit/master/docs/spike/map-atmosphere-on.png)

## Features

- **WebGPU first**, with three's WebGL2 fallback, through `WebGPURenderer` and TSL node materials.
- **Terrain** from quantized-mesh tilesets (Re:Earth Terrain, Cesium World Terrain, self-hosted) or raster-dem
  elevation tiles (Terrarium, Mapbox Terrain-RGB, MapTiler Terrain), streamed by
  [3DTilesRendererJS](https://github.com/NASA-AMMOS/3DTilesRendererJS) within a memory budget.
- **Imagery** from any XYZ raster server, decoded off the main thread and composed onto terrain tiles on
  the GPU within a per-frame time budget. Layers stack and fade at no cost.
- **Atmosphere**: our own TSL port of Bruneton's precomputed scattering. Sky, sunlight, aerial perspective
  and a solar ephemeris, with lookup textures generated on the device. No network requests.
- **Centimetre precision anywhere on Earth**: the scene is ECEF metres and model-view matrices are computed
  in 64-bit on the CPU.
- **Vector map styles**: MapLibre styles (vector tiles, XYZ, TileJSON, PMTiles, GeoJSON with clusters) draped on the
  terrain, with labels that collide and fade, 3D buildings from `fill-extrusion` layers, heatmaps, hillshade and colour
  relief, and `queryRenderedFeatures` with layer events.
- **Globe and flat map**: a flat 2D Web Mercator map like MapLibre's, a transition between globe and map, and MapLibre's
  camera API (`jumpTo`, `easeTo`, `flyTo`, `fitBounds`) with headless map controls.
- **Anchors**: your own HTML, or three.js children, at a place on the globe and the flat map, unstyled; they sit on the
  terrain, hide behind the horizon and fade behind ridges.
- **React and vanilla are equal**: every component has a three.js class of the same name.
- **Agent-first**: [skills](#agent-skills) shipped in the package, JSON `inspect()`, errors that say the fix.

## Install

```sh
pnpm add -E @earthkit/globe@beta three@0.187.0 @react-three/fiber@10.0.0-alpha.6 @react-three/tsl@10.0.0-alpha.6 react react-dom
```

three is pinned to r187 and React Three Fiber to v10. Vanilla three.js only needs `@earthkit/globe`
and `three@0.187.0`.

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

## API at a glance

| React (`@earthkit/globe/react`) | Vanilla (`@earthkit/globe`) | Role |
| --- | --- | --- |
| `<EarthProvider date>` | `new Earth({ date })`, `connect`, `update`, `inspect` | root; ECEF metres; drives the sun |
| `<Terrain exaggeration errorTargetPixels memoryBudgetBytes material …>` | `new Terrain({ sources, … })` | the ground, one terrain source; `exaggeration` scales heights |
| `<QuantizedMeshSource url attribution>` | `new QuantizedMeshSource({ url, attribution })` | quantized-mesh terrain |
| `<RasterDemSource url encoding attribution>` | `new RasterDemSource({ url, encoding, attribution })` | terrain from raster-dem tiles (Terrarium, Terrain-RGB) |
| `<Imagery opacity>` | `new Imagery({ sources, opacity })` | a raster layer; layers stack |
| `<RasterTileSource url levels tileDimensionPixels projection attribution>` | `new RasterTileSource({ … })` | XYZ raster tiles |
| `<Atmosphere exposure initialParameters>` with the `Atmosphere*` parts; `useAtmosphere(selector)` | `new Atmosphere({ parameters })`, `install`, `createAerialPerspective` | sky, sun, haze; features are children |
| `<EarthControls enableDamping globe flatMap>` with `EarthControlsKeyboard`, `EarthControlsBoxZoom`, `EarthControlsDoubleClickZoom`, `EarthControlsCooperativeGestures` inside; `useEarthControls(selector)` | `new EarthViewControls(earth, { globe, flatMap })`, `GlobeController`, `FlatMapController`, `PointerCameraController` | pan, zoom, turn; bring your own `CameraController` |
| `<AttributionControl className compact customAttribution>`, `useAttributionControl()` | `new AttributionControl({ earth, container, compact })` (`getState`, `subscribe`), `appendAttribution`, `earth.getAttributions()` | credit line, unstyled, compact on small screens |
| `<AnchorHtml position>`, `<Anchor position>`, `useAnchorDrag()` | `new AnchorHtml({ element, position })`, `anchorHtml.addTo(earth, container)`, `earth.createAnchor(position)` | your HTML or three.js objects at a place; unstyled, drag with a hook |
| `useEarth`, `useEarthView`, `useEarthFrame`, `useStore` | | hooks, read with selectors |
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

The package ships [Agent Skills](https://agentskills.io) in `skills/`, versioned with the code and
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
| `camera-and-events` | MapLibre-style centre and zoom, `jumpTo`, bounds, project / unproject, `load` / `idle` / `move` events |
| `anchors` | HTML and three.js children at a place, popups the app draws, draggable pins, terrain and horizon occlusion |
| `terrain-and-imagery-sources` | choosing terrain (quantized-mesh, raster-dem) and imagery providers, stacking layers, custom sources |
| `edit-terrain` | flattening a runway or a pad into a hillside, raising and lowering ground with a brush, the same heights in a worker or on a server |
| `map-styles` | MapLibre vector styles and PMTiles with `MapStyleSource`, GeoJSON and clusters with `GeoJsonSource`, redrawing changed tiles with `invalidate` |
| `atmosphere-and-sun` | sky, time of day, exposure, haze, custom post-processing |
| `react-hooks-and-frame-loop` | Earth state in React UI, per-frame code, scheduler order, `frameloop="demand"` |
| `customize-terrain-shading` | custom terrain materials and TSL effects, colouring by elevation, slope and aspect |
| `inspect-and-debug` | blank or black globe, missing tiles, performance budgets, browser tests |
| `write-a-plugin` | extending the map: style layer types, render passes, draped layers, 3D objects, taking presses from the controls |

The drawing package, `@earthkit/draw`, ships its own skills:

| Skill | Use when |
| --- | --- |
| `draw-features` | drawing points, lines, polygons and solids as GeoJSON with a headless toolbar; selecting, the gizmo |
| `edit-shapes` | Blender-style edit mode: dragging vertices, edges and faces, pushing and pulling a face, extruding |
| `edit-geojson-sources` | editing a `GeoJsonSource` in place with the draw plugin: no second copy, edits written back on release |

The comparison package, `@earthkit/compare`, ships its own:

| Skill | Use when |
| --- | --- |
| `compare-maps` | two imagery layers or map styles on either side of a swipe slider (before and after, streets and satellite) |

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

Without Intent, point your agent at `node_modules/@earthkit/globe/skills/<name>/SKILL.md`.

## License

MIT. Third-party code and dependencies are listed in
[THIRD_PARTY_NOTICES.md](https://github.com/Romainlg29/earthkit/blob/master/THIRD_PARTY_NOTICES.md).
