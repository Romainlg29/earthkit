import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  FrontSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  Raycaster,
  Vector3,
  type Object3D,
  type Side,
} from 'three'
import { describe, expect, it, vi } from 'vitest'

import type { EarthTilesRenderer } from '../src/tiles/EarthTilesRenderer.js'
import type { FlatMapPlugin } from '../src/tiles/FlatMapPlugin.js'
import { raycastTerrainTiles } from '../src/tiles/raycastTerrainTiles.js'

const CELLS = 8
const TILE_SIZE = 100
const flatMap = { raycastGeometry: (geometry: BufferGeometry) => geometry } as unknown as FlatMapPlugin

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
