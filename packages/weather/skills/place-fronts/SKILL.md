---
name: place-fronts
description: >
  Use when an earthkit globe needs a weather front: a cold front with its line of storms and the clear sky behind it, a warm
  front with cirrus far ahead, then altostratus, then low grey cloud, moving over the map with the date (FrontClouds,
  SquallLine of @earthkit/weather), a squall line, an October or autumn storm system.
metadata:
  purpose: 'Documents the fronts of @earthkit/weather: the bands of cloud a cold or warm front draws in each cloud layer, the line of storms along a cold one, and how they move together.'
  type: framework
  framework: 'react'
  library: '@earthkit/weather'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/weather/src/fronts/FrontClouds.ts'
  - 'Romainlg29/earthkit:packages/weather/src/fronts/frontBands.ts'
  - 'Romainlg29/earthkit:packages/weather/src/fronts/frontSettings.ts'
  - 'Romainlg29/earthkit:packages/weather/src/fronts/squallLine.ts'
  - 'Romainlg29/earthkit:packages/weather/src/react/Fronts.tsx'
requires:
  - '@earthkit/clouds#clouds'
  - '@earthkit/weather#grow-storms'
---

# Place fronts

A front is several cloud layers that agree on a line. `<FrontClouds>` in a `<Clouds>` gives that layer the front's clouds at its
height, and `<SquallLine>` in a `<StormClouds>` stands storms along a cold one. All of them take the same place, date, heading
and speed, and move with the earth's date.

## Setup

A cold front running south-east over Brittany:

```tsx
import { CloudShadows, Clouds, StormClouds } from '@earthkit/clouds/react'
import { FrontClouds, SquallLine } from '@earthkit/weather/react'

const position: [number, number] = [-4.5, 48.4]
const front = { date: new Date('2026-10-18T06:00:00Z'), headingDegrees: 120, speedMetersPerSecond: 12 }

// Inside <Earth> of an <EarthProvider date={…}>, at this date or some hours from it, under a <RenderPipeline> with an <Atmosphere>.
export function ColdFront() {
  return (
    <>
      <Clouds coverage={0.3} altitudeMeters={1200}>
        <CloudShadows />
        <FrontClouds kind="cold" position={position} {...front} />
      </Clouds>
      <Clouds name="high" altitudeMeters={9000} cloudType="cirrus" coverage={0.1} highestQuality="high">
        <FrontClouds kind="cold" position={position} {...front} />
      </Clouds>
      <StormClouds>
        <CloudShadows />
        <SquallLine position={position} {...front} />
      </StormClouds>
    </>
  )
}
```

Outside React: `earth.addPlugin(new FrontClouds(clouds, { position, ...front }))`, and
`for (const storm of squallLine({ position, ...front })) earth.addPlugin(new Storm(stormClouds, storm))`.

## Core Patterns

### The clouds of each height

`<FrontClouds>` picks them by its layer's `altitudeMeters`. Elsewhere the layer keeps its own `coverage`.

| Layer's base | `kind="warm"`, ahead of the front | `kind="cold"` |
| --- | --- | --- |
| under 2 km | nimbostratus, 250 km | a band 55 km wide at the front, clear sky 60 to 280 km behind |
| 2 to 6 km | altostratus, 500 km | a band 110 km wide, clear sky behind |
| over 6 km | cirrus, 800 km | cirrus 120 km either side, clear sky behind |

For the whole of a warm front, mount three layers: stratus at 900 m, stratus at 4000 m and cirrus at 9000 m. As the front comes,
the sky over a town goes from cirrus to a grey sheet to low cloud, over a day at 7 m/s. For rain under the low one, set
`showerVisibilityMeters` on its `<Clouds>`.

### Where it is

- `position` is a point of the line and `date` the earth's date at which it is there. With the same `date`, every part of a front
  is where the others are, whenever it is mounted or changed; it moves by the earth's date alone, so move that on (`<EarthProvider date>`).
  Without, each starts from `position` as it is mounted, and moves by the frames too.
- `headingDegrees` (90) is the way it moves, square to the
  line; `speedMetersPerSecond` 12 for a cold front, 7 for a warm one, 0 to stand still.
- `lengthMeters` is 1 500 000 for `<FrontClouds>` and 63 000 for `<SquallLine>`.
- It moves as `earth.date` does, back too. To play it again, set the earth's date back.
- `front.inspect()` gives where its middle has got to and which clouds its layer has.

### The line of storms

`<SquallLine>` stands up to 8 `<Storm>`s, no two alike, kept up as long as the front lasts. It takes a storm's settings too
(`topMeters`, `rain`, `lightning`…; `matureSeconds` for storms that die), `spacingMeters` (9000), and `onFlash` and `onThunder`.

### Other shapes

`frontBandsAt(kind, altitudeMeters)` gives the bands as numbers. For a band of your own, use `<CloudBand>` of `@earthkit/clouds`.

## Common Mistakes

- **An earth at another date.** Its default is now, by which a front dated in October has crossed the globe. Set `<EarthProvider date>`.
- **One layer for a whole front.** Each layer has one height. A warm front needs its three.
- **A different place, date or speed in one part.** The clouds and the storms then drift apart. Share one object, but leave
  `lengthMeters` out of it: as long as the clouds, the line's 8 storms would stand 200 km apart.
- **No `date`, and parts mounted at different times, or a new heading.** Some start from `position` while others go on, and never meet.
- **No storms before the `date`.** They are 40 minutes old at it: a larger `ageSeconds` shows them longer before.
- **Three cold fronts in one layer.** A layer draws 4 bands, and a cold front takes 2 (a warm one 1). It warns; the last made are left out.
- **`<FrontClouds>` inside `<StormClouds>`.** It throws: storms have no cover to change. Use `<SquallLine>` there.
- **`coverage={1}` around it.** A front does not show in an overcast, but for the clearing behind a cold one.

## Completion

- From space, the front is a line of cloud; as the date moves on, it crosses the map with its storms.
- Behind a cold front the sky is clear; ahead of a warm one, the high clouds come first.
