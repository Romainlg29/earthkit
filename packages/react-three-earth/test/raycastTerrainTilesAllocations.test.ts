import { Group, Mesh, MeshBasicMaterial, PlaneGeometry, Raycaster, Vector3 } from 'three'
import { expect, it } from 'vitest'

import type { EarthTilesRenderer } from '../src/tiles/EarthTilesRenderer.js'
import { FlatMapPlugin } from '../src/tiles/FlatMapPlugin.js'
import { raycastTerrainTiles } from '../src/tiles/raycastTerrainTiles.js'
import { expectNoAllocations } from './helpers/expectNoAllocations.js'

// Alone in its file: V8 compiles the raycast for the meshes it has seen, and other tests show it odd ones.
it('raycastTerrainTiles allocates nothing', () => {
  const group = new Group()
  const activeTiles = new Set<object>()

  for (let index = 0; index < 4; index++) {
    const mesh = new Mesh(new PlaneGeometry(100, 100, 8, 8), new MeshBasicMaterial())

    mesh.position.set(index, 0, -index)
    group.add(mesh)
    activeTiles.add({ engineData: { scene: mesh }, traversal: { used: true } })
  }

  group.updateMatrixWorld(true)
  const tiles = { group, activeTiles, plugins: [] } as unknown as EarthTilesRenderer
  const flatMap = new FlatMapPlugin()
  const raycaster = new Raycaster(new Vector3(1, 2, 100), new Vector3(0.1, 0, -1).normalize())
  const point = new Vector3()

  expect(raycastTerrainTiles(tiles, flatMap, raycaster, point)).toBeLessThan(Infinity)
  expectNoAllocations(() => void raycastTerrainTiles(tiles, flatMap, raycaster, point))
})
