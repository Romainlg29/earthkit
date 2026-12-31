# @earthkit/geotiff

## 0.1.0-beta.10

No changes: released with the other `@earthkit` packages.

## 0.1.0-beta.9

### Minor Changes

- Read British National Grid (EPSG:27700), Dutch RD New (28992) and Swiss LV95 (2056) and LV03 (21781) GeoTIFFs without a proj4 converter, shifted from their older datums. British files land about 2 m from their exact place, at most 5 m; the others 1 to 1.5 m. ([#496](https://github.com/Romainlg29/earthkit/pull/496))

## 0.1.0-beta.8

### Minor Changes

- Many more GeoTIFFs open without a proj4 converter: Lambert-93, LAEA Europe (EPSG:3035), Conus and Australian Albers, Canada Atlas Lambert, the Arctic and Antarctic polar stereographic grids, UTM on SIRGAS 2000, JGD and NAD83(CSRS), and the national grids of some twenty more countries. The skill lists every code. ([#489](https://github.com/Romainlg29/earthkit/pull/489))
- Read NZTM2000 (EPSG:2193), SWEREF 99 TM (3006), TM35FIN (3067) and Poland CS92 (2180) GeoTIFFs without a proj4 converter. ([#488](https://github.com/Romainlg29/earthkit/pull/488))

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

- New package: `GeoTiffSource` drapes a GeoTIFF or cloud-optimised GeoTIFF with no tile server, reading and reprojecting the parts in view in a worker.
  Pictures, bands, palettes, masks and values coloured by `colorStops`, in degrees, Web Mercator, UTM or a proj4 projection. ([#417](https://github.com/Romainlg29/earthkit/pull/417))

### Patch Changes

- The package includes its `CHANGELOG.md`. ([#428](https://github.com/Romainlg29/earthkit/pull/428))
