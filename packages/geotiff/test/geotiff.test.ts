import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createRequestAnswerer } from '../src/answerRequests.js'
import { GeoTiffReader, TILE_SIZE_PIXELS } from '../src/GeoTiffReader.js'
import { GeoTiffSource, type GeoTiffSourceOptions } from '../src/GeoTiffSource.js'
import { isGeographicCode, projectionOfCode, type GeoTiffProjection } from '../src/projections.js'
import type { GeoTiffStyle, ReaderResponse } from '../src/readerMessages.js'
import { samplePixels } from '../src/samplePixels.js'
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

  // One position in each grid built in, by PROJ 9.8.1: `[code, longitude, latitude, easting, northing]`, easting first as GeoTIFF stores it.
  it('projects to every grid built in within a millimetre of PROJ, and back', async () => {
    const references = JSON.parse(await readFile(join(import.meta.dirname, 'fixtures', 'projected-positions.json'), 'utf8')) as Array<
      [code: number, longitude: number, latitude: number, easting: number, northing: number]
    >

    for (const [code, longitude, latitude, easting, northing] of references) {
      const projection = projectionOfCode(code)!
      const [x = 0, y = 0] = projection.forward([longitude, latitude])
      const [longitudeBack = 0, latitudeBack = 0] = projection.inverse([easting, northing])

      expect(isGeographicCode(code)).toBe(false)
      expect(Math.hypot(x - easting, y - northing), `EPSG:${code}`).toBeLessThan(0.001)
      expect(longitudeBack, `EPSG:${code}`).toBeCloseTo(longitude, 6)
      expect(latitudeBack, `EPSG:${code}`).toBeCloseTo(latitude, 7)
    }
  })

  it.each([
    [3413, 90],
    [3031, -90],
  ])('puts the pole at the origin of a polar grid (EPSG:%i), and back', (code, pole) => {
    const projection = projectionOfCode(code)!
    const [x = Number.NaN, y = Number.NaN] = projection.forward([20, pole])

    expect(Math.hypot(x, y)).toBeLessThan(0.001)
    expect(projection.inverse([0, 0])[1]).toBe(pole)
    expect(projection.inverse([0.0001, 0])[1]).toBeCloseTo(pole, 6)
  })

  it('finds nowhere on Earth beside an unrolled cone, or past the disc of an equal-area plane', () => {
    // Due north of the cone's tip, on the meridian opposite the grid's own.
    expect(projectionOfCode(2154)!.inverse([700_000, 20_000_000])).toEqual([Number.NaN, Number.NaN])
    expect(projectionOfCode(5070)!.inverse([0, 20_000_000])).toEqual([Number.NaN, Number.NaN])
    expect(projectionOfCode(3035)!.inverse([20_000_000, 3_210_000])[1]).toBeNaN()
  })

  it.each([28992, 2056])('does not reach the far half of the Earth from an oblique grid (EPSG:%i)', code => {
    const projection = projectionOfCode(code)!

    expect(projection.forward([-172.5, -47])).toEqual([Number.NaN, Number.NaN])
    expect(projection.forward([-172.5, 0])).toEqual([Number.NaN, Number.NaN])
    expect(projection.inverse([40_000_000, 500_000])).toEqual([Number.NaN, Number.NaN])
    // The poles, which a file's footprint asks about.
    expect(projection.forward([0, -90])).toEqual([Number.NaN, Number.NaN])
    expect(projection.forward([0, 90]).every(value => Number.isFinite(value))).toBe(true)
  })

  it('leaves unknown codes to the app', () => {
    // Belgium's older grid, on a datum some hundred metres from WGS 84.
    expect(projectionOfCode(31370)).toBeNull()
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
})

describe('what a GeoTiffReader takes from the file', () => {
  it("colours a palette file's classes by the app's stops when it gives some", async () => {
    const ramp = Uint8Array.from({ length: 256 * 4 }, (_unused, index) => (index % 4 === 3 ? 255 : 9))
    const file = await open('classes-palette.tif', { resampling: 'nearest', ramp, valueRange: [0, 3] })

    expect(await colorAt(file, 0.007, -0.007, 14)).toEqual([9, 9, 9, 255])
  })

  it('leaves out the other pages of a file', async () => {
    const page = (width: number, height: number, kind: number) => ({
      getWidth: () => width,
      getHeight: () => height,
      getFileDirectory: () => ({ getValue: () => kind }),
      getTileOrStrip: () => {},
    })
    const images = [page(1001, 500, 0), page(1001, 500, 0), page(501, 250, 1), page(200, 200, 1), page(1001, 500, 4)]
    const { readPyramid } = GeoTiffReader as unknown as { readPyramid(tiff: unknown): Promise<Array<{ image: unknown; mask: unknown }>> }
    const pyramid = await readPyramid({ getImageCount: () => Promise.resolve(images.length), getImage: (index: number) => Promise.resolve(images[index]) })

    expect(pyramid.map(({ image }) => images.indexOf(image as (typeof images)[number]))).toEqual([0, 2])
    expect(pyramid[0]!.mask).toBe(images[4])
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

  it('draws both halves of such a file on one tile of the whole Earth', () => {
    const planner = new TilePlanner({ ...header, transform: [1, 0, 0, 0, -1, 90] }, projectionOfCode(4326)!, true)
    // One row whose red is its longitude counted from Greenwich.
    const colors = Uint8ClampedArray.from({ length: 360 * 4 }, (_unused, index) => (index % 4 === 0 ? Math.floor(index / 4) / 2 : 255))
    const image = { left: 0, top: 0, width: 360, height: 1, imageWidth: 360, imageHeight: 180, scaleX: 1, scaleY: 1, resampling: 'nearest' as const }
    const tile = samplePixels({ ...image, colors }, planner.plan(0, 0, 0), 256)
    const at = (column: number) => [...tile.subarray((128 * 256 + column) * 4, (128 * 256 + column) * 4 + 4)]

    // 90° W is column 270, 90° E column 90.
    expect(at(64)).toEqual([135, 255, 255, 255])
    expect(at(192)).toEqual([45, 255, 255, 255])
  })

  it('covers the pole in the middle of a polar file, down to its pixels', () => {
    const planner = new TilePlanner({ width: 4000, height: 4000, code: 3413, transform: [1000, 0, -2e6, 0, -1000, 2e6] }, projectionOfCode(3413)!, false)
    const { bounds, levels } = planner.footprint()

    expect(bounds).toMatchObject({ westDegrees: -180, eastDegrees: 180, northDegrees: 90 })
    expect(bounds.southDegrees).toBeGreaterThan(60)
    expect(bounds.southDegrees).toBeLessThan(72)
    expect(levels).toBeGreaterThan(4)
    expect(levels).toBeLessThan(10)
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
    const bytes = new Uint8Array(await (await load('custom-lambert.tif')).arrayBuffer())
    const view = new DataView(bytes.buffer)
    const lambert93 = bytes.findIndex((_byte, index) => index % 2 === 0 && view.getUint16(index, true) === 2154)

    view.setUint16(lambert93, 31370, true)

    const overlay = await start({ data: new Blob([bytes]) })

    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/EPSG:31370\) is not built in: pass `projection`/))
    expect(overlay.hasContent([0, 0, 1, 1])).toBe(false)
  })

  it('reports a worker that does not start', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})

    await start({
      data: await load('survey-utm.tif'),
      createWorker: () => {
        throw new Error('blocked by the page')
      },
    })
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/did not start \(blocked by the page\): check `createWorker`/))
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
