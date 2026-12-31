# @earthkit/formats

## 0.1.0-beta.10

### Minor Changes

- GeoParquet: `@earthkit/formats/geoparquet` reads files with `readGeoParquet`, only the columns asked for and, with `bounds`, only the row groups near them. `@earthkit/formats/geoparquet-table` reads the same with `readGeoParquetTable` as a `ShapeTable`, built in a worker. ZSTD, Snappy and gzip files are read. ([#550](https://github.com/Romainlg29/earthkit/pull/550))
- Shapefile: `@earthkit/formats/shapefile` reads a zipped shapefile, or its files chosen together, with `readShapefile`. `@earthkit/formats/shapefile-table` reads the same with `readShapefileTable` as a `ShapeTable`, built in a worker. Map grids are converted with a proj4 converter the app passes as `projection`. ([21f1dd1](https://github.com/Romainlg29/earthkit/commit/21f1dd196b5579fa2728e0a4c7bcb0e3205953ae))

## 0.1.0-beta.9

### Minor Changes

- CSV and TSV: `@earthkit/formats/csv` reads points from longitude and latitude columns, or any geometry from a WKT column, with `readCsv`, and exports with `writeCsv`. `@earthkit/formats/csv-table` reads the same files with `readCsvTable` as a `ShapeTable`, built in a worker. ([03159d7](https://github.com/Romainlg29/earthkit/commit/03159d7112ebc1037d823133b3966a6340013496))
- FlatGeobuf: `@earthkit/formats/flatgeobuf` reads WGS 84 files with `readFlatGeobuf`, keeping the columns asked for. `@earthkit/formats/flatgeobuf-table` reads them with `readFlatGeobufTable` as a `ShapeTable`, built in a worker. ([1f5ea47](https://github.com/Romainlg29/earthkit/commit/1f5ea47755b49b9ccd328c643d99e157218a067a))
- New package. `@earthkit/formats/geojson` reads local GeoJSON and newline-delimited GeoJSON with `readGeoJson`, in small steps that keep the page responsive, and exports either to a Blob with `writeGeoJson`. `@earthkit/formats/geojson-table` reads the same files with `readGeoJsonTable` as a `ShapeTable`, the map's binary format, built in a worker. ([7bb6464](https://github.com/Romainlg29/earthkit/commit/7bb646426a0c58004cf8483f90bf7f92cefecd9e))
- GPX: `@earthkit/formats/gpx` reads waypoints, routes and tracks, with their times and sensor values, with `readGpx`, and exports points and lines with `writeGpx`. `@earthkit/formats/gpx-table` reads the same files with `readGpxTable` as a `ShapeTable`, built in a worker. ([f9504b6](https://github.com/Romainlg29/earthkit/commit/f9504b69b868d38dd8231cfccf78341ecfd96d98))
- KML and KMZ: `@earthkit/formats/kml` reads placemarks with their folders, data, colours and tracks with `readKml`, and exports with `writeKml`, compressed as KMZ on request. `@earthkit/formats/kml-table` reads the same files with `readKmlTable` as a `ShapeTable`, built in a worker. Descriptions come as plain text and network links are never followed. ([39af826](https://github.com/Romainlg29/earthkit/commit/39af826bad1a64a089650ae9b66dc144162ba8aa))
