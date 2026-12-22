import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createRequestAnswerer } from '../src/answerRequests.js'
import { GeoTiffReader, TILE_SIZE_PIXELS } from '../src/GeoTiffReader.js'
import { GeoTiffSource, type GeoTiffSourceOptions } from '../src/GeoTiffSource.js'
import { isGeographicCode, projectionOfCode, type GeoTiffProjection } from '../src/projections.js'
import type { GeoTiffStyle, ReaderResponse } from '../src/readerMessages.js'
import { TilePlanner } from '../src/tilePlan.js'

const NATURAL: GeoTiffStyle = { bands: [], valueRange: null, ramp: null, noDataValue: null, resampling: 'linear' }

const load = async (name: string): Promise<Blob> => new Blob([await readFile(join(import.meta.dirname, 'fixtures', name))])

const open = async (name: string, style: Partial<GeoTiffStyle> = {}, projection?: GeoTiffProjection) => {
  const reader = await GeoTiffReader.open({ data: await load(name) }, { ...NATURAL, ...style })
  const planner = new TilePlanner(reader.header, projection ?? projectionOfCode(reader.header.code)!, isGeographicCode(reader.header.code))

  return { reader, planner }
}

/** The tile holding a position, and the pixel of the picture (southern row first) at it. */
const locate = (longitude: number, latitude: number, level: number) => {
  const count = 2 ** level
  const x = ((longitude + 180) / 360) * count
  const y = (0.5 - Math.asinh(Math.tan((latitude * Math.PI) / 180)) / (2 * Math.PI)) * count
  const column = Math.floor((x % 1) * TILE_SIZE_PIXELS)
  const row = TILE_SIZE_PIXELS - 1 - Math.floor((y % 1) * TILE_SIZE_PIXELS)

  return { x: Math.floor(x), y: Math.floor(y), level, offset: (row * TILE_SIZE_PIXELS + column) * 4 }
}

const colorAt = async ({ reader, planner }: Awaited<ReturnType<typeof open>>, longitude: number, latitude: number, level: number) => {
  const { x, y, offset } = locate(longitude, latitude, level)
  const pixels = await reader.readTile(planner.plan(x, y, level))

  return pixels === null ? null : [...pixels.subarray(offset, offset + 4)]
}

describe('projections', () => {
  // Reference values from PROJ.
  it.each([
    [32631, [2.2945, 48.8582], [448251.7952, 5411932.6777]],
    [32756, [151.2153, -33.8568], [334900.5697, 6252288.7529]],
    [25832, [6.1, 60.3], [339746.2865, 6688346.2023]],
    [32633, [20.5, 71.2], [697584.0473, 7908688.7084]],
  ] as Array<[number, [number, number], [number, number]]>)(
    'projects to UTM (EPSG:%i) within a millimetre, and back',
    (code, [longitude, latitude], [easting, northing]) => {
      const projection = projectionOfCode(code)!
      const [x = 0, y = 0] = projection.forward([longitude, latitude])

      expect(x).toBeCloseTo(easting, 3)
      expect(y).toBeCloseTo(northing, 3)

      const [longitudeBack, latitudeBack] = projection.inverse([x, y])

      expect(longitudeBack).toBeCloseTo(longitude, 9)
      expect(latitudeBack).toBeCloseTo(latitude, 9)
    },
  )

  it('leaves unknown codes to the app', () => {
    expect(projectionOfCode(2154)).toBeNull()
    expect(projectionOfCode(null)).toBeNull()
  })
})

describe('GeoTiffReader', () => {
  it('reads a UTM file in JPEG where it lies, clear outside its mask', async () => {
    const file = await open('survey-utm.tif')

    // The four 256 m squares around the centre alternate between two colours.
    const northEast = (await colorAt(file, -92.9985, 42.0011, 15))!
    const northWest = (await colorAt(file, -93.0015, 42.0011, 15))!

    expect(northEast[3]).toBe(255)
    expect(northWest[3]).toBe(255)
    expect(Math.abs(northEast[0]! - northWest[0]!)).toBeGreaterThan(50)
    // The file's corner is outside the disc of its mask, and beyond its edge there is no file.
    expect((await colorAt(file, -93.024, 42.018, 15))![3]).toBe(0)
    expect(await colorAt(file, -93.2, 42, 13)).toBeNull()
  })

  it('takes a smaller copy of the picture from afar', async () => {
    const file = await open('survey-utm.tif')
    const near = locate(-93.001, 42.001, 15)
    const far = locate(-93.001, 42.001, 12)
    const factorOf = (tile: typeof near) => {
      const { reader } = file as unknown as {
        reader: { fullSizeExtent(plan: unknown): { pixelsPerTilePixel: number }; levelFor(pixels: number): { factor: number } }
      }

      return reader.levelFor(reader.fullSizeExtent(file.planner.plan(tile.x, tile.y, tile.level)).pixelsPerTilePixel).factor
    }

    expect(factorOf(near)).toBe(1)
    expect(factorOf(far)).toBe(4)
    expect(file.planner.footprint().levels).toBe(16)
  })

  it('stretches floating point values over a range, and leaves missing ones clear', async () => {
    await expect(open('heights-degrees.tif')).rejects.toThrow(/valueRange/)

    const file = await open('heights-degrees.tif', { valueRange: [0, 100] })

    // Heights fall from 100 at the centre (11.28°, 48.72°) to 0 at the edge.
    const centre = (await colorAt(file, 11.28, 48.72, 8))!

    expect(centre[0]).toBeGreaterThan(240)
    expect(centre[1]).toBe(centre[0])
    expect((await colorAt(file, 11.28 + 0.64, 48.72, 8))![0]).toBeCloseTo(127, -1)
    expect((await colorAt(file, 10.05, 49.95, 8))![3]).toBe(0)
  })

  it('reads palettes, and coordinate systems the app brings', async () => {
    const palette = await open('classes-palette.tif', { resampling: 'nearest' })

    // Columns of 16 pixels of 100 m: red, green, blue, yellow.
    expect(await colorAt(palette, 0.007, -0.007, 14)).toEqual([255, 0, 0, 255])
    expect(await colorAt(palette, 0.0215, -0.007, 14)).toEqual([0, 255, 0, 255])

    // Not Lambert 93, only a plane of the same units around the same origin.
    const plane: GeoTiffProjection = {
      forward: ([longitude, latitude]) => [700000 + (longitude - 3) * 80_000, 6600000 + (latitude - 46.5) * 111_000],
      inverse: ([x, y]) => [3 + (x - 700000) / 80_000, 46.5 + (y - 6600000) / 111_000],
    }
    const custom = await open('custom-lambert.tif', { valueRange: [0, 3], resampling: 'nearest' }, plane)

    expect(await colorAt(custom, 3 + 0.03, 46.49, 14)).toEqual([85, 85, 85, 255])
  })

  it('refuses a band the file does not have', async () => {
    await expect(open('survey-utm.tif', { bands: [7] })).rejects.toThrow(/3 bands/)
  })
})

describe('TilePlanner', () => {
  const header = { width: 360, height: 180, code: 4326 }

  it('covers the whole Earth for a file counting longitudes from 0 to 360', () => {
    const planner = new TilePlanner({ ...header, transform: [1, 0, 0, 0, -1, 90] }, projectionOfCode(4326)!, true)

    expect(planner.footprint().bounds).toMatchObject({ westDegrees: -180, eastDegrees: 180 })
    // The tile west of Greenwich starts at 270°, the file's column 270.
    expect(planner.plan(1, 1, 2).positions[0]).toBeCloseTo(270)
    expect(planner.plan(2, 1, 2).positions[0]).toBeCloseTo(0)
  })

  it('keeps a file across the antimeridian in one piece', () => {
    const planner = new TilePlanner(
      { width: 10, height: 10, code: 32660, transform: [100_000, 0, 200_000, 0, -10_000, 100_000] },
      projectionOfCode(32660)!,
      false,
    )
    const { westDegrees, eastDegrees } = planner.footprint().bounds

    expect(westDegrees).toBeGreaterThan(170)
    expect(eastDegrees).toBeGreaterThan(180)
    expect(eastDegrees - westDegrees).toBeLessThan(12)
  })
})

describe('GeoTiffSource', () => {
  afterEach(() => vi.restoreAllMocks())

  /** The overlay with its private image source, once the file is open. */
  const start = async (options: GeoTiffSourceOptions) => {
    const overlay = new GeoTiffSource({ createWorker: null, ...options }).createOverlay({ opacity: 1 })

    await overlay._init()

    return overlay as unknown as { hasContent(range: number[]): boolean; tiling: { maxLevel: number }; dispose(): void }
  }

  it('asks for tiles down to the size of its pixels, and only where the file is', async () => {
    const overlay = await start({ data: await load('survey-utm.tif') })
    const { x, y } = locate(-93, 42, 10)

    expect(overlay.tiling.maxLevel).toBe(15)
    expect(overlay.hasContent([x / 1024, 1 - (y + 1) / 1024, (x + 1) / 1024, 1 - y / 1024])).toBe(true)
    expect(overlay.hasContent([0.5, 0.5, 1, 1])).toBe(false)
    overlay.dispose()
  })

  it('reports a file it cannot read once, without stopping the map', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const overlay = await start({ data: await load('custom-lambert.tif') })

    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/EPSG:2154\) is not built in: pass `projection`/))
    expect(overlay.hasContent([0, 0, 1, 1])).toBe(false)
  })

  it('states the fix for options that do not fit together', () => {
    expect(() => new GeoTiffSource({})).toThrow(/either `url`.*or `data`/)
    expect(() => new GeoTiffSource({ url: 'a.tif', bands: [0, 1] })).toThrow(/one band, or three/)
    expect(
      () =>
        new GeoTiffSource({
          url: 'a.tif',
          colorStops: [
            [1, 'red'],
            [0, 'blue'],
          ],
        }),
    ).toThrow(/values growing/)
  })

  it('answers a request that fails with its reason', async () => {
    const answers: ReaderResponse[] = []
    const answer = createRequestAnswerer(response => answers.push(response))

    answer({ kind: 'open', id: 4, location: { data: new Blob(['not a TIFF']) }, style: NATURAL })
    await vi.waitFor(() => expect(answers).toMatchObject([{ id: 4, error: expect.stringMatching(/./) as string }]))
  })
})
