# @earthkit/analysis

## 0.1.0-beta.10

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.9

### Minor Changes

- Use `computeFlood` to estimate where still water from one or more sources can reach, then read depths, area and volume at different water levels. ([#500](https://github.com/Romainlg29/earthkit/pull/500))

### Patch Changes

- `computeContourLines` is several times faster on hilly ground, and so are the flow maps of lakes and wide rivers with detailed shores. The lines and the water drawn are the same. ([#537](https://github.com/Romainlg29/earthkit/pull/537))

## 0.1.0-beta.8

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.7

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.6

No changes: released with the other `@earthkit` packages.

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

- New package: terrain analysis in the browser. `Viewshed`, `LineOfSight`, `SunHours` and `Contours` work over a few frames and draw on the terrain;
  `computeViewshed`, `computeLineOfSight`, `computeSunHours`, `computeCutAndFill` and `computeContourLines` (GeoJSON) do the same at once. ([#417](https://github.com/Romainlg29/earthkit/pull/417))

### Patch Changes

- One conversion from Earth-centred positions to latitude, longitude and height, about 2.5 times faster, shared by the terrain, the labels, drawing and the camera controllers; square roots instead of `Math.hypot` in per-frame code. ([#414](https://github.com/Romainlg29/earthkit/pull/414))
- The package includes its `CHANGELOG.md`. ([#428](https://github.com/Romainlg29/earthkit/pull/428))
