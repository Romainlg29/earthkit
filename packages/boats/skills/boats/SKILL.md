---
name: boats
description: >
  Use when an earthkit globe with an @earthkit/water sea needs boats or ships on it: a hull that floats on the waves
  (heave, pitch, roll), moves on its own at a speed and rate of turn or follows a track (AIS, network updates), and makes
  a real wake (the Kelvin pattern, narrower when planing), a foam trail astern, a breaking bow wave and spray off the
  bows or when it slams into a wave; several boats
  rocking in each other's wakes; the app's own boat model on it.
metadata:
  purpose: 'Documents @earthkit/boats: the Boat plugin and <Boat> component, the hull model behind its wake (hullPressurePatch, sternFoamPatch, bowFoamPatch, froudeNumber), and how it uses the water package''s interactive waves and buoyancy.'
  type: framework
  framework: 'react'
  library: '@earthkit/boats'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/boats/src/Boat.ts'
  - 'Romainlg29/earthkit:packages/boats/src/hull.ts'
  - 'Romainlg29/earthkit:packages/boats/src/react/Boat.tsx'
  - 'Romainlg29/earthkit:packages/boats/src/react/BoatParts.tsx'
  - 'Romainlg29/earthkit:packages/boats/src/spray.ts'
  - 'Romainlg29/earthkit:packages/boats/src/BoatSpray.ts'
  - 'Romainlg29/earthkit:packages/boats/src/waterline.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/WaveInteraction.ts'
  - 'Romainlg29/earthkit:packages/water/src/waves/WaveBuoyancy.ts'
requires:
  - '@earthkit/water#water'
  - '@earthkit/globe#write-a-plugin'
---

# Boats

Read `@earthkit/water#water` first: boats float on its sea and make their wakes with its interactive waves.

A `Boat` is a plugin. Give it a hull (length, beam, draft) and a position; it moves on its own at its speed and rate of
turn, floats on the waves (a `WaveBuoyancy` at its corners), and presses the water with the weight of the water it
displaces (a `WavePressure`), so its wake is solved, not drawn: 19.5° Kelvin arms at low speed, narrower once it planes,
curved in a turn, crossing other boats' wakes, which rock them. It whitens the water astern (propeller wash) and, past a
Froude number of 0.25, along the bows (the bow wave breaks), where it also throws spray. It ships no model: put yours
in `boat.hull`.

## Setup

```sh
pnpm add -E @earthkit/boats@alpha @earthkit/water@alpha @earthkit/globe@alpha three@0.187.0
```

```tsx no-check
import { Boat, BoatSpray, BoatWake } from '@earthkit/boats/react'
import { Water, WaterWaveMesh, WaterWaves } from '@earthkit/water/react'

export function Harbour({ model }: { model: THREE.Object3D }) {
  return (
    <EarthProvider>
      <Canvas>
        <Earth>
          <Terrain>{/* a source with the sea below 0 m, e.g. RasterDemSource flattenBelowSeaLevel */}</Terrain>
          <Water preset="breeze">
            <WaterWaves />
            <WaterWaveMesh />
            <Boat lengthMeters={12} beamMeters={4} draftMeters={0.6} longitudeDegrees={-1.29} latitudeDegrees={50.79} headingDegrees={90} speedMetersPerSecond={6} rateOfTurnDegreesPerSecond={2}>
              <BoatWake />
              <BoatSpray />
              <primitive object={model} />
            </Boat>
          </Water>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
```

A `<Boat>` floats on the sea of the `<Water>` around it, so it needs no `water` prop (outside one it throws, naming the
fix). Its parts are children: `<BoatWake />` makes the wake and foam, `<BoatSpray />` the spray; each is on while mounted,
so `{wake && <BoatWake />}` is the switch.

Vanilla, after the `Water` plugin is installed:

```ts
import { Boat } from '@earthkit/boats'
import type { Earth } from '@earthkit/globe'
import type { Water } from '@earthkit/water'
import type { Object3D } from 'three'

export function addBoat(earth: Earth, water: Water, model: Object3D) {
  const boat = new Boat({ water, lengthMeters: 12, beamMeters: 4, draftMeters: 0.6, longitudeDegrees: -1.29, latitudeDegrees: 50.79, speedMetersPerSecond: 6 })
  boat.hull.add(model) // x starboard, y forward, z up, metres, the keel at 0
  earth.addPlugin(boat)
  return () => earth.removePlugin(boat)
}
```

## Core Patterns

### The model's frame

`boat.hull` (the `<Boat>`'s children) is a `Group` in the boat's own frame: x to starboard, y forward (the bow), z up,
in metres, with the keel at z = 0. It heaves, pitches and rolls with the sea; the anchor holding it follows the boat's
position and heading through the globe-to-map morph. Scale a model to its real length: the wake comes from the hull's
numbers, not from the model.

### Steering

The boat carries on at its course by itself. Change it at any time:

```ts
import type { Boat } from '@earthkit/boats'

export function steer(boat: Boat) {
  boat.setCourse({ speedMetersPerSecond: 9, rateOfTurnDegreesPerSecond: -3 }) // to port
  boat.setPosition({ longitudeDegrees: -1.3, latitudeDegrees: 50.8, headingDegrees: 45 }) // a track's fix: it moves on from there
  boat.setShape({ wake: false }) // floats, holds none of the sea's pressures
}
```

In React the props do the same: speed, rate of turn and hull apply as they go, and a changed `longitudeDegrees`,
`latitudeDegrees` or `headingDegrees` puts it there. For a track (AIS), give the last fix's position and its speed and
course: it dead-reckons between fixes. Give it each fix with `setPosition`: on slow frames (and after a hidden tab) it
falls behind true time, as below.

On a frame slower than 50 ms the boat moves only as far as the waves step (they step at most 50 ms a frame), so it
slows with a slow device rather than outrunning its wake.

Read `boat.state` (`heightMeters`, `pitchRadians`, `rollRadians`, `froudeNumber`, `floating`, position and heading) in a
frame callback, never in render: it changes every frame. `earth.inspect().plugins[boat.name]` gives the same with the hull.

### The hull and its wake

| Option | Meaning | Typical |
| --- | --- | --- |
| `lengthMeters`, `beamMeters`, `draftMeters` | waterline length, beam, depth at rest | 12, 4, 0.6 (a motorboat); 22, 6.5, 2.2 (a trawler) |
| `blockCoefficient` | the share of length × beam × draft below the waterline (default 0.5) | 0.4 planing, 0.5 yacht or trawler, 0.8 tanker |
| `responseSeconds` | how long it takes to follow the sea (default 0.35 s at 11 m, × √(length / 11)) | larger for heavier |
| `wake` (vanilla), `<BoatWake />` (React) | press and whiten the water (vanilla default true; React: on while the part is mounted); off, it holds none of the sea's pressures | off for a boat out of view |

The hull presses an ellipse over its waterline whose pressure carries its displaced weight, ρ g × Cb × L × B × T, so a
deep, full hull makes a taller wake than a light one of the same size. The Froude number `speed / √(g × length)` sets the
wake's look: under 0.4 a displacement wake with the 19.5° arms; from 0.5 it starts to plane (the pressed patch shortens
aft to 45 % of the waterline at 1.2) and the arms narrow. `hullPressurePatch`, `sternFoamPatch` and `bowFoamPatch` give
the patches for a speed, for a pressure of your own.

### Spray

With `spray` (vanilla default true, `<BoatSpray />` in React) the boat throws white clumps of drops (`boat.spray`, a `BoatSpray`): a sheet off each bow
once the bow wave breaks (Froude 0.25 to 0.45, rising with speed and beam), launched at 35° and 2 U sin α (α the bow's
half-entrance angle), and a low, wide burst when the bow slams down into a wave faster than 0.8 m/s while under way (over
1 m/s, a boat in a swell). They fly ballistically, slow towards the sea's wind (`windSpeedMetersPerSecond`, `windDirectionDegrees`),
grow and fade over 2.5 s, and are gone when they fall back into the sea. Up to `BOAT_SPRAY_CAPACITY` (768) per boat,
simulated on the CPU (microseconds) and drawn in one instanced draw of sphere impostors, on WebGPU and WebGL2: each clump
a square facing the camera, shaded as a sphere from its distance to the centre, soft at the edge and broken into drops
by noise, lit by the sun like the boat and glowing with the light its drops scatter forward against the sun
(Henyey-Greenstein, `BOAT_SPRAY_FORWARD_SCATTERING` 0.75), dimmed by the sea's `cloudCover` and none without an atmosphere.
`setShape({ spray: false })` drops it.

The sheet comes off the hull's real waterline: from the stem and along the bow's entrance (most of it near the stem),
each clump just clear of the hull's side there, so it traces the bow's V on a ship of any size. The boat measures the
waterline from its model (`boat.waterline`, a `HullWaterline`: where the plane at `draftMeters` above the keel cuts the
meshes in `boat.hull`), when a model is added to `hull` or removed or the size or draft changes; without a model reaching
that plane, a pointed bow narrowing over the front quarter of `lengthMeters`. The bow foam patch starts at that stem too.
After moving, scaling or editing a model already in `hull`, call `boat.measureWaterline()`. `measureWaterline(object,
heightMeters)` and `waterlineFromShape(shape)` give one for a `BoatSpray` of your own (`BoatSprayInput.waterline`).

### Cost

Each boat uses three of the sea's wave pressures (hull, stern foam, bow foam; 32 press at once on the square around the
camera; a slow boat's foam patches, at 0, take none) and four probe points: about ten boats close by, any number
farther off. Wakes are solved on the water's 384 m square around the camera, under WebGPU, below 1.5 km, at quality low or
high: elsewhere the boat still floats and moves, and makes no wake.

## Common Mistakes

- **A boat that never floats.** `floating` stays false and it warns after 10 s when its `water` is not installed on the
  same earth.
- **A `<Boat>` outside a `<Water>`.** It throws, naming `<Water>`: put the boat inside it. Vanilla: install the `Water`
  plugin first.
- **A model off the keel.** Put the model's keel at z = 0 and its bow along +y, or it floats too high or sideways.
- **Spray off to the side of the bow, or none at the stem.** The model is not in `boat.hull` (a model anchored on its own
  is not measured), its draft plane misses it, or it was edited after it was added: put it in `hull` and call
  `boat.measureWaterline()`.
- **A freeze as a boat appears.** Its model's materials compile on its first frame: mark them with `compileInBackground(material,
  { onlyBeforeFirstDraw: true })` from `@earthkit/globe` and the boat shows a few frames later instead (the spray's own shader already does).
- **Moving it with the anchor.** Steer with `setCourse` and `setPosition`; the boat writes its anchor every frame.
- **Expecting a wake from far away.** The wakes run on the square around the camera: a boat 1 km off floats and moves but
  its wake shows when the camera comes near (it builds up over a second or two).
- **Too many boats near the camera.** Only the sea's first 32 pressures on its square press: past about ten boats there,
  the later ones make no wake. Boats off the square cost nothing.

## Completion

- `boat.state.floating` turns true and `heightMeters` sits about `draftMeters` below the sea.
- The boat moves at its speed and turns at its rate; its wake shows behind it close to the water (WebGPU).
- A fast boat (Froude over 0.45) throws spray off its bows; `boat.spray.particles.count` counts the live clumps.
- Removing the plugin (or unmounting `<Boat>`) lifts its pressures and probes: `water.waveInteraction` sleeps 45 s after.
