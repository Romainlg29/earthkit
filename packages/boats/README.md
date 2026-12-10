# @earthkit/boats

[![npm](https://img.shields.io/npm/v/@earthkit/boats/alpha?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/boats)
![status: alpha](https://img.shields.io/badge/status-alpha-orange)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

> **Alpha:** APIs, defaults and behaviour may change between `0.1.0-alpha.*` releases without a deprecation period.
> Pin an exact version and read the [release notes](https://github.com/Romainlg29/earthkit/releases) before upgrading. [Docs](https://romainlg29.github.io/earthkit/) · [Playground](https://romainlg29.github.io/earthkit/playground/?example=boats) ·
> [Report an issue](https://github.com/Romainlg29/earthkit/issues)

Boats for an [`@earthkit/water`](../water) sea:

- A hull that floats on the waves (heave, pitch and roll) and moves on its own at a speed and rate of turn, or follows a track.
- A wake solved from its weight on the water, not drawn: the Kelvin pattern from deep water's dispersion (19.5° arms
  at low speed, narrower once it planes), curved in turns, crossing other boats' wakes, which rock them.
- A foam trail astern and a breaking bow wave at speed.

It ships no model: put yours in `boat.hull`.

```sh
pnpm add -E @earthkit/boats@alpha @earthkit/water@alpha @earthkit/globe@alpha three@0.187.0
```

```tsx no-check
import { Boat, BoatSpray, BoatWake } from '@earthkit/boats/react'
import { Water, WaterWaveMesh, WaterWaves } from '@earthkit/water/react'

<EarthProvider>
  <Canvas>
    <Earth>
      <Water preset="breeze">
        <WaterWaves />
        <WaterWaveMesh />
        <Boat lengthMeters={12} beamMeters={4} draftMeters={0.6} longitudeDegrees={-1.29} latitudeDegrees={50.79} speedMetersPerSecond={6}>
          <BoatWake />
          <BoatSpray />
          <primitive object={model} />
        </Boat>
      </Water>
    </Earth>
  </Canvas>
</EarthProvider>
```

## Agent skill

The package ships the `boats` skill (TanStack Intent format) in `skills/`.
