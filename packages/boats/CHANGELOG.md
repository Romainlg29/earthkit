# @earthkit/boats

## 0.1.0-alpha.5

## 0.1.0-alpha.4

### Minor Changes

- e4ce330: New package `@earthkit/boats`: boats on an `@earthkit/water` sea. A `Boat` plugin (and `<Boat>` in `@earthkit/boats/react`) floats a hull on the waves, moves it on its own at a speed and rate of turn (or where `setPosition` puts it), and presses the water with the weight it displaces, so its wake comes from the sea's interactive waves: Kelvin arms at low speed, narrower once it planes. It whitens the water astern and, past a Froude number of 0.25, along the bows. The app's model goes in `boat.hull`.
- d4c66e5: Boats throw spray: a sheet off each bow once the bow wave breaks and a burst when the bow slams into a wave, drifting with the sea's wind and falling back into it (`spray`, default true; `boat.spray` is a `BoatSpray`). Simulated on the CPU, drawn in one instanced draw lit by the sun, on WebGPU and WebGL2.
