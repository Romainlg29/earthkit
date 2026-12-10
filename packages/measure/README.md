# @earthkit/measure

[![npm](https://img.shields.io/npm/v/@earthkit/measure/alpha?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/measure)
![status: alpha](https://img.shields.io/badge/status-alpha-orange)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

> **Alpha:** APIs, defaults and behaviour may change between `0.1.0-alpha.*` releases without a deprecation period.
> Pin an exact version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading. [Docs](https://romainlg29.github.io/earthkit/) · [Playground](https://romainlg29.github.io/earthkit/playground/) ·
> [Report an issue](https://github.com/Romainlg29/earthkit/issues)

Headless measuring for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit): distances along paths,
areas inside polygons and the terrain's elevation profile along a line, on the globe and the flat map. Lengths and
areas are geodesic on the WGS84 ellipsoid. It is a plugin built on [`@earthkit/draw`](https://github.com/Romainlg29/earthkit/tree/master/packages/draw) and the library's
public API, and it ships no UI: your app shows the figures and draws the toolbar.

```sh
pnpm add -E @earthkit/measure@alpha @earthkit/draw@alpha @earthkit/globe@alpha three@0.187.0
```

```tsx no-check
import { formatLength } from '@earthkit/measure'
import { MeasureProvider, useMeasure } from '@earthkit/measure/react'
import { Canvas } from '@react-three/fiber'
import { Earth, EarthProvider } from '@earthkit/globe/react'

function Readout() {
  const [live, setMode] = useMeasure(state => [state.live, state.setMode] as const)
  return (
    <>
      <button onClick={() => setMode('distance')}>Measure a distance</button>
      {live?.kind === 'distance' ? <output>{formatLength(live.lengthMeters)}</output> : null}
    </>
  )
}

function App() {
  return (
    <EarthProvider>
      <MeasureProvider>
        <Readout />
        <Canvas>
          <Earth>{/* sources and layers */}</Earth>
        </Canvas>
      </MeasureProvider>
    </EarthProvider>
  )
}
```

Vanilla three.js: `earth.addPlugin(new Measure())`.

## Agent skills

The package ships a skill for coding agents in `skills/`:

| Skill | Use when |
| --- | --- |
| `@earthkit/measure#measure-distances-and-areas` | an app measures distances, areas or elevation profiles on the map, or needs geodesic maths |

Load it with `npx @tanstack/intent@latest load @earthkit/measure#measure-distances-and-areas`.

## License

MIT. Geodesics by [GeographicLib](https://geographiclib.sourceforge.io) (MIT).
