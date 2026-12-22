# @earthkit/controls

[![npm](https://img.shields.io/npm/v/@earthkit/controls/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/controls)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

> **Beta:** APIs, defaults and behaviour may still change between `0.1.0-beta.*` releases without a deprecation period.
> Pin an exact version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading. [Docs](https://romainlg29.github.io/earthkit/) · [Playground](https://romainlg29.github.io/earthkit/playground/) ·
> [Report an issue](https://github.com/Romainlg29/earthkit/issues)

Camera controllers for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit), built only on its public
`CameraController` interface: walk the terrain in first person, fly like a drone, or orbit a place or a moving object.
Touch gestures, box zoom and the map's accessibility keep working around them.

| Controller | Input |
| --- | --- |
| `FirstPersonController` | `W` `A` `S` `D` walk, `Shift` runs, the mouse looks (drag, or `pointerLock`); eyes above the terrain |
| `FlyController` | `W` `S` where it looks, `A` `D` sideways, `E` / `Space` up, `Q` / `C` down, `Shift` faster; speed scaled by height |
| `OrbitTargetController` | drag turns around the target, wheel closer or farther; follows a moving target, `autoRotateRadiansPerSecond` |

```sh
pnpm add -E @earthkit/controls@beta @earthkit/globe@beta three@0.187.0
```

```tsx no-check
import { FlyController } from '@earthkit/controls'
import { useCameraController } from '@earthkit/controls/react'
import { Earth, EarthControls, EarthControlsBoxZoom } from '@earthkit/globe/react'

function Drone() {
  const fly = useCameraController(earth => new FlyController(earth))
  return <EarthControls globe={fly}><EarthControlsBoxZoom /></EarthControls>
}
```

Vanilla three.js: `new EarthViewControls(earth, { globe: new FlyController(earth) })`, then `setCamera`, `attach` and
`update` each frame before `earth.update`.

All three follow a gamepad too: sticks move and look, triggers climb and descend (or move closer and farther).

To write your own, extend `LookController` (pointer look, gamepad and held keys, levelled each frame) and implement `move`, or use
the helpers on their own: `KeyState`, `PointerLook`, `GamepadInput`, `groundHeightMeters`, `clampAboveTerrain`, `readHeadingPitch`,
`orientCamera`.

## Agent skills

The package ships skills for coding agents in `skills/`:

| Skill | Use when |
| --- | --- |
| `@earthkit/controls#custom-camera-controller` | an app needs a first-person, drone or orbiting camera, switches cameras, or writes its own controller |

Load one with `npx @tanstack/intent@latest load @earthkit/controls#custom-camera-controller`.

## License

MIT
