---
name: react-hooks-and-frame-loop
description: >
  Use when React UI or per-frame code needs the earthkit globe: reading tile counts or other
  Earth state into components (HUD, loading indicator, a loading screen or Suspense until the first view loads), running code every frame after tiles update,
  getting the vanilla Earth object inside R3F, ordering frame callbacks, or using frameloop="demand"
  to save battery.
metadata:
  purpose: 'Documents useEarth and useEarthView (selector hooks on frame-fed stores), useStore, useEarthFrame and useEarthLoaded (with Suspense), the R3F v10 scheduler ids the library registers, and on-demand rendering.'
  type: framework
  framework: 'react'
  library: '@earthkit/globe'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/hooks.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/context.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/useStore.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/store.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/Earth.tsx'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/EarthControls.tsx'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/Terrain.tsx'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/useInstance.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/events.ts'
requires:
  - getting-started
---

# React hooks and the frame loop

Read `getting-started` first. `useEarth`, `useEarthView`, `useEarthCamera`, `useEarthEvent`, `useEarthLoaded` work anywhere under
`<EarthProvider>`, inside or outside `<Canvas>`. `useEarthFrame` and R3F's own hooks need the canvas (inside `<Earth>`).

## Core Patterns

### Get the vanilla Earth

```tsx
import { useEarth } from '@earthkit/globe/react'

export function LogOnce() {
  const earth = useEarth() // the vanilla Earth (a three.js Group); reading it never re-renders
  console.log(earth.inspect())
  return null
}
```

Everything the vanilla API offers is available from there: `earth.terrain`, `earth.atmosphere`,
`earth.date`, `earth.camera`, `earth.inspect()`. `useEarthCamera()` returns `earth.camera`, and
`useEarthEvent('moveend', handler)` listens to the Earth's events (see `camera-and-events`).

### Show Earth state in the UI without re-rendering every frame

`useEarth(selector)` and `useEarthView(selector)` read two stores that the Earth writes from its frame loop,
and only when a value changed: nothing is written, and no component renders, while the map is idle. A component
renders again only when the value its selector picked changed, compared one level deep, so an inline tuple
such as `useEarthView(view => [view.center[0], view.center[1]])` never loops.

| Hook | Picks from | Fields |
|---|---|---|
| `useEarth(selector)` | `EarthState` | `instance` (the vanilla `Earth`), `loaded`, `idle`, `viewMode`, `viewMorph`, `viewTransitioning` |
| `useEarthView(selector)` | `EarthViewState` | `ready`, `center` (`[longitudeDegrees, latitudeDegrees, heightMeters]`), `zoom`, `headingDegrees`, `pitchDegrees`, `distanceMeters` |

`useEarth()` with no selector returns the vanilla `Earth`. The view store is written when the camera moves
(a `zoom` readout needs no per-frame code); the numbers are zeros until `ready`. For other numbers (tile counts,
memory) read `earth.inspect()` in a handler or in `useEarthFrame`, never in render. View values follow camera moves only:
terrain loading under a still camera does not update them. They are read on the ellipsoid, without terrain
(`center[2]` about 0 on the globe, `zoom` not following the ground); call `earth.camera.getView()` for terrain values.

A component under `<Canvas>` lives in the R3F renderer and cannot return DOM elements, but the provider sits
outside it: put the HUD beside the canvas and read the view there.

```tsx
import { Canvas } from '@react-three/fiber'
import { Earth, EarthProvider, useEarthView } from '@earthkit/globe/react'

function ZoomReadout() {
  const zoom = useEarthView(view => Math.round(view.zoom * 10) / 10)
  return <div style={{ position: 'absolute', top: 8, left: 8 }}>zoom {zoom}</div>
}

export function App() {
  return (
    <EarthProvider>
      <ZoomReadout />
      <Canvas renderer={{ reversedDepthBuffer: true }}>
        <Earth />
      </Canvas>
    </EarthProvider>
  )
}
```

`createStore(initialState)` and `useStore(store, selector)` are the same machinery for your own state (`getState`,
`setState`, `subscribe`; `setState` does nothing when every field it sets is unchanged), so a plugin can keep its
state in a store that apps read the same way.

### Wait for the first view to load

`useEarthLoaded()` is false until the first view has finished loading (the `load` event: terrain and imagery,
the atmosphere's lookup textures, the plugins' own loading such as the clouds' noise, and the shaders that
compile in the background), then true, rendering once more. `useEarthLoaded({ suspend: true })` suspends the
component instead, so the `<Suspense>` around it shows its fallback meanwhile. In vanilla, `await earth.whenLoaded()`.

```tsx
import { Suspense, useEffect, useRef, type ReactNode } from 'react'
import { useEarthLoaded } from '@earthkit/globe/react'

// Anywhere under <EarthProvider>, outside the canvas too: hides the app's loading screen, once.
export function LoadingReporter({ onLoaded }: { onLoaded: () => void }) {
  const loaded = useEarthLoaded()
  const latest = useRef(onLoaded)
  latest.current = onLoaded
  useEffect(() => {
    if (loaded) latest.current()
  }, [loaded])
  return null
}

// Inside <Earth>, next to the layers: overlays and UI that mount once the first view has loaded.
function AfterLoad({ children }: { children: ReactNode }) {
  useEarthLoaded({ suspend: true })
  return <>{children}</>
}

export function WhenLoaded({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <AfterLoad>{children}</AfterLoad>
    </Suspense>
  )
}
```

The `<Suspense>` must sit inside `<Earth>`, right around what suspends. Without one there, the `<Canvas>`'s own
boundary catches the suspension: `<Earth>` never mounts, never loads, and the canvas stays blank with no warning.
Never put `<Terrain>`, `<Imagery>`, `<Atmosphere>`, their sources or the plugins they use inside `<WhenLoaded>`:
they would wait for a load they are part of, and `load` would fire at once on an empty globe. `load` fires once;
`idle` (`useEarthEvent('idle', …)`) fires after every change settles.

### Run code every frame, after tiles update

```tsx
import { useEarthFrame } from '@earthkit/globe/react'
import { useRef } from 'react'
import type { Mesh } from 'three'

export function Spinner() {
  const mesh = useRef<Mesh>(null)
  useEarthFrame((earth, deltaSeconds) => {
    if (mesh.current) mesh.current.rotation.z += deltaSeconds
  })
  return (
    <mesh ref={mesh}>
      <boxGeometry args={[100, 100, 100]} />
      <meshStandardNodeMaterial />
    </mesh>
  )
}
```

`useEarthFrame` runs after the `earth:update` job and never causes a React render.

### Order your own frame jobs

The library registers two R3F v10 scheduler jobs in the `update` phase:

| id | does | order |
| --- | --- | --- |
| `earth:controls` | moves the camera from input, refits near/far | before `earth:update` |
| `earth:update` | selects and loads tiles for the camera, composes imagery, aims the sun | then render |

A camera animation must run before `earth:update` so tiles are chosen for the final camera:

```tsx
import { useFrame } from '@react-three/fiber'

export function FlyNorth() {
  useFrame(({ camera }, deltaSeconds) => {
    camera.position.z += 1000 * deltaSeconds
    camera.updateMatrixWorld()
  }, { phase: 'update', before: 'earth:update', after: 'earth:controls' })
  return null
}
```

### Render only when something changes

`<Canvas frameloop="demand">` works: `<Terrain>` invalidates when tiles finish loading or imagery is
still being composed, `<Atmosphere>` invalidates once its lookup textures are ready, and `<Earth>`
invalidates on `earth.camera.jumpTo` (the `framerequest` event) and for one more frame after the camera
moves, so `moveend` fires. Call
`useThree(state => state.invalidate)()` after your own changes (moving a marker, changing `earth.date`),
and also after changing `<EarthProvider date>`, `<Imagery opacity>` or `<Atmosphere exposure>`: those props
update the vanilla objects without requesting a frame.

`<EarthControls>` asks for a frame on pointer, wheel, touch and key input over the map, and the camera's motion
(a drag, a fling, a keyboard ease) keeps asking until it stops, so interactive maps work in demand mode too. A map
that stands still then draws nothing: the biggest saving there is for a battery or a slow GPU. Anything that animates
by itself keeps drawing: drifting clouds (`windMetersPerSecond` above 0), a playing `@earthkit/tracks` clock, waves.

## Common Mistakes

### HIGH: Calling `earth.inspect()` in render or in a `setState` every frame

`inspect()` allocates a fresh object; calling it in `useFrame` and setting state re-renders React 60
times a second. Use `useEarth(selector)` or `useEarthView(selector)`: they render only when the picked value changes.

### HIGH: Moving the camera after `earth:update`

Tiles are selected for the previous camera, so the first frame after a jump shows coarse or missing
tiles. Order camera code `before: 'earth:update'`.

### HIGH: `useEarthLoaded({ suspend: true })` without its own `<Suspense>` inside `<Earth>`

The `<Canvas>`'s own boundary catches it: `<Earth>` never mounts, so it never loads, and the canvas stays blank.
Wrap the suspending component in a `<Suspense>` inside `<Earth>` (see "Wait for the first view to load").

### MEDIUM: Returning DOM from a component inside `<Canvas>`

`<div>` inside the R3F tree is not a DOM element. Keep HUDs outside `<Canvas>` (pattern above).

### MEDIUM: Creating vanilla objects in render

Create library classes once with `useInstance(() => new X(), [])` (from `@earthkit/globe/react`), as the library's own
components do: it disposes them on unmount and survives StrictMode's double mount. A new `Terrain` per render reloads every tile.

## Completion

- The HUD updates a few times a second while the React profiler shows no per-frame renders.
- With `frameloop="demand"` on a static view, the globe still finishes loading and the atmosphere appears.
