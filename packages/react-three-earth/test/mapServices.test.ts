import { describe, expect, it, vi } from 'vitest'

import { WmsSource, WmtsSource } from '../src/core/mapServices.js'
import { XYZImageryOverlay } from '../src/tiles/imagery/XYZImageryOverlay.js'

const query = (url: string) => new URL(url).searchParams
const HALF = 20037508.342789244

describe('WmsSource', () => {
  it('asks for a Web Mercator tile by its bounding box in metres, rows counted from the north', () => {
    const source = new WmsSource({ url: 'https://wms.test/ows', layers: ['roads', 'rail'], parameters: { TIME: '2026-06-21T00:00:00Z' } })
    const url = source.getTileUrl(1, 0, 1)

    expect(url.startsWith('https://wms.test/ows?SERVICE=WMS&')).toBe(true)
    expect(query(url).get('BBOX')!.split(',').map(Number)).toEqual([0, 0, HALF, HALF])
    expect(query(url).get('CRS')).toBe('EPSG:3857')
    expect(query(url).get('LAYERS')).toBe('roads,rail')
    expect(query(url).get('STYLES')).toBe('')
    expect(query(url).get('TIME')).toBe('2026-06-21T00:00:00Z')
  })

  it('puts latitude first in EPSG:4326 for 1.3.0 and longitude first for 1.1.1', () => {
    const options = { url: 'https://wms.test/ows', layers: 'a', projection: 'EPSG:4326' } as const

    // The north-western quarter of the eastern hemisphere's tile at level 1.
    expect(query(new WmsSource(options).getTileUrl(2, 0, 1)).get('BBOX')).toBe('0,0,90,90')
    expect(query(new WmsSource(options).getTileUrl(0, 0, 0)).get('BBOX')).toBe('-90,-180,90,0')

    const former = query(new WmsSource({ ...options, version: '1.1.1' }).getTileUrl(0, 0, 0))

    expect(former.get('BBOX')).toBe('-180,-90,0,90')
    expect(former.get('SRS')).toBe('EPSG:4326')
    expect(former.has('CRS')).toBe(false)
  })

  it("keeps the address's own query and lets the app's parameters win", () => {
    const url = new WmsSource({ url: 'https://wms.test/?map=/a.map&version=1.1.0', layers: 'a', parameters: { FORMAT: 'image/webp' } }).getTileUrl(0, 0, 0)

    expect(query(url).get('map')).toBe('/a.map')
    expect(query(url).has('version')).toBe(false)
    expect(query(url).getAll('FORMAT')).toEqual(['image/webp'])
  })

  it('refuses an empty layer list', () => {
    expect(() => new WmsSource({ url: 'https://wms.test', layers: [] })).toThrow(/at least one layer name/)
  })
})

describe('WmtsSource', () => {
  it('fills a ResourceURL template whatever its case, dimensions included', () => {
    const source = new WmtsSource({
      url: 'https://wmts.test/{layer}/{Style}/{Time}/{TileMatrixSet}/{TileMatrix}/{TileRow}/{TileCol}.jpg',
      layer: 'daily',
      tileMatrixSet: 'GoogleMapsCompatible',
      dimensions: { time: '2026-06-21' },
    })

    expect(source.getTileUrl(5, 3, 4)).toBe('https://wmts.test/daily/default/2026-06-21/GoogleMapsCompatible/4/3/5.jpg')
  })

  it('asks a key-value service, with the labels of its levels', () => {
    const source = new WmtsSource({
      url: 'https://wmts.test/service?key=k',
      layer: 'ortho',
      tileMatrixSet: 'EPSG:4326',
      projection: 'EPSG:4326',
      tileMatrixLabels: ['EPSG:4326:0', 'EPSG:4326:1'],
    })
    const parameters = query(source.getTileUrl(3, 1, 1))

    expect(Object.fromEntries(parameters)).toMatchObject({
      key: 'k',
      Service: 'WMTS',
      Request: 'GetTile',
      TileMatrix: 'EPSG:4326:1',
      TileRow: '1',
      TileCol: '3',
    })
  })

  it('refuses a template without every placeholder', () => {
    expect(() => new WmtsSource({ url: 'https://wmts.test/{TileMatrix}/{TileRow}', layer: 'a', tileMatrixSet: 'b' })).toThrow(/{TileCol}/)
  })
})

/** The overlay's private image source and region source, once it is initialised. */
const initialized = async (overlay: XYZImageryOverlay) => {
  await overlay._init()

  return overlay as unknown as {
    imageSource: {
      getUrl(x: number, y: number, level: number): string
      fetchItem(tokens: number[], signal: AbortSignal): Promise<{ image: { width: number } }>
    }
    hasContent(range: number[]): boolean
    tiling: { maxLevel: number; getTilesInRange(west: number, south: number, east: number, north: number, level: number, normalized: boolean): number[] }
  }
}

describe('XYZImageryOverlay tile hooks', () => {
  it('downloads the addresses its source gives, within its levels and bounds', async () => {
    const bounds = { westDegrees: 0, southDegrees: 0, eastDegrees: 90, northDegrees: 60 }
    const overlay = await initialized(new WmsSource({ url: 'https://wms.test/ows', layers: 'a', levels: 6, bounds }).createOverlay({ opacity: 1 }))

    expect(overlay.imageSource.getUrl(1, 0, 1)).toContain('REQUEST=GetMap')
    expect(overlay.tiling.maxLevel).toBe(5)
    expect(overlay.hasContent([0, 0, 0.5, 1])).toBe(false)
    expect(overlay.hasContent([0.5, 0.5, 0.75, 0.75])).toBe(true)
    // Rows count from the north: the north-eastern quarter's tile is (1, 0).
    expect(overlay.tiling.getTilesInRange(0, 0, 1, 1, 1, true)).toEqual([1, 0, 1, 0])
  })

  it('takes tiles made by the app, an empty one for null', async () => {
    const loadTile = vi.fn(() => Promise.resolve(null))
    const overlay = await initialized(new XYZImageryOverlay({ url: '', loadTile, projection: 'EPSG:3857' }))
    const { signal } = new AbortController()

    expect((await overlay.imageSource.fetchItem([2, 1, 3], signal)).image.width).toBe(1)
    expect(loadTile).toHaveBeenCalledWith(2, 1, 3, signal)
  })
})
