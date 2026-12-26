---
name: show-geotiff-imagery
description: >
  Use when a GeoTIFF or cloud-optimised GeoTIFF (COG) should show on an earthkit globe or flat map without a tile server:
  drone orthophotos, Sentinel-2 or Landsat scenes on S3, NDVI, temperature or elevation rasters coloured by value, land cover
  classes, or a file the user drops on the page. Covers GeoTiffSource: bands, valueRange, colorStops, noDataValue, coordinate
  systems with proj4, CORS and range requests, the worker, and making a COG with GDAL.
metadata:
  purpose: 'Documents GeoTiffSource of @earthkit/geotiff: reading, colouring and reprojecting GeoTIFF files.'
  type: framework
  framework: 'react'
  library: '@earthkit/geotiff'
  library_version: '0.0.0'
sources:
  - 'Romainlg29/earthkit:packages/geotiff/src/GeoTiffSource.ts'
  - 'Romainlg29/earthkit:packages/geotiff/src/GeoTiffReader.ts'
  - 'Romainlg29/earthkit:packages/geotiff/src/projections.ts'
  - 'Romainlg29/earthkit:packages/geotiff/src/react/index.tsx'
  - 'Romainlg29/earthkit:apps/playground/src/examples/SourcesExample.tsx'
requires:
  - '@earthkit/globe#terrain-and-imagery-sources'
---

# Show GeoTIFF imagery

Read `@earthkit/globe#terrain-and-imagery-sources` first. `<GeoTiffSource>` is an imagery source like `<RasterTileSource>`: it
goes inside `<Imagery>`, over or under other layers. A worker downloads the parts of the file in view with range requests,
decodes them and turns them into the map's projection.

## Setup

```tsx
import { GeoTiffSource } from '@earthkit/geotiff/react'
import { Imagery } from '@earthkit/globe/react'

export const Orthophoto = () => (
  <Imagery>
    <GeoTiffSource url="https://example.com/orthophoto.tif" attribution="© Example agency" />
  </Imagery>
)
```

Vanilla: `new Imagery({ sources: [new GeoTiffSource({ url })] })` from `@earthkit/geotiff`.

A picture with three 8-bit bands, a palette or JPEG inside, with its transparency mask or alpha band, needs nothing more.

## Core Patterns

### Values into colours

```tsx
import { GeoTiffSource } from '@earthkit/geotiff/react'

export const VegetationIndex = () => (
  <GeoTiffSource url="https://example.com/ndvi.tif" colorStops={[[0, '#a50026'], [0.4, '#ffffbf'], [0.9, '#006837']]} noDataValue={-9999} />
)

export const NearInfrared = () => <GeoTiffSource url="https://example.com/scene.tif" bands={[3, 2, 1]} valueRange={[0, 3000]} />
```

- `bands` count from 0: three make red, green and blue, one a grey or `colorStops` picture.
- `valueRange` is drawn from darkest to brightest. Files of floating point numbers need it, or `colorStops`.
- `resampling="nearest"` keeps the classes of a land cover file unmixed.

### Coordinate systems

WGS 84, ETRS89 and NAD83 degrees, Web Mercator and UTM (WGS 84, ETRS89, NAD83, GDA) are built in, as are the
NZTM2000 (EPSG:2193), SWEREF 99 TM (3006), TM35FIN (3067) and Poland CS92 (2180) national grids. These transverse Mercator
projections use the GeoTIFF easting/northing order and treat their datums as WGS 84 to within a metre or two.
For another coordinate system, or where a datum transformation is needed, pass a proj4 converter:

```tsx no-check
import proj4 from 'proj4'

proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m +no_defs')
const lambert93 = proj4('EPSG:2154')

const Cadastre = () => <GeoTiffSource url="https://example.com/lambert.tif" projection={lambert93} />
```

### A file from the user

`<GeoTiffSource data={file} />` with the `File` of an `<input type="file">` or a drop: nothing is uploaded.

### Making a COG

```sh
gdal_translate -of COG -co COMPRESS=JPEG -co QUALITY=85 -co BIGTIFF=IF_SAFER input.tif output.tif
```

Use `COMPRESS=DEFLATE` for values. The format holds smaller copies of the picture (overviews); without them, a view from afar would need the
whole file, and the source says so in the console instead.

## Common Mistakes

### CRITICAL: A server without range requests or CORS

The file server must answer `Range` requests with 206, and for another origin send `Access-Control-Allow-Origin` and allow the
`Range` header. A plain static host and S3 buckets do ranges; CORS is a setting. Errors are logged as `GeoTiffSource: cannot read …`.

### HIGH: Floating point values without a range

The source cannot know what is dark and bright: it asks for `valueRange` or `colorStops`.

### MEDIUM: A bundler that does not follow the worker

Vite, webpack, Rollup and Parcel follow `new Worker(new URL(…, import.meta.url))`. For others, pass `createWorker`, or `null` to read on the
main thread (slower frames while tiles load).

Vite's development server bundles dependencies ahead, which loses the worker's file. Leave this one out:

```ts no-check
// vite.config.ts
export default defineConfig({ optimizeDeps: { exclude: ['@earthkit/geotiff'] } })
```

### MEDIUM: Expecting terrain

It is a picture. Heights of a GeoTIFF show as colours, not relief: for relief make terrain tiles (`RasterDemSource`).

## Completion

- The picture lies over the same place as the imagery under it, and is clear outside its data.
- The network panel shows small `206` answers, not the whole file.
