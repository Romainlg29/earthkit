# @earthkit/physics

[![npm](https://img.shields.io/npm/v/@earthkit/physics/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/physics)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

> **Beta:** APIs, defaults and behaviour may still change between `0.1.0-beta.*` releases without a deprecation period.
> Pin an exact version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading. [Docs](https://romainlg29.github.io/earthkit/) · [Playground](https://romainlg29.github.io/earthkit/playground/) ·
> [Report an issue](https://github.com/Romainlg29/earthkit/issues)

Camera controllers for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit), built only on its public
`CameraController` interface: walk the terrain in first person, fly like a drone, or orbit a place or a moving object.
Solid ground for a physics engine on an [`@earthkit/globe`](https://github.com/Romainlg29/earthkit) terrain:

- The terrain around each moving body becomes colliders in a local world (x east, y north, z up, metres), as drawn:
  exaggeration, terrain edits and the curve of the Earth included.
- Bodies wait for the ground under them to load, and are lifted when finer tiles or an edit raise it into them.
- An adapter for [Rapier](https://rapier.rs), and a two-method interface for any other engine. The package depends on neither.

```sh
pnpm add -E @earthkit/physics@beta @earthkit/globe@beta three@0.187.0
pnpm add @dimforge/rapier3d-compat
```

```ts no-check
import * as RAPIER from '@dimforge/rapier3d-compat'
import { GroundCollision } from '@earthkit/physics'
import { rapierBody, RapierGround } from '@earthkit/physics/rapier'

await RAPIER.init()
const world = new RAPIER.World({ x: 0, y: 0, z: -9.81 })
const ground = new GroundCollision({ origin: [6.87, 45.92, 1040], physics: new RapierGround({ world, rapier: RAPIER }) })
earth.addPlugin(ground)

const crate = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 0, 40))
world.createCollider(RAPIER.ColliderDesc.cuboid(1, 1, 1), crate)
ground.track(rapierBody(crate))
ground.frame.add(crateMesh) // copy crate.translation() and crate.rotation() to it each frame
```

In React, `<GroundCollision>` and `useGroundBody` from `@earthkit/physics/react` do the same.

## Agent skill

The package ships the `ground-collision` skill (TanStack Intent format) in `skills/`.

## License

MIT
