---
name: analyse-terrain
description: >
  Use when an earthkit map should answer questions about the ground: what is visible from a place (viewshed, watchtower,
  antenna, wind turbine), whether two points see each other (line of sight, radio link), how many hours of sun a slope gets
  (solar panels, planting, camping), how much earth to dig or bring to level a plot (cut and fill, earthworks), and
  contour lines, drawn on the terrain or as GeoJSON. Works from the terrain already loaded, in the browser, with no server.
metadata:
  purpose: 'Documents @earthkit/analysis: Viewshed, LineOfSight, SunHours, Contours, computeCutAndFill, ElevationGrid and the compute functions.'
  type: framework
  framework: 'react'
  library: '@earthkit/analysis'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/analysis/src/Viewshed.ts'
  - 'Romainlg29/earthkit:packages/analysis/src/LineOfSight.ts'
  - 'Romainlg29/earthkit:packages/analysis/src/SunHours.ts'
  - 'Romainlg29/earthkit:packages/analysis/src/Contours.ts'
  - 'Romainlg29/earthkit:packages/analysis/src/computeCutAndFill.ts'
  - 'Romainlg29/earthkit:packages/analysis/src/computeContourLines.ts'
  - 'Romainlg29/earthkit:packages/analysis/src/ElevationGrid.ts'
  - 'Romainlg29/earthkit:packages/analysis/src/react/index.tsx'
  - 'Romainlg29/earthkit:apps/playground/src/examples/AnalysisExample.tsx'
requires:
  - '@earthkit/globe#getting-started'
  - '@earthkit/globe#terrain-and-imagery-sources'
---

# Analyse terrain

Read `@earthkit/globe#getting-started` first. The plugins read the heights of the loaded terrain, work a few milliseconds
per frame, and paint the result on the ground. The `compute*` functions do the same at once, for a worker, a test or an export.

## Setup

```tsx
import type { Viewshed as ViewshedPlugin } from '@earthkit/analysis'
import { Contours, useAnalysis, Viewshed } from '@earthkit/analysis/react'
import { Earth, RasterDemSource, Terrain } from '@earthkit/globe/react'
import { useState } from 'react'

export const Lookout = ({ position }: { position: [number, number] }) => {
  const [viewshed, setViewshed] = useState<ViewshedPlugin | null>(null)
  const state = useAnalysis(viewshed)

  if (state?.result) console.log(`${Math.round(state.result.visibleShare * 100)} % of the ground is in view`)

  return (
    <Earth>
      <Terrain>
        <RasterDemSource url="https://example.com/terrarium/{z}/{x}/{y}.png" encoding="terrarium" />
      </Terrain>
      <Viewshed ref={setViewshed} observer={position} observerHeightMeters={12} radiusMeters={6000} />
      <Contours intervalMeters={50} />
    </Earth>
  )
}
```

## Core Patterns

### What is seen from a place

`<Viewshed>` colours what is in view and what is hidden, with the Earth's curve and the bending of light (`refraction`: 0.13 for
light, about 0.25 for radio). `targetHeightMeters` is how tall what is looked for stands. `visibleColor={null}` paints only the hidden part.
Its state has `status`, `progress`, and a `result` with `visibleShare` and `visibleAreaSquareMeters`.

### Whether two places see each other

```tsx
import type { LineOfSight as LineOfSightPlugin, Sight } from '@earthkit/analysis'
import { LineOfSight, useAnalysis } from '@earthkit/analysis/react'
import { useState } from 'react'

const sights: Sight[] = [
  { observer: { position: [6.86, 45.92], heightAboveGroundMeters: 30 }, target: { position: [6.95, 45.98], heightAboveGroundMeters: 30 } },
]

export const useRadioLink = () => {
  const [lineOfSight, setLineOfSight] = useState<LineOfSightPlugin | null>(null)
  const link = useAnalysis(lineOfSight)?.results[0]

  return { layer: <LineOfSight ref={setLineOfSight} sights={sights} refraction={0.25} />, clear: link?.visible, room: link?.clearanceMeters }
}
```

The line turns red where the ground gets in the way. `samples` holds the ground and the line's height along the way, for a
profile chart.

### Hours of sunshine

`<SunHours center={position} radiusMeters={4000} date={day} />` adds up a day of sun, with the shadows of the terrain inside the
square. `sunHours.hoursAt(longitude, latitude)` reads one place. Mountains outside the square cast no shadow, so take it wide enough.

### Levelling a plot

```ts
import { computeCutAndFill, createTerrainHeightQuery } from '@earthkit/analysis'
import type { Earth } from '@earthkit/globe'
import type { Polygon } from 'geojson'

export const earthworks = (earth: Earth, plot: Polygon) => {
  const rings = plot.coordinates as [number, number][][]
  const { targetHeightMeters, cutCubicMeters, fillCubicMeters } = computeCutAndFill(rings, createTerrainHeightQuery(earth))

  return `Level at ${targetHeightMeters.toFixed(1)} m: dig ${Math.round(cutCubicMeters)} m³, bring ${Math.round(fillCubicMeters)} m³`
}
```

Without `targetHeightMeters` it finds the height where the soil dug fills the hollows. Draw the plot with `@earthkit/draw`.

### Contour lines

`<Contours>` draws them in the terrain's shader, sharp at every zoom, at no geometry. With `intervalMeters` left out, the interval follows how
high the camera is. For lines to export or label, make them GeoJSON:

```ts
import { boundsAround, computeContourLines, createTerrainHeightQuery, ElevationGrid } from '@earthkit/analysis'
import type { Earth } from '@earthkit/globe'

export const exportContours = (earth: Earth, center: [number, number]) => {
  const grid = new ElevationGrid({ bounds: boundsAround(center, 5000), columns: 256, rows: 256 })

  return computeContourLines(grid.sample(createTerrainHeightQuery(earth)), { intervalMeters: 20 })
}
```

## Common Mistakes

### HIGH: Results before the terrain is there

Heights come from tiles in view. Seen from far away they are coarse, and beside the screen there may be none: the plugins wait
(`status: 'waiting'`) and work again as finer tiles load. A `compute*` call reads what is there at that moment: check `missingShare`.

### MEDIUM: Reading a survey into it

The answer is as good as the terrain: at 30 m per sample a wall or a ditch does not exist, and trees and buildings are not
in most terrain. Say so next to the number.

### MEDIUM: A huge radius with the default resolution

`resolution` (256) is points per side: over 50 km that is 200 m each. Raise it up to 1024, which costs sixteen times the work, or take a
smaller radius.

## Completion

- `useAnalysis(plugin)?.status` reaches `'ready'`, and the colours follow the relief.
- Moving the observer keeps the frame rate, and the old picture stays until the new one is done.
- A flat map shows the same picture as the globe.
