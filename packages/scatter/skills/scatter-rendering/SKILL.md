---
name: scatter-rendering
description: >
  Use when objects scattered with @earthkit/scatter (trees, rocks, woods) need to cost less or look better far away:
  simpler levels of detail from a distance (levelsOfDetail), each object switching at its own distance with a dithered
  per-pixel crossfade (levelOfDetailCrossfade), octahedral impostors (billboards baked from every direction,
  ScatterImpostor) for far woods, a ground tint where woods stand past the last object (ScatterGroundTint), soft contact shadows under objects so they stand on the ground
  (ScatterContactShadow), wind sway in rolling gusts (ScatterWindSway), a foliage material preset with per-object colour
  variation (createFoliageMaterial), per-object culling on the GPU (gpuCulling, WebGPU), and reading how
  many draw calls the scatter makes (inspect().drawCalls).
metadata:
  purpose: 'Documents how @earthkit/scatter draws its objects: levels of detail, their crossfade, and impostors.'
  type: framework
  framework: 'react'
  library: '@earthkit/scatter'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/scatter/src/Scatter.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/impostor.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/groundTint.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/react/ScatterParts.tsx'
  - 'Romainlg29/earthkit:packages/scatter/src/foliage.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/gpuCulling.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/cullingKernels.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/cullingPool.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/packedAxes.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/scatterLevels.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/scatterMaterials.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/scatterMeshes.ts'
  - 'Romainlg29/earthkit:packages/scatter/src/react/index.tsx'
requires:
  - '@earthkit/scatter#scatter'
---

# Scatter rendering

Read `@earthkit/scatter#scatter` first: it places the objects. This skill is about drawing them: the cost of each
object on screen and how it looks from afar. By default a scatter draws its geometry at every distance, one instanced
draw per terrain tile and variant, thinned with distance.

## Setup

Nothing to install beyond `@earthkit/scatter`. Every option here is a `Scatter` option or setting.

## Core Patterns

### Levels of detail

Give each geometry simpler versions for objects farther away with `levelsOfDetail`: each a geometry (and optionally its
own material) from a distance in metres, in increasing order. Each object switches at its own distance from the camera,
crossfaded with a per-pixel dither over `levelOfDetailCrossfade` (a share of the switch distance, 0.2 by default; 0
switches at once), so no level shows through the other and nothing needs sorting. A tile draws only the levels its
distances reach: one more draw call per level for the tiles straddling a switch (`inspect().drawCalls`).

```tsx
import { Scatter } from '@earthkit/scatter/react'
import { ConeGeometry } from 'three'

// Created once, outside the component: a new array makes a new plugin.
const tree = new ConeGeometry(2, 9, 12, 3).translate(0, 4.5, 0)
const levels = [
  { distanceMeters: 150, geometry: new ConeGeometry(2, 9, 6).translate(0, 4.5, 0) },
  { distanceMeters: 800, geometry: new ConeGeometry(2, 9, 3).translate(0, 4.5, 0) },
]

export function Woods() {
  return <Scatter name="trees" geometry={tree} levelsOfDetail={levels} />
}
```

With several geometries, pass an array per geometry, or null for one without. Every level shares the objects' attributes
(`attributes`, `scatterAttribute`), and keeps the thinning and the fade at `maximumDistanceMeters`.

### Impostors

Give the last level `impostor` instead of a geometry and each object past it is one quad facing the camera: views of
the object baked from every direction above the ground (a hemi-octahedral grid, `framesPerSide`² views), the four
nearest the direction it is seen from blended and reprojected onto the quad, lit like the object from baked normals.
Heading, tilt and scale hold (the views are read in each object's own frame). It costs two triangles an object, so
woods can reach much farther: raise `maximumDistanceMeters` with it.

```tsx
import { Scatter } from '@earthkit/scatter/react'
import { ConeGeometry } from 'three'

const tree = new ConeGeometry(2, 9, 12, 3).translate(0, 4.5, 0)
const levels = [
  { distanceMeters: 150, geometry: new ConeGeometry(2, 9, 6).translate(0, 4.5, 0) },
  // Baked from `tree` with its material, a frame or two after the first; until then the level before keeps going.
  { distanceMeters: 600, impostor: true },
] as const

export function Woods() {
  return <Scatter name="trees" geometry={tree} levelsOfDetail={levels} maximumDistanceMeters={15_000} />
}
```

`impostor: true` bakes the geometry the level simplifies with its material. Options change the bake
(`{ framesPerSide: 8, frameSizePixels: 128 }` by default: a 1024 px atlas, about 11 MB for the colour (sRGB)
and the normals, both 8-bit with mipmaps). A material reading per-object numbers (`scatterAttribute`) bakes them at
`attributeValues` (a missing one reads 0), so every impostor of that scatter has those colours. A `ScatterImpostor`
of yours (`new ScatterImpostor({ geometry, material })`) is shared between scatters and not disposed by them.

The bake compiles its two shaders in the background, then draws both atlases in one draw call each;
`inspect().impostorsBaking` counts those still waiting.

### Woods to the horizon: the ground tint

Past `maximumDistanceMeters` nothing is drawn. `<ScatterGroundTint color opacity>` (`groundTint` and `groundTintOpacity` on the plugin; `color` is CSS) tints the ground where objects would stand,
fading in from half of that distance to all of it, so woods keep reading as woods out to the horizon: the same
procedural patches, slope and elevation limits and density, in a terrain shading (one per scatter, registered the
first time a tint is set; turning it off later sets its opacity to 0 without rebuilding the terrain's shaders).

```tsx
import { Scatter, ScatterGroundTint } from '@earthkit/scatter/react'
import { ConeGeometry } from 'three'

const tree = new ConeGeometry(2, 9, 6).translate(0, 4.5, 0)

export function Forest() {
  return (
    <Scatter name="trees" geometry={tree}>
      <ScatterGroundTint color="#1d3b22" opacity={0.6} />
    </Scatter>
  )
}
```

It follows the procedural patches only: with a `densityMap` or a `surface` it is off (opacity 0), and it is off on the
flat map. A `density` given as an expression tints at 0.75.

### Standing on the ground: contact shadows

`<ScatterContactShadow opacity radius distanceMeters>` (`contactShadowOpacity` from 0 to 1, default 0: off, on the plugin; the part's default opacity is 0.6) draws a soft dark disc on the ground under each object, along the
ground's normal there, so trees and rocks stand on the terrain instead of floating over it (with or without sun
shadows). `radius` (`contactShadowRadius`, default 1) scales the disc from the object's widest reach from its axis;
`distanceMeters` (`contactShadowDistanceMeters`, default 300) is how far from the camera they show, fading over its last quarter.
One more instanced draw per tile and variant while a tile is near enough; off, they cost no mesh at all.

```tsx
import { Scatter, ScatterContactShadow } from '@earthkit/scatter/react'
import { ConeGeometry } from 'three'

const tree = new ConeGeometry(2, 9, 6).translate(0, 4.5, 0)

export function Forest() {
  return (
    <Scatter name="trees" geometry={tree}>
      <ScatterContactShadow opacity={0.6} radius={1.1} />
    </Scatter>
  )
}
```

### Wind sway

`<ScatterWindSway degrees directionDegrees frequencyHertz>` (`windSwayDegrees`, 0 to 15, default 0: off, on the plugin; the part's default is 3) leans the objects downwind and sways them in gusts that roll across the
woods: each vertex moves along the wind by its height above the object's base times the lean, so trunks stay planted (a shear, not a rotation).
`directionDegrees` (`windDirectionDegrees`) is the compass direction the wind blows towards (default 90, east); `frequencyHertz` (`windSwayFrequencyHertz`)
how often they sway (default 0.4). It runs in the vertex shader behind a uniform branch, so 0 costs nothing and no
setting places anything again. Impostors are drawn upright, so objects come to rest before the switch to them.
While on and swaying objects are drawn, the earth renders every frame.

```tsx
import { Scatter, ScatterWindSway } from '@earthkit/scatter/react'
import { ConeGeometry } from 'three'

const tree = new ConeGeometry(2, 9, 6).translate(0, 4.5, 0)

export function WindyForest() {
  return (
    <Scatter name="trees" geometry={tree}>
      <ScatterWindSway degrees={3} directionDegrees={60} />
    </Scatter>
  )
}
```

### Foliage material

`createFoliageMaterial(options)` makes a matte `MeshStandardNodeMaterial` for leaves and grass: each object's colour a
little off the next (brightness and warmth, `colorVariation`, default 0.18) and darker at its base where the crown
shades it (`baseShade` 0.55, lifting over `shadeHeightMeters` 4). `color` multiplies the vertex colours with
`vertexColors: true`. Impostors bake the middle of the variation.

```tsx
import { createFoliageMaterial } from '@earthkit/scatter'
import { Scatter } from '@earthkit/scatter/react'
import { ConeGeometry } from 'three'

const tree = new ConeGeometry(2, 9, 6).translate(0, 4.5, 0)
const leaves = createFoliageMaterial({ color: '#4f7a3a', colorVariation: 0.2 })

export function Woods() {
  return <Scatter name="trees" geometry={tree} material={leaves} />
}
```

### Culling each object on the GPU

On WebGPU (with `indirect-first-instance`, which desktop and most mobile GPUs have), `gpuCulling` (on by default)
tests every object against the view once a frame in a compute pass, and the tiles draw only those on screen and within
their fade distance: the same draw calls (indirect), no vertices for the objects off screen, often more than half of
those a tile holds. The survivors are packed nearest first, so each level of detail draws only its own objects (and
those crossfading into it): the full geometry runs for the near objects alone, not collapsed for every far one. `inspect().culling` says which way it runs: `'gpu'`, or `'tiles'` (WebGL2, a GPU without the
feature, or `gpuCulling: false`), where every object of a tile in view is drawn. It culls for the main camera only, so
turn it off when another view (a reflection, a shadow map of your own) must see objects the camera does not:

```tsx
<Scatter name="trees" geometry={tree} gpuCulling={false} />
```

It also takes the least memory: about 100 bytes per object on the page (one packed copy, which `objectsWithin` reads)
and 220 on the GPU, with an impostor and contact shadows; what the pass writes is on the GPU alone.

Changing it places every tile again. Nothing else changes: materials, `scatterAttribute`, `objectsWithin` and the tile
events read the same objects.

### Reading the cost

`scatter.inspect().drawCalls` counts this frame's draws: one per tile, variant and level of detail drawn, plus
one per tile and variant for contact shadows.
`instancesDrawn` counts the objects drawn, before the per-object fade (each level of detail draws the same instances,
masked to its own distances; out of its band an object is collapsed in the vertex stage and costs no fragments). With
GPU culling it counts the objects tested, before culling: the GPU's count is not read back.

## Common Mistakes

- Levels whose `distanceMeters` do not increase, or a flat array of levels for several geometries: rejected with the
  fix. Pass one array per geometry (null for one without).
- A new `levelsOfDetail` array on each render: it makes a new plugin, placing everything again. Create it once.
- Switch distances past `maximumDistanceMeters`: those levels never show. Keep them inside it.
- A crossfade of 0 with very different levels: the switch pops. Keep some crossfade (0.1 to 0.3).
- An impostor that is not the last level, or a level with both `geometry` and `impostor`: rejected with the fix.
- An impostor of a material that reads `scatterAttribute(name)` without `attributeValues`: it bakes with 0 there
  (black under a multiplier). Pass the neutral value, such as `{ attributeValues: { shade: 1 } }`.
- Expecting `<ScatterGroundTint>` over woods placed from a density map: it follows the procedural patches only, so it is off
  there.
- Contact shadows that read too faint: the disc lies mostly under the object. Raise
  `<ScatterContactShadow>`'s `opacity` (0.6 to 0.8) or `radius` (1.2 to 1.5) before anything else.
- Turning contact shadows on or off in an animation: switching between 0 and above 0 builds every tile's meshes
  again. Keep it above 0 and change the opacity instead.
- A large `<ScatterWindSway>` `degrees` (above about 5) on tall objects: tops travel metres and the geometry visibly shears.
  Keep it to 1 to 4 for trees.
- Expecting an idle earth with wind on: swaying objects render every frame. Set it to 0 when the scene should rest.
- Expecting culled objects in another view (a planar reflection, a second camera): GPU culling keeps only what the
  main camera sees. Set `gpuCulling={false}` for that scatter.
- Impostors close to the camera: they have no depth, so they look flat up close and cut through each other. Switch
  to them where an object is a few dozen pixels tall at most.

## Completion

- `inspect().drawCalls` is above `inspect().tilesDrawn` when the camera stands near a switch distance (both levels drawn).
- With an impostor, `inspect().impostorsBaking` returns to 0 within a few frames, and far objects keep their shape and
  heading.
- Objects past a switch use the simpler geometry, with no gap or doubled object across the crossfade.
- On WebGPU, `inspect().culling` is `'gpu'`, and objects at the screen's edges do not pop as the camera turns.
