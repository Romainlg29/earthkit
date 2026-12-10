# @earthkit/geocoder

## 0.1.0-alpha.8

## 0.1.0-alpha.7

### Patch Changes

- 04c601f: Searching and reversing in a GeoJSON index is faster: a one-word query no longer splits every candidate text, and distance and containment tests allocate less.
- 4ccc353: New in `@earthkit/globe`: allocation-free geodesy helpers on plain numbers, `greatCircleDistanceMeters`, `EARTH_MEAN_RADIUS_METERS`, `geodeticToEarthCentered`, `earthCenteredToGeodetic` (with `GeodeticRadians`), `meridianRadiusOfCurvatureMeters` and `primeVerticalRadiusOfCurvatureMeters`. Draw, geocoder, water and boats now use them instead of their own copies, with the same results (positions differ only in the last floating-point digits, well under a micrometre).

## 0.1.0-alpha.6

## 0.1.0-alpha.5

## 0.1.0-alpha.4

## 0.1.0-alpha.3

## 0.1.0-alpha.2

## 0.1.0-alpha.1

## 0.1.0-alpha.0

### Minor Changes

- 7ac3661: New package: headless place search as a plugin. Search as you type with Nominatim, Photon, Pelias, MapTiler or the
  app's own GeoJSON, keyboard selection and an accessible combobox hook (`useGeocoder`), fly to the result with an
  optional marker, and reverse geocoding on click.
