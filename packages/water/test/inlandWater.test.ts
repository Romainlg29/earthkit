import { GroundPlane } from '@earthkit/globe/nodes'
import { describe, expect, it, vi } from 'vitest'

import { buildFlowMap, FLOW_BANK_TEXELS, FLOW_MAP_SIZE, FLOW_MAXIMUM_SPEED, FlowMapScratch, type FlowMapWater } from '../src/inland/flowField.js'
import { FlowMapBuilder } from '../src/inland/FlowMapBuilder.js'
import { createFlowTexture, FlowMapLevel, waterOnMap } from '../src/inland/FlowMapLevel.js'
import { InlandWater, riverWidthMeters, type InlandWaterFeature } from '../src/index.js'

const scratch = new FlowMapScratch()

const build = (water: Partial<FlowMapWater>, reachTexels = 300) => {
  const target = { data: new Uint8Array(FLOW_MAP_SIZE ** 2 * 4), reachTexels }

  for (const _step of buildFlowMap({ polygons: [], lines: [], ...water }, target, scratch)) {
    // Runs to the end.
  }

  return (column: number, row: number) => {
    const at = (row * FLOW_MAP_SIZE + column) * 4
    const [bank, east, north, speed] = target.data.subarray(at, at + 4)

    return {
      bankTexels: (bank! / 255 - 0.5) * FLOW_BANK_TEXELS * 2,
      east: (east! - 128) / 127,
      north: (north! - 128) / 127,
      speed: (speed! / 255) * FLOW_MAXIMUM_SPEED,
    }
  }
}
const box = (west: number, south: number, east: number, north: number) => Float64Array.of(west, south, east, south, east, north, west, north, west, south)

describe('buildFlowMap', () => {
  it('measures the distance to the bank to a fraction of a texel, both sides', () => {
    const at = build({ polygons: [[box(100, 100.25, 400, 300)]] })

    // The bank, at 100.25, leaves the texel of row 100 three quarters under water.
    expect(at(250, 100).bankTexels).toBeCloseTo(0.25, 1)
    // The centre of row 103 is 3.25 texels over it; that of row 97, 2.75 under it.
    expect(Math.abs(at(250, 103).bankTexels - 3.25)).toBeLessThan(0.3)
    expect(Math.abs(at(250, 97).bankTexels + 2.75)).toBeLessThan(0.3)
    expect(at(250, 200).bankTexels).toBe(FLOW_BANK_TEXELS)
    expect(at(20, 20).bankTexels).toBe(-FLOW_BANK_TEXELS)
  })

  it('keeps holes dry', () => {
    const at = build({ polygons: [[box(100, 100, 400, 400), box(200, 200, 300, 300)]] })

    expect(at(250, 250).bankTexels).toBeLessThan(0)
    expect(at(150, 250).bankTexels).toBeGreaterThan(0)
  })

  it('joins a river cut into overlapping map tiles without a bank across it', () => {
    const at = build({ polygons: [[box(50, 200, 257, 260)], [box(255, 200, 450, 260)]] })

    for (let column = 250; column < 262; column++) expect(at(column, 230).bankTexels).toBe(FLOW_BANK_TEXELS)
  })

  it('draws a line as wide as its river, flowing along it at its speed', () => {
    const at = build({ lines: [{ path: Float64Array.of(50, 256, 450, 256), widthTexels: 12, speedMetersPerSecond: 2 }] })
    const middle = at(250, 256)

    expect(middle.bankTexels).toBeGreaterThan(5)
    expect(at(250, 270).bankTexels).toBeLessThan(0)
    expect(middle.east).toBeGreaterThan(0.99)
    expect(Math.abs(middle.north)).toBeLessThan(0.02)
    expect(middle.speed).toBeCloseTo(2, 1)
  })

  it('turns the flow with the river, and carries it across a wide one', () => {
    const at = build({
      polygons: [[box(100, 100, 400, 400)]],
      lines: [{ path: Float64Array.of(250, 80, 250, 420), widthTexels: 1, speedMetersPerSecond: 1 }],
    })

    expect(at(250, 250).north).toBeGreaterThan(0.99)
    // Towards the bank, 100 texels from the line.
    expect(at(150, 250).north).toBeGreaterThan(0.95)
    expect(at(200, 250).speed).toBeCloseTo(1, 1)
  })

  it('leaves a lake no line reaches still', () => {
    const lake = build({ polygons: [[box(100, 100, 400, 400)]] })(250, 250)
    const far = build(
      { polygons: [[box(100, 100, 400, 400)]], lines: [{ path: Float64Array.of(10, 10, 10, 60), widthTexels: 2, speedMetersPerSecond: 3 }] },
      10,
    )(390, 390)

    expect(lake.speed).toBe(0)
    expect(far.speed).toBe(0)
  })
})

describe('buildFlowMap beside a lake', () => {
  it('keeps a lake still beside a stream that does not reach it', () => {
    // 20 texels from the lake's shore: near, but no water leads there.
    const beside = build({
      polygons: [[box(100, 100, 400, 400)]],
      lines: [{ path: Float64Array.of(80, 10, 80, 500), widthTexels: 4, speedMetersPerSecond: 3 }],
    })

    // 3 texels of land between them: within one cell of the flow's grid.
    const touching = build({
      polygons: [[box(100, 100, 400, 400)]],
      lines: [{ path: Float64Array.of(96, 10, 96, 500), widthTexels: 2, speedMetersPerSecond: 3 }],
    })

    expect(touching(105, 250).speed).toBe(0)
    expect(touching(99, 250).speed).toBe(0)
    expect(touching(250, 250).speed).toBe(0)
    expect(touching(96, 250).speed).toBeCloseTo(3, 1)
    expect(beside(250, 250).speed).toBe(0)
    expect(beside(110, 250).speed).toBe(0)
    expect(beside(80, 250).speed).toBeCloseTo(3, 1)
  })
})

describe('FlowMapBuilder', () => {
  it('spreads a build over frames, and finishes each owner once', () => {
    const builder = new FlowMapBuilder()
    const done = vi.fn()
    const target = { data: new Uint8Array(FLOW_MAP_SIZE ** 2 * 4), reachTexels: 10 }
    const owner = {}

    builder.add(owner, { polygons: [], lines: [] }, target, () => void done('replaced'))
    builder.add(owner, { polygons: [], lines: [] }, target, () => void done('built'))
    builder.run(0)
    expect(builder.busy).toBe(true)
    expect(done).not.toHaveBeenCalled()
    for (let frame = 0; frame < 2000 && builder.busy; frame++) builder.run(0)

    expect(done.mock.calls).toEqual([['built']])
  })
})

describe('waterOnMap', () => {
  it('lays features on the texels, dropping those off the map', () => {
    const plane = new GroundPlane()

    plane.place(0.1, 0.8, 0)
    const level = new FlowMapLevel(512, createFlowTexture(1), 0)
    const place = level.placeAt({ longitude: 0.1, latitude: 0.8, heightMeters: 0 }, plane)
    const degrees = 180 / Math.PI
    const line = (offset: number): InlandWaterFeature => ({
      type: 'Feature',
      properties: { class: 'stream' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [(0.1 + offset) * degrees, 0.8 * degrees],
          [(0.1 + offset + place.halfLongitude) * degrees, 0.8 * degrees],
        ],
      },
    })
    const { lines } = waterOnMap([line(0), line(0.01)], place, level.metersPerTexel, feature => ({
      widthMeters: riverWidthMeters(feature),
      speedMetersPerSecond: 1,
    }))

    expect(lines).toHaveLength(1)
    expect([...lines[0]!.path].map(value => Math.round(value))).toEqual([256, 256, 512, 256])
    expect(lines[0]!.widthTexels).toBeCloseTo(2.5 / 2)
  })
})

describe('InlandWater', () => {
  it('states the fix for a wrong setting or water', () => {
    expect(() => new InlandWater({ silt: 2 })).toThrow('silt must be from 0 to 1')
    expect(() => new InlandWater({ data: [] as never })).toThrow('must be GeoJSON')
    expect(() => new InlandWater({ source: { mapStyleSource: {} as never, sourceId: 'map' } })).toThrow('MapStyleSource')
  })

  it('takes a default back when a setting is left out', () => {
    const water = new InlandWater({ silt: 0.9 })

    water.setSettings({ rapids: 0 })
    expect(water.settings).toMatchObject({ silt: 0.05, rapids: 0 })
  })

  it('reads a river width from its own number before its class', () => {
    expect(riverWidthMeters({ type: 'Feature', properties: { width: '35 m', waterway: 'river' }, geometry: null })).toBe(35)
    expect(riverWidthMeters({ type: 'Feature', properties: { class: 'ditch' }, geometry: null })).toBe(1.5)
  })
})
