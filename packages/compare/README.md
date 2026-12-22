# @earthkit/compare

[![npm](https://img.shields.io/npm/v/@earthkit/compare/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/compare)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/compare/) · [Playground](https://romainlg29.github.io/earthkit/playground/) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

Headless swipe comparison for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit), like
maplibre-gl-compare: `before` imagery layers or map styles on one side of a line across the canvas, `after` layers on
the other, side by side or top and bottom. Both sides are one earth with one camera, drawn in one render; each layer is
clipped per pixel, so dragging the line costs nothing. It ships no UI: your app draws the slider's handle.

```sh
pnpm add -E @earthkit/compare@beta @earthkit/globe@beta three@0.187.0
```

```tsx no-check
import { CompareAfter, CompareBefore, CompareHandle, CompareProvider } from '@earthkit/compare/react'
import { Canvas } from '@react-three/fiber'
import { Earth, EarthProvider } from '@earthkit/globe/react'

function App() {
  return (
    <EarthProvider>
      <CompareProvider>
        <div style={{ position: 'relative', height: '100vh' }}>
          <Canvas>
            <Earth>
              <CompareBefore>{/* streets: imagery sources */}</CompareBefore>
              <CompareAfter>{/* satellite: imagery sources */}</CompareAfter>
            </Earth>
          </Canvas>
          {/* .swiper { position: absolute; top: 0; bottom: 0; left: var(--compare-position) } */}
          <CompareHandle className="swiper" />
        </div>
      </CompareProvider>
    </EarthProvider>
  )
}
```

Vanilla three.js: `earth.addPlugin(new Compare({ before: [streets], after: [satellite] }))`, then
`compare.attachHandle(element)`.

## Agent skill

`compare-maps`, in `skills/`: the setup, patterns and common mistakes, for coding agents and people.

## License

MIT
