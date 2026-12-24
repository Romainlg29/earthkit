---
name: show-moving-objects
description: >
  Use when ships, aircraft, vehicles, animals or players should move on an earthkit globe or flat map from timed
  positions: live feeds (AIS, ADS-B, a WebSocket), recorded GPS tracks played back with a time slider, thousands of objects at
  once, trails behind them, headings, a camera that follows one, clicking one, finding those in a region or volume. Covers Tracks, TrackClock, TrackedObject,
  smoothing, the delay of a live clock, trails, minimum sizes, picking and queryVolume.
metadata:
  purpose: 'Documents @earthkit/tracks: Tracks and its samples, TrackClock for playback and live data, trails, picking, following and the React parts.'
  type: framework
  framework: 'react'
  library: '@earthkit/tracks'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/tracks/src/Tracks.ts'
  - 'Romainlg29/earthkit:packages/tracks/src/Track.ts'
  - 'Romainlg29/earthkit:packages/tracks/src/TrackClock.ts'
  - 'Romainlg29/earthkit:packages/tracks/src/trackTrails.ts'
  - 'Romainlg29/earthkit:packages/tracks/src/queryVolume.ts'
  - 'Romainlg29/earthkit:packages/tracks/src/polygonTest.ts'
  - 'Romainlg29/earthkit:packages/tracks/src/PositionGrid.ts'
  - 'Romainlg29/earthkit:packages/tracks/src/react/index.tsx'
  - 'Romainlg29/earthkit:apps/playground/src/examples/TracksExample.tsx'
requires:
  - '@earthkit/globe#getting-started'
  - '@earthkit/globe#coordinates-and-units'
---

# Show moving objects

Read `@earthkit/globe#getting-started` first. The app gives timed positions; `@earthkit/tracks` works out where each
object is at the clock's time, turns it the way it goes, and draws all of them in one instanced draw per mesh of the model.
Nothing renders React while objects move.

## Setup

```tsx
import { Earth } from '@earthkit/globe/react'
import type { TrackSample } from '@earthkit/tracks'
import { TrackedObject, Tracks } from '@earthkit/tracks/react'
import type { Object3D } from 'three'

export const Ferries = ({ boat, crossing }: { boat: Object3D; crossing: TrackSample[] }) => (
  <Earth>
    <Tracks model={boat} minimumSizePixels={24} trail={{ seconds: 600 }}>
      <TrackedObject id="ferry" samples={crossing} color="tomato" />
    </Tracks>
  </Earth>
)
```

- A sample is `{ timeSeconds, position: [longitudeDegrees, latitudeDegrees, heightMeters] }`, with an optional
  `headingDegrees`, `pitchDegrees` and `rollDegrees`. Without a heading the object faces the way it moves.
- The model has x to the right, **y forward and z up, in metres**. Rotate a glTF (y up, facing +z) once, in a parent group.
- One `<Tracks>` draws one kind of object. Give each its own `name`, and share one `clock` between them.

Vanilla: `earth.addPlugin(new Tracks({ model, clock }))`, then `tracks.add(id, { samples, color })`.

## Core Patterns

### Live positions

Draw objects a little in the past, between two positions already received, instead of guessing ahead. The delay is a
little over the time between two updates. Times are seconds since 1970.

```tsx
import { useInstance } from '@earthkit/globe/react'
import { TrackClock, type Tracks as TracksPlugin } from '@earthkit/tracks'
import { Tracks } from '@earthkit/tracks/react'
import { useEffect, useRef } from 'react'
import type { Object3D } from 'three'

interface Position { id: string; longitude: number; latitude: number; altitude: number; seenSeconds: number }

export const LiveAircraft = ({ model, feedUrl }: { model: Object3D; feedUrl: string }) => {
  const tracks = useRef<TracksPlugin>(null)
  const clock = useInstance(() => new TrackClock({ liveDelaySeconds: 12 }), [])

  useEffect(() => {
    const feed = new WebSocket(feedUrl)

    feed.addEventListener('message', ({ data }: MessageEvent<string>) => {
      for (const { id, longitude, latitude, altitude, seenSeconds } of JSON.parse(data) as Position[]) {
        tracks.current?.addSample(id, { timeSeconds: seenSeconds, position: [longitude, latitude, altitude] })
      }
    })

    return () => feed.close()
  }, [feedUrl])

  return <Tracks ref={tracks} model={model} clock={clock} extrapolateSeconds={20} historySeconds={600} minimumSizePixels={20} />
}
```

`addSample` makes the object when it is new. `extrapolateSeconds` keeps it going when an update is late, and
`historySeconds` drops old samples, so memory stays bounded. Call `tracks.current.remove(id)` for one that left.

### Playback with a time slider

```tsx
import { useInstance } from '@earthkit/globe/react'
import { TrackClock } from '@earthkit/tracks'
import { useTrackClock } from '@earthkit/tracks/react'

export const usePlaybackClock = (start: number, end: number) =>
  useInstance(() => new TrackClock({ range: [start, end], rate: 60, loop: true }), [start, end])

export const TimeSlider = ({ clock }: { clock: TrackClock }) => {
  const { timeSeconds, playing, range } = useTrackClock(clock)

  return (
    <>
      <button onClick={() => (playing ? clock.pause() : clock.play())}>{playing ? 'Pause' : 'Play'}</button>
      <input type="range" min={range?.[0]} max={range?.[1]} value={timeSeconds} onChange={event => clock.seek(Number(event.target.value))} />
    </>
  )
}
```

A negative `rate` plays backwards. `useTrackClock` renders at most ten times a second; per-frame code reads
`clock.timeSeconds`.

### Follow and pick

```ts
import type { Earth } from '@earthkit/globe'
import type { Tracks } from '@earthkit/tracks'

export const followOnClick = (earth: Earth, tracks: Tracks) => {
  earth.addEventListener('click', ({ screen }) => {
    const id = tracks.pick(screen)

    if (id !== null) earth.camera.follow(tracks.target(id))
  })
}
```

`tracks.getState(id)` gives the position, heading and speed at the clock's time, for a panel.

### Find the objects in a volume

`tracks.queryVolume(volume)` gives the ids of the objects in a volume at the clock's time: a longitude-latitude box between
two heights, or a sphere (`center`, `radiusMeters`, in a straight line). A box whose west is greater than its east crosses the
antimeridian. Heights are above the `heightReference`, as in `getState`: with `'ground'`, a sphere
measures as if the terrain were flat.

```ts
import type { Tracks } from '@earthkit/tracks'

const ids: string[] = []

/** Reuses one array between calls. */
export const countCruisingOverFrance = (aircraft: Tracks): number =>
  aircraft.queryVolume({ westDegrees: -5, southDegrees: 42, eastDegrees: 9, northDegrees: 51, minimumHeightMeters: 8000 }, ids).length
```

A region of any outline, such as an airspace, is a GeoJSON `Polygon` or `MultiPolygon` geometry between two heights. Holes are outside. Its sides run
straight in longitude and latitude, not along great circles, and the short way round: put points along a side of more than 180°
(a four-cornered box from -180 to 180 needs none; in one with points along it, put them on both long sides).

```ts
import type { PolygonGeometry, Tracks } from '@earthkit/tracks'

export const findInAirspace = (aircraft: Tracks, polygon: PolygonGeometry, floorMeters: number, ceilingMeters: number): string[] =>
  aircraft.queryVolume({ polygon, minimumHeightMeters: floorMeters, maximumHeightMeters: ceilingMeters })
```

For positions the app holds itself, up to millions and without a `Tracks`, the `queryVolume` function searches one typed array per
coordinate and writes indices:

```ts
import { queryVolume, type PositionColumns } from '@earthkit/tracks'

export const findNear = (positions: PositionColumns, center: [number, number, number], found: Uint32Array): Uint32Array =>
  found.subarray(0, queryVolume({ center, radiusMeters: 50_000 }, positions, found))
```

Both test every object: there is no index to update as they move. A `Tracks` first works out where each one is, some 0.3 ms per
thousand on the machine it was measured on: with many thousands, query a few times a second rather than every frame.

#### Many volumes at once

To know which sector each aircraft is in, or watch hundreds of geofences, give a `Tracks` all of them in one call. It works out the
positions once and sorts them into a grid:

```ts
import type { GeographicVolume, Tracks } from '@earthkit/tracks'

/** One list of ids per sector, in the order of the sectors; the ids in no order. */
export const findPerSector = (aircraft: Tracks, sectors: GeographicVolume[]): string[][] => aircraft.queryVolumes(sectors)
```

A `PositionGrid` does the same for typed arrays. It pays from about 6 volumes per update of the positions (a dozen with 10,000 positions,
ninety with 1000); below that `queryVolume` is faster. Call `update` after every change of the positions:

```ts
import { PositionGrid, type GeographicVolume, type PositionColumns } from '@earthkit/tracks'

const grid = new PositionGrid({ cellDegrees: 2 })

export const countPerSector = (positions: PositionColumns, sectors: GeographicVolume[], found: Uint32Array): number[] => {
  grid.update(positions)

  return sectors.map(sector => grid.query(sector, found))
}
```

`pnpm --filter @earthkit/tracks bench` measures one against the other.

### Heights

GPS heights are above the ellipsoid, the default. For cars or walkers without heights, set `heightReference="ground"`: the
position's height is then added to the terrain under the object.

## Common Mistakes

### HIGH: A new `samples` array on every render

`<TrackedObject>` replaces its track when the array changes. Hold samples in a stable array, and add live ones with
`tracks.addSample`, not through React state.

### HIGH: Milliseconds as `timeSeconds`

`Date.now()` is in milliseconds: divide it by 1000. With milliseconds a live object stays at its first sample.

### MEDIUM: A model that flies sideways

The model must face +y with +z up. Wrap it: a group whose child is rotated, not the model's own root.

### MEDIUM: Smooth curves through bad data

`interpolation: 'smooth'` passes through every sample without overshooting where the object stopped, but follows GPS noise.
Use `'linear'` for sparse or noisy positions, or filter them first.

## Completion

- `tracks.size` is the number of objects, and `tracks.getState(id)` moves as the clock runs.
- Objects face the way they go, and the trail ends at the object.
- With the clock paused and the camera still, no frame is drawn.
