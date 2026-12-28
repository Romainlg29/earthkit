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
  - 'Romainlg29/earthkit:packages/geotiff/src/gridCodes.ts'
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

These are read with nothing to pass, by the file's EPSG code:

| Coordinates | Codes |
| --- | --- |
| Degrees | WGS 84, ETRS89, NAD83, GDA, NZGD2000, SIRGAS 2000, CGCS2000, JGD, KGD2002, RGF93 |
| Web Mercator and UTM | 3857; UTM on WGS 84, ETRS89, NAD83 (also 2011 and CSRS), GDA, SIRGAS 2000, JGD |
| Europe | 3035 (LAEA), 3034 (LCC) |
| France, Belgium, Ireland, Portugal | 2154, 9793, 9794, 3942 to 3950; 3812; 2157; 3763 |
| Sweden, Finland, Norway, Iceland | 3006 to 3018; 3067, 3873 to 3885; 5105 to 5130; 3057, 5325, 8088 |
| Poland, Estonia, Latvia, Lithuania, Slovenia, Croatia | 2180, 2176 to 2179; 3301; 3059; 3346; 3794; 3765 |
| United States, Canada, Mexico | 5070, 5071, 5072, 6350, 3338, 3310, 6414; 3978, 3979, 3347, 3005, 3153; 6372 |
| Japan, South Korea, China, Singapore | 2443 to 2461, 6669 to 6687; 5179, 5185 to 5188; 4491 to 4554; 3414 |
| Australia, New Zealand | 3577, 9473, 3112, 7845; 2193 |
| Arctic, Antarctic | 3413, 3995, 3996; 3031, 3976 |

Their datums are taken for WGS 84, which holds within a couple of metres. For another system (the British, Dutch and Swiss grids lie on older
datums, up to hundreds of metres off), or a finer datum shift, pass a proj4 converter:

```tsx no-check
import proj4 from 'proj4'

proj4.defs(
  'EPSG:27700',
  '+proj=tmerc +lat_0=49 +lon_0=-2 +k=0.9996012717 +x_0=400000 +y_0=-100000 +ellps=airy ' +
    '+towgs84=446.448,-125.157,542.06,0.15,0.247,0.842,-20.489 +units=m +no_defs',
)
const britishNationalGrid = proj4('EPSG:27700')

const Survey = () => <GeoTiffSource url="https://example.com/survey.tif" projection={britishNationalGrid} />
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
