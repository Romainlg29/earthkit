---
'@earthkit/physics': minor
---

New package `@earthkit/physics`: solid ground for a physics engine. A `GroundCollision` plugin (and `<GroundCollision>` in `@earthkit/physics/react`) reads the terrain around each body it tracks into patches of heights in a local frame (x east, y north, z up, metres), and reads them again when finer tiles load or the ground is edited. A body is held until the ground under it is loaded, and lifted when the ground rises into it. `@earthkit/physics/rapier` has the adapter for Rapier; `GroundPhysics` is the interface for another engine. New skill: `ground-collision`.
