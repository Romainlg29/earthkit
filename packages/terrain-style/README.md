# @earthkit/terrain-style

[![npm](https://img.shields.io/npm/v/@earthkit/terrain-style/alpha?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/terrain-style)
![status: alpha](https://img.shields.io/badge/status-alpha-orange)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

> **Alpha:** APIs, defaults and behaviour may change between `0.1.0-alpha.*` releases without a deprecation period.
> Pin an exact version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading. [Docs](https://romainlg29.github.io/earthkit/) · [Playground](https://romainlg29.github.io/earthkit/playground/) ·
> [Report an issue](https://github.com/Romainlg29/earthkit/issues)

Stylised terrain for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit): colour the ground per pixel
by elevation, slope and aspect with MapLibre-style expressions, or pick a ready-made look. The globe looks finished
with no imagery, and imagery layers blend over the style when you add some.

```sh
pnpm add -E @earthkit/terrain-style@alpha @earthkit/globe@alpha three@0.187.0
```

```tsx no-check
import { Earth, EarthProvider, RasterDemSource, Terrain } from '@earthkit/globe/react'
import { useTerrainStyle } from '@earthkit/terrain-style/react'

function App() {
  const createMaterial = useTerrainStyle({
    color: ['case', ['>', ['slope'], 30], '#8a8580', ['>=', ['elevation'], 3000], '#ffffff', '#4f7f45'],
  })
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <Terrain createMaterial={createMaterial}>
            <RasterDemSource url="https://example.com/terrarium/{z}/{x}/{y}.png" encoding="terrarium" />
          </Terrain>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

- Inputs: `['elevation']` (metres), `['slope']` (degrees), `['slope-percent']`, `['aspect']` (degrees from north).
- Operators: `step`, `interpolate`, `case`, comparisons, `all` / `any` / `!`, arithmetic, `rgb`.
- Presets: `alpine`, `atlas`, `desert`, `monochrome`, `slope-classes` (`TERRAIN_STYLE_PRESETS`).
- `evaluateTerrainExpression` computes the same colours on the CPU, for legends.

## Agent skill

`style-terrain` (in `skills/`): presets, the expression language, legends and common mistakes.

## License

MIT
