# @earthkit/draw

[![npm](https://img.shields.io/npm/v/@earthkit/draw/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/draw)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/draw/) · [Playground](https://romainlg29.github.io/earthkit/playground/) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

Headless drawing and editing for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit): points, line
strings, polygons and shapes on the globe and the flat map, as GeoJSON. It is a plugin built only on the library's
public API, and it ships no UI: your app draws the toolbar.

```sh
pnpm add -E @earthkit/draw@beta @earthkit/globe@beta three@0.187.0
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

`draw-features`, `edit-geojson-sources`, `edit-shapes`, in `skills/`: the setup, patterns and common mistakes, for coding agents and people.

## License

MIT
