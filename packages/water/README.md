# @earthkit/water

[![npm](https://img.shields.io/npm/v/@earthkit/water/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/water)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

> **Beta:** APIs, defaults and behaviour may still change between `0.1.0-beta.*` releases without a deprecation period.
> Pin an exact version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading. [Docs](https://romainlg29.github.io/earthkit/) · [Playground](https://romainlg29.github.io/earthkit/playground/) ·
> [Report an issue](https://github.com/Romainlg29/earthkit/issues)

A physically based sea for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit), as a plugin. Wherever
the terrain is water, over the imagery and any terrain style:

- the colour comes from the water's optics (absorption and scattering of seawater, phytoplankton, dissolved matter), so
  clear ocean is deep blue and productive coasts green-blue, with the seafloor through shallow water (refracted by the
  waves and lit by their caustics, close up);
- the gloss comes from the wind (Cox & Munk), so under `<Atmosphere>` the sea mirrors the sky and the sun's glint widens
  as the wind rises, and whitecaps pale a gale; with `@earthkit/clouds` the clouds mirror in it too;
- near the camera, waves from a JONSWAP spectrum (wind speed, direction and fetch) with Donelan-Banner spreading and an optional swell, simulated by FFT in compute shaders
  under WebGPU (on the CPU under WebGL2), with foam on the crests that break, drifting downwind and spreading as it
  fades, over a turquoise glow of bubbles under the surface; where the depth is known, the long waves feel the bottom
  over the shallows (the TMA spectrum, a swell shoaling) while the short chop runs on, and break at 0.78 of the depth;
- under WebGPU, a displaced sea mesh around the camera (finest at its feet), seeded (`waveSeed`), and wave probes that
  read its height and normal back, to float a boat (`water.createProbe()`, `useWaveProbe`);
- surf that refracts: the swell's crests bend over the shallows to follow the coast, wrap round headlands and fan into
  bays (the eikonal of its phase, solved on the GPU over the depth cache's map), then shoal and break with foam;
- on the flat map, the sea takes a map colour.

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
each river's line, white where the bed drops, and lakes the wind ripples. See `skills/rivers-and-lakes/SKILL.md`.

- Presets: `map` (flat light blue, as street maps), `calm`, `breeze` (default), `open-ocean`, `storm`, `coastal`.
- Settings: `windSpeedMetersPerSecond`, `windDirectionDegrees`, `fetchKilometers`, `swell`, `temperatureCelsius`, `waveSeed`,
  `chlorophyllMilligramsPerCubicMeter`, `salinityPartsPerThousand`,
  `seafloorSlope`, `seafloorColor`, `caustics`, `imageryOpacity`, `flatMapColor`, and `color` / `roughness` for a stylised sea. Changing them
  updates uniforms only. `waves`, `waveMesh`, `depthFromElevation` and `seafloorFromShore` are settings in vanilla and the parts `<WaterWaves>`, `<WaterWaveMesh>` and `<WaterSeafloor>` in React.
- `water.gpuTimes`: the simulation's, depth cache's, surf refraction's and probes' GPU time, with a renderer created with `trackTimestamp: true`.
- Optional `bathymetry`: the seafloor's depth on the wave mesh from elevation tiles of its own (a `RasterDemSource`'s
  options, such as GEBCO or Terrarium), loaded only near the camera. Changing it rebuilds its tiles.
- Vanilla: `earth.addPlugin(new Water({ preset: 'calm' }))`, `water.setSettings(...)`.
- The terrain source must say where the water is: a quantized-mesh server with the water mask, or `RasterDemSource`
  (heights at or below sea level).

## Agent skill

`water` (in `skills/`): presets, the physical settings, the flat map and imagery, common mistakes.

## License

MIT
