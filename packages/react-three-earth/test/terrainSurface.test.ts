import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, MeshBasicMaterial, Raycaster, Vector3, type Intersection } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { computeFlatPositions, FlatMapPlugin } from '../src/tiles/FlatMapPlugin.js'
import { TerrainHeights } from '../src/tiles/terrainHeights.js'
import { TERRAIN_SURFACE_ATTRIBUTE } from '../src/tiles/terrainSurface.js'
import { degrees, hitHeight, summitTile, surfaceOf } from './helpers/viewFixtures.js'

describe('terrain surface attribute', () => {
  it('stores the elevation and the normal in east-north-up, from which slope and aspect come back', () => {
    const summit = surfaceOf(35.3606, 138.7274, 3776, { slopeDegrees: 30, aspectDegrees: 135 })

    expect(summit.elevation).toBeCloseTo(3776, 0)
    expect(summit.slope).toBeCloseTo(30, 3)
    expect(summit.aspect).toBeCloseTo(135, 3)
    // A west-facing slope in the southern hemisphere, below the ellipsoid
    const shore = surfaceOf(-33.9, 18.4, -20, { slopeDegrees: 12, aspectDegrees: 270 })

    expect(shore.elevation).toBeCloseTo(-20, 0)
    expect(shore.slope).toBeCloseTo(12, 3)
    expect(shore.aspect).toBeCloseTo(270, 3)
  })

  it('reads the normals in the mesh frame, whatever the tile transform turns them by', () => {
    const meshToEarth = new Matrix4().makeRotationAxis(new Vector3(1, 2, 3).normalize(), 1.1).setPosition(100, -200, 300)
    const turned = surfaceOf(46.5, 9.8, 2500, { slopeDegrees: 40, aspectDegrees: 10, meshToEarth })

    expect(turned.elevation).toBeCloseTo(2500, 0)
    expect(turned.slope).toBeCloseTo(40, 3)
    expect(turned.aspect).toBeCloseTo(10, 3)
  })

  it('takes a mesh without normals as flat ground', () => {
    const geometry = new BufferGeometry()

    geometry.setAttribute(
      'position',
      new BufferAttribute(new Float32Array(WGS84_ELLIPSOID.getCartographicToPosition(0.5, 0.2, 800, new Vector3()).toArray()), 3),
    )
    computeFlatPositions(geometry, new Matrix4(), null)
    const surface = geometry.getAttribute(TERRAIN_SURFACE_ATTRIBUTE)

    expect(surface.getX(0)).toBeCloseTo(800, 0)
    expect([surface.getY(0), surface.getZ(0)]).toEqual([0, 0])
  })
})

describe('terrain exaggeration', () => {
  it('raycasts the ground as drawn', () => {
    const plugin = new FlatMapPlugin()
    const scene = summitTile()

    // Within the chord a 2 km triangle cuts below the curved Earth.
    expect(hitHeight(plugin, scene)).toBeCloseTo(3776, -1)
    plugin.exaggeration = 2
    expect(hitHeight(plugin, scene)).toBeCloseTo(7552, -1)
    plugin.exaggeration = 0.5
    expect(hitHeight(plugin, scene)).toBeCloseTo(1888, -1)
    // The hit names the tile's own mesh.
    const hits: Intersection[] = []
    const mesh = scene.children[0]!
    const up = WGS84_ELLIPSOID.getCartographicToPosition(degrees(35.357), degrees(138.73), 0, new Vector3()).normalize()

    plugin.raycastTile({} as never, scene, new Raycaster(up.clone().multiplyScalar(6_500_000), up.clone().negate()), hits)
    expect(hits[0]?.object).toBe(mesh)
  })

  it('samples the height the raycast hits', () => {
    const plugin = new FlatMapPlugin()
    const scene = summitTile()
    const tile = { boundingVolume: { region: [degrees(138.72), degrees(35.35), degrees(138.74), degrees(35.37), 0, 4000] }, engineData: { scene } }

    for (const exaggeration of [1, 2, 0.5]) {
      plugin.exaggeration = exaggeration
      expect(new TerrainHeights().follow([tile], 0).height(degrees(138.73), degrees(35.357), exaggeration)! - hitHeight(plugin, scene)!).toBeCloseTo(0, 1)
    }
  })
})

/** A tile from the equator to 10° N, between two longitudes in degrees. */
const strip = (west: number, east: number, geometricError: number) => ({
  boundingVolume: { region: [degrees(west), 0, degrees(east), degrees(10), 0, 4000] },
  engineData: { scene: summitTile() },
  geometricError,
})

describe('terrain height reads', () => {
  it("tells how far the height may be from the ground: the deepest tile's own error", () => {
    const tile = (size: number, geometricError: number) => ({
      boundingVolume: { region: [0, 0, degrees(size), degrees(size), 0, 4000] },
      engineData: { scene: summitTile() },
      geometricError,
    })
    const heights = new TerrainHeights().follow([tile(10, 2400), tile(5, 300)], 0)

    expect(heights.error(degrees(8), degrees(8))).toBe(2400)
    expect(heights.error(degrees(2), degrees(2))).toBe(300)
    expect(heights.error(degrees(2), degrees(2), 2)).toBe(600)
    expect(heights.error(degrees(2), degrees(2), 0.5)).toBe(300)
    expect(heights.error(degrees(20), degrees(2))).toBeNull()
  })

  it('reads the deepest tile there, whichever was read before, and follows the tiles on screen as they change', () => {
    // A child fading in over a part of its parent, and a neighbour.
    const child = strip(0, 5, 300)
    const heights = new TerrainHeights().follow([strip(0, 10, 2400), child, strip(10, 20, 2000)], 0)
    const read = (longitude: number) => heights.error(degrees(longitude), degrees(2))

    expect([read(8), read(2), read(8), read(15), read(16), read(2), read(25)]).toEqual([2400, 300, 2400, 2000, 2000, 300, null])
    expect(heights.follow([child], 0).error(degrees(15), degrees(2))).toBe(2000)
    expect(heights.follow([child], 1).error(degrees(15), degrees(2))).toBeNull()
  })

  it('reads the same height on an edge two tiles share, whichever was read before', () => {
    const heights = new TerrainHeights().follow([strip(0, 10, 100), strip(10, 20, 200)], 0)
    const edgeAfter = (longitude: number) => {
      heights.error(degrees(longitude), degrees(2))

      return heights.error(degrees(10), degrees(2))
    }

    expect(edgeAfter(15)).toBe(edgeAfter(5))
  })
})

describe('terrain height reads on tile edges', () => {
  it('never reads a skirt wall on a tile edge', () => {
    // A 0.01° square at 3000 m, with a 1000 m skirt along its south edge whose bottom vertices sit a hair off the edge
    // (as float32 positions put them).
    const top = [
      [10, 20],
      [10.01, 20],
      [10.01, 20.01],
      [10, 20.01],
    ]
    const bottom = [
      [10 + 1e-9, 20 - 3e-9],
      [10.01 - 1e-9, 20 + 2e-9],
    ]
    const points = [...top.map(point => [...point, 3000]), ...bottom.map(point => [...point, 2000])].map(([longitude, latitude, height]) =>
      WGS84_ELLIPSOID.getCartographicToPosition(degrees(latitude!), degrees(longitude!), height!, new Vector3()),
    )
    const origin = points[0]!.clone()
    const geometry = new BufferGeometry()

    geometry.setAttribute('position', new BufferAttribute(new Float32Array(points.flatMap(point => point.clone().sub(origin).toArray())), 3))
    geometry.setIndex([0, 1, 2, 0, 2, 3, 0, 4, 1, 1, 4, 5])
    const mesh = new Mesh(geometry, new MeshBasicMaterial())

    mesh.position.copy(origin)
    mesh.updateMatrixWorld()
    const scene = new Group()

    scene.add(mesh)
    const tile = { boundingVolume: { region: [degrees(10), degrees(20), degrees(10.01), degrees(20.01), 0, 3000] }, engineData: { scene } }

    for (let step = 1; step < 20; step++) {
      for (const offset of [0, -1e-12, 1e-12]) {
        const height = new TerrainHeights().follow([tile], 0).height(degrees(10 + step * 0.0005), degrees(20) + offset)

        expect(height === null || height > 2999).toBe(true)
      }
    }
  })
})

describe('Terrain.exaggeration', () => {
  it('checks its value and refits tile volumes, not regions', async () => {
    const { Terrain } = await import('../src/core/Terrain.js')
    const { QuantizedMeshSource } = await import('../src/core/sources.js')
    const terrain = new Terrain({ sources: [new QuantizedMeshSource({ url: 'https://example.com/terrain' })], exaggeration: 1.5 })

    expect(terrain.exaggeration).toBe(1.5)
    expect(terrain.tiles.exaggeration).toBe(1.5)
    expect(() => (terrain.exaggeration = -1)).toThrow(/0 or more/)
    expect(() => (terrain.exaggeration = Number.NaN)).toThrow(/finite/)

    // A preprocessed tile's volume holds the exaggerated heights; its region keeps the data's.
    const setRegionData = vi.fn()
    const tile = { boundingVolume: { region: [0, 0, 0.1, 0.1, -10, 1000] }, engineData: { boundingVolume: { setRegionData } }, children: [] }

    Object.defineProperty(terrain.tiles, 'root', { value: tile })
    terrain.exaggeration = 2
    expect(setRegionData).toHaveBeenLastCalledWith(expect.anything(), 0, 0, 0.1, 0.1, -20, 2000)
    expect(tile.boundingVolume.region[5]).toBe(1000)
    // Back to 1 restores them.
    terrain.exaggeration = 1
    expect(setRegionData).toHaveBeenLastCalledWith(expect.anything(), 0, 0, 0.1, 0.1, -10, 1000)
    terrain.dispose()
  })
})
