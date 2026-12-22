# @earthkit/water

[![npm](https://img.shields.io/npm/v/@earthkit/water/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/water)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/water/) · [Playground](https://romainlg29.github.io/earthkit/playground/) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

A physically based sea for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit), as a plugin. Wherever
the terrain is water, over the imagery and any terrain style:

- **Colour** from the water's optics: deep blue in clear ocean, green-blue on productive coasts, the seafloor through the
  shallows.
- **Gloss** from the wind: the sea mirrors the sky, the clouds and the sun's glint, which widens as the wind rises.
- **Waves** from an ocean spectrum, with foam where crests break. They feel the bottom, bend around headlands and break as surf
  where the depth is known.
- **Boats float**: wave probes read the surface's height and normal back (`water.createProbe()`, `useWaveProbe`).
- The waves run on the GPU under WebGPU and on the CPU under WebGL 2; the displaced sea mesh, the surf and the probes need
  WebGPU.
- On the flat map, the sea takes a map colour.

```sh
pnpm add -E @earthkit/water@beta @earthkit/globe@beta three@0.187.0
```

```tsx no-check
import { Atmosphere, Earth, EarthProvider, QuantizedMeshSource, QuantizedMeshWaterMask, RenderPipeline, Terrain } from '@earthkit/globe/react'
import { Water, WaterWaveMesh, WaterWaves } from '@earthkit/water/react'

function App() {
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <Terrain>
            <QuantizedMeshSource url="https://example.com/terrain">
              <QuantizedMeshWaterMask />
            </QuantizedMeshSource>
          </Terrain>
          <RenderPipeline>
            <Atmosphere />
          </RenderPipeline>
          <Water preset="open-ocean">
            <WaterWaves />
            <WaterWaveMesh />
          </Water>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

Rivers and lakes are a second plugin, `<InlandWater>`: from GeoJSON or a map style's vector tiles, with water that runs along
each river's line, white where the bed drops, and lakes the wind ripples.

- Presets: `map` (flat light blue, as street maps), `calm`, `breeze` (default), `open-ocean`, `storm`, `coastal`.
- Settings change live, as uniforms: the wind, fetch and swell, the water's temperature, chlorophyll and salinity, or a plain
  `color` for a stylised sea.
- Optional `bathymetry`: the seafloor's depth on the wave mesh from elevation tiles of its own (a `RasterDemSource`'s
  options, such as GEBCO or Terrarium), loaded only near the camera. Changing it rebuilds its tiles.
- Vanilla: `earth.addPlugin(new Water({ preset: 'calm' }))`, `water.setSettings(...)`.
- The terrain source must say where the water is: a quantized-mesh server with the water mask, or `RasterDemSource`
  (heights at or below sea level).

## Agent skills

`rivers-and-lakes`, `water`, in `skills/`: the setup, patterns and common mistakes, for coding agents and people.

## License

MIT
