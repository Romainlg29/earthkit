# @earthkit/tracks

[![npm](https://img.shields.io/npm/v/@earthkit/tracks/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/tracks)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/tracks/) · [Playground](https://romainlg29.github.io/earthkit/playground/) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

Moving objects for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit): ships, aircraft, vehicles or players from timed
positions. They glide between their positions, face the way they go, leave trails, and follow a clock that plays recorded data back or runs
a little behind live data. Thousands of them cost one instanced draw per mesh.

```sh
pnpm add -E @earthkit/tracks@beta @earthkit/globe@beta three@0.187.0
```

```tsx no-check
import { TrackClock } from '@earthkit/tracks'
import { Tracks, TrackedObject } from '@earthkit/tracks/react'

const clock = new TrackClock({ range: [0, 3600], rate: 60, loop: true })

<Earth>
  <Tracks model={aircraft} clock={clock} minimumSizePixels={24} trail={{ seconds: 300 }}>
    <TrackedObject id="F-GKXA" samples={samples} color="tomato" />
  </Tracks>
</Earth>
```

- `tracks.addSample(id, { timeSeconds, position })` for live data, without rendering React.
- `new TrackClock({ liveDelaySeconds: 10 })` runs behind the real time, so objects pass between positions already received.
- `tracks.pick(screen)` tells which object was clicked, and `earth.camera.follow(tracks.target(id))` follows it.
- `tracks.queryVolume({ westDegrees, southDegrees, eastDegrees, northDegrees, minimumHeightMeters })` lists the objects in a region between two
  heights, in a GeoJSON polygon, or in a sphere; the `queryVolume` function does it for millions of positions in typed arrays.
- `tracks.queryVolumes(sectors)` tells which objects are in each of hundreds of regions at once, and `PositionGrid` does it for typed arrays.
- Trails are drawn on the GPU and stay right when the clock jumps or runs backwards.

## Agent skill

`show-moving-objects`, in `skills/`: the setup, patterns and common mistakes, for coding agents and people.

## License

MIT
