---
name: inspect-and-debug
description: >
  Use when an earthkit globe is blank, black, missing tiles or sky, looks wrong, or is slow or
  uses too much memory: reading earth.inspect(), diagnosing common setup errors, tuning tile detail,
  memory and imagery budgets for phones, and checking a map in an automated browser test.
metadata:
  purpose: 'Gives a symptom-to-cause table, the inspect() JSON fields, the performance knobs, and a headed-Chromium WebGPU test recipe.'
  type: core
  library: '@earthkit/globe'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/Earth.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/earth/inspectEarth.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/Terrain.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/PerformanceMonitor.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/adaptiveResolutionScale.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/RenderPipeline.tsx'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/PerformanceStats.tsx'
  - 'Romainlg29/earthkit:apps/playground/tests/run.mjs'
  - 'Romainlg29/earthkit:docs/spike/SPIKE.md'
requires:
  - getting-started
---

# Inspect and debug

Read `getting-started` first. Start every investigation with `earth.inspect()`: it returns plain JSON,
cheap enough to poll, so read it instead of guessing from screenshots.

## Core Patterns

### Read the state

```ts
import type { Earth } from '@earthkit/globe'

export function report(earth: Earth) {
  const { terrain, atmosphere, imageryLayers } = earth.inspect()
  return {
    tiles: terrain && `${terrain.tilesVisible} visible / ${terrain.tilesLoaded} loaded, ${terrain.tilesDownloading} downloading`,
    memory: terrain && `${(terrain.memoryUsedBytes / 2 ** 20).toFixed(0)} of ${(terrain.memoryBudgetBytes / 2 ** 20).toFixed(0)} MB`,
    imagery: terrain && `${imageryLayers} layers, ${terrain.imageryCompositionsPending} compositions pending, ${terrain.imageryMainThreadMilliseconds.toFixed(1)} ms last frame`,
    atmosphere: atmosphere && (atmosphere.ready ? `ready in ${atmosphere.generationTimeMilliseconds} ms` : 'generating'),
  }
}
```

| Field | Meaning |
| --- | --- |
| `terrain` | null when no `<Terrain>` has a source |
| `terrain.url` | terrain root URL in use |
| `terrain.fromStyle` | true when the earth built the terrain from a map style's root `terrain` |
| `tilesLoaded`, `tilesVisible` | tiles in memory, tiles drawn this frame |
| `tilesDownloading`, `tilesParsing` | work in flight; both 0 means the view is settled |
| `memoryUsedBytes`, `memoryBudgetBytes` | tile cache use against `memoryBudgetBytes` |
| `imageryTilesComposited`, `imageryMainThreadMilliseconds` | imagery GPU composition over the last frame (redraws after `invalidate` included) |
| `imageryCompositionsPending` | compositions waiting for a later frame's budget |
| `imageryRecompositionsPending` | textures still to redraw after `MapStyleSource.invalidate` (see `map-styles`) |
| `imageryLayers` | `<Imagery>` layers with at least one source |
| `atmosphere` | null without `<Atmosphere>`; `ready` turns true once lookup textures exist |
| `camera` | `earth.camera.getView()`: centre, MapLibre `zoom`, heading, pitch (null before the first frame) |
| `loaded`, `idle` | the `load` event fired; nothing is moving, loading or composing (see `camera-and-events`) |
| `shadersCompiling` | shaders compiling in the background: what they draw is not on screen yet (a new atmosphere or render pass shows once its composite compiled, the previous output staying meanwhile; the labels and buildings of a style added at runtime show once theirs compiled) |
| `shadersKept` | shader pipelines nothing draws with now, kept up to a minute (64 at most) so objects that come back (a scatter placed again, a layer switched on again) draw at once instead of compiling |

In React, get the Earth with `useEarth()`; for a HUD use `useEarth(selector)` or `useEarthView(selector)` (see
`react-hooks-and-frame-loop`).

### Diagnose by symptom

| Symptom | Check | Likely cause and fix |
| --- | --- | --- |
| Error `useEarth: call it inside <EarthProvider>` or `<Earth> must sit inside <EarthProvider>` | component tree | wrap the `<Canvas>` (and any panel that reads the map) in `<EarthProvider>` |
| Error `must sit inside <Imagery>` / `<Terrain>` | tree | put the source component in its layer |
| Nothing at all, `terrain` is null | `inspect().terrain` | `<Terrain>` has no source child |
| `tilesLoaded` stays 0, network errors | DevTools network | wrong terrain URL (it must hold `layer.json`), CORS, or offline |
| Terrain is black | lights | no `<Atmosphere>` and no lights: add one or the other |
| Terrain grey, no imagery | `imageryLayers`, network | `<Imagery>` missing a source, wrong template, `levels` past the server's max zoom (404s) |
| No sky for the first seconds | `atmosphere.ready` | lookup textures still generating; wait |
| Haze bands from orbit, console warning | renderer options | `reversedDepthBuffer: true` on the renderer |
| Globe clipped or flickering at start | camera | `far` below planet scale; use `near: 1, far: 1e8` |
| Objects jitter close up | `renderer.highPrecision` | must be true (`<Earth>` sets it); keep vertices local, position objects |
| Errors about `instanceof` or node materials | `pnpm why three` | two copies of three; pin `three@0.187.0` |
| `idle` never fires, or frames slow with plugins | `inspect().plugins` | a plugin with `ready: false` or a pending `trackLoading`, or high `updateMilliseconds`; see `write-a-plugin` |
| A plugin's screen effect or draped layer does not show | `inspect().renderPasses`, `inspect().drapedLayers` | a pass with `active: false` (no `<RenderPipeline>` hosts it) or an `error`; a layer with `regionsDrawn: 0` (bounds null or elsewhere); see `write-a-plugin` |
| Blank in headless Chromium | browser flags | WebGPU needs a headed browser, see the test recipe |

### Tune performance

| Knob | Where | Effect |
| --- | --- | --- |
| `errorTargetPixels` (default 2, from 3d-tiles-renderer's recommended quantized-mesh settings) | `<Terrain>` | higher loads fewer, coarser tiles; try 4 to 8 on phones |
| `memoryBudgetBytes` (default 300 MB) | `<Terrain>` | tile cache ceiling; lower on low-memory phones |
| `imageryCompositionBudgetMilliseconds` (default 2) | `<Terrain>` | main-thread time per frame for imagery composition; lower smooths panning, higher fills imagery faster |
| `dpr={[1, 2]}` | `<Canvas>` | caps pixel ratio; 3x phones otherwise render 2.25 times the pixels |
| `antialias` | `<Canvas renderer>` | 4× MSAA costs fill rate: 8–11% of the GPU time on an M4 at 1600×900 (2–5% at pixel ratio 2), 0.5 ms of a 5 ms frame at 2880×1800, and 13 ms with Gaussian splats; terrain flickers no more without it while FXAA is on. With an atmosphere, FXAA smooths the edges by itself: compare thin things in motion (wires, grass) before you turn MSAA off |
| `<AtmosphereAerialPerspectiveVolume />` | `<Atmosphere>` | haze from a small volume rather than the model per pixel: about as much less, same picture |
| `resolutionScale` (default 1) | `<RenderPipeline>` | the share of the canvas's width and height the 3D scene and its composite are drawn at, FXAA scaling up to the canvas; `'auto'` lowers it to 0.85, 0.7, then 0.6 on a GPU too slow for 60 fps (see below) |
| `frameloop="demand"` | `<Canvas>` | no rendering while nothing moves; `<EarthControls>` asks for frames on input (see `react-hooks-and-frame-loop`) |
| atmosphere `textureSizesTexels` | `AtmosphereParameters` | smaller lookup textures generate faster |

Measure frame time on the target device, not on a desktop or a CPU rasteriser. `imageryMainThreadMilliseconds`
shows the library's own main-thread imagery cost per frame.

### Lower the render scale on slow GPUs

On a phone or an integrated GPU (Intel Iris Xe) the scene pass and the composite cost per pixel. `resolutionScale="auto"`
on `<RenderPipeline>` (`resolutionScale: 'auto'` on `EarthRenderPipeline`) measures the frames the earth asked for (a camera
move, an animation; not pauses, not before the first view loads, not while shaders compile) a second at a time and steps
through `AUTO_RESOLUTION_SCALES` (1, 0.85, 0.7, 0.6) while they are slower than 50 per second, trying a step finer once they
are quick again, and keeping it only while it holds about 55 per second (waiting longer after each try that fails). When the lowest scale shortened nothing (the main thread or a
30 Hz display sets the frame rate), it goes back to full resolution and stays. A change resizes render targets only, never a
shader. The console tells of each step. Clouds keep their own `quality: 'auto'` on top of it. A number fixes the scale.

```tsx
import { Atmosphere, Earth, RenderPipeline, useEarthRenderPipeline } from '@earthkit/globe/react'
import { useEffect } from 'react'

// Inside <RenderPipeline>: hands the scale drawn now to a panel outside the canvas, each time it changes.
function RenderScale({ onScale }: { onScale: (scale: number) => void }) {
  const pipeline = useEarthRenderPipeline()
  useEffect(() => {
    const listener = ({ resolutionScale }: { resolutionScale: number }) => onScale(resolutionScale)
    onScale(pipeline.currentResolutionScale)
    pipeline.addEventListener('resolutionscalechange', listener)
    return () => pipeline.removeEventListener('resolutionscalechange', listener)
  }, [pipeline, onScale])
  return null
}

export const Map = ({ onScale }: { onScale: (scale: number) => void }) => (
  <Earth>
    <RenderPipeline resolutionScale="auto">
      <Atmosphere />
      <RenderScale onScale={onScale} />
    </RenderPipeline>
  </Earth>
)
```

With `attachInputs` (a scene pass of your own) the scale sizes the composite only: give your pass `currentResolutionScale` with
`setResolutionScale` before attaching, then the event's `resolutionScale` on each `'resolutionscalechange'` (one fires on attach at a
scale other than 1). A pass's own `rtt(color)` before FXAA follows the scale; one
made with a `resolutionScale` of its own keeps it. Without FXAA (`antialiasing="none"`, or no `<Atmosphere>`) the canvas
samples the smaller scene bilinearly. Text in draped imagery softens below 0.85; compare before you fix a lower number.

### Show frame rate and frame times

`<PerformanceStats />` inside `<Earth>` is a ready-made overlay. For a panel of the app's own, `usePerformanceSample()`
returns a `PerformanceSample` (frame rate, frame intervals, CPU and GPU frame times, draw calls, triangles, GPU and
JavaScript memory) as React state a few times a second, null until the first. `usePerformanceMonitor()` returns the
underlying `PerformanceMonitor` without re-rendering, to read `monitor.sample()` yourself. GPU time is null unless
the canvas renderer has `trackTimestamp: true` and the device has timestamp queries.

```tsx
import { Canvas } from '@react-three/fiber'
import type { PerformanceSample } from '@earthkit/globe'
import { Earth, EarthProvider, usePerformanceSample } from '@earthkit/globe/react'
import { useEffect, useState } from 'react'

// Inside <Earth>: lifts the sample out to a panel outside the canvas.
function FrameStatistics({ onSample }: { onSample: (sample: PerformanceSample | null) => void }) {
  const sample = usePerformanceSample({ refreshesPerSecond: 2 })
  useEffect(() => onSample(sample), [sample, onSample])
  return null
}

export function App() {
  const [sample, setSample] = useState<PerformanceSample | null>(null)
  return (
    <>
      <EarthProvider>
        <Canvas renderer={{ trackTimestamp: true }}>
          <Earth>
            <FrameStatistics onSample={setSample} />
          </Earth>
        </Canvas>
      </EarthProvider>
      <p>
        {sample === null ? '…' : `${sample.framesPerSecond.toFixed(0)} fps, ${sample.drawCalls} draw calls`}
        {sample?.gpuFrameMilliseconds == null ? '' : `, GPU ${sample.gpuFrameMilliseconds.toFixed(1)} ms`}
      </p>
    </>
  )
}
```

### Check a map in an automated browser (Playwright)

Headless Chromium drops the GPU instance when it presents a WebGPU canvas. Use a headed Chromium (under
`xvfb-run -a` on Linux CI) with SwiftShader's Vulkan backend:

```js no-check
const browser = await chromium.launch({
  headless: false,
  args: ['--enable-unsafe-webgpu', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader'],
})
const page = await browser.newPage()
await page.goto('http://localhost:5173')
// window.earth is set by the app in development (see getting-started)
// `idle`: camera still, no tile or imagery loading or waiting, atmosphere ready (the `idle` event).
await page.waitForFunction(() => window.earth?.inspect().idle === true, null, { timeout: 240_000, polling: 500 })
await page.screenshot({ path: 'map.png' })
```

SwiftShader is a CPU rasteriser: use it for correctness, never for frame times. Paced atmosphere generation
takes minutes on it: generate in one go with `generationBudgetMillisecondsPerFrame={Infinity}`.

## Common Mistakes

### HIGH: Judging performance on SwiftShader or a desktop GPU

Numbers from CI or a laptop say nothing about a Pixel or an iPhone. Profile on the device.

### MEDIUM: Expecting `resolutionScale` to make the clouds cheaper

The clouds draw at their own share of the canvas (`quality: 'auto'` lowers it apart). The render scale saves the scene pass
and the composite only: on an M4 at 1080p about 3 ms of a 7.7 ms frame, of which a scale of 0.7 saves about half.

### HIGH: Polling `inspect()` into React state every frame

See `react-hooks-and-frame-loop`: use `useEarth(selector)` or `useEarthView(selector)`.

### MEDIUM: Screenshotting before tiles settle

Wait for `tilesDownloading === 0 && tilesParsing === 0`, then a few more frames for tile fades and
imagery composition, as the library's own browser checks do.

## Completion

- The symptom is gone and `inspect()` shows settled tiles (`tilesDownloading` and `tilesParsing` at 0)
  and, with an atmosphere, `ready: true`.
- For performance work, note the device, the knob values and the frame time before and after.
