import { Box3, BufferGeometry, Frustum, Matrix4, MeshBasicMaterial, PerspectiveCamera, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { createExtrusionMaterials } from '../src/vector/extrusions/extrusionMaterial.js'
import { buildTileGroup, createExtrusionTile, liftBuildings } from '../src/vector/extrusions/extrusionTiles.js'
import { TileMesh } from '../src/vector/extrusions/TileMesh.js'
import { ExtrusionBuilder } from '../src/vector/worker/extrusions.js'

/** A tile of 1000 by 1000 m, 100 m high, in front of a camera that looks along -z from 200 m above its middle. */
const setUp = () => {
  const camera = new PerspectiveCamera(60, 1, 1, 1e5)
  const box = new Box3(new Vector3(-500, 0, -500), new Vector3(500, 100, 500))
  const mesh = new TileMesh(new BufferGeometry(), new MeshBasicMaterial(), box)
  const frustum = new Frustum()

  camera.position.set(0, 200, 0)
  camera.updateMatrixWorld()
  frustum.setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))

  return {
    box,
    /** Whether it is drawn with its middle at x and z, turned about the vertical. */
    seenAt: (x: number, z: number, turnRadians = 0): boolean => {
      mesh.position.set(x, 0, z)
      mesh.rotation.y = turnRadians
      mesh.updateMatrixWorld()

      return mesh.intersectsFrustum(frustum)
    },
  }
}

describe('TileMesh', () => {
  it('is drawn wherever part of its box is in view, and not where only the sphere around it is', () => {
    const { seenAt } = setUp()

    expect(seenAt(0, -1000)).toBe(true)
    // It stands around the camera.
    expect(seenAt(0, 0)).toBe(true)
    // 50 m behind the camera: the sphere around it, 709 m wide, still holds the camera.
    expect(seenAt(0, 550)).toBe(false)
    expect(seenAt(1200, -500)).toBe(false)
  })

  it('takes the box as the mesh turns it', () => {
    const { seenAt } = setUp()

    // Its corner, 707 m from its middle, reaches in front of the camera.
    expect(seenAt(0, 550, Math.PI / 4)).toBe(false)
    expect(seenAt(0, 300, Math.PI / 4)).toBe(true)
  })

  it('follows its box', () => {
    const { box, seenAt } = setUp()

    expect(seenAt(0, 550)).toBe(false)
    box.min.z -= 1000
    expect(seenAt(0, 550)).toBe(true)
  })
})

describe('the box of a tile of buildings', () => {
  it('holds them from the start, so a city on ground at 0 m is drawn and casts shadows', () => {
    const request = { sourceId: 'base', x: 8192, y: 8192, z: 14, zoom: 14, extrusions: true }
    const tile = createExtrusionTile('tile', request, { promise: new Promise<never>(() => {}), release: () => {} })
    const builder = new ExtrusionBuilder(request)
    const corners = [1000, 1200].flatMap(x => [1000, 1200].map(y => ({ x, y })))
    const style = { baseMeters: 0, heightMeters: 30, nextZoomBaseMeters: 0, nextZoomHeightMeters: 50, color: [255, 255, 255, 255], verticalGradient: false }

    builder.beginLayer('buildings', 0, 1, 1)
    builder.addBuilding([[[corners[0]!, corners[2]!, corners[3]!, corners[1]!, corners[0]!]]], style as Parameters<typeof builder.addBuilding>[1])
    tile.extrusions = builder.build()!
    buildTileGroup(tile, tile.extrusions, createExtrusionMaterials(), { view: null, frame: null })
    // No building's ground differs from the 0 it starts at.
    expect(liftBuildings(tile, [0], false)).toBe(false)
    expect(tile.shadowBounds.box.isEmpty()).toBe(false)
    expect(tile.shadowBounds.box.max.z).toBeCloseTo(50, 1)
    expect(liftBuildings(tile, [120], false)).toBe(true)
    expect(tile.shadowBounds.box.max.z).toBeCloseTo(170, 1)
  })
})
