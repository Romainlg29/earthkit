---
name: show-wind-and-currents
description: >
  Use when wind, ocean currents or any other flow should show as animated particles on an earthkit globe or flat map, like
  Windy, earth.nullschool or a MapLibre / deck.gl wind layer: GFS or ECMWF grids, PNG textures with u and v in red and green,
  regional models, or a formula. Covers WindParticles, GridVectorField, GridVectorField.fromImage, a VectorField of your own,
  colours by speed and cost.
metadata:
  purpose: 'Documents WindParticles and the vector fields of @earthkit/data-layers.'
  type: framework
  framework: 'react'
  library: '@earthkit/data-layers'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/data-layers/src/WindParticles.ts'
  - 'Romainlg29/earthkit:packages/data-layers/src/VectorField.ts'
  - 'Romainlg29/earthkit:packages/data-layers/src/react/index.tsx'
  - 'Romainlg29/earthkit:apps/playground/src/examples/LayersExample.tsx'
requires:
  - '@earthkit/globe#getting-started'
---

# Show wind and currents

Read `@earthkit/globe#getting-started` first. The app gives a `VectorField`: the flow, in metres per second towards the
east and the north, at any place. `<WindParticles>` starts particles over the ground in view and draws the way each will go.

## Setup

```tsx
import { GridVectorField } from '@earthkit/data-layers'
import { WindParticles } from '@earthkit/data-layers/react'
import { Earth } from '@earthkit/globe/react'
import { useEffect, useState } from 'react'

/** A picture whose red and green hold the wind from -40 to 40 m/s. */
const loadWind = async (url: string): Promise<GridVectorField> => {
  const response = await fetch(url)
  const bitmap = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const context = canvas.getContext('2d')!

  context.drawImage(bitmap, 0, 0)

  return GridVectorField.fromImage(context.getImageData(0, 0, bitmap.width, bitmap.height), { eastRange: [-40, 40], northRange: [-40, 40] })
}

export const Wind = ({ url }: { url: string }) => {
  const [field, setField] = useState<GridVectorField | null>(null)

  useEffect(() => void loadWind(url).then(setField), [url])

  return (
    <Earth>
      <WindParticles field={field} />
    </Earth>
  )
}
```

## Core Patterns

### Grids of numbers

`new GridVectorField({ columns, rows, east, north, bounds })` reads row by row from the north, each row from the west.
Weather models call the two parts u and v. Without `bounds` the grid covers the whole Earth, its last column one step short
of the first, as GFS files are. A regional grid gives `[west, south, east, north]` of its first and last points. `NaN` means no
flow there: land, for a current.

### A field of your own

Anything with `sample` is a field. It is called thousands of times a frame, so write into `target` and make no object.

```ts
import type { VectorField } from '@earthkit/data-layers'

export const tradeWinds: VectorField = {
  sample(_longitudeDegrees, latitudeDegrees, target) {
    target.east = -8 * Math.cos((latitudeDegrees * Math.PI) / 30)
    target.north = 0

    return true
  },
}
```

### The look

`colors` are `[metresPerSecond, colour]` pairs. `pixelsPerSecond` is how fast a flow of 1 m/s crosses the screen, the same at
every zoom: raise it to about 100 for ocean currents, which are slow. `tailSeconds` and `lifeSeconds` set the length of the tails and
how long a particle lives.

### Cost

`count` (3000) and `segments` (20) set the work. The steps run on the CPU, spread over the frames, and each particle is sent
to the GPU once. On phones, 1500 particles look much the same. The map draws every frame while a field is set: unmount the layer,
or pass `field={null}`, to let it rest.

## Common Mistakes

### HIGH: A colour-managed or premultiplied image

Read the picture with `colorSpaceConversion: 'none'` and `premultiplyAlpha: 'none'`, and use a lossless format: JPEG
artefacts turn into gusts. Pixels with an alpha of 0 have no flow.

### HIGH: Directions "from" instead of "towards"

A west wind blows towards the east: its `east` is positive. For a speed and a direction the wind comes from, use
`east = -speed * sin(direction)` and `north = -speed * cos(direction)`.

### MEDIUM: Rows from the south

Some files (netCDF with latitudes growing) start in the south. Turn the rows over first, or the hemispheres are swapped.

## Completion

- Particles cover the ground in view, on the globe and on the flat map, and keep their speed on screen while zooming.
- Known winds point the right way: westerlies go east over the North Atlantic.
