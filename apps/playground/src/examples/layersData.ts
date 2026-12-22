import type { Arc, Column, FlowLine } from '@earthkit/data-layers'
import { GridVectorField } from '@earthkit/data-layers'

import { cities } from './cities'
import { createRandom } from './fleet'

const DEGREES = Math.PI / 180

const places = cities.features.map(({ geometry, properties }) => ({
  position: [geometry.coordinates[0]!, geometry.coordinates[1]!] as const,
  people: Number(properties.populationMillions),
}))

/** Links between cities, drawn wider for the larger ones. */
export const createArcs = (): Arc[] => {
  const random = createRandom(3)

  return places.flatMap((from, index) =>
    [0, 1].map(() => {
      const to = places[(index + 1 + Math.floor(random() * (places.length - 1))) % places.length]!

      return { from: from.position, to: to.position, color: '#ffd43b', toColor: '#ff6b6b', widthPixels: 1.5 + random() * 2 }
    }),
  )
}

/** A column per city, as tall as it has people. */
export const createColumns = (): Column[] =>
  places.map(({ position, people }) => ({ position, heightMeters: people * 60_000, color: people > 15 ? '#ff6b6b' : people > 8 ? '#ffa94d' : '#ffe066' }))

/** Roads out of a town, over the hills. */
export const createFlowLines = ([longitudeDegrees, latitudeDegrees]: readonly [number, number]): FlowLine[] =>
  Array.from({ length: 7 }, (_empty, road) => {
    const heading = (road / 7) * 2 * Math.PI

    return {
      coordinates: Array.from({ length: 24 }, (_unused, index) => {
        const distance = index * 0.006
        const turn = heading + Math.sin(index * 0.5 + road) * 0.25

        return [longitudeDegrees + (Math.sin(turn) * distance) / Math.cos(latitudeDegrees * DEGREES), latitudeDegrees + Math.cos(turn) * distance] as const
      }),
      color: road % 2 === 0 ? '#ffa94d' : '#74c0fc',
      widthPixels: 3 + (road % 3) * 2,
    }
  })

/** A made-up wind over the Earth: trades, westerlies and a few storms, one value every two degrees. */
export const createWind = (): GridVectorField => {
  const columns = 180
  const rows = 91
  const east = new Float32Array(columns * rows)
  const north = new Float32Array(columns * rows)
  const storms = [
    [-40, 48, 1],
    [160, 45, 1],
    [-150, 38, 1],
    [70, -48, -1],
    [-20, -45, -1],
    [130, 18, 1],
    [-65, 22, 1],
    [10, 60, 1],
  ] as const

  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const longitude = -180 + column * 2
      const latitude = 90 - row * 2
      const index = row * columns + column

      // Easterlies near the equator, westerlies in the middle latitudes.
      east[index] = -7 * Math.cos(3 * latitude * DEGREES) * Math.cos(latitude * DEGREES)
      north[index] = 2 * Math.sin(longitude * 3 * DEGREES) * Math.cos(latitude * DEGREES)
      for (const [stormLongitude, stormLatitude, turn] of storms) {
        const x = ((((longitude - stormLongitude) % 360) + 540) % 360) - 180
        const away = x * Math.cos(latitude * DEGREES)
        const up = latitude - stormLatitude
        const strength = (Math.exp(-(away * away + up * up) / 160) * 32) / 8

        east[index]! -= turn * up * strength
        north[index]! += turn * away * strength
      }
    }
  }

  return new GridVectorField({ columns, rows, east, north })
}
