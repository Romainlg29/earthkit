# @earthkit/compare

[![npm](https://img.shields.io/npm/v/@earthkit/compare/alpha?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/compare)
![status: alpha](https://img.shields.io/badge/status-alpha-orange)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

> **Alpha:** APIs, defaults and behaviour may change between `0.1.0-alpha.*` releases without a deprecation period.
> Pin an exact version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading. [Docs](https://romainlg29.github.io/earthkit/) · [Playground](https://romainlg29.github.io/earthkit/playground/) ·
> [Report an issue](https://github.com/Romainlg29/earthkit/issues)

Headless swipe comparison for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit), like
maplibre-gl-compare: `before` imagery layers or map styles on one side of a line across the canvas, `after` layers on
the other, side by side or top and bottom. Both sides are one earth with one camera, drawn in one render; each layer is
clipped per pixel, so dragging the line costs nothing. It ships no UI: your app draws the slider's handle.

```sh
pnpm add -E @earthkit/compare@alpha @earthkit/globe@alpha three@0.187.0
```

```tsx no-check
import { Compare } from '@earthkit/compare'
import { useCompareHandle, useCompareImagery } from '@earthkit/compare/react'
import { createPluginStore } from '@earthkit/globe/react'

const { Provider: CompareProvider, usePluginStore: useComparePlugin } = createPluginStore({ name: 'Compare', create: () => new Compare() })

function Map() {
  const compare = useComparePlugin()
  const beforeRef = useCompareImagery(compare, 'before')
  const afterRef = useCompareImagery(compare, 'after')
  const handleRef = useCompareHandle(compare)
  return (
    <div style={{ position: 'relative', height: '100vh' }}>
      <Canvas>
        <Earth>
          <Imagery ref={beforeRef}>{/* streets */}</Imagery>
          <Imagery ref={afterRef}>{/* satellite */}</Imagery>
        </Earth>
      </Canvas>
      {/* .swiper { position: absolute; top: 0; bottom: 0; left: var(--compare-position) } */}
      <div ref={handleRef} className="swiper" />
    </div>
  )
}

function App() {
  return (
    <EarthProvider>
      <CompareProvider>
        <Map />
      </CompareProvider>
    </EarthProvider>
  )
}
```

Vanilla three.js: `earth.addPlugin(new Compare({ before: [streets], after: [satellite] }))`, then
`compare.attachHandle(element)`.

## Agent skills

The package ships skills for coding agents in `skills/`:

| Skill | Use when |
| --- | --- |
| `@earthkit/compare#compare-maps` | an app compares two imagery layers or map styles with a swipe slider |

Load one with `npx @tanstack/intent@latest load @earthkit/compare#compare-maps`.

## License

MIT
