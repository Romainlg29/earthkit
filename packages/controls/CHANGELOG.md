# @earthkit/controls

## 0.1.0-alpha.8

## 0.1.0-alpha.7

### Minor Changes

- 95dde0b: New package: camera controllers for the globe on the public `CameraController` interface. `FirstPersonController`
  walks the terrain (`W` `A` `S` `D`, mouse look, optional pointer lock), `FlyController` flies like a drone with a speed
  scaled by the height above the ground, and `OrbitTargetController` orbits a place or follows a moving object. The
  `LookController` base and the `KeyState`, `PointerLook`, `groundHeightMeters` and `clampAboveTerrain` helpers are there
  to write more; `useCameraController` makes one per `<Earth>` for `<EarthControls globe>`. Ships the
  `custom-camera-controller` skill.
