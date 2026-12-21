# @earthkit/clouds

[![npm](https://img.shields.io/npm/v/@earthkit/clouds/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/clouds)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

> **Beta:** APIs, defaults and behaviour may still change between `0.1.0-beta.*` releases without a deprecation period.
> Pin an exact version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading. [Docs](https://romainlg29.github.io/earthkit/) · [Playground](https://romainlg29.github.io/earthkit/playground/) ·
> [Report an issue](https://github.com/Romainlg29/earthkit/issues)

Clouds for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit), as a plugin. A cloud layer over the
whole globe that needs no data:

- the coverage comes from seeded fractal noise, a weather noise (cloudy here, clear there) and a cloud noise shaping
  single clouds, drifting and reshaping with the wind;
- under `<Atmosphere>`, the clouds are lit by its sun and sky at their own height (red at sunset), white on top and grey
  underneath when thick, with a silver lining against the sun, and hazed by the air between them and the camera;
- optionally, real cloud cover from the app's data: `<CloudCoverageSource url={...} />` (one global image) or
  `tiles={{ url, zoom }}` (Web Mercator or geographic tiles stitched once);
- under `<Atmosphere>`, shadows on the ground, the sea and lit models, offset by the sun's slant (`shadows`, default on);
- seen from orbit, from above them or from the ground under them; they fade out near the layer and on the flat map.

```sh
pnpm add -E @earthkit/clouds@beta @earthkit/globe@beta three@0.187.0
```

```tsx no-check
import { Atmosphere, Earth, EarthProvider, QuantizedMeshSource, Terrain, RenderPipeline } from '@earthkit/globe/react'
import { Clouds, CloudShadows } from '@earthkit/clouds/react'

function App() {
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <Terrain>
            <QuantizedMeshSource url="https://example.com/terrain" />
          </Terrain>
          <RenderPipeline>
            <Atmosphere />
          </RenderPipeline>
          <Clouds coverage={0.6} windMetersPerSecond={15}>
            <CloudShadows />
          </Clouds>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

- Settings: `coverage`, `altitudeMeters`, `thicknessMeters`, `densityScale`, `windMetersPerSecond`, `windFollowsDate` (the wind also blows by the earth's `date`, so scrubbing the time of day moves the clouds), `weatherSizeMeters`, `cloudSizeMeters`,
  `seed`. Changing them updates uniforms only. `<CloudShadows />` inside `<Clouds>` makes them shade the ground (a uniform too).
- Coverage map: `<Clouds><CloudCoverageSource url="https://example.com/cover.png" /></Clouds>`, or
  `clouds.setCoverageMap(new CloudCoverageMap({ tiles: { url, zoom: 2 } }))`.
- `quality`: `'auto'` (default: `'low'` on phones; on desktops `'ultra'`, volumetric clouds near the camera to fly
  through, dropping to `'high'` if frames near the clouds run under 50 fps), `'ultra'`, `'high'` or `'low'`.
- Under `<Atmosphere>`, the clouds set its overcast (`sunOcclusion`, `overcastTopMeters`, `drawnCloudShare`) from their
  cover over the camera while installed: overcast light and haze under them, a clear sky between and above them.
- Vanilla: `earth.addPlugin(new Clouds({ coverage: 0.3 }))`, `clouds.setSettings(...)`.

## Agent skill

`clouds` (in `skills/`): settings, coverage maps, shadows, quality, the flat map, common mistakes.

## License

MIT
