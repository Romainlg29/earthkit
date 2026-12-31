# @earthkit/tracks

## 0.1.0-beta.10

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.9

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.8

### Patch Changes

- Moving objects no longer allocate: placing one (`Tracks`, `GeographicInstances`, `Anchor`, `toCartesian`) made about 120 bytes of garbage each time, 120 KB a frame for a thousand flights while the camera turned. Wind particles make less too. An instance or an anchor exactly at the north pole now stands upright. Some protected methods of `Tracks`, `Track`, `WindParticles` and `GeographicInstances` changed their arguments, for apps that extend these classes. `clampAboveTerrain` no longer reports a camera already lifted as moved again for a rounding error. ([#474](https://github.com/Romainlg29/earthkit/pull/474))

## 0.1.0-beta.7

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.6

### Minor Changes

- `Tracks.queryVolume` lists the objects in a volume at the clock's time: a longitude-latitude box or a GeoJSON polygon between two heights, or a sphere. `Tracks.queryVolumes` does it for many volumes in one call, such as which sector each aircraft is in: with thousands of objects, a hundred take little longer than one. ([#453](https://github.com/Romainlg29/earthkit/pull/453))

## 0.1.0-beta.5

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.4

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.3

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.2

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.1

### Minor Changes

- New package: moving objects from timed positions. `Tracks` glides thousands of ships, aircraft or players between their samples in one
  instanced draw per mesh, with their heading, GPU trails, picking and a target for `earth.camera.follow`. `TrackClock` plays recorded data back, both
  ways, or runs a little behind live data. `<Tracks>`, `<TrackedObject>` and `useTrackClock` in `@earthkit/tracks/react`. ([#417](https://github.com/Romainlg29/earthkit/pull/417))

### Patch Changes

- One conversion from Earth-centred positions to latitude, longitude and height, about 2.5 times faster, shared by the terrain, the labels, drawing and the camera controllers; square roots instead of `Math.hypot` in per-frame code. ([#414](https://github.com/Romainlg29/earthkit/pull/414))
- The package includes its `CHANGELOG.md`. ([#428](https://github.com/Romainlg29/earthkit/pull/428))
- `Tracks.remove` and `setColor` take the same time however many objects there are. The `Graticule` draws every second, fourth… line in regions far towards the horizon, where thousands of them ran together into one tint. ([#422](https://github.com/Romainlg29/earthkit/pull/422))
