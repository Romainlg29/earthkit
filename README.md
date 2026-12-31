# earthkit

[![The earthkit trailer: from orbit to Mont Blanc, wind, boats, clouds, New York at dusk and flights over Europe](docs/trailer.webp)](https://romainlg29.github.io/earthkit/trailer.mp4)

**[Watch the full trailer](https://romainlg29.github.io/earthkit/trailer.mp4)** (48 s, with sound). <sub>Imagery: [Sentinel-2 cloudless](https://s2maps.eu) by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2016 & 2017). Map data: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, OpenFreeMap, OpenMapTiles. Terrain: Re:Earth Terrain, Mapterhorn, Mapzen Terrain Tiles on AWS. Flights, wind and clouds are simulated.</sub>

[![npm](https://img.shields.io/npm/v/@earthkit/globe?label=%40earthkit%2Fglobe&color=cb3837)](https://www.npmjs.com/package/@earthkit/globe)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![CI](https://github.com/Romainlg29/earthkit/actions/workflows/ci.yml/badge.svg)](https://github.com/Romainlg29/earthkit/actions/workflows/ci.yml)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)
[![license: MIT](https://img.shields.io/badge/license-MIT-green)](https://github.com/Romainlg29/earthkit/blob/master/LICENSE)

A WebGPU map engine for three.js and React Three Fiber v10: a 3D globe with streaming terrain, raster
imagery composed on the GPU, and a physically based atmosphere. Built to be extended, and built for
coding agents: it ships its own agent skills, units are in every name, and `earth.inspect()` returns
JSON.

> **Beta.** Usable today, but APIs, defaults and behaviour can still change between `0.1.0-beta.*` releases. Pin an exact
> version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading.

**[Read the docs](https://romainlg29.github.io/earthkit/)**, with live examples, or [try the playground](https://romainlg29.github.io/earthkit/playground/), every example in one page (needs a WebGPU browser; it also runs on phones).

## Features

- **Terrain and imagery**: quantized-mesh or raster elevation tiles, streamed within a memory budget, with stacked raster
  layers composed on the GPU. Flatten or raise the ground with terrain edits.
- **Atmosphere**: physically based sky, sun, Moon, stars and haze for any date, with shadows from buildings and models. Computed
  on the device.
- **3D Tiles**: photogrammetry, buildings, point clouds and Gaussian splats, lit and hazed with the terrain, from any tileset or
  Cesium ion.
- **Vector map styles**: MapLibre styles on the terrain, with labels, 3D buildings, heatmaps, hillshade, feature queries and
  layer events.
- **Globe and flat map**: one map, a 2D Web Mercator view, the transition between them, and MapLibre's camera API.
- **Your content**: HTML or three.js objects anchored to a place, with centimetre precision anywhere on Earth.
- **Smooth**: tiles decode in workers and shaders compile in the background, so adding a layer does not freeze a frame.
- **WebGPU first**, with a WebGL 2 fallback, and it runs on phones.
- **React and vanilla are equal**: every component has a three.js class of the same name.
- **Made for coding agents**: [skills](#agent-skills) in every package, `earth.inspect()` as JSON, errors that say the fix.

## Packages

All packages share one version: keep every `@earthkit/*` package on the same one.

| Package | Version | What it does |
| --- | --- | --- |
| [`@earthkit/globe`](packages/react-three-earth) | [![npm](https://img.shields.io/npm/v/@earthkit/globe?label=)](https://www.npmjs.com/package/@earthkit/globe) | The engine: globe and flat map, terrain, imagery, atmosphere, map styles, markers, controls, React components |
| [`@earthkit/draw`](packages/draw) | [![npm](https://img.shields.io/npm/v/@earthkit/draw?label=)](https://www.npmjs.com/package/@earthkit/draw) | Headless drawing and editing of points, lines, polygons and shapes, as GeoJSON |
| [`@earthkit/measure`](packages/measure) | [![npm](https://img.shields.io/npm/v/@earthkit/measure?label=)](https://www.npmjs.com/package/@earthkit/measure) | Headless measuring: geodesic distances, areas and elevation profiles |
| [`@earthkit/geocoder`](packages/geocoder) | [![npm](https://img.shields.io/npm/v/@earthkit/geocoder?label=)](https://www.npmjs.com/package/@earthkit/geocoder) | Headless place search: an accessible combobox hook, Nominatim, Photon, Pelias, MapTiler or your own GeoJSON |
| [`@earthkit/compare`](packages/compare) | [![npm](https://img.shields.io/npm/v/@earthkit/compare?label=)](https://www.npmjs.com/package/@earthkit/compare) | Headless swipe comparison of two imagery layers or map styles |
| [`@earthkit/tracks`](packages/tracks) | [![npm](https://img.shields.io/npm/v/@earthkit/tracks?label=)](https://www.npmjs.com/package/@earthkit/tracks) | Moving objects: ships, aircraft or players from timed positions, live or played back, with trails, by the thousand |
| [`@earthkit/data-layers`](packages/data-layers) | [![npm](https://img.shields.io/npm/v/@earthkit/data-layers?label=)](https://www.npmjs.com/package/@earthkit/data-layers) | Data over the map: wind and current particles, arcs, columns, flow lines, a longitude and latitude grid |
| [`@earthkit/analysis`](packages/analysis) | [![npm](https://img.shields.io/npm/v/@earthkit/analysis?label=)](https://www.npmjs.com/package/@earthkit/analysis) | Terrain analysis in the browser: viewshed, line of sight, hours of sunshine, cut and fill, contour lines |
| [`@earthkit/formats`](packages/formats) | [![npm](https://img.shields.io/npm/v/@earthkit/formats?label=)](https://www.npmjs.com/package/@earthkit/formats) | Read and write GeoJSON and newline-delimited GeoJSON in the browser, as objects or as the map's binary tables |
| [`@earthkit/geotiff`](packages/geotiff) | [![npm](https://img.shields.io/npm/v/@earthkit/geotiff?label=)](https://www.npmjs.com/package/@earthkit/geotiff) | GeoTIFF and COG imagery read straight from a file server or the user's disk, reprojected in a worker |
| [`@earthkit/terrain-style`](packages/terrain-style) | [![npm](https://img.shields.io/npm/v/@earthkit/terrain-style?label=)](https://www.npmjs.com/package/@earthkit/terrain-style) | Stylised terrain: colour by elevation, slope and aspect with MapLibre-style expressions or presets |
| [`@earthkit/water`](packages/water) | [![npm](https://img.shields.io/npm/v/@earthkit/water?label=)](https://www.npmjs.com/package/@earthkit/water) | A physically based sea: optics, FFT waves, foam, surf and shallows; and rivers that flow and lakes from map data |
| [`@earthkit/boats`](packages/boats) | [![npm](https://img.shields.io/npm/v/@earthkit/boats?label=)](https://www.npmjs.com/package/@earthkit/boats) | Boats on the sea: hulls that float on the waves and make real wakes and foam trails |
| [`@earthkit/clouds`](packages/clouds) | [![npm](https://img.shields.io/npm/v/@earthkit/clouds?label=)](https://www.npmjs.com/package/@earthkit/clouds) | A global cloud layer lit and hazed by the atmosphere, procedural or from your coverage data |
| [`@earthkit/scatter`](packages/scatter) | [![npm](https://img.shields.io/npm/v/@earthkit/scatter?label=)](https://www.npmjs.com/package/@earthkit/scatter) | Grass and meadows, and ground scattering: forests, rocks or any instanced object placed on the terrain, with levels of detail, impostors, contact shadows, wind and GPU culling on WebGPU |
| [`@earthkit/weather`](packages/weather) | [![npm](https://img.shields.io/npm/v/@earthkit/weather?label=)](https://www.npmjs.com/package/@earthkit/weather) | One weather setting (clear to storm, rain, snow, fog) driving the clouds, the sea, the haze, the fog and the rain or snow together |
| [`@earthkit/controls`](packages/controls) | [![npm](https://img.shields.io/npm/v/@earthkit/controls?label=)](https://www.npmjs.com/package/@earthkit/controls) | Camera controllers: first-person walking, drone flight, orbiting a place or a moving object, and the helpers to write more |
| [`@earthkit/physics`](packages/physics) | [![npm](https://img.shields.io/npm/v/@earthkit/physics?label=)](https://www.npmjs.com/package/@earthkit/physics) | Solid ground for a physics engine: the terrain around each body as colliders, edits included, with a Rapier adapter |
| [`@earthkit/stars`](packages/stars) | [![npm](https://img.shields.io/npm/v/@earthkit/stars?label=)](https://www.npmjs.com/package/@earthkit/stars) | The real night sky: a catalogue's stars at their apparent places of date, in their colours, or a made-up sky |
| [`@earthkit/moon`](packages/moon) | [![npm](https://img.shields.io/npm/v/@earthkit/moon?label=)](https://www.npmjs.com/package/@earthkit/moon) | The real Moon: its place to a few arcseconds, its libration, a map of its surface and earthshine |
| [`@earthkit/postprocessing`](packages/postprocessing) | [![npm](https://img.shields.io/npm/v/@earthkit/postprocessing?label=)](https://www.npmjs.com/package/@earthkit/postprocessing) | Screen effects as plugins: bloom, colour grading, vignette, and a base class for your own |
| [`@earthkit/baked-atmosphere`](packages/baked-atmosphere) | [![npm](https://img.shields.io/npm/v/@earthkit/baked-atmosphere?label=)](https://www.npmjs.com/package/@earthkit/baked-atmosphere) | The default sky's lookup textures baked into a 3 MB file, so a first visit skips generating them |

## Install

```sh
pnpm add -E @earthkit/globe three@0.187.0 @react-three/fiber@10.0.0-alpha.6 @react-three/tsl@10.0.0-alpha.6 react react-dom
```

- three is pinned to r187 and React Three Fiber to v10. Vanilla three.js needs only `@earthkit/globe` and `three@0.187.0`.
- ES modules only, ES2024: use a bundler.
- `-E` saves the exact beta version rather than a range.

## Quick start

```tsx
import { Canvas } from '@react-three/fiber'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import { Atmosphere, AtmosphereStandInSky, AttributionControl, Earth, EarthProvider, EarthControls, Imagery, QuantizedMeshSource, RasterTileSource, Terrain, RenderPipeline } from '@earthkit/globe/react'

export function App() {
  return (
    <EarthProvider
      date={new Date('2026-11-22T07:00:00Z')}
      initialView={{ center: [138.7274, 35.3606], zoom: 11, headingDegrees: -40, pitchDegrees: -25 }}
    >
      <Canvas renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }} camera={{ near: 1, far: 1e8 }} dpr={[1, 2]}>
        <Earth>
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
            <Atmosphere>
              <AtmosphereStandInSky />
            </Atmosphere>
          </RenderPipeline>
          <EarthControls />
          <AttributionControl style={{ position: 'absolute', right: 0, bottom: 0, background: '#fffc' }} />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

The canvas needs a sized parent (`html, body, #root { height: 100%; margin: 0 }`). Tile providers such as OpenStreetMap
require visible credit: `<AttributionControl />` shows every source's `attribution`.

No React? See the [vanilla three.js quick start](https://romainlg29.github.io/earthkit/docs/globe/start/quick-start/#the-same-globe-in-vanilla-threejs).

## Fast first load

On a first visit the GPU generates the sky's lookup textures, 2 to 3 s on a desktop and longer on a phone.
[`@earthkit/baked-atmosphere`](packages/baked-atmosphere) downloads them instead, and a stand-in sky shows from the first
frame:

```tsx
import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { Atmosphere, AtmosphereStandInSky, RenderPipeline } from '@earthkit/globe/react'

export const Sky = () => (
  <RenderPipeline>
    <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl}>
      <AtmosphereStandInSky />
    </Atmosphere>
  </RenderPipeline>
)
```

`useEarthLoaded()`, or `await earth.whenLoaded()` in vanilla, says when the first view is ready, to remove a splash screen.
Later visits read the textures from IndexedDB. More in [Fast loading](https://romainlg29.github.io/earthkit/docs/globe/examples/fast-loading/).

## Agent skills

Every package ships [Agent Skills](https://agentskills.io), versioned with the code; CI typechecks their examples. Wire them into
your agent with [TanStack Intent](https://github.com/TanStack/intent):

```sh
npx @tanstack/intent@latest install          # once per project
npx @tanstack/intent@latest list             # the skills of the installed packages
npx @tanstack/intent@latest load @earthkit/globe#getting-started
```

Without Intent, point your agent at `node_modules/@earthkit/<package>/skills/<name>/SKILL.md`. The docs site's Guides are the
same texts.

| Package | Skills |
| --- | --- |
| [`@earthkit/globe`](packages/react-three-earth/skills) | `getting-started`, `3d-buildings`, `3d-tiles`, `anchors`, `atmosphere-and-sun`, `camera-and-events`, `cities-at-night`, `coordinates-and-units`, `customize-terrain-shading`, `edit-terrain`, `flat-map-2d`, `heatmap-layers`, `inspect-and-debug`, `map-controls`, `map-labels`, `map-styles`, `query-features-and-layer-events`, `query-positions-in-a-volume`, `react-hooks-and-frame-loop`, `satellite-and-relief-styles`, `shape-tables`, `terrain-and-imagery-sources`, `write-a-plugin` |
| [`@earthkit/draw`](packages/draw/skills) | `draw-features`, `edit-geojson-sources`, `edit-shapes` |
| [`@earthkit/measure`](packages/measure/skills) | `measure-distances-and-areas` |
| [`@earthkit/geocoder`](packages/geocoder/skills) | `geocode-places` |
| [`@earthkit/compare`](packages/compare/skills) | `compare-maps` |
| [`@earthkit/tracks`](packages/tracks/skills) | `show-moving-objects` |
| [`@earthkit/data-layers`](packages/data-layers/skills) | `draw-data-layers`, `show-wind-and-currents` |
| [`@earthkit/analysis`](packages/analysis/skills) | `analyse-terrain` |
| [`@earthkit/formats`](packages/formats/skills) | `read-write-geojson` |
| [`@earthkit/geotiff`](packages/geotiff/skills) | `show-geotiff-imagery` |
| [`@earthkit/terrain-style`](packages/terrain-style/skills) | `style-terrain` |
| [`@earthkit/water`](packages/water/skills) | `rivers-and-lakes`, `water` |
| [`@earthkit/boats`](packages/boats/skills) | `boats` |
| [`@earthkit/clouds`](packages/clouds/skills) | `clouds`, `place-storms` |
| [`@earthkit/scatter`](packages/scatter/skills) | `grass`, `scatter`, `scatter-objects`, `scatter-rendering` |
| [`@earthkit/weather`](packages/weather/skills) | `weather`, `grow-storms`, `place-fronts` |
| [`@earthkit/controls`](packages/controls/skills) | `custom-camera-controller` |
| [`@earthkit/physics`](packages/physics/skills) | `ground-collision` |
| [`@earthkit/stars`](packages/stars/skills) | `show-stars` |
| [`@earthkit/moon`](packages/moon/skills) | `show-moon` |
| [`@earthkit/postprocessing`](packages/postprocessing/skills) | `add-screen-effects` |
| [`@earthkit/baked-atmosphere`](packages/baked-atmosphere/skills) | `use-baked-atmosphere` |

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

All pull requests are welcome, from AI or human, and above all bug fixes and performance work. Tokens left over at the end of
the month? Spend them here: point your agent at [AGENTS.md](AGENTS.md), pick an [issue](https://github.com/Romainlg29/earthkit/issues)
or a slow path, and open a pull request.

[CONTRIBUTING.md](CONTRIBUTING.md) says how to set up, what to run and how to add a changeset.

```sh
pnpm install
pnpm dev     # the playground on http://localhost:5173 (?fixtures works offline)
pnpm test
```

## License

MIT. Third-party code and dependencies are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
