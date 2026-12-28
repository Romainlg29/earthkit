# @earthkit/geotiff

[![npm](https://img.shields.io/npm/v/@earthkit/geotiff?label=npm&color=cb3837)](https://www.npmjs.com/package/@earthkit/geotiff)
![status: beta](https://img.shields.io/badge/status-beta-yellow)
[![docs](https://img.shields.io/badge/docs-earthkit-blue)](https://romainlg29.github.io/earthkit/)

[Docs](https://romainlg29.github.io/earthkit/docs/geotiff/) · [Playground](https://romainlg29.github.io/earthkit/playground/) · Beta: APIs can change between releases, so pin an
exact version and keep every `@earthkit/*` package on the same one.

GeoTIFF imagery for [`@earthkit/globe`](https://github.com/Romainlg29/earthkit) with no tile server: cloud-optimised files (COG) are read
straight from where they lie, only the parts in view, in a worker. Pictures, single bands coloured by value, palettes and masks, in degrees, Web
Mercator, UTM, some 200 national, continental and polar grids (Lambert-93, LAEA Europe, Conus Albers, British National Grid, Dutch RD New, Swiss LV95, polar stereographic…) or any projection proj4 knows.

```sh
pnpm add -E @earthkit/geotiff @earthkit/globe three@0.187.0
```

```tsx no-check
import { GeoTiffSource } from '@earthkit/geotiff/react'

<Imagery>
  <GeoTiffSource url="https://example.com/orthophoto.tif" />
  <GeoTiffSource url="https://example.com/ndvi.tif" colorStops={[[0, '#a50026'], [0.4, '#ffffbf'], [0.9, '#006837']]} />
</Imagery>
```

- `data` takes a `File` the user dropped on the page: nothing is uploaded.
- `bands`, `valueRange`, `colorStops`, `noDataValue` and `resampling` set how values become colours.
- The file's server must answer range requests, and send CORS headers when it is on another origin.

## Agent skill

`show-geotiff-imagery`, in `skills/`: the setup, patterns and common mistakes, for coding agents and people.

## License

MIT
