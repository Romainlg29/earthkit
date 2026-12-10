# @earthkit/boats

## 0.1.0-alpha.8

### Minor Changes

- 409e667: Bow spray and bow foam follow the hull's real waterline: the boat measures it from the model in `boat.hull` at its draft
  (`boat.waterline`, `boat.measureWaterline()`), so the sheet comes off the stem and along the bow's sides on a ship of any
  size and shape instead of two lines at the full beam. Without a model, a pointed bow over the front quarter. New exports:
  `measureWaterline`, `waterlineFromShape`, `waterlineHalfWidthAt`, `createWaterline`, `HullWaterline`.

## 0.1.0-alpha.7

### Patch Changes

- 157fbe9: Boats and wave probes no longer allocate or re-upload unchanged data every frame: a still hull skips resampling its corners, probes update in place, the wake's pressure buffer sends only the pressures in use, and an idle boat's spray uploads nothing.
- 1447c4f: The spray's shader compiles in the background from the frame a boat is added, so a boat throwing its first spray no longer stalls the frame on the GPU's compile.
- 4ccc353: New in `@earthkit/globe`: allocation-free geodesy helpers on plain numbers, `greatCircleDistanceMeters`, `EARTH_MEAN_RADIUS_METERS`, `geodeticToEarthCentered`, `earthCenteredToGeodetic` (with `GeodeticRadians`), `meridianRadiusOfCurvatureMeters` and `primeVerticalRadiusOfCurvatureMeters`. Draw, geocoder, water and boats now use them instead of their own copies, with the same results (positions differ only in the last floating-point digits, well under a micrometre).

## 0.1.0-alpha.6

### Minor Changes

- ce831e5: Softer spray: each clump is now a sphere impostor (a camera-facing square shaded as a sphere, soft at the edge and
  broken into drops) that glows with the sunlight its drops scatter forward against the sun, instead of a small
  polyhedron. `boat.spray.mesh` is now a `Mesh` drawn `count` times rather than an `InstancedMesh`.

## 0.1.0-alpha.5

## 0.1.0-alpha.4

### Minor Changes

- e4ce330: New package `@earthkit/boats`: boats on an `@earthkit/water` sea. A `Boat` plugin (and `<Boat>` in `@earthkit/boats/react`) floats a hull on the waves, moves it on its own at a speed and rate of turn (or where `setPosition` puts it), and presses the water with the weight it displaces, so its wake comes from the sea's interactive waves: Kelvin arms at low speed, narrower once it planes. It whitens the water astern and, past a Froude number of 0.25, along the bows. The app's model goes in `boat.hull`.
- d4c66e5: Boats throw spray: a sheet off each bow once the bow wave breaks and a burst when the bow slams into a wave, drifting with the sea's wind and falling back into it (`spray`, default true; `boat.spray` is a `BoatSpray`). Simulated on the CPU, drawn in one instanced draw lit by the sun, on WebGPU and WebGL2.
