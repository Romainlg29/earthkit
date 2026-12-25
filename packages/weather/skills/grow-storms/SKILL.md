---
name: grow-storms
description: >
  Use when an earthkit globe needs a thunderstorm that lives on its own: a tower that grows, rains, flashes and thunders,
  spreads an anvil and dies, carried by the wind and replayed by the earth's date (Storm, <Storm> of @earthkit/weather),
  a storm chase, a line of storms at different ages, a storm's age or stage read by the app.
metadata:
  purpose: 'Documents the Storm plugin of @earthkit/weather: placing one, its life, its wind, its lightning and thunder, and reading its state.'
  type: framework
  framework: 'react'
  library: '@earthkit/weather'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/weather/src/storms/Storm.ts'
  - 'Romainlg29/earthkit:packages/weather/src/storms/stormLife.ts'
  - 'Romainlg29/earthkit:packages/weather/src/storms/stormSettings.ts'
  - 'Romainlg29/earthkit:packages/weather/src/storms/StormLightning.ts'
  - 'Romainlg29/earthkit:packages/weather/src/storms/stormJourney.ts'
  - 'Romainlg29/earthkit:packages/weather/src/react/Storm.tsx'
requires:
  - '@earthkit/clouds#place-storms'
---

# Grow storms

`Storm` gives one storm of a `<StormClouds>` layer a life: it sets the fields the `place-storms` skill of `@earthkit/clouds`
describes, every frame, from its age. To shape a storm by hand, use `createStorm()` alone.

## Setup

```tsx
import { CloudShadows, StormClouds } from '@earthkit/clouds/react'
import { Storm } from '@earthkit/weather/react'

// Inside <Earth>, under a <RenderPipeline> with an <Atmosphere>.
export function Storms() {
  return (
    <StormClouds>
      <CloudShadows />
      <Storm position={[-97.5, 35.4]} ageSeconds={1500} windDirectionDegrees={240} />
    </StormClouds>
  )
}
```

Outside React: `earth.addPlugin(stormClouds)`, then `earth.addPlugin(new Storm(stormClouds, { position: [-97.5, 35.4] }))`.

## Core Patterns

### Its life

With the defaults, a storm 12 km high: `cumulus` for 15 minutes as the tower climbs, `mature` for 20 as it rains and flashes,
`dissipating` for 30, then its `anvil` alone for an hour, and `over`. Before it, at a negative age, it is `forming`.

- `date`: the earth's date at which it is at its `position` and `ageSeconds` old, for a storm that is at the same place at the
  same time whenever it is mounted. It then lives by the earth's date alone: a changed setting shows it as it would be by then, and
  `restart()` does nothing. Default: as it is placed.
- `ageSeconds` (0): how old it is then. 1500 is a storm at its height; -600 one that forms ten minutes later by the date.
- `matureSeconds` (1200): how long it rains at its height. `Infinity` for a storm that never dies.
- `updraftMetersPerSecond` (25): the tower climbs at half of it; 10 for a weak storm, 40 for a violent one.
- `topMeters` (12 000), `radiusMeters` (a third of it, 1500 to 6000), `anvilRadiusMeters` (60 000 at most), `rain` (0 to 1).

It ages with `earth.date` when that changes and by the frames otherwise, so a time slider grows it, kills it and brings it
back. Without a `date` of its own, changing a setting keeps its age and its place; a new `ageSeconds` or `position` sets them, a new wind carries it on from
where it is, and `storm.restart()` plays it again. At a negative age it asks for no frames: the date brings it.

### Its wind

`windMetersPerSecond` (8) carries it, `windShearMetersPerSecond` (15) is how much faster the wind aloft blows its anvil and
rain ahead, and `windDirectionDegrees` (270) is where both blow from.

### Lightning and thunder

It flashes from inside as often as a storm of its height does over land (7 a minute at 12 km, 27 at 16 km, 1 in 2 minutes at
7 km), times `lightning` (1; 0 for none), 60 a minute at most. `onFlash` tells where, `onThunder` comes once the sound has reached the camera.

```tsx
import { Storm } from '@earthkit/weather/react'

declare function playThunder(options: { gain: number; seconds: number }): void

export function LoudStorm() {
  return (
    <Storm
      position={[-97.5, 35.4]}
      ageSeconds={1500}
      onThunder={({ loudness, durationSeconds }) => playThunder({ gain: Math.min(loudness, 1), seconds: durationSeconds })}
    />
  )
}
```

Vanilla: `storm.addEventListener('thunder', ({ thunder }) => …)`.

### Several storms

Mount several with different `ageSeconds` and `seed`. The layer draws the 8 nearest. For a line of them along
a cold front, see the `place-fronts` skill.

### Reading it

`storm.inspect()` (through `ref`) gives its `stage`, `ageSeconds`, where the wind has carried it, its `rain`, `topMeters` and
`flashes`. `stormAtAge(resolveStormSettings(settings), baseMeters, ageSeconds, createStormAtAge())` gives the same for any age
without a globe, for a timeline.

## Common Mistakes

- **`<Storm>` outside `<StormClouds>`.** It throws: it is one storm of that layer.
- **Nothing to see at age 0.** It starts as a puff. Give it an `ageSeconds`, or move the date on.
- **A tall storm in the default layer.** `<StormClouds>` reaches 13 km. For a tropical storm, 16 km high, raise it:
  `<StormClouds thicknessMeters={17_000}>`, room for the top it overshoots to (a warning says how much).
- **Rain around the camera.** A storm draws its rain shafts, not the drops close by: mount `<Precipitation>` and set its rate
  from the storm when the camera is under it.
- **A fast clock and lightning.** Flashes run in real seconds, whatever the speed of the date.

## Completion

- The storm grows, rains, flashes and dies as the date moves on, and comes back as it moves back.
- `earth.inspect().plugins` lists it, with its stage.
