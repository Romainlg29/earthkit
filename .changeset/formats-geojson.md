---
'@earthkit/formats': minor
---

New package. `@earthkit/formats/geojson` reads local GeoJSON and newline-delimited GeoJSON with `readGeoJson`, in small steps that keep the page responsive, and exports either to a Blob with `writeGeoJson`. `@earthkit/formats/geojson-table` reads the same files with `readGeoJsonTable` as a `ShapeTable`, the map's binary format, built in a worker.
