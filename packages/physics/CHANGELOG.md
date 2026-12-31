# @earthkit/physics

## 0.1.0-beta.10

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.9

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.8

### Patch Changes

- Less garbage on every frame over cities, labels, boats and scattered objects: terrain height reads, label collisions, the choice of building tiles, the check of what casts shadows, boat spray, wave probes, the ground kept under physics bodies and the GPU culling of scattered objects keep their numbers and lists from one frame to the next. ([#473](https://github.com/Romainlg29/earthkit/pull/473))

## 0.1.0-beta.7

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.6

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.5

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.4

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.3

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.2

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.1

### Minor Changes

- New package `@earthkit/physics`: solid ground for a physics engine. A `GroundCollision` plugin (and `<GroundCollision>` in `@earthkit/physics/react`) reads the terrain around each body it tracks into patches of heights in a local frame (x east, y north, z up, metres), and reads them again when finer tiles load or the ground is edited. A body is held until the ground under it is loaded, and lifted when the ground rises into it. `@earthkit/physics/rapier` has the adapter for Rapier; `GroundPhysics` is the interface for another engine. New skill: `ground-collision`. ([#411](https://github.com/Romainlg29/earthkit/pull/411))

### Patch Changes

- One conversion from Earth-centred positions to latitude, longitude and height, about 2.5 times faster, shared by the terrain, the labels, drawing and the camera controllers; square roots instead of `Math.hypot` in per-frame code. ([#414](https://github.com/Romainlg29/earthkit/pull/414))
- The package includes its `CHANGELOG.md`. ([#428](https://github.com/Romainlg29/earthkit/pull/428))
