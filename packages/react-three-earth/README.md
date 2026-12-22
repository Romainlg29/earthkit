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

> **Beta.** Usable today, but APIs, defaults and behaviour can still change between `0.1.0-beta.*` releases. Pin an exact
> version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading.

**[Read the docs](https://romainlg29.github.io/earthkit/)**, with live examples, or [try the playground](https://romainlg29.github.io/earthkit/playground/) (needs a WebGPU browser; it also runs on phones).

![Mount Fuji with atmosphere](https://raw.githubusercontent.com/Romainlg29/earthkit/master/docs/spike/map-atmosphere-on.png)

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

## Install

```sh
pnpm add -E @earthkit/globe@beta three@0.187.0 @react-three/fiber@10.0.0-alpha.6 @react-three/tsl@10.0.0-alpha.6 react react-dom
```

- three is pinned to r187 and React Three Fiber to v10. Vanilla three.js needs only `@earthkit/globe` and `three@0.187.0`.
- ES modules only, ES2024: use a bundler.
- `-E` saves the exact beta version rather than a range.

## Quick start (React Three Fiber)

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

## More

- **A faster first visit**: [`@earthkit/baked-atmosphere`](https://www.npmjs.com/package/@earthkit/baked-atmosphere) downloads the sky's textures instead of generating them.
- **Plugins**: drawing, measuring, moving objects, data layers, a sea, clouds, weather, forests, physics and more, in the
  [list of packages](https://github.com/Romainlg29/earthkit#packages).
- **Reference and guides**: every export, on the [docs site](https://romainlg29.github.io/earthkit/).

## Agent skills

The package ships [Agent Skills](https://agentskills.io) in `skills/`, one per task, versioned with the code. Wire them into your
agent with [TanStack Intent](https://github.com/TanStack/intent):

```sh
npx @tanstack/intent@latest install          # once per project
npx @tanstack/intent@latest load @earthkit/globe#getting-started
```

Without Intent, point your agent at `node_modules/@earthkit/globe/skills/<name>/SKILL.md`.

## License

MIT. Third-party code and dependencies are listed in
[THIRD_PARTY_NOTICES.md](https://github.com/Romainlg29/earthkit/blob/master/THIRD_PARTY_NOTICES.md).
