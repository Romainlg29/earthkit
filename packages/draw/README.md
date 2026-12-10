# @earthkit/draw

[![npm](https://img.shields.io/npm/v/@earthkit/draw/alpha?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/draw)
![status: alpha](https://img.shields.io/badge/status-alpha-orange)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

> **Alpha:** APIs, defaults and behaviour may change between `0.1.0-alpha.*` releases without a deprecation period.
> Pin an exact version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading. [Docs](https://romainlg29.github.io/earthkit/) · [Playground](https://romainlg29.github.io/earthkit/playground/) ·
> [Report an issue](https://github.com/Romainlg29/earthkit/issues)

Headless drawing and editing for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit): points, line
strings, polygons and shapes on the globe and the flat map, as GeoJSON. It is a plugin built only on the library's
public API, and it ships no UI: your app draws the toolbar.

```sh
pnpm add -E @earthkit/draw@alpha @earthkit/globe@alpha three@0.187.0
```

```tsx no-check
import { DrawProvider, useDraw } from '@earthkit/draw/react'
import { Canvas } from '@react-three/fiber'
import { Earth, EarthProvider } from '@earthkit/globe/react'

function PolygonButton() {
  const setMode = useDraw(state => state.setMode)
  return <button onClick={() => setMode('polygon')}>Polygon</button>
}

function App() {
  return (
    <EarthProvider>
      <DrawProvider>
        <PolygonButton />
        <Canvas>
          <Earth>{/* sources and layers */}</Earth>
        </Canvas>
      </DrawProvider>
    </EarthProvider>
  )
}
```

Vanilla three.js: `earth.addPlugin(new Draw())`.

## Agent skills

The package ships skills for coding agents in `skills/`:

| Skill | Use when |
| --- | --- |
| `@earthkit/draw#draw-features` | an app lets users draw points, lines, polygons and shapes on the map |
| `@earthkit/draw#edit-shapes` | users must reshape what they drew: vertices, push and pull, extrude |
| `@earthkit/draw#edit-geojson-sources` | users must edit GeoJSON already on the map (an imported file) in place, with no second copy |

Load one with `npx @tanstack/intent@latest load @earthkit/draw#draw-features`.

## License

MIT
