import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'
import { GeoJsonSource, StyleLayer } from '@earthkit/globe/react'
import { ShapeTable } from '@earthkit/globe/vector'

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

const data = { geojson: shapes, table: ShapeTable.fromGeoJson(shapes) }

/**
 * `?shapes=geojson` or `?shapes=table` (with `?fixtures&map=vector`): the same shapes from GeoJSON objects or from a
 * `ShapeTable`. The browser check compares the two pictures.
 */
export const ShapeComparisonExample = ({ from }: { from: keyof typeof data }) => (
  <GeoJsonSource id="shapes" data={data[from]} filter={['!=', ['get', 'kind'], 'hidden']}>
    <StyleLayer id="shape-fill" type="fill" filter={['==', ['get', 'kind'], 'area']} paint={{ 'fill-color': '#d020d0', 'fill-opacity': 0.85 }} />
    <StyleLayer id="shape-outline" type="line" filter={['==', ['get', 'kind'], 'strip']} paint={{ 'line-width': 3, 'line-color': '#ff0000' }} />
    <StyleLayer id="shape-road" type="line" filter={['==', ['get', 'kind'], 'road']} paint={{ 'line-width': ['get', 'width'], 'line-color': '#00e0ff' }} />
    <StyleLayer id="shape-station" type="circle" filter={['==', ['get', 'kind'], 'station']} paint={{ 'circle-color': '#20c040', 'circle-radius': 7 }} />
    {/* The source filter leaves these out: nothing yellow may show */}
    <StyleLayer id="shape-hidden" type="fill" filter={['==', ['get', 'kind'], 'hidden']} paint={{ 'fill-color': '#ffff00' }} />
  </GeoJsonSource>
)
