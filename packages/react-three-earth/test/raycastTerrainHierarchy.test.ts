import type { Tile } from '3d-tiles-renderer'
import { BackSide, BufferAttribute, BufferGeometry, DoubleSide, FrontSide, Group, Mesh, MeshBasicMaterial, Raycaster, Vector3, type Side } from 'three'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { EarthTilesRenderer } from '../src/tiles/EarthTilesRenderer.js'
import { FlatMapPlugin, HEIGHT_OFFSET_ATTRIBUTE } from '../src/tiles/FlatMapPlugin.js'
import { raycastTerrainTiles } from '../src/tiles/raycastTerrainTiles.js'
import { buildTriangleHierarchy, triangleHierarchyOf } from '../src/tiles/triangleHierarchy.js'
import { gridTile, quantizedMeshTile } from './helpers/tileSplitFixtures.js'

type Raycast = typeof raycastTerrainTiles

/** The same raycast with no hierarchy: every triangle tested in index order, as before the hierarchy. */
let testEveryTriangle: Raycast

beforeAll(async () => {
  vi.resetModules()
  vi.doMock('../src/tiles/triangleHierarchy.js', () => ({ triangleHierarchyOf: () => null }))
  ;({ raycastTerrainTiles: testEveryTriangle } = await import('../src/tiles/raycastTerrainTiles.js'))
  vi.doUnmock('../src/tiles/triangleHierarchy.js')
})

const createRandom = (seed: number) => {
  let state = seed

  return () => {
    state = (state * 48271) % 2147483647

    return state / 2147483647
  }
}

/** A quantized-mesh-like heightfield in a turned tile frame far from the origin, with skirts hanging under its edges. */
const skirtedGrid = (cells: number, random: () => number): BufferGeometry => {
  const side = cells + 1
  const positions: number[] = []
  const indices: number[] = []

  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) positions.push(column * 40 - cells * 20, row * 40 - cells * 20, random() * 200)
  }

  for (let row = 0; row < cells; row++) {
    for (let column = 0; column < cells; column++) {
      const corner = row * side + column

      indices.push(corner, corner + 1, corner + side + 1, corner, corner + side + 1, corner + side)
    }
  }

  // Skirts: each edge vertex copied 500 m down, two triangles per edge segment, facing out.
  const edge = (vertexAt: (step: number) => number) => {
    for (let step = 0; step < cells; step++) {
      const top = vertexAt(step)
      const next = vertexAt(step + 1)
      const bottom = positions.length / 3

      positions.push(
        positions[top * 3]!,
        positions[top * 3 + 1]!,
        positions[top * 3 + 2]! - 500,
        positions[next * 3]!,
        positions[next * 3 + 1]!,
        positions[next * 3 + 2]! - 500,
      )
      indices.push(top, bottom, next, next, bottom, bottom + 1)
    }
  }

  edge(step => step)
  edge(step => step * side + cells)
  edge(step => cells * side + cells - step)
  edge(step => (cells - step) * side)
  const geometry = new BufferGeometry()

  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  geometry.setIndex(indices)

  return geometry
}

const tilesOf = (meshes: Mesh[]) => {
  const group = new Group()
  const activeTiles = new Set<object>()

  group.position.set(-2_700_000, -4_300_000, 3_850_000)
  group.rotation.set(-0.6, 0.3, 1.9)
  for (const mesh of meshes) {
    group.add(mesh)
    activeTiles.add({ engineData: { scene: mesh }, traversal: { used: true } })
  }

  group.updateMatrixWorld(true)

  return { group, tiles: { group, activeTiles, plugins: [] } as unknown as EarthTilesRenderer }
}

/** Random rays at a mesh: from around and below it, grazing, and some through its vertices (where triangles tie). */
const aim = (raycaster: Raycaster, mesh: Mesh, random: () => number, round: number): void => {
  const geometry = mesh.geometry

  geometry.computeBoundingSphere()
  const { center, radius } = geometry.boundingSphere!
  const from = new Vector3(random() - 0.5, random() - 0.5, random() - 0.4).normalize().multiplyScalar(radius * (1.05 + random() * 4))
  const to = new Vector3((random() - 0.5) * radius, (random() - 0.5) * radius, (random() - 0.5) * radius * 0.3)
  const position = geometry.getAttribute('position')

  from.add(center)
  if (round % 4 === 0) to.fromBufferAttribute(position, Math.floor(random() * position.count))
  else to.add(center)

  // Straight down a local axis, where a direction component is 0.
  if (round % 13 === 0) from.set(to.x, to.y, to.z + radius)

  from.applyMatrix4(mesh.matrixWorld)
  to.applyMatrix4(mesh.matrixWorld)
  raycaster.set(from, to.sub(from).normalize())
  raycaster.near = round % 7 === 0 ? radius * random() : 0
  raycaster.far = round % 5 === 0 ? radius * (1 + random() * 3) : Infinity
}

/** Casts `rounds` random rays at a mesh both ways and expects the same distance and point, bit for bit. Returns the hits. */
const compare = ({ tiles, flatMap }: { tiles: EarthTilesRenderer; flatMap: FlatMapPlugin }, mesh: Mesh, seed: number, rounds: number): number => {
  const random = createRandom(seed)
  const raycaster = new Raycaster()
  const expectedPoint = new Vector3()
  const point = new Vector3()
  let hits = 0

  for (let round = 0; round < rounds; round++) {
    aim(raycaster, mesh, random, round)
    const expected = testEveryTriangle(tiles, flatMap, raycaster, expectedPoint)
    const distance = raycastTerrainTiles(tiles, flatMap, raycaster, point)

    expect(distance).toBe(expected)
    if (expected === Infinity) continue

    hits++
    expect(point.toArray()).toEqual(expectedPoint.toArray())
  }

  return hits
}

const flatMap = new FlatMapPlugin()

describe('raycastTerrainTiles through a triangle hierarchy', () => {
  it.each<[string, Side]>([
    ['front', FrontSide],
    ['back', BackSide],
    ['both', DoubleSide],
  ])('finds what testing every triangle finds on skirted grids, %s faces', (_name, side) => {
    const random = createRandom(3)
    const meshes = [16, 40].map(cells => new Mesh(skirtedGrid(cells, random), new MeshBasicMaterial({ side })))

    meshes[1]!.position.set(900, -300, 50)
    meshes[1]!.rotation.set(0.05, -0.1, 0.2)
    const { tiles } = tilesOf(meshes)

    const hits = compare({ tiles, flatMap }, meshes[0]!, 17, 3000) + compare({ tiles, flatMap }, meshes[1]!, 19, 3000)

    expect(hits).toBeGreaterThan(1500)
    expect(triangleHierarchyOf(meshes[1]!.geometry)).not.toBeNull()
  })

  it.each([
    [3, 1, 2],
    [6, 40, 27],
    [9, 300, 200],
  ])('finds what testing every triangle finds on fixture quantized-mesh tile %i/%i/%i (skirts)', (level, x, y) => {
    const mesh = quantizedMeshTile(level, x, y).scene.children[0] as Mesh

    mesh.material = new MeshBasicMaterial({ side: FrontSide })
    const { tiles } = tilesOf([mesh])

    expect(compare({ tiles, flatMap }, mesh, level * 31 + x, 2000)).toBeGreaterThan(400)
  })

  it('finds what testing every triangle finds on a raster DEM grid tile', () => {
    const mesh = gridTile(64).scene.children[0] as Mesh

    mesh.material = new MeshBasicMaterial({ side: DoubleSide })
    const { tiles } = tilesOf([mesh])

    expect(compare({ tiles, flatMap }, mesh, 23, 3000)).toBeGreaterThan(800)
  })
})

describe('raycastTerrainTiles through a triangle hierarchy, its limits', () => {
  it('keeps to the draw range, and leaves a range that starts inside a triangle to the full test', () => {
    const mesh = new Mesh(skirtedGrid(24, createRandom(8)), new MeshBasicMaterial({ side: DoubleSide }))
    const { tiles } = tilesOf([mesh])

    mesh.geometry.setDrawRange(600, 1500)
    expect(compare({ tiles, flatMap }, mesh, 29, 2000)).toBeGreaterThan(200)
    mesh.geometry.setDrawRange(601, 1501)
    expect(compare({ tiles, flatMap }, mesh, 31, 1000)).toBeGreaterThan(100)
  })
})

describe('raycastTerrainTiles through a triangle hierarchy, as heights change', () => {
  it('builds again when heights change in place, as terrain edits change them', () => {
    const mesh = new Mesh(skirtedGrid(30, createRandom(4)), new MeshBasicMaterial({ side: FrontSide }))
    const { tiles } = tilesOf([mesh])

    compare({ tiles, flatMap }, mesh, 37, 500)
    const before = triangleHierarchyOf(mesh.geometry)

    expect(before).not.toBeNull()
    const position = mesh.geometry.getAttribute('position') as BufferAttribute

    // A hill 800 m high over the middle of the tile, far above the boxes built before.
    for (let vertex = 0; vertex < 31 * 31; vertex++) {
      const x = position.getX(vertex)
      const y = position.getY(vertex)

      position.setZ(vertex, position.getZ(vertex) + 800 * Math.exp(-(x * x + y * y) / 200_000))
    }

    position.needsUpdate = true
    mesh.geometry.computeBoundingSphere()
    expect(compare({ tiles, flatMap }, mesh, 41, 2000)).toBeGreaterThan(500)
    expect(triangleHierarchyOf(mesh.geometry)).not.toBe(before)
    expect(triangleHierarchyOf(mesh.geometry)).not.toBeNull()
  })

  it('builds nothing for a geometry met once, changed before every cast, or small', () => {
    const geometry = skirtedGrid(10, createRandom(2))
    const position = geometry.getAttribute('position') as BufferAttribute

    expect(triangleHierarchyOf(geometry)).toBeNull()
    position.needsUpdate = true
    expect(triangleHierarchyOf(geometry)).toBeNull()
    expect(triangleHierarchyOf(geometry)).not.toBeNull()
    // 42 triangles: fewer than a hierarchy is worth.
    const small = skirtedGrid(3, createRandom(2))

    expect(triangleHierarchyOf(small)).toBeNull()
    expect(triangleHierarchyOf(small)).toBeNull()
  })

  it('finds what testing every triangle finds at an exaggeration', () => {
    const exaggerated = new FlatMapPlugin()
    const geometry = skirtedGrid(20, createRandom(6))
    const heights = geometry.getAttribute('position')
    const offsets = new Float32Array(heights.count * 3)

    for (let vertex = 0; vertex < heights.count; vertex++) offsets[vertex * 3 + 2] = heights.getZ(vertex)

    geometry.setAttribute(HEIGHT_OFFSET_ATTRIBUTE, new BufferAttribute(offsets, 3))
    const mesh = new Mesh(geometry, new MeshBasicMaterial({ side: FrontSide }))
    const { tiles } = tilesOf([mesh])

    vi.spyOn(exaggerated, 'exaggeration', 'get').mockReturnValue(4)
    expect(compare({ tiles, flatMap: exaggerated }, mesh, 43, 2000)).toBeGreaterThan(300)
    expect(exaggerated.raycastTile({} as Tile, mesh, new Raycaster(), [])).toBe(true)
  })
})

describe('buildTriangleHierarchy', () => {
  it('holds every triangle exactly once, each inside its leaf box', () => {
    const geometry = skirtedGrid(12, createRandom(9))
    const positions = geometry.getAttribute('position').array
    const indices = geometry.index!.array
    const { boxes, nodes, triangles } = buildTriangleHierarchy(positions, indices, indices.length)

    expect([...triangles].toSorted((first, second) => first - second)).toEqual(Array.from({ length: indices.length / 3 }, (_value, triangle) => triangle * 3))
    for (let node = 0; node < nodes.length / 2; node++) {
      const count = nodes[node * 2 + 1] ?? 0
      const leafEnd = count === 0 ? 0 : nodes[node * 2]! + count

      for (let entry = nodes[node * 2]!; entry < leafEnd; entry++) {
        for (let corner = 0; corner < 3; corner++) {
          for (let axis = 0; axis < 3; axis++) {
            const value = positions[indices[triangles[entry]! + corner]! * 3 + axis]!

            expect(value).toBeGreaterThanOrEqual(boxes[node * 6 + axis]!)
            expect(value).toBeLessThanOrEqual(boxes[node * 6 + 3 + axis]!)
          }
        }
      }
    }
  })
})
