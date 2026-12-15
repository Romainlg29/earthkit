---
name: add-screen-effects
description: >
  Use when an earthkit globe needs screen effects over the rendered picture: bloom (glow around the sun, glints and city
  lights), colour grading (brightness, contrast, saturation), a vignette, or a custom full-screen effect of the app's own
  or from another package (underwater tint, a rain or snow overlay, a damage flash) that is added and removed at runtime,
  turned on and off without cost, and composited with the atmosphere in the right stage.
metadata:
  purpose: 'Documents @earthkit/postprocessing: the ScreenEffect base class, the Bloom, ColorGrading and Vignette effects, the <Effect>, <Bloom>, <ColorGrading> and <Vignette> components, stages, ordering and cost.'
  type: framework
  framework: 'react'
  library: '@earthkit/postprocessing'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/postprocessing/src/ScreenEffect.ts'
  - 'Romainlg29/earthkit:packages/postprocessing/src/effects/Bloom.ts'
  - 'Romainlg29/earthkit:packages/postprocessing/src/effects/ColorGrading.ts'
  - 'Romainlg29/earthkit:packages/postprocessing/src/effects/Vignette.ts'
  - 'Romainlg29/earthkit:packages/postprocessing/src/react/index.tsx'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/plugins/renderPasses.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/screenNodes.ts'
requires:
  - '@earthkit/globe#atmosphere-and-sun'
  - '@earthkit/globe#write-a-plugin'
---

# Screen effects

Read `@earthkit/globe#atmosphere-and-sun` (the render pipeline and its stages) first.

`@earthkit/postprocessing` is small on purpose: one base class, `ScreenEffect`, and a few optional effects built on it.
Every effect is its own plugin that registers one render pass on the earth's `EarthRenderPipeline`. There is no
all-in-one plugin: add only the effects you use, from the app or from another package, and remove them at any time.

## Setup

```sh
pnpm add -E @earthkit/postprocessing@beta @earthkit/globe@beta three@0.187.0
```

```tsx no-check
import { Atmosphere, Earth, EarthProvider, RenderPipeline } from '@earthkit/globe/react'
import { Bloom, ColorGrading, Vignette } from '@earthkit/postprocessing/react'

export function Scene() {
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <RenderPipeline>
            <Atmosphere />
            <Bloom strength={0.4} />
            <ColorGrading contrast={1.05} saturation={1.1} />
            <Vignette strength={0.4} />
          </RenderPipeline>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

Vanilla, each effect is a plugin:

```ts
import type { Earth } from '@earthkit/globe'
import { Bloom, Vignette } from '@earthkit/postprocessing'

export function addEffects(earth: Earth) {
  const bloom = new Bloom({ strength: 0.4 })
  earth.addPlugin(bloom)
  earth.addPlugin(new Vignette())
  bloom.setSettings({ threshold: 1.5 }) // a uniform: nothing rebuilds
  bloom.active = false // its pass is removed: no cost until turned on again
  bloom.setSettings({ strength: 0 }) // the same: a zero strength drops the pass too, unless it stands by (`Bloom` and `Vignette`; `ColorGrading` with every setting at 1)
  return () => earth.removePlugin(bloom)
}
```

## Core Patterns

### Stages

Each effect runs in one stage of the pipeline:

| Stage | Colour it receives | Effects |
| --- | --- | --- |
| `scene` | the scene before the atmosphere | outlines, effects hazed like the ground |
| `radiance` | linear HDR, after the sky and the haze | `Bloom`, weather overlays |
| `display` | tone-mapped, before FXAA | `ColorGrading`, `Vignette` |

Within a stage, lower `order` runs first, then the order the effects were added.

### An effect of your own

Subclass `ScreenEffect`, give it a name and a stage, and write `build`. Keep settings in uniforms.

```ts
import type { RenderPassInputs } from '@earthkit/globe/plugin'
import { ScreenEffect, type ScreenEffectOptions } from '@earthkit/postprocessing'
import { Color } from 'three'
import { uniform, vec4 } from 'three/tsl'
import type { Node } from 'three/webgpu'

export class Underwater extends ScreenEffect {
  readonly tint = uniform(new Color('#2a6f8f'))

  constructor(options: ScreenEffectOptions = {}) {
    super({ name: '@acme/underwater', stage: 'radiance' }, options)
  }

  protected build({ color }: RenderPassInputs): Node {
    return vec4(color.rgb.mul(this.tint), color.a) as unknown as Node
  }
}
```

In React, mount any effect with `<Effect>`, inside `<RenderPipeline>` (an effect outside one throws, stating the fix):

```tsx no-check
const underwater = useInstance(() => new Underwater(), [])
return <Effect effect={underwater} active={diving} />
```

For a component of its own with props that follow settings, give the effect a `setSettings` and wrap it with
`useScreenEffect` (`@earthkit/postprocessing/react`): a prop left out goes back to its default.

```tsx no-check
function Underwater({ ref, name, order, ...settings }: UnderwaterProps) {
  useScreenEffect(() => new UnderwaterImpl({ name, order, ...settings }), UNDERWATER_DEFAULTS, settings, ref)
  return null
}
```

A package does the same: it owns its effect classes (`@earthkit/weather/effects` has `Precipitation`, its rain and snow).
When a setting makes the effect invisible (no rain falling), override `wantsPass()` to return false then. Call
`changed()` after each settings change: it syncs the pass (it goes as with `active = false`, while `active` stays the
app's switch) and asks for a frame, so an on-demand render loop shows the change. For the
pixel's ray or the scene's distance, use the globe's screen helpers (`createScreenCameraNodes`, `screenViewDirection`,
`viewZFromDepth`, see atmosphere-and-sun), and `getEastNorthUpAxes` and `getHeightAboveEllipsoidMeters` for the axes and
height around the camera.

### Bloom

`Bloom` (`strength` 0.3, `radius` 0.4, `threshold` 1) glows pixels brighter than `threshold` after exposure, so the
same pixels glow at noon and at dusk. It renders its stage to a half-float target and blurs at five sizes.

### A cinematic look

`ColorGrading` takes `brightness`, `power`, `contrast` and `saturation`, all 1 by default. `power` raises each display
channel to that power: over 1 deepens the mid tones without moving black or white. A filmic grade for aerial views of
the globe is a little punch and colour, a faint glow on the brightest highlights only (a low `threshold` hazes every bright cloud) and a soft vignette:

```tsx no-check
<RenderPipeline>
  <Atmosphere />
  <Bloom strength={0.1} threshold={4} />
  <ColorGrading power={1.15} saturation={1.15} />
  <Vignette strength={0.3} />
</RenderPipeline>
```

## Standing by

An effect whose settings move in and out of their visible range at run time (rain starting, a slider through 0) sets
`standby: true` in its definition (`super({ name, stage, standby: true })`): while it is `active` its pass stays built, skipped by a
uniform branch while there is nothing to draw, so turning it visible compiles no shader. Without it, adding the pass rebuilds the output
(a hitch of up to a second on some GPUs). `inspect().drawing` says whether it draws; `@earthkit/weather`'s effects stand by.
`active = false` still removes the pass.
The branch skips per-pixel work only: an effect that renders a target of its own (an `rtt`) sets that target's `autoUpdate`
from `isDrawing` in an overridden `syncPass`. `Bloom` does not stand by.

## Common Mistakes

- **Two effects with one name.** Names are unique on an earth: give a second `Vignette` its own `name`.
- **Changing a setting by re-adding the effect.** Settings are uniforms: call `setSettings` (writing `.value` directly skips adding
  or dropping the pass at the settings that change nothing). Re-adding rebuilds the pipeline from that pass on.
- **Disabling by removing and re-creating.** Set `active = false`: the pass goes, the effect stays installed.
- **Reading three's `cameraWorldMatrix` in `build`.** In a full-screen pass it is the pass's camera, not the scene's: use
  `createScreenCameraNodes(inputs.camera)`.
- **Grading in `radiance`.** Contrast and saturation belong on tone-mapped colour (`display`), or they change with the
  exposure.

## Completion

- The effect is listed `active` in `earth.inspect().renderPasses` (unless its settings change nothing: `Bloom` or `Vignette`
  at a strength of 0, `ColorGrading` with every setting at 1), and `earth.inspect().plugins` shows its
  `{ stage, order, active, registered, drawing }`.
- It shows with and without `<Atmosphere>` inside `<RenderPipeline>`, on WebGPU and with `forceWebGL`.
- Changing a setting does not rebuild the pipeline; toggling `active` rebuilds it once.
