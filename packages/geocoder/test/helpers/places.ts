import type { FeatureCollection } from 'geojson'

import { GeoJSONProvider } from '../../src/index.js'

export const places: FeatureCollection = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', id: 'geneva', properties: { name: 'Genève', alias: 'Geneva' }, geometry: { type: 'Point', coordinates: [6.14, 46.2] } },
    {
      type: 'Feature',
      id: 'chamonix',
      properties: { name: 'Chamonix-Mont-Blanc', region: 'Haute-Savoie' },
      geometry: { type: 'Point', coordinates: [6.87, 45.92] },
    },
    { type: 'Feature', id: 'blanc', properties: { name: 'Mont Blanc' }, geometry: { type: 'Point', coordinates: [6.865, 45.833] } },
    { type: 'Feature', id: 'montreux', properties: { name: 'Montreux' }, geometry: { type: 'Point', coordinates: [6.91, 46.43] } },
    {
      type: 'Feature',
      id: 'lake',
      properties: { name: 'Lac Léman' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [6.1, 46.2],
            [6.9, 46.2],
            [6.9, 46.5],
            [6.1, 46.5],
            [6.1, 46.2],
          ],
        ],
      },
    },
    {
      type: 'Feature',
      id: 'trail',
      properties: { name: 'Tour du Lac' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [6.5, 46.0],
          [6.6, 46.0],
        ],
      },
    },
    { type: 'Feature', properties: { other: 'no name' }, geometry: { type: 'Point', coordinates: [0, 0] } },
  ],
}

export const local = () => new GeoJSONProvider({ features: places, searchProperties: ['alias'], description: 'region' })
