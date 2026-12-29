---
name: 3d-tiles
description: >
  Use when an app needs a 3D Tiles tileset on the globe or flat map in @earthkit/globe with <Tileset>:
  photogrammetry, city buildings, BIM or CAD models, point clouds, Gaussian splats, Cesium ion assets or Google
  photorealistic tiles. Covers tokens, decoders, placement, picking features and their properties, custom
  materials, and drawing, measuring and pins on top of a tileset.
metadata:
  purpose: 'Documents <Tileset> and the vanilla Tileset: a 3D Tiles 1.0 or 1.1 URL lit and hazed with the terrain, Gaussian splats and point clouds, Cesium ion and Google sign-in, placement, picking features, ground behaviour, materials, memory and its limits.'
  type: framework
  framework: 'react'
  library: '@earthkit/globe'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/Tileset.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/tileset/EarthTilesets.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/tileset/SplatDecoder.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/tileset/TilesetMaterialsPlugin.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/tileset/TilesetOptions.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/tileset/TilesetRays.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/Tileset.tsx'
  - 'Romainlg29/earthkit:apps/playground/src/examples/TilesetExample.tsx'
requires:
  - getting-started
---

# 3D Tiles

Read `getting-started` first. `<Tileset url>` streams a [3D Tiles](https://github.com/CesiumGS/3d-tiles) tileset: textured
meshes (photogrammetry, buildings, BIM), instanced models, point clouds and Gaussian splats, in the formats of 3D Tiles
1.0 (`b3dm`, `i3dm`, `pnts`, `cmpt`) and 1.1 (glTF, implicit tiling; of several contents in one implicit tile, the first). Tiles are lit and hazed by `<Atmosphere>`, follow the globe to the
flat map, and count as ground: the camera stays above them, and drawing, measuring and pins sit on them.

## Setup

```tsx
import { Atmosphere, Earth, EarthControls, EarthProvider, RenderPipeline, Tileset } from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'

export function City() {
  return (
    <EarthProvider initialView={{ center: [-75.5966, 40.0388, 60], distanceMeters: 420, pitchDegrees: -30 }}>
      <Canvas renderer={{ antialias: true, reversedDepthBuffer: true }} camera={{ fov: 60, near: 1, far: 1e8 }}>
        <Earth>
          <EarthControls />
          <Tileset url="https://example.com/city/tileset.json" attribution="© Example City" />
          <RenderPipeline>
            <Atmosphere />
          </RenderPipeline>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

Any number of tilesets go side by side, with or without `<Terrain>`. The host must allow your page's origin (CORS).

## Core Patterns

### Fly to a tileset once its place is known

```tsx
import { Tileset, useEarth } from '@earthkit/globe/react'

export function Capture() {
  const earth = useEarth()

  return (
    <Tileset
      url="https://example.com/capture/tileset.json"
      onLoad={tileset => {
        const bounds = tileset.getBounds()

        if (bounds !== null) void earth.camera.fitBounds(bounds)
      }}
    />
  )
}
```

`onLoad` runs when the root has loaded, before the tiles. `getCenter()` is the middle of its foot, a `center` for `flyTo`.

### Cesium ion and Google

`createPlugins` takes 3DTilesRenderer's plugins, made once per tileset. Install `3d-tiles-renderer` at the version
`@earthkit/globe` depends on, and leave out `url`: the plugin knows it.

```tsx
import { Tileset } from '@earthkit/globe/react'
import { CesiumIonAuthPlugin } from '3d-tiles-renderer/core/plugins'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'

const dracoLoader = new DRACOLoader()

export function IonAsset({ apiToken, assetId }: { apiToken: string; assetId: string }) {
  return (
    <Tileset
      key={assetId}
      createPlugins={() => [new CesiumIonAuthPlugin({ apiToken, assetId, autoRefreshToken: true })]}
      dracoLoader={dracoLoader}
    />
  )
}
```

Start with a Cesium ion asset or tiles you host. Google's photorealistic tiles work the same way with
`GoogleCloudAuthPlugin`, but Google does not serve them to customers billed in the European Economic Area (the server
answers 403). They hold the ground themselves: leave out `<Terrain>` with them. The credits a plugin reports show in the
`AttributionControl` with `attribution`; Google also requires its logo, which is yours to show.

For a server of your own behind a token, pass `fetchOptions={{ headers: { Authorization: `Bearer ${token}` } }}`.

### Compressed tiles

Give the decoder a tileset needs. A tile without its decoder fails, and the error names the prop to pass.

- Draco: `dracoLoader={new DRACOLoader()}` (`three/addons/loaders/DRACOLoader.js`), made outside the component.
- KTX2 textures: `ktx2Loader`, with its transcoder path set and `detectSupport(renderer)` called.
- Meshopt: `meshoptDecoder={MeshoptDecoder}` (`three/addons/libs/meshopt_decoder.module.js`).

### Place a capture that is not on the Earth

A capture in its own coordinates (x east, y north, z up, metres) is drawn nowhere until it has a `position`:

```tsx
import { Tileset } from '@earthkit/globe/react'

export function Statue() {
  return <Tileset url="https://example.com/statue/tileset.json" position={[2.2945, 48.8584, 80]} headingDegrees={30} />
}
```

`position` puts its origin there. A tileset that is on the Earth already is moved so that the middle of its foot stands at
`position`; leave it out to keep the author's place. `heightOffsetMeters` raises it: heights are above the WGS84
ellipsoid, and data in heights above sea level is off by the geoid (up to 100 m). Neither moves a tileset of the whole Earth (Google's
tiles, Cesium OSM Buildings), whose `getBounds()` is null too. These, `errorTargetPixels`, `memoryBudgetBytes`,
`pointSizePixels`, `ground` and `visible` change without a reload.

### Read the building under the pointer

```tsx
import { useEarth, useEarthEvent } from '@earthkit/globe/react'

export function BuildingInfo({ onPick }: { onPick: (properties: Record<string, unknown>) => void }) {
  const earth = useEarth()

  useEarthEvent('click', ({ screen }) => {
    const hit = earth.pickTileset(screen)

    if (hit !== null) onPick(hit.properties)
  })

  return null
}
```

`pickTileset` returns the `tileset`, the `position`, the three.js `object`, the `featureId` and its `properties`: the batch
table of 3D Tiles 1.0, or the glTF metadata of 1.1 (`EXT_mesh_features` by attribute, `EXT_structural_metadata`). It is null
where the terrain hides the tileset, unless you pass `{ through: true }`. It costs a raycast: call it on a click, or
once a frame at most on hover. Properties come from the tiles, so treat them as untrusted text.

### Read the height of one tileset

`tileset.sampleElevation(longitudeRadians, latitudeRadians)` reads the highest active surface in metres above the WGS84
ellipsoid, including roofs and trees. It works with `ground: false`, on the globe and on the flat map. It returns `null`
where no active tile covers the point and while the view morphs.

Without an `Earth`, add `tileset.object` to the scene and call `tileset.update` each frame before sampling.

```ts
import { Tileset } from '@earthkit/globe'
import { MathUtils, type PerspectiveCamera, type Scene } from 'three'
import type { WebGPURenderer } from 'three/webgpu'

declare const scene: Scene
declare const camera: PerspectiveCamera
declare const renderer: WebGPURenderer

const tileset = new Tileset({ url: 'https://example.com/city/tileset.json' })
scene.add(tileset.object)

const longitudeRadians = MathUtils.degToRad(-75.5966)
const latitudeRadians = MathUtils.degToRad(40.0388)

export function readRoof() {
  tileset.update({ camera, renderer, atmosphere: null })
  const heightMeters = tileset.sampleElevation(longitudeRadians, latitudeRadians)
  const errorMeters = tileset.sampleElevationErrorMeters(longitudeRadians, latitudeRadians)

  return { heightMeters, errorMeters }
}
```

### Check how coarse the tile is

`tileset.sampleElevationErrorMeters(longitudeRadians, latitudeRadians)` gives the geometric error in metres of the tile
that supplied the height. Where a roof stands over a finer ground tile, you get the roof tile's error. It returns
`null` if there is no hit or the error is unknown. Zero means the author made no finer tile there. Even then the
source itself can be inaccurate.

The tile's transform and those of its parent tiles combine. If the largest axis scale is 2, a tile with a 3 m
error reports 6 m. The scale of the scene parent and the flat map's enlargement have no effect.

Read the height and error in either order. The last position costs at most one raycast for both, including misses.
A finer tile may change both answers. Read again when `tileset.groundVersion` changes or you move the parent of
`tileset.object`. Moving that parent leaves `groundVersion` unchanged. Use `tileset.visible` to hide or show the tileset so that
`groundVersion` changes and `earth.sampleGroundElevation` sees the change too.

### Drawing, measuring, pins

With `ground` (the default), `earth.unproject`, `queryTerrainElevation`, `sampleGroundElevation`, an `<AnchorHtml>` without
a height, the vertices of `@earthkit/draw` and `@earthkit/measure`, and the cameras of `@earthkit/controls` all meet the
top of the tiles. Pass `ground={false}` for tiles to fly through: an underground model, a building seen from inside.
`@earthkit/physics` does not see tiles: its bodies stand on the terrain only.

### Gaussian splats and point clouds

They need nothing more: glTF tiles with `KHR_gaussian_splatting` (plain or SPZ) and point tiles draw as they load. Splats are
decoded in a worker; pass `createSplatWorker` when your bundler does not follow
`new Worker(new URL(…, import.meta.url))` (the file is `@earthkit/globe/splat-worker`), or null for the main thread.
Splats are the costliest tiles to draw: hundreds of blended layers land on each pixel, and 4× MSAA blends each four times.
On a map that is mostly splats, `antialias: false` on the renderer (FXAA still smooths edges while an atmosphere is drawn) more than halves the frame.
`pointSizePixels` sizes the points.

### Shadows

`<AtmosphereObjectShadows>` (`atmosphere-and-sun` skill) shades mesh tiles as it shades the ground; splats and points take no
shadow. Mesh tiles cast one once you set three's `castShadow` as they load. Leave it off for photogrammetry, whose own
shadows are in its pictures, and for splats and points, which cannot cast. Tiles out of view cast nothing.

```ts
import { Tileset } from '@earthkit/globe'
import { Mesh } from 'three'
import { MeshStandardNodeMaterial } from 'three/webgpu'

const tileset = new Tileset({ url: 'https://example.com/city/tileset.json' })

tileset.tiles.addEventListener('load-model', ({ scene }) => {
  scene.traverse(object => {
    if (object instanceof Mesh && object.material instanceof MeshStandardNodeMaterial) object.castShadow = true
  })
})
```

### Your own material

```tsx
import { Tileset } from '@earthkit/globe/react'
import { color } from 'three/tsl'

export function WhiteCity() {
  return (
    <Tileset
      url="https://example.com/city/tileset.json"
      material={material => {
        material.colorNode = color('#f4f1ea')
      }}
    />
  )
}
```

The callback gets each tile's node material once, as the tile loads; change it, or return a new node material. Never return
the same one twice, since it is disposed with its tile: share nodes and textures of your own instead. Tiles
already loaded keep theirs: give the tileset a new `key` to change them all.
On textured tiles, a callback that adds nodes leaves the shader tiles fade with to compile at their first swap of level of detail, in that frame.

### Vanilla

```ts
import { Tileset, type Earth } from '@earthkit/globe'

declare const earth: Earth

const tileset = new Tileset({ url: 'https://example.com/city/tileset.json', attribution: '© Example City' })

earth.addTileset(tileset) // loads with the next earth.update
tileset.heightOffsetMeters = 12
earth.removeTileset(tileset) // keeps its tiles, to be added again
tileset.dispose() // for good; earth.dispose() does it for those still on the earth
```

## Common Mistakes

### HIGH: The terrain pokes through the tiles

Photogrammetry holds its own ground, a little above or below the terrain's. Raise it with `heightOffsetMeters`, or draw
the map without `<Terrain>` where the tileset covers the view (the only way with a tileset of the whole Earth).
A terrain edit can also lower the ground under it (`edit-terrain` skill).

### HIGH: Loaders or plugins made on every render

`dracoLoader={new DRACOLoader()}` inside the component is a new loader each render, and loads the tileset again. Make
loaders outside the component. `createPlugins` is read once: change `key` to run it again.

### HIGH: Nothing shows

Read the console, then `earth.inspect().tilesets`: `ready` false means the root did not load (URL, CORS, token);
`tilesFailed` counts tiles that did not; a warning says when the tileset has no place on the Earth.

### MEDIUM: Too much memory on a phone

Each tileset has its own budget (`memoryBudgetBytes`, 300 MB). Lower it and raise `errorTargetPixels` (24 to 32) on phones.

### MEDIUM: Expecting shapes to drape over roofs

The vertices of a drawing sit on the tiles, but a finished polygon or line of `@earthkit/draw`, and map styles, are painted on
the terrain under them. Give a shape an altitude to stand it in the scene.

### MEDIUM: Splats of two tiles in the wrong order

Splats are sorted within a tile, not between tiles, so overlapping tiles may blend in the wrong order at their seams. They
swap level of detail at once, without a fade.

### MEDIUM: The flat map repeats, the tileset does not

It is drawn on the copy of the world nearest the camera. Tiles over 500 km wide are not drawn on the flat map.

## Completion

- `earth.inspect().tilesets[0]` has `ready: true`, `tilesVisible` above 0 and `tilesFailed: 0`.
- The tileset sits on the terrain, and the view from the side shows no gap under it.
- Its credits show in the `AttributionControl`.
- Zooming in on a roof stops above it.
