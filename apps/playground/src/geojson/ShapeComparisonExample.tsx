import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'
import { GeoJsonSource, StyleLayer } from '@earthkit/globe/react'
import type { GeoJsonSource as GeoJsonSourceObject, GeoJsonSourceDiff } from '@earthkit/globe/vector'
import { buildShapeTable, createShapeTableWorker, type ShapeTable } from '@earthkit/globe/vector'
import { useEffect, useState } from 'react'

const ring = (west: number, south: number, east: number, north: number): Position[] => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
]

const feature = (id: number, kind: string, geometry: Geometry): Feature => ({ type: 'Feature', id, properties: { kind, width: (id % 3) + 2 }, geometry })

/** Shapes around Mount Fuji that reach the tile cutter's cases: a hole, strips about 2 m wide, lines and points. */
const shapes: FeatureCollection = {
  type: 'FeatureCollection',
  features: [
    feature(1, 'area', { type: 'Polygon', coordinates: [ring(138.55, 35.28, 138.72, 35.4), ring(138.6, 35.31, 138.66, 35.37)] }),
    feature(2, 'strip', { type: 'Polygon', coordinates: [ring(138.5, 35.245, 139, 35.24502)] }),
    // Long enough to be clipped at many tile edges, along both axes
    feature(6, 'strip', { type: 'Polygon', coordinates: [ring(138.2, 35.52, 139.3, 35.52002)] }),
    feature(7, 'strip', { type: 'Polygon', coordinates: [ring(138.78, 35.1, 138.78002, 35.62)] }),
    feature(3, 'road', {
      type: 'MultiLineString',
      coordinates: [
        [
          [138.5, 35.22],
          [138.75, 35.45],
          [139, 35.58],
        ],
        [
          [138.88, 35.2],
          [138.96, 35.3],
        ],
      ],
    }),
    feature(4, 'station', {
      type: 'MultiPoint',
      coordinates: [
        [138.92, 35.24],
        [138.94, 35.25],
        [138.6, 35.15],
      ],
    }),
    feature(5, 'hidden', { type: 'Polygon', coordinates: [ring(138.8, 35.4, 138.9, 35.5)] }),
  ],
}

/** Points that cluster far away and separate close up: some around the close view. */
const points: FeatureCollection = {
  type: 'FeatureCollection',
  features: Array.from({ length: 300 }, (_unused, i) => {
    const [longitude, latitude, spread] = i % 3 === 0 ? [138.945, 35.235, 0.03] : [138.62, 35.47, 0.4]
    const coordinates = [longitude + (((i * 37) % 101) / 101 - 0.5) * spread, latitude + (((i * 53) % 97) / 97 - 0.5) * spread * 0.4]

    return feature(i + 1, 'point', { type: 'Point', coordinates })
  }),
}

/** A route with a line gradient, through both views and many tiles. */
const route: FeatureCollection = {
  type: 'FeatureCollection',
  features: [
    feature(1, 'route', {
      type: 'MultiLineString',
      coordinates: [
        [
          [138.3, 35.6],
          [138.5, 35.13],
          [138.93, 35.248],
          [139.2, 35.5],
        ],
        [
          [138.4, 35.12],
          [139.1, 35.14],
        ],
      ],
    }),
  ],
}

const geojson = { shapes, points, route }

/** Each set behind a URL of its own, which the vector worker fetches and keeps as a table. */
const urlsOf = (): Record<keyof typeof geojson, string> => {
  const url = (set: FeatureCollection) => URL.createObjectURL(new Blob([JSON.stringify(set)], { type: 'application/geo+json' }))

  return { shapes: url(shapes), points: url(points), route: url(route) }
}

/** Tables the shape table worker built, counted for the check: a build on the main thread adds nothing. */
let builtInWorker = 0

const createCountedWorker = (): Worker => {
  const worker = createShapeTableWorker()

  worker.addEventListener('message', ({ data }: MessageEvent<{ table?: object }>) => {
    if (data.table !== undefined) Object.assign(window, { shapeTablesBuiltInWorker: ++builtInWorker })
  })

  return worker
}

/** Each set as a table, built from its file's text as an app would build a fetched one. */
const buildTables = async (): Promise<Record<keyof typeof geojson, ShapeTable>> => {
  const build = (set: FeatureCollection) => buildShapeTable(new Blob([JSON.stringify(set)]), { createWorker: createCountedWorker })
  const [shapesTable, pointsTable, routeTable] = await Promise.all([build(shapes), build(points), build(route)])

  return { shapes: shapesTable, points: pointsTable, route: routeTable }
}

/** An edit of each source: a shape added near each view, a road removed, a station and a route moved, points removed. */
const edits: Record<keyof typeof geojson, GeoJsonSourceDiff> = {
  shapes: {
    remove: [3],
    add: [
      feature(8, 'area', { type: 'Polygon', coordinates: [ring(138.76, 35.13, 138.86, 35.2)] }),
      feature(9, 'area', { type: 'Polygon', coordinates: [ring(138.934, 35.247, 138.944, 35.252)] }),
    ],
    update: [
      {
        id: 4,
        newGeometry: {
          type: 'MultiPoint',
          coordinates: [
            [138.93, 35.242],
            [138.6, 35.18],
          ],
        },
      },
    ],
  },
  points: { remove: Array.from({ length: 100 }, (_unused, i) => i * 3 + 1) },
  route: {
    update: [
      {
        id: 1,
        newGeometry: {
          type: 'LineString',
          coordinates: [
            [138.3, 35.58],
            [138.93, 35.238],
            [139.2, 35.48],
          ],
        },
      },
    ],
  },
}

const sources = new Map<string, GeoJsonSourceObject>()

const keep = (name: string) => (source: GeoJsonSourceObject | null) => void (source === null ? sources.delete(name) : sources.set(name, source))

const editShapes = (): void => {
  for (const [name, diff] of Object.entries(edits)) sources.get(name)?.updateData(diff)
}

/**
 * `?shapes=geojson`, `table` or `url` (with `?fixtures&map=vector`): the same shapes from GeoJSON objects, from a
 * `ShapeTable` or from a URL. The browser check compares the pictures.
 */
export const ShapeComparisonExample = ({ from }: { from: 'geojson' | 'table' | 'url' }) => {
  const [data, setData] = useState<Record<keyof typeof geojson, FeatureCollection | ShapeTable | string> | null>(() => {
    if (from === 'table') return null

    return from === 'url' ? urlsOf() : geojson
  })

  useEffect(() => {
    if (from === 'table') void buildTables().then(setData)
  }, [from])

  useEffect(() => {
    if (data !== null) Object.assign(window, { editShapes })
  }, [data])

  if (data === null) return null

  return (
    <>
      <GeoJsonSource ref={keep('shapes')} id="shapes" data={data.shapes} filter={['!=', ['get', 'kind'], 'hidden']}>
        <StyleLayer id="shape-fill" type="fill" filter={['==', ['get', 'kind'], 'area']} paint={{ 'fill-color': '#d020d0', 'fill-opacity': 0.85 }} />
        <StyleLayer id="shape-outline" type="line" filter={['==', ['get', 'kind'], 'strip']} paint={{ 'line-width': 3, 'line-color': '#ff0000' }} />
        <StyleLayer id="shape-road" type="line" filter={['==', ['get', 'kind'], 'road']} paint={{ 'line-width': ['get', 'width'], 'line-color': '#00e0ff' }} />
        <StyleLayer id="shape-station" type="circle" filter={['==', ['get', 'kind'], 'station']} paint={{ 'circle-color': '#20c040', 'circle-radius': 7 }} />
        {/* The source filter leaves these out: nothing yellow may show */}
        <StyleLayer id="shape-hidden" type="fill" filter={['==', ['get', 'kind'], 'hidden']} paint={{ 'fill-color': '#ffff00' }} />
      </GeoJsonSource>
      <GeoJsonSource ref={keep('route')} id="route" data={data.route} lineMetrics>
        {/* Yellow would show where the gradient is not applied */}
        <StyleLayer
          id="shape-route"
          type="line"
          paint={{ 'line-width': 5, 'line-color': '#ffff00', 'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, '#000000', 1, '#0000ff'] }}
        />
      </GeoJsonSource>
      <GeoJsonSource ref={keep('points')} id="points" data={data.points} cluster>
        <StyleLayer
          id="shape-clusters"
          type="circle"
          paint={{ 'circle-color': '#0000ff', 'circle-radius': ['step', ['coalesce', ['get', 'point_count'], 1], 4, 2, 9, 20, 14] }}
        />
      </GeoJsonSource>
    </>
  )
}
