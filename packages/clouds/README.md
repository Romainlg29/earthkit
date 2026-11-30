# @earthkit/clouds

Clouds for [`@earthkit/globe`](https://github.com/Romainlg29/react-three-earth), as a plugin. A cloud layer over the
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
pnpm add @earthkit/clouds @earthkit/globe three@0.187.0
```

```tsx no-check
import { Atmosphere, Earth, QuantizedMeshSource, Terrain } from '@earthkit/globe/react'
import { Clouds } from '@earthkit/clouds/react'

function App() {
  return (
    <Earth>
      <Terrain>
        <QuantizedMeshSource url="https://example.com/terrain" />
      </Terrain>
      <Atmosphere />
      <Clouds coverage={0.6} windMetersPerSecond={15} />
    </Earth>
  )
}
```

- Settings: `coverage`, `altitudeMeters`, `thicknessMeters`, `densityScale`, `windMetersPerSecond`, `weatherSizeMeters`, `cloudSizeMeters`,
  `seed`. Changing them updates uniforms only. `shadows={false}` turns the shadows off (rebuilds the lit shaders once).
- Coverage map: `<Clouds><CloudCoverageSource url="https://example.com/cover.png" /></Clouds>`, or
  `clouds.setCoverageMap(new CloudCoverageMap({ tiles: { url, zoom: 2 } }))`.
- `quality`: `'auto'` (default: `'low'` on phones; on desktops `'ultra'`, volumetric clouds near the camera to fly
  through, dropping to `'high'` if frames near the clouds run under 50 fps), `'ultra'`, `'high'` or `'low'`.
- Under `<Atmosphere>`, the clouds set its overcast (`sunOcclusion`, `overcastTopMeters`) from their cover over the
  camera while installed: a grey sky under them, a clear one above.
- Vanilla: `earth.addPlugin(new Clouds({ coverage: 0.3 }))`, `clouds.setSettings(...)`.

## Agent skill

`clouds` (in `skills/`): settings, coverage maps, shadows, quality, the flat map, common mistakes.

## License

MIT
