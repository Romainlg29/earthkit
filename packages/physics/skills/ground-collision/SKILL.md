---
name: ground-collision
description: >
  Use when an earthkit app needs a physics engine to stand on the terrain: cars, characters, crates or drones that
  collide with the ground, with Rapier or another engine (GroundCollision, RapierGround, rapierBody, useGroundBody),
  bodies that fall through the terrain or start before it has loaded, or colliders that must follow terrain edits.
metadata:
  purpose: 'Covers the GroundCollision plugin and component, the local physics frame, the Rapier adapter, tracking bodies, stepping, and writing an adapter for another engine.'
  type: core
  library: '@earthkit/physics'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/physics/src/GroundCollision.ts'
  - 'Romainlg29/earthkit:packages/physics/src/PatchGrid.ts'
  - 'Romainlg29/earthkit:packages/physics/src/GroundSampler.ts'
  - 'Romainlg29/earthkit:packages/physics/src/groundPhysics.ts'
  - 'Romainlg29/earthkit:packages/physics/src/rapier.ts'
  - 'Romainlg29/earthkit:packages/physics/src/react/index.tsx'
requires:
  - '@earthkit/globe#getting-started'
---

# Ground collision

A physics engine works in float32 near an origin, and the Earth is 12,742 km wide. `GroundCollision` gives the engine a
local world: an origin on Earth, **x east, y north, z up, in metres**. Around each body it tracks, it reads the terrain
as drawn (exaggeration and terrain edits included) into patches of heights, and hands them to the engine as fixed
colliders. It reads them again when finer tiles load or the ground is edited.

It does not step the engine, and it depends on none: you pass in the Rapier module you use.

## Setup

```sh
pnpm add @earthkit/physics@beta @dimforge/rapier3d-compat
```

```tsx
import * as RAPIER from '@dimforge/rapier3d-compat'
import type { RigidBody, World } from '@dimforge/rapier3d-compat'
import { useInstance } from '@earthkit/globe/react'
import { rapierBody, RapierGround } from '@earthkit/physics/rapier'
import { GroundCollision, useGroundBody } from '@earthkit/physics/react'
import { useFrame } from '@react-three/fiber'
import { use, useEffect, useMemo, useRef, useState } from 'react'
import type { Mesh } from 'three'

const rapierReady = RAPIER.init()
const STEP_SECONDS = 1 / 60

function Crate({ world }: { world: World }) {
  const mesh = useRef<Mesh>(null)
  const [body, setBody] = useState<RigidBody | null>(null)
  useEffect(() => {
    const crate = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 0, 40))
    world.createCollider(RAPIER.ColliderDesc.cuboid(1, 1, 1), crate)
    setBody(crate)
    return () => {
      setBody(null)
      world.removeRigidBody(crate)
    }
  }, [world])
  useGroundBody(useMemo(() => (body === null ? null : rapierBody(body)), [body]))
  useFrame(() => {
    if (body === null || mesh.current === null) return
    mesh.current.position.copy(body.translation())
    mesh.current.quaternion.copy(body.rotation())
  })
  return (
    <mesh ref={mesh}>
      <boxGeometry args={[2, 2, 2]} />
      <meshStandardMaterial color="orange" />
    </mesh>
  )
}

function Simulation({ world }: { world: World }) {
  const lateSeconds = useRef(0)
  useFrame((_state, deltaSeconds) => {
    // At most five steps a frame, so a slow frame never makes the next one slower.
    lateSeconds.current = Math.min(lateSeconds.current + deltaSeconds, 5 * STEP_SECONDS)
    for (; lateSeconds.current >= STEP_SECONDS; lateSeconds.current -= STEP_SECONDS) world.step()
  })
  return null
}

/** Inside `<Earth>`, beside a `<Terrain>`, under a `<Suspense>`. */
export function Playfield() {
  use(rapierReady)
  const world = useInstance(() => new RAPIER.World({ x: 0, y: 0, z: -9.81 }), [], instance => instance.free())
  const physics = useInstance(() => new RapierGround({ world, rapier: RAPIER }), [world])
  return (
    <GroundCollision origin={[6.87, 45.92, 1040]} physics={physics}>
      <Simulation world={world} />
      <Crate world={world} />
    </GroundCollision>
  )
}
```

Children of `<GroundCollision>` are placed in the physics world's frame, so a mesh takes its body's position and rotation
as they are. In vanilla three.js, install the plugin (`earth.addPlugin(ground)`), add meshes to `ground.frame`, and call
`ground.track(rapierBody(body))`, which returns the function that stops it.

## Core Patterns

### Choose the origin

Put it near the action, at about the ground's height. Within 10 km, "up" is at most 0.09° off the frame's z, and the curve
of the Earth (7.8 m at 10 km) is counted in the ground's heights. A body more than 100 km away has no ground. For a
journey, mount a new `<GroundCollision>` with a new origin when the player is far from the old one.

### Place a body on the ground

`ground.groundUpMeters(eastMeters, northMeters)` is the ground's height in the frame, or null while no terrain is loaded
there. In React, `useGroundCollision()` gives the `ground`.

### Bodies, ground that loads and ground that moves

- **Held.** A body is held (a Rapier body is disabled) until the ground under it is loaded, so it can start anywhere. A
  body flying higher than its radius over the last ground it saw is not held.
- **Lifted.** When finer tiles or an edit raise the ground into a body, it is lifted to stand as high over the new ground
  as over the old, up to `clearanceMeters` (default 2): about how high its position stands over the ground at rest.
- **Ground that falls** leaves the body in the air, and it falls.
- **Without the plugin** (removed, or `<GroundCollision>` unmounted) every body is let go: stop stepping the world first.

### Tune the ground

| Option | Default | Change it when |
| --- | --- | --- |
| `cellSizeMeters` | 2 | small wheels need a closer fit (1), or large bodies need less (4) |
| `radiusMeters` | 24 | a body is fast: at least the distance it covers in half a second. `track` and `useGroundBody` take one per body |
| `patchCells` | 16 | rarely: patches of `patchCells × cellSizeMeters` metres a side |
| `budgetMilliseconds` | 1 | many bodies are spread out, and their ground follows finer tiles late |

Bodies near each other share patches, so a crowd costs about as much as one body.

`new RapierGround({ world, rapier, configureCollider: ground => ground.setFriction(1) })` sets friction, restitution or
collision groups on every ground collider.

### Use another engine

Implement `GroundPhysics`: `addPatch(patch)` makes a fixed collider and returns it, `removePatch(collider)` removes it.
A patch has its south-west corner, its cell size, and `heightsMeters` row by row from the south, each row from the west.

```ts
import type { GroundPatch, GroundPhysics } from '@earthkit/physics'

declare const engine: { addTriangles(positions: Float32Array, indices: Uint32Array): number; remove(identifier: number): void }

/** Two triangles per cell, counter-clockwise from above. */
function trianglesOf({ westMeters, southMeters, cellSizeMeters, cells, heightsMeters }: GroundPatch) {
  const side = cells + 1
  const positions = new Float32Array(side * side * 3)
  const indices = new Uint32Array(cells * cells * 6)
  heightsMeters.forEach((height, index) => {
    positions.set([westMeters + (index % side) * cellSizeMeters, southMeters + Math.floor(index / side) * cellSizeMeters, height], index * 3)
  })
  for (let cell = 0; cell < cells * cells; cell++) {
    const corner = Math.floor(cell / cells) * side + (cell % cells)
    indices.set([corner, corner + 1, corner + side, corner + 1, corner + side + 1, corner + side], cell * 6)
  }
  return { positions, indices }
}

export const physics: GroundPhysics<number> = {
  addPatch: patch => {
    const { positions, indices } = trianglesOf(patch)
    return engine.addTriangles(positions, indices)
  },
  removePatch: collider => engine.remove(collider),
}
```

A `GroundBody` for that engine writes its position in `readPosition`, and freezes and lifts the body in `setHeld` and
`raise`.

## Common Mistakes

- **Gravity along -y.** Up is z here: `new RAPIER.World({ x: 0, y: 0, z: -9.81 })`. Rapier's character controller takes
  `setUp({ x: 0, y: 0, z: 1 })`, and its vehicle controller `indexUpAxis = 2`.
- **A new `physics` or `rapierBody(…)` on every render.** Keep them with `useInstance` and `useMemo`: a new one rebuilds
  the ground, or tracks the body again.
- **Removing a rigid body that is still tracked.** Call the function `track` returned first. `useGroundBody` stops when its
  component unmounts or its body becomes null.
- **Enabling a held body yourself.** It falls through ground that is not there. `ground.inspect().heldBodies` counts them.
- **Expecting buildings, trees or scattered rocks to be solid.** Only the terrain is: add colliders for the rest.
- **Stepping with the frame's own duration.** Step at a fixed rate, as in the setup, or the simulation changes with the
  display.

## Completion

- `earth.inspect().plugins['ground-collision']` lists the bodies, how many are held and the patches loaded.
- A body dropped before the terrain loads waits in the air, then lands on the ground as drawn.
- Raising the ground under a body at rest (`<Terrain edits>`) lifts it.
