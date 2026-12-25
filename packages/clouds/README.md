# @earthkit/clouds

[![npm](https://img.shields.io/npm/v/@earthkit/clouds?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/clouds)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/clouds/) · [Playground](https://romainlg29.github.io/earthkit/playground/) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

Clouds for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit), as a plugin. A cloud layer over the
whole globe that needs no data:

- procedural cover from seeded noise, drifting and reshaping with the wind, or real cover from an image or tiles
  (`<CloudCoverageSource>`);
- lit by the atmosphere's sun and sky at their own height, and hazed by the air in between;
- volumetric near the camera, so you can fly through them;
- shadows on the ground, the sea and lit models (`<CloudShadows>`);
- thunderstorms where you place them, with their towers, anvils and rain (`<StormClouds>`).

```sh
pnpm add -E @earthkit/clouds @earthkit/globe three@0.187.0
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

- Settings (coverage, altitude, thickness, density, wind, sizes, seed) change live, as uniforms.
- The wind follows the earth's `date`, so scrubbing the time of day moves the clouds. `windFollowsDate={false}` drifts them
  by frame time only.
- `quality` is `'auto'` by default: `'low'` on phones, `'ultra'` on desktops, lower if frames run slow.
- Vanilla: `earth.addPlugin(new Clouds({ coverage: 0.3 }))`, `clouds.setSettings(...)`.

## Agent skill

`clouds` and `place-storms`, in `skills/`: the setup, patterns and common mistakes, for coding agents and people.

## License

MIT
