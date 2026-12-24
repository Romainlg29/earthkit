# @earthkit/terrain-style

[![npm](https://img.shields.io/npm/v/@earthkit/terrain-style/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/terrain-style)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/terrain-style/) · [Playground](https://romainlg29.github.io/earthkit/playground/) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

Stylised terrain for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit): colour the ground per pixel
by elevation, slope and aspect with MapLibre-style expressions, or pick a ready-made look. The globe looks finished
with no imagery, and imagery layers blend over the style when you add some.

```sh
pnpm add -E @earthkit/terrain-style@beta @earthkit/globe@beta three@0.187.0
```

```tsx no-check
import { Earth, EarthProvider, RasterDemSource, Terrain } from '@earthkit/globe/react'
import { useTerrainStyle } from '@earthkit/terrain-style/react'

function App() {
  const material = useTerrainStyle({
    color: ['case', ['>', ['slope'], 30], '#8a8580', ['>=', ['elevation'], 3000], '#ffffff', '#4f7f45'],
  })
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <Terrain material={material}>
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

`style-terrain`, in `skills/`: the setup, patterns and common mistakes, for coding agents and people.

## License

MIT
