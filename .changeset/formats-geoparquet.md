---
'@earthkit/formats': minor
---

GeoParquet: `@earthkit/formats/geoparquet` reads files with `readGeoParquet`, only the columns asked for and, with `bounds`, only the row groups near them. `@earthkit/formats/geoparquet-table` reads the same with `readGeoParquetTable` as a `ShapeTable`, built in a worker. ZSTD, Snappy and gzip files are read.
