# @earthkit/boats

[![npm](https://img.shields.io/npm/v/@earthkit/boats/beta?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/boats)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/boats/) · [Playground](https://romainlg29.github.io/earthkit/playground/?example=boats) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

Boats for an [`@earthkit/water`](../water) sea:

- A hull that floats on the waves (heave, pitch and roll) and moves on its own at a speed and rate of turn, or follows a track.
- A wake solved from its weight on the water, not drawn: the Kelvin pattern from deep water's dispersion (19.5° arms
  at low speed, narrower once it planes), curved in turns, crossing other boats' wakes, which rock them.
- A foam trail astern and a breaking bow wave at speed.

It ships no model: put yours in `boat.hull`.

```sh
pnpm add -E @earthkit/boats@beta @earthkit/water@beta @earthkit/globe@beta three@0.187.0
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
        <Boat lengthMeters={12} beamMeters={4} draftMeters={0.6} position={[-1.29, 50.79]} speedMetersPerSecond={6}>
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

`boats`, in `skills/`: the setup, patterns and common mistakes, for coding agents and people.

## License

MIT
