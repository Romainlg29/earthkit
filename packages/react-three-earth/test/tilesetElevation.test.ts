import type { Tile } from '3d-tiles-renderer'
import {
  BatchedMesh,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  MathUtils,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  Scene,
  Vector3,
} from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setCameraView, toCartesian } from '../src/core/camera.js'
import { Tileset } from '../src/core/Tileset.js'
import { TilesetPlacement } from '../src/core/tileset/TilesetPlacement.js'
import { SUMMIT, URL_OF_FIXTURE, createEarth, load, renderer, serve, settle, stubBrowser } from './helpers/tilesetFixtures.js'

beforeEach(stubBrowser)
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const { longitudeRadians, latitudeRadians } = SUMMIT
const options = { url: URL_OF_FIXTURE, fade: false, createSplatWorker: null }
const serveLocalTower = (): void => {
  serve(json => ({ ...json, root: { ...json.root, transform: undefined, children: [] } }))
}

describe('Tileset.sampleElevation under a moving parent', () => {
  it('reads a positioned tileset without an Earth, even under a moving parent', async () => {
    serveLocalTower()
    const tileset = new Tileset({ ...options, position: [-90, 0, 3900], ground: false })
    const scene = new Scene()
    const camera = new PerspectiveCamera(60, 800 / 600, 1, 1e8)
    const cast = vi.spyOn(tileset, 'raycast')
    const sample = () => tileset.sampleElevation(longitudeRadians, latitudeRadians)
    const error = () => tileset.sampleElevationErrorMeters(longitudeRadians, latitudeRadians)

    scene.add(tileset.object)
    expect(sample()).toBeNull()
    expect(error()).toBeNull()
    setCameraView(camera, { center: [-90, 0, 3900], distanceMeters: 500 })
    camera.updateMatrixWorld()
    await vi.waitFor(
      () => {
        tileset.update({ camera, renderer, atmosphere: null })
        expect(tileset.loading).toBe(false)
      },
      { timeout: 5000, interval: 5 },
    )

    expect(tileset.sampleElevation(0, 0)).toBeNull()
    expect(tileset.sampleElevationErrorMeters(0, 0)).toBeNull()
    tileset.visible = false
    expect(sample()).toBeNull()
    expect(error()).toBeNull()
    tileset.visible = true
    expect(cast).not.toHaveBeenCalled()
    expect(sample()).toBeCloseTo(3980, 2)
    expect(error()).toBe(200)
    expect(sample()).toBeCloseTo(3980, 2)
    expect(cast).toHaveBeenCalledTimes(1)
    const version = tileset.groundVersion

    scene.position.set(1234, -5678, 9000)
    scene.rotation.set(0.1, 0.3, 1.1)
    scene.scale.set(1.5, 2, 3)
    scene.updateMatrixWorld(true)
    expect(tileset.groundVersion).toBe(version)
    expect(error()).toBe(200)
    expect(cast).toHaveBeenCalledTimes(2)
    expect(sample()).toBeCloseTo(3980, 2)
    expect(sample()).toBeCloseTo(3980, 2)
    scene.remove(tileset.object)
    expect(sample()).toBeNull()
    expect(error()).toBeNull()
    expect(cast).toHaveBeenCalledTimes(2)
    tileset.dispose()
  })
})

describe('Tileset.sampleElevation with ground off', () => {
  it('keeps visible tiles with a parent that moves away and back between reads', async () => {
    serveLocalTower()
    const { tileset, camera } = await load({ position: [-90, 0, 3900], ground: false })
    const parent = tileset.object.parent!
    const tile = tileset.object.children[0]!
    const start = tile.matrixWorld.clone()

    expect(tileset.sampleElevation(longitudeRadians, latitudeRadians)).toBeCloseTo(3980, 2)
    parent.position.x += 120
    parent.updateMatrixWorld(true)
    tileset.update({ camera, renderer, atmosphere: null })
    expect(tile.matrixWorld.elements[12]).toBeCloseTo(start.elements[12]! + 120, 5)
    // A tile becoming visible here gets the matrix of the moved parent.
    tile.updateMatrixWorld(true)
    parent.position.x -= 120
    parent.updateMatrixWorld(true)
    tileset.update({ camera, renderer, atmosphere: null })

    expect(tile.matrixWorld.equals(start)).toBe(true)
    expect(tileset.sampleElevation(longitudeRadians + 1e-8, latitudeRadians)).toBeCloseTo(3980, 2)
  })

  it('reads the sloping triangle to the centimetre through a vertical skirt and caches misses', async () => {
    serve(json => ({ ...json, root: { ...json.root, children: [] } }))
    const { tileset } = await load({ ground: false })
    // glTF has y up. At the origin the slope weighs 10, 30 and 50 metres by 1/4, 1/4 and 1/2.
    const slope = [-10, 10, 10, 10, 30, 10, 0, 50, -10]
    // A two-micrometre offset leaves a sliver of the skirt in the path of the ray.
    const skirt = [-1e-6, 60, 10, 1e-6, 80, 10, 0, 70, -10]

    tileset.object.traverse(object => {
      if (object instanceof Mesh) object.geometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute([...slope, ...skirt], 3))
    })
    const ray = new Raycaster(toCartesian([-90, 0, 4000]), new Vector3(0, 1, 0))

    expect(tileset.raycast(ray)?.distance).toBeCloseTo(30, 0)
    expect(tileset.sampleElevation(longitudeRadians, latitudeRadians)).toBeCloseTo(3935, 2)
    const cast = vi.spyOn(tileset, 'raycast')

    expect(tileset.sampleElevation(longitudeRadians + 1e-5, latitudeRadians)).toBeNull()
    expect(tileset.sampleElevationErrorMeters(longitudeRadians + 1e-5, latitudeRadians)).toBeNull()
    expect(tileset.sampleElevation(longitudeRadians + 1e-5, latitudeRadians)).toBeNull()
    expect(cast).toHaveBeenCalledTimes(1)
  })

  it('keeps the height but drops the previous error for a hit outside any tile scene', async () => {
    const { tileset } = await load({ ground: false })
    const longitude = longitudeRadians + 1e-8

    expect(tileset.sampleElevationErrorMeters(longitudeRadians, latitudeRadians)).toBe(200)
    vi.spyOn(tileset, 'raycast').mockReturnValue({ distance: 10, object: new Mesh(), point: new Vector3() })
    expect(tileset.sampleElevation(longitude, latitudeRadians)).not.toBeNull()
    expect(tileset.sampleElevationErrorMeters(longitude, latitudeRadians)).toBeNull()
  })
})

describe('Tileset.sampleElevationErrorMeters', () => {
  it('switches to the finer tile while the higher parent is still visible fading out', async () => {
    // Place the 30 m slab under the 80 m tower.
    const transform = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 120, 0, 0, 1]

    serve(json => ({ ...json, root: { ...json.root, children: [{ ...json.root.children[0], transform }] } }))
    const { tileset } = await load()
    const root = tileset.tiles.root as Tile
    const child = root.children![0]!

    tileset.tiles.setTileActive(child, false)
    expect(tileset.sampleElevation(longitudeRadians, latitudeRadians)).toBeCloseTo(3980, 2)
    tileset.tiles.setTileActive(child, true)
    expect(tileset.sampleElevationErrorMeters(longitudeRadians, latitudeRadians)).toBe(200)
    tileset.tiles.setTileActive(root, false)
    expect((tileset.tiles.visibleTiles as Set<Tile>).has(root)).toBe(true)
    expect(tileset.sampleElevation(longitudeRadians, latitudeRadians)).toBeCloseTo(3930, 2)
    expect(tileset.sampleElevationErrorMeters(longitudeRadians, latitudeRadians)).toBe(0)
  })

  it('uses the largest axis of the combined tile transform and leaves selection errors alone', async () => {
    // The slab stands on top of the tower. The combined axes scale by 2, 1.5 and 1.
    const transform = new Matrix4().makeScale(0.5, 1.5, 1).setPosition(60, 0, 54).toArray()

    serve(json => ({
      ...json,
      root: {
        ...json.root,
        transform: new Matrix4()
          .fromArray(json.root.transform)
          .scale(new Vector3(4, 1, 1))
          .toArray(),
        children: [{ ...json.root.children[0], transform, geometricError: 3 }],
      },
    }))
    const { tileset } = await load()
    const root = tileset.tiles.root as Tile

    expect(tileset.sampleElevation(longitudeRadians, latitudeRadians)).toBeCloseTo(3984, 2)
    expect(tileset.sampleElevationErrorMeters(longitudeRadians, latitudeRadians)).toBe(6)
    expect(root.children![0]!.geometricError).toBe(3)
  })

  it('keeps the height when the tile gives no geometric error', async () => {
    serve(json => ({ ...json, root: { ...json.root, geometricError: undefined, children: [] } }))
    const { tileset } = await load({ ground: false })
    const cast = vi.spyOn(tileset, 'raycast')

    expect(tileset.sampleElevationErrorMeters(longitudeRadians, latitudeRadians)).toBeNull()
    expect(tileset.sampleElevation(longitudeRadians, latitudeRadians)).toBeCloseTo(3980, 2)
    expect(cast).toHaveBeenCalledTimes(1)
  })

  it('ignores the enlargement at 60° north on a flat map anchored at the equator', async () => {
    serveLocalTower()
    const { earth, camera } = createEarth()
    const position: [number, number, number] = [-90, 60, 3900]
    const tileset = new Tileset({ ...options, position })

    earth.setView('2d', { durationSeconds: 0 })
    earth.update(camera, renderer, 0)
    earth.camera.jumpTo({ center: position, distanceMeters: 500, pitchDegrees: -60 })
    earth.addTileset(tileset)
    await settle(earth, camera, tileset)
    expect(tileset.object.children[0]!.matrixWorld.getMaxScaleOnAxis()).toBeCloseTo(2, 2)
    expect(tileset.sampleElevationErrorMeters(longitudeRadians, MathUtils.degToRad(60))).toBe(200)
  })
})

describe('Tileset.sampleElevation on ground tilesets', () => {
  it('samples across the antimeridian on the globe and the flat map, with no answer during the morph', async () => {
    serveLocalTower()
    const { earth, camera } = createEarth()
    const position: [number, number, number] = [179.99995, 0, 3900]
    const tileset = new Tileset({ ...options, position })
    const across = MathUtils.degToRad(-179.99995)

    setCameraView(camera, { center: position, distanceMeters: 500 })
    camera.updateMatrixWorld()
    earth.addTileset(tileset)
    await settle(earth, camera, tileset)
    expect(tileset.sampleElevation(across, 0)).toBeCloseTo(3980, 2)
    earth.setView('2d', { durationSeconds: 0.2 })
    earth.update(camera, renderer, 0.1)
    expect(earth.view.morph).toBe(0.5)
    expect(tileset.sampleElevation(across, 0)).toBeNull()
    expect(tileset.sampleElevationErrorMeters(across, 0)).toBeNull()
    earth.update(camera, renderer, 0.1)
    earth.camera.jumpTo({ center: position, distanceMeters: 500, pitchDegrees: -60 })
    await settle(earth, camera, tileset)
    expect(earth.view.morph).toBe(1)

    // The antimeridian is here in the middle of the map. No tile needs its own copy of the ray.
    const mapXOf = vi.spyOn(TilesetPlacement.prototype, 'mapXOf')
    const cast = vi.spyOn(tileset, 'raycast')

    expect(tileset.sampleElevation(across, 0)).toBeCloseTo(3980, 2)
    expect(tileset.sampleElevationErrorMeters(across, 0)).toBe(200)
    expect(earth.sampleGroundElevation(across, 0)).toBeCloseTo(3980, 2)
    expect(cast).toHaveBeenCalledTimes(1)
    expect(mapXOf).not.toHaveBeenCalled()
  })

  it('shares rays with Earth, which skips high cameras and takes the highest ground tileset', async () => {
    const { earth, camera, tileset } = await load()
    const higher = new Tileset({ ...options, heightOffsetMeters: 20 })
    const longitude = longitudeRadians + 1e-7

    earth.addTileset(higher)
    await settle(earth, camera, higher)
    const cast = vi.spyOn(tileset, 'raycast')
    const castHigher = vi.spyOn(higher, 'raycast')

    expect(earth.sampleGroundElevation(longitude, latitudeRadians, 6000)).toBeNull()
    expect(cast).not.toHaveBeenCalled()
    expect(castHigher).not.toHaveBeenCalled()
    expect(tileset.sampleElevation(longitude, latitudeRadians)).toBeCloseTo(3980, 2)
    expect(earth.sampleGroundElevation(longitude, latitudeRadians)).toBeCloseTo(4000, 2)
    expect(earth.sampleGroundElevation(longitude, latitudeRadians)).toBeCloseTo(4000, 2)
    higher.ground = false
    expect(earth.sampleGroundElevation(longitude, latitudeRadians)).toBeCloseTo(3980, 2)
    expect(cast).toHaveBeenCalledTimes(1)
    expect(castHigher).toHaveBeenCalledTimes(1)
  })
})

describe('Tileset.sampleElevation on transformed surfaces', () => {
  it('reads a roof made horizontal by the transform of instance zero', async () => {
    serve(json => ({ ...json, root: { ...json.root, children: [] } }))
    const { tileset } = await load({ ground: false })
    const tower = tileset.object.getObjectByProperty('isMesh', true)!
    const roof = new InstancedMesh(new PlaneGeometry(30, 30), new MeshBasicMaterial(), 1)

    // The plane's local normal points along z. Only the instance turns it up along glTF's y.
    roof.setMatrixAt(0, new Matrix4().makeRotationX(-Math.PI / 2).setPosition(0, 84, 0))
    const extension = new Group().add(roof)

    tower.add(extension)
    extension.updateMatrixWorld(true)
    expect(tileset.sampleElevation(longitudeRadians, latitudeRadians)).toBeCloseTo(3984, 2)
    expect(tileset.sampleElevationErrorMeters(longitudeRadians, latitudeRadians)).toBe(200)
  })

  it('reads a roof made horizontal by the transform of batch zero', async () => {
    serve(json => ({ ...json, root: { ...json.root, children: [] } }))
    const { tileset } = await load({ ground: false })
    const tower = tileset.object.getObjectByProperty('isMesh', true)!
    const roof = new BatchedMesh(1, 4, 6, new MeshBasicMaterial())
    const index = roof.addInstance(roof.addGeometry(new PlaneGeometry(30, 30)))

    roof.setMatrixAt(index, new Matrix4().makeRotationX(-Math.PI / 2).setPosition(0, 84, 0))
    tower.add(roof)
    roof.updateMatrixWorld(true)
    expect(tileset.sampleElevation(longitudeRadians, latitudeRadians)).toBeCloseTo(3984, 2)
  })

  const atMapEdge = async () => {
    const { earth, camera } = createEarth()
    const tileset = new Tileset({ ...options, position: [179.99995, 0, 3900] })

    setCameraView(camera, { center: [0, 0], distanceMeters: 30_000_000, pitchDegrees: -90 })
    camera.updateMatrixWorld()
    earth.setView('2d', { durationSeconds: 0 })
    earth.addTileset(tileset)
    await settle(earth, camera, tileset)
    expect(earth.view.worldCopyReferenceXMeters).toBeCloseTo(0, 2)

    return { earth, tileset }
  }

  it('finds both sides of one roof at the edge of a map centred on Greenwich', async () => {
    serveLocalTower()
    const { earth, tileset } = await atMapEdge()
    const west = MathUtils.degToRad(179.99995)

    expect(tileset.sampleElevation(-west, 0)).toBeCloseTo(3980, 2)
    expect(tileset.sampleElevation(west, 0)).toBeCloseTo(3980, 2)
    expect(earth.sampleGroundElevation(west, 0)).toBeCloseTo(3980, 2)
  })

  it('samples a child placed across the map edge from the centre of its root', async () => {
    serve(json => ({ ...json, root: { ...json.root, transform: undefined, geometricError: 1e8, children: [json.root.children[0]] } }))
    const { earth, tileset } = await atMapEdge()
    const longitude = MathUtils.degToRad(179.99995 - 120 / 111320)

    const cast = vi.spyOn(tileset, 'raycast')
    const child = (tileset.tiles.root as Tile).children![0]!

    expect((tileset.tiles.activeTiles as Set<Tile>).has(child)).toBe(true)
    expect(tileset.sampleElevation(longitude, 0)).toBeCloseTo(3930, 2)
    expect(tileset.sampleElevationErrorMeters(longitude, 0)).toBe(0)
    expect(earth.sampleGroundElevation(longitude, 0)).toBeCloseTo(3930, 2)
    expect(cast).toHaveBeenCalledTimes(1)
  })
})
