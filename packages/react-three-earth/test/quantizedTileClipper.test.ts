import { QuantizedMeshClipper } from '3d-tiles-renderer/src/three/plugins/utilities/QuantizedMeshClipper.js'
import { WGS84_ELLIPSOID } from '3d-tiles-renderer/three'
import { QuantizedMeshPlugin } from '3d-tiles-renderer/three/plugins'
import type { BufferGeometry, Mesh } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { QuantizedTileClipper } from '../src/tiles/QuantizedTileClipper.js'
import { clipTileSplitsQuickly } from '../src/tiles/quantizedTileSplits.js'
import type { QuantizedMeshPluginLike } from '../src/tiles/terrainEditSplits.js'
import { quantizedMeshTile } from './helpers/tileSplitFixtures.js'

interface ClipperSettings {
  solid: boolean
  smoothSkirtNormals: boolean
  skirtLength: number
}

const QUADRANTS = [
  [true, true],
  [true, false],
  [false, true],
  [false, false],
] as const

const fixtureMesh = (level: number, x: number, y: number): { mesh: Mesh; region: number[] } => {
  const { scene, region } = quantizedMeshTile(level, x, y)

  return { mesh: scene.children[0] as Mesh, region: region! }
}

const configured = <Clipper extends QuantizedMeshClipper>(clipper: Clipper, region: number[], settings: ClipperSettings): Clipper => {
  clipper.ellipsoid.copy(WGS84_ELLIPSOID)
  Object.assign(clipper, settings)
  ;[clipper.minLon, clipper.minLat, clipper.maxLon, clipper.maxLat] = region as [number, number, number, number]

  return clipper
}

/** The entries of two arrays that differ by `Object.is` (so -0 and 0 differ), or -1 when they differ in kind or length. */
const differences = (actual: ArrayLike<number>, expected: ArrayLike<number>): number => {
  if (actual.constructor !== expected.constructor || actual.length !== expected.length) return -1

  let count = 0

  for (let index = 0; index < expected.length; index++) if (!Object.is(actual[index], expected[index])) count++

  return count
}

const expectSameGeometry = (actual: BufferGeometry, expected: BufferGeometry): void => {
  expect(differences(actual.index!.array, expected.index!.array)).toBe(0)
  expect(Object.keys(actual.attributes)).toEqual(Object.keys(expected.attributes))

  for (const name of Object.keys(expected.attributes)) {
    expect(differences(actual.getAttribute(name).array, expected.getAttribute(name).array), name).toBe(0)
    expect(actual.getAttribute(name).itemSize).toBe(expected.getAttribute(name).itemSize)
  }

  expect(actual.groups).toEqual(expected.groups)
}

const quadrantRegion = ([west, south, east, north]: number[], left: boolean, bottom: boolean): number[] => {
  const middleLongitude = (west! + east!) / 2
  const middleLatitude = (south! + north!) / 2

  return [left ? west! : middleLongitude, bottom ? south! : middleLatitude, left ? middleLongitude : east!, bottom ? middleLatitude : north!]
}

describe('QuantizedTileClipper', () => {
  const settingsCases: ClipperSettings[] = [
    { solid: false, smoothSkirtNormals: true, skirtLength: 100 },
    { solid: true, smoothSkirtNormals: false, skirtLength: 250 },
    { solid: false, smoothSkirtNormals: true, skirtLength: 0 },
  ]

  it.each([
    [10, 1100, 700],
    [6, 70, 40],
    [3, 9, 5],
  ])('cuts the quadrants of fixture tile %i/%i/%i as upstream does, with skirts and bottoms', (level, x, y) => {
    const { mesh, region } = fixtureMesh(level, x, y)

    for (const settings of settingsCases) {
      for (const [left, bottom] of QUADRANTS) {
        const expected = configured(new QuantizedMeshClipper(), region, settings).clipToQuadrant(mesh, left, bottom)
        const actual = configured(new QuantizedTileClipper(), region, settings).clipToQuadrant(mesh, left, bottom)

        expectSameGeometry(actual.geometry, expected.geometry)
        expect(actual.userData).toEqual(expected.userData)
        expect(actual.position.toArray()).toEqual(expected.position.toArray())
      }
    }
  })

  it('cuts a split child again as upstream does, three levels down', () => {
    const settings = { solid: false, smoothSkirtNormals: true, skirtLength: 100 }
    let { mesh: expected, region } = fixtureMesh(8, 300, 180)
    let actual = expected

    for (const [left, bottom] of [QUADRANTS[1], QUADRANTS[2], QUADRANTS[0]]) {
      expected = configured(new QuantizedMeshClipper(), region, settings).clipToQuadrant(expected, left, bottom)
      actual = configured(new QuantizedTileClipper(), region, settings).clipToQuadrant(actual, left, bottom)
      region = quadrantRegion(region, left, bottom)
      expectSameGeometry(actual.geometry, expected.geometry)
    }
  })
})

interface PluginTile {
  geometricError: number
  boundingVolume: { region: number[] }
  engineData: { scene: Mesh | null; boundingVolume: { setRegionData: ReturnType<typeof vi.fn> } }
  parent: PluginTile | null
}

const pluginTile = (region: number[], parent: PluginTile | null, scene: Mesh | null = null): PluginTile => ({
  geometricError: 120,
  boundingVolume: { region: [...region, 0, 0] },
  engineData: { scene, boundingVolume: { setRegionData: vi.fn() } },
  parent,
})

const testPlugin = (): QuantizedMeshPluginLike & { expandChildren: ReturnType<typeof vi.fn> } => {
  const plugin = new QuantizedMeshPlugin({ useRecommendedSettings: false }) as unknown as QuantizedMeshPluginLike & {
    tiles: object
    expandChildren: ReturnType<typeof vi.fn>
  }

  plugin.tiles = { ellipsoid: WGS84_ELLIPSOID }
  plugin.expandChildren = vi.fn()

  return plugin
}

const splitUrl = (left: boolean, bottom: boolean): string => `https://example.invalid/tile.quantized_tile_split?bottom=${bottom}&left=${left}`

const sourceSceneOf = (tile: object): unknown => {
  const symbol = Object.getOwnPropertySymbols(tile).find(key => key.description === 'TILE_SPLIT_SOURCE_SCENE')

  return symbol === undefined ? undefined : (tile as Record<symbol, unknown>)[symbol]
}

describe('clipTileSplitsQuickly', () => {
  it("makes the plugin's split children as its own parseToMesh does, through the source scene it keeps", () => {
    const { mesh, region } = fixtureMesh(9, 600, 350)
    const upstream = testPlugin()
    const quick = testPlugin()

    clipTileSplitsQuickly(quick)

    const clip = vi.spyOn(QuantizedTileClipper.prototype, 'clipToQuadrant')
    const root = pluginTile(region, null, mesh)
    // Upstream's split of the root leaves the symbol on the child, so the grandchild's parent has no scene of its own.
    const child = pluginTile(quadrantRegion(region, true, false), root)

    upstream.parseToMesh(new ArrayBuffer(0), child, 'quantized_tile_split', splitUrl(true, false))
    expect(sourceSceneOf(child)).toBeDefined()

    for (const [left, bottom] of QUADRANTS) {
      const grandchildRegion = quadrantRegion(child.boundingVolume.region, left, bottom)
      const expectedTile = pluginTile(grandchildRegion, child)
      const actualTile = pluginTile(grandchildRegion, child)
      const expected = upstream.parseToMesh(new ArrayBuffer(0), expectedTile, 'quantized_tile_split', splitUrl(left, bottom)) as Mesh
      const actual = quick.parseToMesh(new ArrayBuffer(0), actualTile, 'quantized_tile_split', splitUrl(left, bottom)) as Mesh

      expectSameGeometry(actual.geometry, expected.geometry)
      expect(actualTile.boundingVolume.region).toEqual(expectedTile.boundingVolume.region)
      expect(actualTile.engineData.boundingVolume.setRegionData.mock.calls).toEqual(expectedTile.engineData.boundingVolume.setRegionData.mock.calls)
      expect(sourceSceneOf(actualTile)).toBe(actual)
      expect(quick.expandChildren).toHaveBeenLastCalledWith(actualTile)
    }

    expect(clip).toHaveBeenCalledTimes(4)
    clip.mockRestore()
  })

  it("leaves a plugin whose split branch is not 0.5.4's as it is", () => {
    const parseToMesh = vi.fn((..._parameters: unknown[]) => 'parsed')
    const plugin = { parseToMesh }

    clipTileSplitsQuickly(plugin)
    expect(plugin.parseToMesh).toBe(parseToMesh)

    const changed = testPlugin()
    const upstream = changed.parseToMesh.bind(changed)
    const extra = Symbol('SOMETHING_NEW')

    changed.parseToMesh = (...parameters) => {
      const result = upstream(...parameters)

      ;(parameters[1] as Record<symbol, unknown>)[extra] = true

      return result
    }

    const changedParse = changed.parseToMesh

    clipTileSplitsQuickly(changed)
    expect(changed.parseToMesh).toBe(changedParse)
  })
})
