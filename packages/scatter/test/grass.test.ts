import type { GeodeticRadians } from '@earthkit/globe/geodesy'
import { GroundPlane } from '@earthkit/globe/nodes'
import { Matrix4, PerspectiveCamera, WebGPUCoordinateSystem, type Vector4 } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { GRASS_CHUNK_BLADES, GRASS_CHUNK_CAPACITY, GrassChunks, grassFieldAt } from '../src/grass/GrassChunks.js'
import { GrassCoverage } from '../src/grass/GrassCoverage.js'
import { DEFAULT_GRASS_SETTINGS, Grass } from '../src/grass/index.js'
import type { ScatterDensitySampler } from '../src/scatterTypes.js'

const degrees = Math.PI / 180

describe('grassFieldAt', () => {
  it('gives a place the same field on every visit, and its neighbour another', () => {
    const field = grassFieldAt(7.66 * degrees, 45.98 * degrees)

    expect(grassFieldAt(7.67 * degrees, 45.98 * degrees)).toEqual(field)
    expect(grassFieldAt(7.9 * degrees, 45.98 * degrees).seed).not.toBe(field.seed)
  })

  it('lies near the place, up to the poles and across the antimeridian', () => {
    for (const [longitude, latitude] of [
      [179.99, 10],
      [-179.99, -60],
      [30, 89.96],
    ] as const) {
      const field = grassFieldAt(longitude * degrees, latitude * degrees)

      expect(Math.abs(field.latitude - latitude * degrees)).toBeLessThanOrEqual(0.0501 * degrees)
      expect(Math.abs(field.longitude)).toBeLessThanOrEqual(Math.PI)
    }
  })
})

/** The chunks a camera looking straight down from `height` metres picks, its field of view wide enough to see them all. */
const selectFrom = (height: number, distanceMeters = 140) => {
  const chunks = new GrassChunks()
  const camera = new PerspectiveCamera(178, 1, 0.01, 1e5)

  camera.coordinateSystem = WebGPUCoordinateSystem
  camera.updateProjectionMatrix()
  chunks.configure(0.1, distanceMeters)
  chunks.select(
    { east: 12, north: -7, heightAboveGround: height, groundUp: 0 },
    new Matrix4().multiplyMatrices(camera.projectionMatrix, new Matrix4().makeTranslation(-12, 7, -height)),
    camera,
  )
  const all = [...chunks.near.subarray(0, chunks.nearCount * 3), ...chunks.far.subarray(0, chunks.farCount * 3)]

  return { chunks, list: Array.from({ length: all.length / 3 }, (_value, index) => all.slice(index * 3, index * 3 + 3) as [number, number, number]) }
}

describe('GrassChunks', () => {
  it('covers the ground once: no point near the camera is in two chunks, or in none', () => {
    const { chunks, list } = selectFrom(2)

    expect(list.length).toBeLessThan(GRASS_CHUNK_CAPACITY)
    for (let east = -30; east <= 30; east += 3.7) {
      for (let north = -30; north <= 30; north += 3.3) {
        const column = (12 + east) / 0.1 - chunks.originColumn
        const row = (-7 + north) / 0.1 - chunks.originRow
        const holding = list.filter(([x, y, level]) => {
          const side = GRASS_CHUNK_BLADES * 2 ** level

          return column >= x && column < x + side && row >= y && row < y + side
        })

        expect(holding).toHaveLength(1)
      }
    }
  })

  it('draws coarser chunks from higher up, and none out of reach', () => {
    const finest = (height: number) => Math.min(...selectFrom(height).list.map(([, , level]) => level))

    expect(finest(2)).toBe(0)
    expect(finest(60)).toBeGreaterThan(1)
    expect(selectFrom(200).list).toHaveLength(0)
  })
})

/** The near map's rectangle and texels, which only shaders read. */
const nearOf = (coverage: GrassCoverage) => (coverage as unknown as { near: { rectangle: { value: Vector4 }; data: Uint8Array } }).near

describe('GrassCoverage', () => {
  afterEach(() => vi.useRealTimers())
  const position: GeodeticRadians = { longitude: 0.1, latitude: 0.8, heightMeters: 0 }
  const frameAt = () => {
    const plane = new GroundPlane()

    plane.place(position.longitude, position.latitude, 0)

    return { plane, position }
  }

  it('lays the weights read around the camera on the plane', async () => {
    const coverage = new GrassCoverage()
    const sampler: ScatterDensitySampler = { sample: vi.fn((_region, size: number) => Promise.resolve(new Float32Array(size * size).fill(0.5))) }

    coverage.setSampler(sampler)
    coverage.update(frameAt())
    expect(coverage.reading).toBe(true)
    await vi.waitFor(() => expect(coverage.reading).toBe(false))
    expect(nearOf(coverage).data[0]).toBe(128)
    expect(nearOf(coverage).rectangle.value.z).toBeCloseTo(300, 0)
    coverage.update(frameAt())
    expect(sampler.sample).toHaveBeenCalledTimes(2)
  })

  it('drops a reading of a sampler since replaced', async () => {
    const coverage = new GrassCoverage()
    let answer: (weights: Float32Array) => void = () => {}

    coverage.setSampler({
      sample: () =>
        new Promise<Float32Array>(resolve => {
          answer = resolve
        }),
    })
    coverage.update(frameAt())
    coverage.setSampler(null)
    answer(new Float32Array(256 * 256).fill(1))
    await Promise.resolve()
    expect(nearOf(coverage).data[0]).toBe(0)
  })

  it('tries a failed reading again a little later', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    const sample = vi.fn(() => Promise.reject(new Error('not loaded')))
    const coverage = new GrassCoverage()

    coverage.setSampler({ sample })
    coverage.update(frameAt())
    await vi.waitFor(() => expect(coverage.reading).toBe(false))
    coverage.update(frameAt())
    expect(sample).toHaveBeenCalledTimes(2)
    now.mockReturnValue(6000)
    coverage.update(frameAt())
    expect(sample).toHaveBeenCalledTimes(4)
    expect(warn).toHaveBeenCalled()
    vi.restoreAllMocks()
  })
})

describe('Grass', () => {
  it('takes a default back when a setting is left out', () => {
    const grass = new Grass({ dryness: 0.9 })

    grass.setSettings({ bladeHeightMeters: 1 })
    expect(grass.settings).toMatchObject({ dryness: DEFAULT_GRASS_SETTINGS.dryness, bladeHeightMeters: 1 })
  })

  it('states the fix for wrong options', () => {
    expect(() => new Grass({ dryness: 2 })).toThrow('dryness must be a number from 0 to 1')
    expect(() => new Grass({ slopeDegrees: [40, 10] })).toThrow('the minimum first')
    expect(() => new Grass({ name: '' })).toThrow('non-empty `name`')
    expect(() => new Grass({ densityMap: {} as never })).toThrow('densityMap must be')
  })

  it('draws nothing before it is installed', () => {
    expect(new Grass().inspect()).toMatchObject({ drawn: false, blades: 0, drawCalls: 0 })
  })
})
