# @earthkit/formats

[![npm](https://img.shields.io/npm/v/@earthkit/formats?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/formats)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/formats/) · [Playground](https://romainlg29.github.io/earthkit/playground/?example=geojson-files)

Read and write GeoJSON and newline-delimited GeoJSON in the browser. Files stay on the device. Import by format.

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

`@earthkit/formats/geojson` works without a map. `/geojson-table` needs `@earthkit/globe`.
Coordinates are longitude first. `readGeoJson` leaves heights unchanged. A table keeps them to the
millimetre up to about 16 km: pass `precision: 'full'` for satellites.

## Agent skill

| Skill | Covers |
| --- | --- |
| [`read-write-geojson`](skills/read-write-geojson/SKILL.md) | Importing, displaying and exporting local files, binary tables, workers and cancellation |

## License

MIT
