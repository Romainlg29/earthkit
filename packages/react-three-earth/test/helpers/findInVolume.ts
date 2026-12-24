import { queryVolume, type GeographicVolume } from '../../src/query/index.js'

export const createRandom = (seed: number) => () => {
  seed = (seed * 16_807) % 2_147_483_647

  return seed / 2_147_483_647
}

export const columnsOf = (positions: ReadonlyArray<readonly [number, number, number]>) => ({
  longitudesDegrees: Float64Array.from(positions, position => position[0]),
  latitudesDegrees: Float64Array.from(positions, position => position[1]),
  heightsMeters: Float64Array.from(positions, position => position[2]),
})

export const find = (volume: GeographicVolume, positions: ReadonlyArray<readonly [number, number, number]>): number[] => {
  const target = new Uint32Array(positions.length)

  return [...target.subarray(0, queryVolume(volume, columnsOf(positions), target))]
}
