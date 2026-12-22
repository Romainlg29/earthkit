---
name: custom-camera-controller
description: >
  Use when an earthkit app needs a camera other than the default map controls: walking on the terrain in first person
  (WASD and mouse look, pointer lock, gamepad), flying freely like a drone, orbiting a place or following a moving object (a
  boat, a vehicle, a player) for a showcase or a game, switching between such cameras, or writing a controller of its
  own with the helpers (held keys, pointer look, gamepad, terrain height, staying above the ground).
metadata:
  purpose: 'Documents @earthkit/controls: FirstPersonController, FlyController, OrbitTargetController, the LookController base, the KeyState, PointerLook and geodesy helpers, useCameraController, and how they plug into EarthViewControls / <EarthControls> through the CameraController interface.'
  type: framework
  framework: 'react'
  library: '@earthkit/controls'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/controls/src/LookController.ts'
  - 'Romainlg29/earthkit:packages/controls/src/FirstPersonController.ts'
  - 'Romainlg29/earthkit:packages/controls/src/FlyController.ts'
  - 'Romainlg29/earthkit:packages/controls/src/OrbitTargetController.ts'
  - 'Romainlg29/earthkit:packages/controls/src/KeyState.ts'
  - 'Romainlg29/earthkit:packages/controls/src/PointerLook.ts'
  - 'Romainlg29/earthkit:packages/controls/src/GamepadInput.ts'
  - 'Romainlg29/earthkit:packages/controls/src/geodesy.ts'
  - 'Romainlg29/earthkit:packages/controls/src/orientation.ts'
  - 'Romainlg29/earthkit:packages/controls/src/react/index.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/CameraController.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/EarthViewControls.ts'
requires:
  - '@earthkit/globe#getting-started'
  - '@earthkit/globe#map-controls'
---

# Custom camera controllers

Read `@earthkit/globe#getting-started` and the "Your own camera controller" section of `@earthkit/globe#map-controls`
first. `EarthViewControls` (`<EarthControls>` in React) hands the camera to one `CameraController` on the globe and one
on the flat map. `@earthkit/controls` ships three for the globe, built only on the public API, and the pieces to write
more:

| Controller | Input | For |
| --- | --- | --- |
| `FirstPersonController` | `W` `A` `S` `D` walk, `Shift` runs, the mouse looks | walking the terrain, eyes `eyeHeightMeters` up |
| `FlyController` | `W` `S` where it looks, `A` `D` sideways, `E`/`Space` up, `Q`/`C` down, `Shift` faster | drone flight, speed scaled by height |
| `OrbitTargetController` | drag turns around, wheel closer or farther | a place or a moving object, for showcases and games |

The touch gestures, box zoom and the map's accessibility keep working around them. They move the camera on the globe:
on the flat map, keep the default `FlatMapController`.

## Setup

```sh
pnpm add @earthkit/controls@beta
```

```tsx
import { FlyController } from '@earthkit/controls'
import { useCameraController } from '@earthkit/controls/react'
import { Earth, EarthProvider, EarthControls, EarthControlsBoxZoom } from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'

function Drone() {
  // Made once for this <Earth>; <EarthControls> disposes it.
  const fly = useCameraController(earth => new FlyController(earth))
  // No keyboard part: the arrows of the default keyboard would fly the camera too.
  return <EarthControls globe={fly}><EarthControlsBoxZoom /></EarthControls>
}

export function App() {
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <Drone />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

Vanilla:

```ts
import { FirstPersonController } from '@earthkit/controls'
import { Earth, EarthViewControls } from '@earthkit/globe'
import { PerspectiveCamera } from 'three'

const earth = new Earth()
const camera = new PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 1e8)
const element = document.querySelector('canvas')!
const controls = new EarthViewControls(earth, { globe: new FirstPersonController(earth) })
controls.keyboard.enabled = false
controls.setCamera(camera)
controls.attach(element)
// Each frame, before earth.update: controls.update(deltaSeconds)
```

The keys reach the controller while the map has focus: a click on the map, or `Tab` to it, gives it.

## Core Patterns

### Walk with pointer lock

```ts
import { FirstPersonController } from '@earthkit/controls'
import type { Earth } from '@earthkit/globe'

export function createWalker(earth: Earth) {
  const walker = new FirstPersonController(earth)
  walker.pointerLock = true // a click locks the mouse: every move looks, until Escape
  walker.eyeHeightMeters = 1.6
  walker.walkSpeedMetersPerSecond = 3
  return walker
}
```

From high up, the camera comes down to the ground smoothly (`heightFollowPerSecond`, 10 per second); it never goes below the eyes'
height. Over the coarse tiles that load first, it stays above the ground by as much as they may be wrong
(`earth.terrain.sampleElevationErrorMeters`), so a long way down goes as fast as the terrain loads; where a 3D
tileset stands it waits until nothing loads. Looking up on the way down stops it there, since the ground is then out of view. Where no terrain tile was seen under
it, it keeps its height.

### Play with a gamepad

The three controllers follow the first connected gamepad with the standard layout, alongside the keys and the mouse:

| Input | Walk | Fly | Orbit |
| --- | --- | --- | --- |
| Left stick | walks | flies | |
| Right stick | looks | looks | turns around the target |
| Triggers | | right climbs, left descends | right closer, left farther |
| Right bumper | runs (or press the left stick) | faster | |

A browser shows a gamepad to the page only after one of its buttons is pressed. `controller.gamepad` has the settings:
`enabled`, `deadZone` (0.2) and `index` (which gamepad, for local multiplayer). `gamepadLookRadiansPerSecond` sets how fast
the right stick turns. Read the buttons the controllers leave free yourself, once per frame:

```ts
import { FirstPersonController, GAMEPAD_BUTTONS } from '@earthkit/controls'

declare const walker: FirstPersonController

export const wantsToJump = () => walker.keys.isHeld('Space') || walker.gamepad.isPressed(GAMEPAD_BUTTONS.bottom)
```

A controller of your own reads `this.gamepad.leftStick` in `move` (right and down positive); `LookController` polls it.

### Follow a moving object

```ts
import { OrbitTargetController } from '@earthkit/controls'
import type { Earth, GeographicTuple } from '@earthkit/globe'

export function followBoat(earth: Earth, boatPosition: () => GeographicTuple) {
  const orbit = new OrbitTargetController(earth, { target: boatPosition, distanceMeters: 120, pitchDegrees: -20 })
  orbit.autoRotateRadiansPerSecond = 0.1
  orbit.followPerSecond = 4 // catches up with the boat smoothly; Infinity for a rigid follow
  return orbit
}
```

The target function is read every frame; returning null holds the camera. After pointing `target` somewhere far,
`jumpToTarget()` skips the easing.

### Switch cameras

`<EarthControls>` reads `globe` on mount: give it a new `key` to swap controllers.

```tsx
import { FlyController, OrbitTargetController } from '@earthkit/controls'
import { EarthControls, EarthControlsBoxZoom, EarthControlsDefaults, useEarth } from '@earthkit/globe/react'
import { useMemo } from 'react'

export function Cameras({ mode }: { mode: 'map' | 'fly' | 'orbit' }) {
  const earth = useEarth()
  const globe = useMemo(() => {
    if (mode === 'fly') return new FlyController(earth)
    if (mode === 'orbit') return new OrbitTargetController(earth, { target: [6.86, 45.83] })
    return undefined
  }, [earth, mode])
  return (
    <EarthControls key={mode} globe={globe}>
      {mode === 'map' ? <EarthControlsDefaults /> : <EarthControlsBoxZoom />}
    </EarthControls>
  )
}
```

### Write your own on `LookController`

`LookController` reads where the camera looks each frame (so a camera animation in between is picked up), adds the
pointer's look into `view`, calls `move`, then levels the camera where it now stands. Implement `move` from `keys`:

```ts
import { clampAboveTerrain, localFrameAt, LookController } from '@earthkit/controls'
import { Vector3, type Camera } from 'three'

const east = new Vector3()
const north = new Vector3()
const up = new Vector3()

/** Glides at a fixed height, R and F to change it. */
export class GliderController extends LookController {
  speedMetersPerSecond = 40

  protected move(camera: Camera, deltaSeconds: number) {
    localFrameAt(camera.position, east, north, up)
    const heading = this.view.headingRadians
    camera.position
      .addScaledVector(north, Math.cos(heading) * this.speedMetersPerSecond * deltaSeconds)
      .addScaledVector(east, Math.sin(heading) * this.speedMetersPerSecond * deltaSeconds)
      .addScaledVector(up, this.keys.axis('KeyR', 'KeyF') * 20 * deltaSeconds)
    clampAboveTerrain(this.earth, camera, 50)
  }
}
```

For input of another shape, implement `CameraController` directly and use the helpers: `KeyState` (keys held, by
`KeyboardEvent.code`), `GamepadInput` (sticks, triggers and buttons), `PointerLook` (drag or pointer-lock travel), `groundHeightMeters` and `clampAboveTerrain` (the
terrain under a position, from the loaded tiles, no raycast), `geodeticFromCartesian`, `readHeadingPitch` and
`orientCamera` (level heading and pitch in the local frame). To keep the map's own drag, turn, wheel and fling on a
surface of your own, extend `PointerCameraController` from `@earthkit/globe` instead.

## Common Mistakes

- Leaving the default keyboard on with these controllers: its arrows start camera animations of their own, which
  `OrbitTargetController` undoes each frame and which stop `FlyController`'s momentum. Give `<EarthControls>` children that leave out
  `<EarthControlsKeyboard>` (`<EarthControlsBoxZoom />` alone, say), or set `controls.keyboard.enabled = false`.
- Expecting keys before the map has focus: the controllers listen on the map's element. Click it, or focus it.
- Passing a new controller to a mounted `<EarthControls>`: it reads `globe` once. Change `key` to swap.
- Disposing the controller yourself while `EarthControls` (or `EarthViewControls`) holds it: they dispose it.
- Giving one of these as `flatMap`: they work in the globe's frame. Keep the default flat map controller.
- Moving the camera in `useFrame` after `<EarthControls>` updates: the controller reads the camera each frame, so set
  the controller's settings (`target`, `distanceMeters`, `headingRadians`) instead of the camera.

## Completion

- The camera moves with the keys and the mouse once the map is clicked, and stays above the terrain.
- The `EarthControlsKeyboard` part is left out of `<EarthControls>` with the walking and flying controllers.
- Switching cameras remounts `<EarthControls>` with a new `key`.
