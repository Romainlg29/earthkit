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

Use the reader when you need the features to edit, measure or convert. For display alone, give
`GeoJsonSource` an object URL for a plain WGS 84 GeoJSON file. Revoke it after removing the source.
Coordinates are longitude first. Heights are unchanged.

## Agent skill

| Skill | Covers |
| --- | --- |
| [`read-write-geojson`](skills/read-write-geojson/SKILL.md) | Importing, displaying and exporting local files, workers and cancellation |

## License

MIT
