import {
  BackSide,
  Box3,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  FrontSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  Raycaster,
  Vector3,
  type Intersection,
  type Object3D,
  type Ray,
  type Side,
} from 'three'
import { describe, expect, it, vi } from 'vitest'

import type { Tile } from '3d-tiles-renderer'

import type { EarthTilesRenderer } from '../src/tiles/EarthTilesRenderer.js'
import { FlatMapPlugin, HEIGHT_OFFSET_ATTRIBUTE } from '../src/tiles/FlatMapPlugin.js'
import { raycastTerrainTiles } from '../src/tiles/raycastTerrainTiles.js'

const CELLS = 8
const TILE_SIZE = 100
const flatMap = new FlatMapPlugin()

/** Repeatable pseudo-random numbers in [0, 1). */
const createRandom = (seed: number) => {
  let state = seed

  return () => {
    state = (state * 48271) % 2147483647

    return state / 2147483647
  }
}

const bumpyGeometry = (random: () => number): BufferGeometry => {
  const positions: number[] = []
  const indices: number[] = []

  for (let row = 0; row <= CELLS; row++) {
    for (let column = 0; column <= CELLS; column++) positions.push((column / CELLS) * TILE_SIZE, (row / CELLS) * TILE_SIZE, random() * 30)
  }

  for (let row = 0; row < CELLS; row++) {
    for (let column = 0; column < CELLS; column++) {
      const corner = row * (CELLS + 1) + column

      indices.push(corner, corner + 1, corner + CELLS + 2, corner, corner + CELLS + 2, corner + CELLS + 1)
    }
  }

  const geometry = new BufferGeometry()

  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  geometry.setIndex(indices)

  return geometry
}

/** Four bumpy tiles side by side, turned and far from the origin as tiles on the globe are. */
const createTiles = (side: Side, plugins: object[] = []) => {
  const random = createRandom(7)
  const group = new Group()
  const activeTiles = new Set<object>()

  group.position.set(4_000_000, 3_000_000, 4_500_000)
  group.rotation.set(0.4, 1.1, -0.7)
  for (let index = 0; index < 4; index++) {
    const scene = new Group()
    const mesh = new Mesh(bumpyGeometry(random), new MeshBasicMaterial({ side }))

    scene.position.set((index % 2) * TILE_SIZE - TILE_SIZE, Math.floor(index / 2) * TILE_SIZE - TILE_SIZE, 0)
    scene.add(mesh)
    group.add(scene)
    activeTiles.add({ engineData: { scene }, traversal: { used: true } })
  }

  group.updateMatrixWorld(true)

  return { group, activeTiles, tiles: { group, activeTiles, plugins } as unknown as EarthTilesRenderer }
}

const aimRandomly = (raycaster: Raycaster, group: Object3D, random: () => number): void => {
  const from = new Vector3((random() - 0.5) * 500, (random() - 0.5) * 500, (random() - 0.3) * 400)
  const to = new Vector3((random() - 0.5) * 250, (random() - 0.5) * 250, random() * 30)

  from.applyMatrix4(group.matrixWorld)
  to.applyMatrix4(group.matrixWorld)
  raycaster.set(from, to.sub(from).normalize())
}

describe('raycastTerrainTiles', () => {
  it.each([
    ['front', FrontSide],
    ['back', BackSide],
    ['both', DoubleSide],
  ])("finds three's nearest hit on %s faces", (_name, side) => {
    const { group, tiles } = createTiles(side)
    const random = createRandom(11)
    const raycaster = new Raycaster()
    const point = new Vector3()
    let hits = 0

    for (let round = 0; round < 500; round++) {
      aimRandomly(raycaster, group, random)
      raycaster.near = round % 3 === 0 ? 150 : 0
      raycaster.far = round % 5 === 0 ? 250 : Infinity
      const expected = raycaster.intersectObject(group, true)[0]
      const distance = raycastTerrainTiles(tiles, flatMap, raycaster, point)

      if (expected === undefined) {
        expect(distance).toBe(Infinity)
        continue
      }

      hits++
      expect(distance).toBeCloseTo(expected.distance, 6)
      expect(point.distanceTo(expected.point)).toBeLessThan(1e-6)
    }

    expect(hits).toBeGreaterThan(50)
  })

  it('leaves out tiles the selection stopped using', () => {
    const { group, activeTiles, tiles } = createTiles(DoubleSide)
    const raycaster = new Raycaster()

    raycaster.set(new Vector3(-50, -50, 500).applyMatrix4(group.matrixWorld), new Vector3(0, 0, -1).transformDirection(group.matrixWorld))
    expect(raycastTerrainTiles(tiles, flatMap, raycaster, new Vector3())).toBeLessThan(Infinity)
    for (const tile of activeTiles) (tile as { traversal: { used: boolean } }).traversal.used = false

    expect(raycastTerrainTiles(tiles, flatMap, raycaster, new Vector3())).toBe(Infinity)
  })

  it("leaves the ray to three's raycast when a source's plugin meets rays its own way", () => {
    const { group, tiles } = createTiles(FrontSide, [{ raycastTile: () => true }])
    const intersectObject = vi.spyOn(Raycaster.prototype, 'intersectObject').mockImplementation((_object, _recursive, target = []) => {
      target.push({ distance: 12, point: new Vector3(1, 2, 3), object: group })

      return target
    })
    const point = new Vector3()

    expect(raycastTerrainTiles(tiles, flatMap, new Raycaster(), point)).toBe(12)
    expect(point.toArray()).toEqual([1, 2, 3])
    intersectObject.mockRestore()
  })
})

describe('raycastTerrainTiles, meshes it cannot read itself', () => {
  it('meets the ground at its exaggerated heights, in a mesh the triangle test does not read too', () => {
    const exaggerated = new FlatMapPlugin()
    const { group, tiles } = createTiles(FrontSide)

    vi.spyOn(exaggerated, 'exaggeration', 'get').mockReturnValue(3)
    group.traverse(object => {
      if (!(object instanceof Mesh)) return

      const geometry = object.geometry as BufferGeometry
      const heights = geometry.getAttribute('position')
      const offsets = new Float32Array(heights.count * 3)

      for (let index = 0; index < heights.count; index++) offsets[index * 3 + 2] = heights.getZ(index)

      geometry.setAttribute(HEIGHT_OFFSET_ATTRIBUTE, new BufferAttribute(offsets, 3))
    })
    // One tile of the four without an index.
    const plain = group.children[0]!.children[0] as Mesh

    plain.geometry = plain.geometry.toNonIndexed()
    const random = createRandom(5)
    const raycaster = new Raycaster()
    let hits = 0

    for (let round = 0; round < 200; round++) {
      aimRandomly(raycaster, group, random)
      const expected: Intersection[] = []

      exaggerated.raycastTile({} as Tile, group, raycaster, expected)
      const nearest = Math.min(Infinity, ...expected.map(hit => hit.distance))
      const distance = raycastTerrainTiles(tiles, exaggerated, raycaster, new Vector3())

      if (nearest === Infinity) expect(distance).toBe(Infinity)
      else {
        hits++
        expect(distance).toBeCloseTo(nearest, 6)
      }
    }

    expect(hits).toBeGreaterThan(20)
  })

  it("follows a mesh's own raycast", () => {
    const { group, tiles } = createTiles(DoubleSide)
    const raycaster = new Raycaster()

    raycaster.set(new Vector3(-50, -50, 500).applyMatrix4(group.matrixWorld), new Vector3(0, 0, -1).transformDirection(group.matrixWorld))
    expect(raycastTerrainTiles(tiles, flatMap, raycaster, new Vector3())).toBeLessThan(Infinity)
    group.children[0]!.children[0]!.raycast = () => {}
    expect(raycastTerrainTiles(tiles, flatMap, raycaster, new Vector3())).toBe(Infinity)
  })

  it('leaves nothing behind when a raycast fails', () => {
    const { group, tiles } = createTiles(DoubleSide)
    const raycaster = new Raycaster()
    const mesh = group.children[0]!.children[0]!

    raycaster.set(new Vector3(0, 0, 1), new Vector3(0, 0, 1))
    mesh.raycast = (_raycaster, intersects) => {
      intersects.push({ distance: 1, point: new Vector3(), object: mesh })

      throw new Error('broken mesh')
    }
    expect(() => raycastTerrainTiles(tiles, flatMap, raycaster, new Vector3())).toThrow('broken mesh')
    mesh.raycast = () => {}
    expect(raycastTerrainTiles(tiles, flatMap, raycaster, new Vector3())).toBe(Infinity)
  })
})

describe('raycastTerrainTiles, exaggerated', () => {
  it('reads the exaggerated heights of the tiles the ray crosses only', () => {
    const exaggerated = new FlatMapPlugin()
    const { group, activeTiles, tiles } = createTiles(DoubleSide)

    vi.spyOn(exaggerated, 'exaggeration', 'get').mockReturnValue(3)
    const read = vi.spyOn(exaggerated, 'raycastGeometry')

    for (const tile of activeTiles as Set<{ engineData: { scene: Group & { children: Mesh[] }; boundingVolume?: object } }>) {
      const bounds = new Box3()

      tile.engineData.scene.children[0]!.geometry.computeBoundingBox()
      bounds.copy(tile.engineData.scene.children[0]!.geometry.boundingBox!).translate(tile.engineData.scene.position)
      tile.engineData.boundingVolume = { intersectsRay: (ray: Ray) => ray.intersectsBox(bounds) }
    }

    const raycaster = new Raycaster()

    raycaster.set(new Vector3(-50, -50, 500).applyMatrix4(group.matrixWorld), new Vector3(0, 0, -1).transformDirection(group.matrixWorld))
    expect(raycastTerrainTiles(tiles, exaggerated, raycaster, new Vector3())).toBeLessThan(Infinity)
    expect(read).toHaveBeenCalledTimes(1)
  })
})
