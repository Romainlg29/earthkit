# @earthkit/formats

[![npm](https://img.shields.io/npm/v/@earthkit/formats?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/formats)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/formats/) · [Playground](https://romainlg29.github.io/earthkit/playground/?example=geojson-files)

Read and write GeoJSON, newline-delimited GeoJSON, CSV, TSV, GPX, KML, KMZ, FlatGeobuf, Shapefile and GeoParquet in the browser. Files stay on the device. Import by format.

```sh
pnpm add -E @earthkit/formats
```

```ts
import { readGeoJson, writeGeoJson } from '@earthkit/formats/geojson'

export const toLines = async (file: File) => {
  const { data, warnings } = await readGeoJson(file)
  const blob = await writeGeoJson(data, { newlineDelimited: true })

  return { blob, warnings }
}
```

To show a file on an earthkit map, read it as a `ShapeTable`, the map's binary format. A worker builds it, so the page
stays free even with a large file:

```ts
import { readGeoJsonTable } from '@earthkit/formats/geojson-table'
import { GeoJsonSource } from '@earthkit/globe/vector'

export const toSource = async (file: File) => new GeoJsonSource({ id: 'survey', data: (await readGeoJsonTable(file)).data })
```

CSV and TSV work the same way, with `readCsv`, `writeCsv` and `readCsvTable` from `/csv` and `/csv-table`, and GPX with `readGpx`, `writeGpx` and `readGpxTable` from `/gpx` and `/gpx-table`, and KML or KMZ with `readKml`, `writeKml` and `readKmlTable` from `/kml` and `/kml-table`. FlatGeobuf is read-only: `readFlatGeobuf` and `readFlatGeobufTable` from `/flatgeobuf` and `/flatgeobuf-table`. Shapefiles are read-only too: `readShapefile` and `readShapefileTable` from `/shapefile` and `/shapefile-table`, and GeoParquet with `readGeoParquet` and `readGeoParquetTable` from `/geoparquet` and `/geoparquet-table`.

`@earthkit/formats/geojson` works without a map. The `-table` entries need `@earthkit/globe`.
Coordinates are longitude first. `readGeoJson` leaves heights unchanged. A table keeps them to the
millimetre up to about 16 km: pass `precision: 'full'` for satellites.

## Agent skill

| Skill | Covers |
| --- | --- |
| [`read-write-geojson`](skills/read-write-geojson/SKILL.md) | Importing, displaying and exporting local files, binary tables, workers and cancellation |
| [`read-write-csv`](skills/read-write-csv/SKILL.md) | Columns, delimiters, encodings, tables and export of CSV and TSV |
| [`read-write-gpx`](skills/read-write-gpx/SKILL.md) | Tracks, routes, waypoints, times, sea level elevations and export |
| [`read-write-kml`](skills/read-write-kml/SKILL.md) | Placemarks, folders, colours, descriptions, altitudes and KMZ |
| [`read-flatgeobuf`](skills/read-flatgeobuf/SKILL.md) | Large binary files, column choice and coordinate systems |
| [`read-shapefile`](skills/read-shapefile/SKILL.md) | Zipped shapefiles, map grids with proj4, encodings and columns |
| [`read-geoparquet`](skills/read-geoparquet/SKILL.md) | Huge datasets, column and area selection, codecs and coordinate systems |

## License

MIT
