---
name: query-features-and-layer-events
description: >
  Use when an app needs to know which map features (roads, lakes, buildings, labels of a MapLibre style) are
  under the pointer or in an area on an earthkit globe or flat map: queryRenderedFeatures,
  querySourceFeatures, clicking a feature, layer-scoped click / pointermove / pointerenter / pointerleave
  events (MapLibre's map.on(type, layerId) with mouseenter / mouseleave), a pointer cursor over layers, or
  highlighting the hovered feature with feature-state; reading a source's features over any bounds, or filtering
  the app's own GeoJSON with a MapLibre filter expression (createFeatureFilter).
metadata:
  purpose: 'Documents earth.queryRenderedFeatures, MapStyleSource.querySourceFeatures, earth.layerEvents (addEventListener, addCursor, addHoverState), `<StyleLayer>` onClick, onPointerEnter, cursor and hoverState, and how hits follow what is drawn.'
  type: framework
  framework: 'react'
  library: '@earthkit/globe'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/Earth.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/earth/RenderedFeatureQuery.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/LayerEvents.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/featureQuery.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/featureFilter.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/sources.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/core/MapStyleSource.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/MapStyleOverlay.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/mapStyleOverlaySupport.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/overlay/RegionTextures.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/overlay/sourceFeatureQueries.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/worker/featureIndex.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/worker/MapStyleProcessor.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/vector/worker/featureQueries.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/hooks.ts'
  - 'Romainlg29/earthkit:packages/react-three-earth/src/react/styleLayerEvents.ts'
requires:
  - map-styles
  - camera-and-events
---

# Query features and layer events

Read `map-styles` (the style drawing the features) and `camera-and-events` (screen positions, pointer
events) first.

| MapLibre | @earthkit/globe |
| --- | --- |
| `map.queryRenderedFeatures(point \| box, { layers, filter })` | `await earth.queryRenderedFeatures(screen \| [corner, corner], { layers, filter, tolerancePixels })` |
| `map.querySourceFeatures(sourceId, { sourceLayer, filter })` | `await mapStyleSource.querySourceFeatures(sourceId, { sourceLayer, filter })` |
| `map.on('click', 'roads', listener)` | `<StyleLayer onClick={listener} />`, `earth.layerEvents.addEventListener('click', listener, { layers: ['roads'] })` |
| `mouseenter` / `mouseleave` / `mousemove` on a layer | `onPointerEnter` / `onPointerLeave` / `onPointerMove` on `<StyleLayer>` |
| `map.getCanvas().style.cursor = 'pointer'` on enter, `''` on leave | `<StyleLayer cursor="pointer" />`, `earth.layerEvents.addCursor(['roads'])` |
| hover `setFeatureState` on `mousemove` / `mouseleave` | `<StyleLayer hoverState />`, `earth.layerEvents.addHoverState(['countries'])` |

Both queries are **asynchronous**: the vector worker answers (about 2 ms on a desktop). Features are
MapLibre-shaped: `{ type: 'Feature', id, geometry, properties, source, sourceLayer, state, layer }`, geometry as
GeoJSON in degrees, clipped to the tile it was read from. Rendered features also carry `mapStyleSource`, the
`MapStyleSource` whose style drew them.

## Setup

```tsx
import { Earth, EarthProvider, EarthControls, Imagery, MapStyleSource, QuantizedMeshSource, StyleLayer, Terrain } from '@earthkit/globe/react'

export function PickableMap({ onPick }: { onPick: (name: string) => void }) {
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <Terrain>
            <QuantizedMeshSource url="https://terrain.reearth.land/cesium-mesh/ellipsoid/" />
          </Terrain>
          <Imagery>
            <MapStyleSource url="https://example.com/style.json">
              <StyleLayer id="road-pick" type="line" source="base" sourceLayer="transportation" paint={{ 'line-color': '#f80', 'line-width': 3 }} cursor="pointer" onClick={event => onPick(String(event.features[0]?.properties.name ?? ''))} />
            </MapStyleSource>
          </Imagery>
          <EarthControls />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

The layer hooks go anywhere inside `<Earth>`. The layer ids are the style's (`source.getLayerIds()`).

## Core Patterns

### Query what is under a point or in a box

```ts
import type { Earth } from '@earthkit/globe'

export async function namesAt(earth: Earth, xPixels: number, yPixels: number): Promise<string[]> {
  const features = await earth.queryRenderedFeatures({ xPixels, yPixels }, { layers: ['road', 'water'], tolerancePixels: 3 })
  return features.map(feature => String(feature.properties.name ?? feature.layer.id))
}

export async function lakesInBox(earth: Earth) {
  const features = await earth.queryRenderedFeatures([{ xPixels: 100, yPixels: 100 }, { xPixels: 400, yPixels: 300 }], { layers: ['water'], filter: ['>', ['get', 'area'], 1e6] })
  return features
}
```

- Order is what you see, top-most first: the last `<Imagery>` first; within a style, labels first (they draw
  above every shape), then shapes from the top style layer down.
- Hits follow what is drawn: line widths and gaps, `line-offset`, circle radius plus stroke, fills with their
  holes, and the boxes of placed labels, evaluated at the zoom the terrain is textured at under the point.
  Labels facing the viewer (the default `symbols="screen"`) are hit by their box on the screen, as shown.
  Hidden layers and layers outside their zoom range are left out. A transparent fill still answers, as in MapLibre.
- `tolerancePixels` widens every hit (useful on touch); default 0, as MapLibre.
- No geometry queries the whole screen. A box is followed on the ground along its outline (perspective and the
  globe bend it); when part of it is on the sky (the whole globe in view), the ground inside it is sampled.
- Only what visible terrain tiles draw answers, each part at its own zoom: a box over a pitched view reads fine
  tiles near the camera and coarse ones near the horizon, the tiles already loaded.
- A feature with an id is listed once per layer even across tiles. Without an id it may repeat.
- Before the style has loaded, or where no texture is drawn yet, the answer is empty.

### Every feature of a source

```ts
import type { MapStyleSource } from '@earthkit/globe'

export async function loadedBuildings(source: MapStyleSource) {
  const features = await source.querySourceFeatures('openmaptiles', { sourceLayer: 'building', filter: ['has', 'height'] })
  return new Set(features.map(feature => feature.id))
}
```

It reads the tiles drawn now, drawn by a layer or not. A feature crossing tiles comes once per tile, clipped to
each (as in MapLibre): dedupe by `id`. A wrong source id throws and lists the style's sources.

### Features of any place: `bounds`

```ts
import type { MapStyleSource } from '@earthkit/globe'

export function forestsAround(source: MapStyleSource) {
  return source.querySourceFeatures('openmaptiles', {
    sourceLayer: 'landcover',
    filter: ['==', ['get', 'class'], 'wood'],
    bounds: { westDegrees: 6.8, southDegrees: 45.8, eastDegrees: 7, northDegrees: 46 },
    zoom: 12,
  })
}
```

With `bounds` it reads the source's tiles there at one `zoom` (default: the source's maximum, clamped to its range),
fetching those not loaded: any place, on screen or not. A style layer must read the source, or its tiles are never
loaded and the query throws: for a source added only to be queried (GeoJSON, PMTiles), add a layer with
`layout: { visibility: 'none' }`. It waits for the style to load and for an `Imagery` layer to use the `MapStyleSource`.
More than `MAXIMUM_SOURCE_QUERY_TILES` (64) tiles throws: lower `zoom` for wide bounds. A tile that fails to load is
left out.

### Filtering the app's own GeoJSON the same way

```ts
import { createFeatureFilter } from '@earthkit/globe/vector'
import type { FeatureCollection } from 'geojson'

export function forests(collection: FeatureCollection) {
  const isForest = createFeatureFilter(['==', ['get', 'landuse'], 'forest'])
  return collection.features.filter(feature => isForest(feature))
}
```

`createFeatureFilter` compiles any MapLibre filter expression (legacy syntax too) into a test for a GeoJSON feature;
`['geometry-type']` reads the geometry's type as the map does (a MultiPolygon is a `'Polygon'`) and `['zoom']` the zoom passed as the second argument (default 0).

### Layer events

```tsx
import { MapStyleSource, StyleLayer } from '@earthkit/globe/react'
import { useState } from 'react'

export function CountryTooltip() {
  const [country, setCountry] = useState<string | null>(null)
  return (
    <>
      <MapStyleSource url="https://example.com/style.json">
        <StyleLayer
          id="countries"
          type="fill"
          source="base"
          sourceLayer="countries"
          paint={{ 'fill-color': 'rgba(0, 0, 0, 0)' }}
          onPointerEnter={event => setCountry(String(event.features[0]?.properties.name))}
          onPointerLeave={() => setCountry(null)}
        />
      </MapStyleSource>
      {country === null ? null : <div className="country-tooltip">{country}</div>}
    </>
  )
}
```

| Type | Fires |
| --- | --- |
| `click`, `doubleclick`, `contextmenu` | the pointer event is over features of the layers |
| `pointermove` | every queried move over features of the layers |
| `pointerenter` | the pointer moves onto the layers from elsewhere (not again between their features) |
| `pointerleave` | the pointer moves off the layers, or leaves the map; `features` is empty |

The event has `features` (in the listener's layers, top-most first), `screen`, `geographic` and
`originalEvent`. Every listener of a type shares one query per pointer event; pointer moves keep one query in
flight and query the latest move next. Vanilla: `earth.layerEvents.addEventListener(type, listener, { layers })`
returns a function that removes it; it is also the way to listen on layers of a style document, which have no `<StyleLayer>`
(call it in an effect with `useEarth()` and return the function it gives).

Event props: `onClick`, `onDoubleClick`, `onContextMenu`, `onPointerMove`, `onPointerEnter`, `onPointerLeave`, `cursor`, `hoverState` and
`tolerancePixels`. A handler's identity never re-subscribes it, and a layer with no handler costs no query.

### Hover highlight

```tsx
import { MapStyleSource, StyleLayer } from '@earthkit/globe/react'

export function CountryStyle() {
  return (
    <MapStyleSource url="https://example.com/style.json">
      <StyleLayer
        id="countries-hover"
        type="fill"
        source="base"
        sourceLayer="countries"
        hoverState
        paint={{ 'fill-color': ['case', ['boolean', ['feature-state', 'hover'], false], '#ffcc00', 'rgba(0, 0, 0, 0)'] }}
      />
    </MapStyleSource>
  )
}
```

`hoverState` (`true`, or a string naming the state key) sets `{ hover: true }` on the top-most feature with an id under the
pointer and `false` when the pointer leaves it. Hover a colour or opacity: it only redraws the textures holding
the feature (see `map-styles`).

### Select on click

```ts
import type { Earth, RenderedFeature } from '@earthkit/globe'

export function selectOnClick(earth: Earth): () => void {
  let selected: RenderedFeature | null = null
  return earth.layerEvents.addEventListener(
    'click',
    event => {
      if (selected !== null) selected.mapStyleSource.setFeatureState({ source: selected.source, sourceLayer: selected.sourceLayer, id: selected.id! }, { selected: false })
      selected = event.features[0] ?? null
      if (selected?.id !== undefined) selected.mapStyleSource.setFeatureState({ source: selected.source, sourceLayer: selected.sourceLayer, id: selected.id }, { selected: true })
    },
    { layers: ['buildings'] },
  )
}
```

## Common Mistakes

### HIGH: Treating the query as synchronous

```ts
import type { Earth } from '@earthkit/globe'

export async function firstName(earth: Earth) {
  // Wrong: `earth.queryRenderedFeatures(point)[0]` is a Promise, not an array
  const [feature] = await earth.queryRenderedFeatures({ xPixels: 10, yPixels: 10 })
  return feature?.properties.name
}
```

### HIGH: Calling `preventDefault` in a layer listener

Layer listeners run after the worker answered, too late for `originalEvent.preventDefault()`. Listen with
`earth.addEventListener('contextmenu', …)` (or `useEarthEvent`) for that.

### HIGH: Hover state on tiles without ids

`hoverState` needs feature ids; most MVT tiles have none. Set `promoteId` on the source. It warns
once per layer when the features have no id.

### MEDIUM: Layer ids that are not in the style

An id no loaded style has warns once (`no style has a layer "…"`) and matches nothing. Check
`source.getLayerIds()`; `<StyleLayer>` ids count once added.

### MEDIUM: Expecting custom layer types, icons or rasters to answer

Only `fill`, `fill-extrusion` (by its footprint on the ground, not its 3D shape), `line`, `circle` and text labels are hit-tested. Plugin layer
types, raster sources and draped layers answer nothing.

### MEDIUM: Expecting hover to follow a camera move

Hover, cursor and `pointerenter` / `pointerleave` update on pointer moves, as in MapLibre: zooming with the wheel
or an animation under a still pointer does not query again until the pointer moves.

### MEDIUM: Translate properties

`fill-translate`, `line-translate` and `circle-translate` move both the drawing and the hit test: a click lands on
the shape where it is drawn, not on its source geometry. A `viewport` anchor is drawn and queried as `map`.

### MEDIUM: Very wide lines near their edge

Line and circle candidates are looked up within 128 map pixels of the query: a data-driven half width or
radius larger than that can be missed near its edge.

## Completion

- `await earth.queryRenderedFeatures(earth.project(position))` returns the feature drawn there, with
  `feature.layer.id` and `feature.properties`.
- A click on a feature reaches `<StyleLayer onClick>` with it in `event.features`.
- With `hoverState`, `source.getFeatureState({ source, sourceLayer, id })` reads `{ hover: true }`
  while the pointer is over it, and the highlight shows after the textures redraw
  (`earth.inspect().terrain.imageryRecompositionsPending` back to 0).
