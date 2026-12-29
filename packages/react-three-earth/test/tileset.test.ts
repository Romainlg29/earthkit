import { type PerspectiveCamera, Raycaster, Vector3 } from 'three'
import { MeshStandardNodeMaterial, type NodeMaterial } from 'three/webgpu'
import type { Tile } from '3d-tiles-renderer'
import { CesiumIonAuthPlugin } from '3d-tiles-renderer/core/plugins'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setCameraView, toCartesian } from '../src/core/camera.js'
import { GlobeController } from '../src/core/GlobeController.js'
import { Tileset } from '../src/core/Tileset.js'
import { tileDrawStateOf } from '../src/core/tileset/tilesetState.js'
import { TilesetPlacement } from '../src/core/tileset/TilesetPlacement.js'
import type { TilesetLoadError } from '../src/core/tileset/TilesetOptions.js'
import { SUMMIT, URL_OF_FIXTURE, createEarth, load, renderer, serve, settle, stubBrowser } from './helpers/tilesetFixtures.js'

beforeEach(stubBrowser)
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Tileset', () => {
  it('needs a url, or plugins that know one', () => {
    expect(() => new Tileset({})).toThrow('needs a url')
    expect(() => new Tileset({ createPlugins: () => [] })).not.toThrow()
  })

  it('knows its place once loaded, for the camera to fly to', async () => {
    const onLoad = vi.fn()
    const { tileset, earth } = await load({ onLoad })
    const bounds = tileset.getBounds()!

    expect(onLoad).toHaveBeenCalledExactlyOnceWith(tileset)
    expect(bounds.westDegrees).toBeCloseTo(-90 - 175 / 111_320, 4)
    expect(bounds.eastDegrees).toBeCloseTo(-90 + 225 / 111_320, 4)
    expect(tileset.getCenter()![2]).toBeCloseTo(3895, 0)
    expect(earth.inspect().tilesets).toMatchObject([{ url: URL_OF_FIXTURE, ready: true, tilesLoaded: 3, tilesFailed: 0 }])
  })
})

describe('the ground of a tileset', () => {
  it('counts as ground: heights, unproject and rays meet its roofs', async () => {
    const { earth, tileset } = await load()

    expect(earth.sampleGroundElevation(SUMMIT.longitudeRadians, SUMMIT.latitudeRadians)).toBeCloseTo(3980, 1)
    expect(earth.sampleGroundElevation(0, 0)).toBeNull()
    tileset.ground = false
    earth.requestFrame()
    expect(earth.tilesets.raycastGround(new Raycaster(toCartesian([-90, 0, 5000]), new Vector3(0, 1, 0)))).toBeNull()
  })

  it('keeps on the flat map the place and height it has on the globe', async () => {
    const { earth, camera, tileset } = await load()

    earth.setView('2d', { durationSeconds: 0 })
    earth.update(camera, renderer, 1 / 60)
    earth.camera.jumpTo({ center: [-90, 0, 3900], distanceMeters: 500, headingDegrees: 30, pitchDegrees: -60 })
    await settle(earth, camera, tileset)

    expect(earth.view.morph).toBe(1)
    expect(earth.sampleGroundElevation(SUMMIT.longitudeRadians, SUMMIT.latitudeRadians)).toBeCloseTo(3980, 0)
    earth.setView('3d', { durationSeconds: 0 })
    earth.update(camera, renderer, 1 / 60)
    earth.camera.jumpTo({ center: [-90, 0, 3900], distanceMeters: 500, headingDegrees: 30, pitchDegrees: -60 })
    await settle(earth, camera, tileset)
    expect(earth.sampleGroundElevation(SUMMIT.longitudeRadians, SUMMIT.latitudeRadians)).toBeCloseTo(3980, 1)
  })

  it('picks the feature under a screen point, with its properties', async () => {
    const { earth } = await load()
    const tower = earth.pickTileset(earth.project([-90, 0, 3980])!)!

    expect(tower.properties).toEqual({ name: 'Tower', heightMeters: 80 })
    expect(tower.featureId).toBe(0)
    expect(tower.position[2]).toBeCloseTo(3980, 0)
    // The slab has no metadata.
    expect(earth.pickTileset(earth.project([-90 - 120 / 111_320, 0, 3930])!)).toMatchObject({ featureId: null, properties: {} })
    expect(earth.pickTileset({ xPixels: 5, yPixels: 5 })).toBeNull()
  })

  it('moves without a reload when its position, heading or height changes', async () => {
    const { earth, camera, tileset } = await load()
    const requests = vi.mocked(fetch).mock.calls.length

    tileset.heightOffsetMeters = 100
    await settle(earth, camera, tileset)
    expect(earth.sampleGroundElevation(SUMMIT.longitudeRadians, SUMMIT.latitudeRadians)).toBeCloseTo(4080, 1)
    tileset.heightOffsetMeters = 0
    tileset.position = [-90.001, 0.001, 3900]
    await settle(earth, camera, tileset)
    expect(tileset.getCenter()![0]).toBeCloseTo(-90.001, 5)
    expect(tileset.getCenter()![1]).toBeCloseTo(0.001, 5)
    expect(vi.mocked(fetch).mock.calls).toHaveLength(requests)
  })

  it('draws nothing of a capture without a place, and says how to give it one', async () => {
    serve(json => ({ ...json, root: { ...json.root, transform: undefined, children: [] } }))
    const { tileset, earth, camera } = await load()

    expect(tileset.getBounds()).toBeNull()
    expect(vi.mocked(console.warn).mock.calls.flat().join('\n')).toContain('Give it a position')
    tileset.position = [-90, 0, 3900]
    await settle(earth, camera, tileset)
    expect(tileset.getCenter()![0]).toBeCloseTo(-90, 2)
    expect(earth.sampleGroundElevation(SUMMIT.longitudeRadians, SUMMIT.latitudeRadians)).toBeCloseTo(3980, 1)
  })
})

describe('what a tileset reports', () => {
  it('credits itself and the tiles on screen', async () => {
    const { earth, tileset } = await load({ attribution: '© Example City' })
    const onChange = vi.fn()

    expect(earth.getAttributions()).toContain('© Example City')
    earth.addEventListener('attributionchange', onChange)
    tileset.attribution = '© Another City'
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(earth.getAttributions()).toContain('© Another City')
    earth.removeTileset(tileset)
    expect(earth.getAttributions()).toEqual([])
  })

  it('hands a failed tile to onError, once per tile, and keeps the others', async () => {
    serve(json => ({ ...json, root: { ...json.root, children: [{ ...json.root.children[0], content: { uri: 'missing.glb' } }] } }))
    const onError = vi.fn<(failure: TilesetLoadError) => void>()
    const { earth } = await load({ onError })

    expect(onError).toHaveBeenCalledTimes(1)
    expect(onError.mock.calls[0]![0].url).toContain('missing.glb')
    expect(earth.sampleGroundElevation(SUMMIT.longitudeRadians, SUMMIT.latitudeRadians)).toBeCloseTo(3980, 1)
  })

  it('explains a refused tileset in the console without onError', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status: 403, statusText: 'Forbidden' }))),
    )
    await load()
    expect(error.mock.calls.flat().join('\n')).toContain('check the token')
  })
})

describe('taking a tileset away', () => {
  it('draws nothing and loads nothing while hidden or removed', async () => {
    const { earth, camera, tileset } = await load()

    expect(earth.sampleGroundElevation(SUMMIT.longitudeRadians, SUMMIT.latitudeRadians)).toBeCloseTo(3980, 1)
    tileset.visible = false
    earth.update(camera, renderer, 1 / 60)
    expect(earth.sampleGroundElevation(SUMMIT.longitudeRadians, SUMMIT.latitudeRadians)).toBeNull()
    expect(tileset.loading).toBe(false)
    tileset.visible = true
    earth.removeTileset(tileset)
    expect(earth.tilesets.size).toBe(0)
    expect(tileset.object.parent).toBeNull()
  })

  it('is disposed with the earth', async () => {
    const { earth, tileset } = await load()
    const dispose = vi.spyOn(tileset.tiles, 'dispose')

    earth.dispose()
    tileset.dispose()
    expect(dispose).toHaveBeenCalledTimes(1)
  })
})

/** Lets the test place the camera as a drag would leave it. */
class DrivenGlobeController extends GlobeController {
  lift(camera: PerspectiveCamera): number {
    this.keepAboveTerrain(camera)

    return camera.position.length() - 6_378_137
  }
}

describe('a camera over a tileset', () => {
  it('stays above its roofs, and goes lower beside it', async () => {
    const { earth, camera, tileset } = await load()
    const controller = new DrivenGlobeController(earth)

    camera.position.copy(toCartesian([-90, 0, 3950]))
    expect(controller.lift(camera)).toBeGreaterThan(3980)
    camera.position.copy(toCartesian([-90.01, 0, 3950]))
    expect(controller.lift(camera)).toBeCloseTo(3950, 3)
    tileset.ground = false
    camera.position.copy(toCartesian([-90, 0, 3950]))
    expect(controller.lift(camera)).toBeCloseTo(3950, 3)
  })
})

/** Lets everything already asked for arrive. */
const wait = (milliseconds: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, milliseconds)
  })
const LOW_VIEW = { distanceMeters: 500, headingDegrees: 30, pitchDegrees: -30 }

describe('a root that does not load as expected', () => {
  it('calls nothing once disposed, even when the root arrives after', async () => {
    const { earth, camera } = createEarth()
    const onLoad = vi.fn()
    const onError = vi.fn()
    const tileset = new Tileset({ url: URL_OF_FIXTURE, createSplatWorker: null, onLoad, onError })

    earth.addTileset(tileset)
    earth.update(camera, renderer, 1 / 60)
    earth.removeTileset(tileset)
    tileset.dispose()
    await wait(30)
    expect(onLoad).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
  })

  it('loads nothing more when disposed while still on the earth', () => {
    const { earth } = createEarth()
    const tileset = new Tileset({ url: URL_OF_FIXTURE, createSplatWorker: null })

    earth.addTileset(tileset)
    tileset.dispose()
    expect(tileset.loading).toBe(false)
  })

  it('reports a refused sign-in as an error, and never as loaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('{}', { status: 401, statusText: 'Unauthorized' }))),
    )
    const onLoad = vi.fn()
    const onError = vi.fn()
    const createPlugins = () => [new CesiumIonAuthPlugin({ apiToken: 'expired', assetId: '1' })]

    await load({ url: undefined, createPlugins, onLoad, onError })
    expect(onError).toHaveBeenCalledTimes(1)
    expect(onLoad).not.toHaveBeenCalled()
    expect(vi.mocked(console.warn).mock.calls.flat().join('')).not.toContain('Give it a position')
  })
})

describe('a tileset with implicit tiling', () => {
  it('loads the tiles its subtree lists', async () => {
    const subtree = {
      tileAvailability: { constant: 1 },
      contentAvailability: [{ constant: 1 }],
      childSubtreeAvailability: { constant: 0 },
    }

    serve(json => ({
      ...json,
      root: {
        ...json.root,
        children: undefined,
        content: { uri: 'buildings.glb?{level}/{x}/{y}' },
        implicitTiling: { subdivisionScheme: 'QUADTREE', availableLevels: 1, subtreeLevels: 1, subtrees: { uri: 'subtree.json?{level}/{x}/{y}' } },
      },
    }))
    const serveTiles = vi.mocked(fetch).getMockImplementation()!

    vi.mocked(fetch).mockImplementation((url, options) => {
      const [path = ''] = String(url).split('?')

      return path.endsWith('subtree.json') ? Promise.resolve(Response.json(subtree)) : serveTiles(path, options)
    })
    const onError = vi.fn()
    const { earth } = await load({ onError })

    expect(onError.mock.calls).toEqual([])
    expect(earth.sampleGroundElevation(SUMMIT.longitudeRadians, SUMMIT.latitudeRadians)).toBeCloseTo(3980, 1)
  })
})

describe('a tileset without terrain under it', () => {
  it('is picked where the ground lies below the ellipsoid', async () => {
    const { earth, camera, tileset } = await load({ heightOffsetMeters: -4000 })

    setCameraView(camera, { center: [-90, 0, -100], ...LOW_VIEW })
    camera.updateMatrixWorld()
    await settle(earth, camera, tileset)
    expect(earth.pickTileset(earth.project([-90 - 120 / 111_320, 0, -70])!)).not.toBeNull()
    expect(tileset.sampleElevation(SUMMIT.longitudeRadians, SUMMIT.latitudeRadians)).toBeCloseTo(-20, 1)
    expect(earth.sampleGroundElevation(SUMMIT.longitudeRadians, SUMMIT.latitudeRadians)).toBeCloseTo(-20, 1)
  })

  it('is not picked through the globe', async () => {
    const { earth, camera } = await load()
    const hit = { distance: 1.2e7, point: toCartesian([90, 0, 0]) }

    // From the other side of the Earth, looking at its centre.
    setCameraView(camera, { center: [-90, 0, 0], distanceMeters: 1e6, headingDegrees: 0, pitchDegrees: -90 })
    camera.updateMatrixWorld()
    earth.update(camera, renderer, 1 / 60)
    vi.spyOn([...earth.tilesets][0]!, 'raycast').mockReturnValue(hit as never)
    expect(earth.pickTileset({ xPixels: 400, yPixels: 300 })).toBeNull()
  })
})

describe('a tileset of the whole Earth', () => {
  const wholeEarth = { region: [-Math.PI, -Math.PI / 2, Math.PI, Math.PI / 2, 0, 9000] }

  it('has no bounds to fly to, counts as ground, and stays where it is', async () => {
    serve(json => ({
      ...json,
      root: { boundingVolume: wholeEarth, geometricError: 1e6, refine: 'ADD', children: [{ ...json.root, children: [] }] },
    }))
    const { earth, tileset } = await load({ heightOffsetMeters: 50 })

    expect(tileset.getBounds()).toBeNull()
    expect(tileset.getCenter()).toBeNull()
    expect(earth.sampleGroundElevation(SUMMIT.longitudeRadians, SUMMIT.latitudeRadians)).toBeCloseTo(3980, 1)
    expect(tileset.sampleElevation(SUMMIT.longitudeRadians, SUMMIT.latitudeRadians)).toBeCloseTo(3980, 1)
    expect(tileset.sampleElevation(Math.PI / 2, 0)).toBeNull()
    expect(earth.sampleGroundElevation(Math.PI / 2, 0)).toBeNull()
    expect(vi.mocked(console.warn).mock.calls.flat().join('')).toContain('whole Earth')
  })
})

describe('tiles on the flat map', () => {
  it('follow the change of view while other tiles stream in', async () => {
    const { earth, camera, tileset } = await load()
    const internals = tileset as unknown as { placement: { dirty: boolean } }

    earth.setView('2d', { durationSeconds: 0.5 })
    for (let frame = 0; frame < 60; frame++) {
      internals.placement.dirty = true
      setCameraView(camera, { center: [-90, 0, 3900], distanceMeters: 500, headingDegrees: 30, pitchDegrees: -30 })
      camera.updateMatrixWorld()
      earth.update(camera, renderer, 1 / 60)
    }

    expect(earth.view.morph).toBe(1)
    const morphs: number[] = []

    tileset.object.traverse(part => {
      const state = tileDrawStateOf(part)

      if (state !== undefined) morphs.push(state.morph)
    })
    expect(morphs.length).toBeGreaterThan(0)
    for (const morph of morphs) expect(morph).toBeCloseTo(1, 6)
  })

  const loadFlat = async () => {
    const { earth, camera, tileset } = await load()

    earth.setView('2d', { durationSeconds: 0 })
    earth.update(camera, renderer, 1 / 60)
    earth.camera.jumpTo({ center: [-90, 0, 3900], distanceMeters: 500, headingDegrees: 0, pitchDegrees: -60 })
    await settle(earth, camera, tileset)
    earth.update(camera, renderer, 1 / 60)

    return { earth, camera, tileset }
  }

  it('stand still while the camera pans', async () => {
    const { earth, camera, tileset } = await loadFlat()
    const version = tileset.groundVersion

    for (let frame = 0; frame < 5; frame++) {
      camera.position.x += 0.5
      camera.updateMatrixWorld()
      earth.update(camera, renderer, 1 / 60)
    }

    expect(tileset.groundVersion).toBe(version)
  })

  it('are placed when they turn active off screen, which no visibility event tells', async () => {
    const { earth, camera, tileset } = await loadFlat()
    const [tile] = tileset.tiles.activeTiles as Set<Tile>
    const apply = vi.spyOn(TilesetPlacement.prototype, 'apply')
    const placeTile = vi.spyOn(TilesetPlacement.prototype as unknown as { placeTile(tile: Tile): boolean }, 'placeTile')

    earth.update(camera, renderer, 1 / 60)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(placeTile).not.toHaveBeenCalled()
    tileset.tiles.setTileActive(tile!, false)
    tileset.tiles.setTileActive(tile!, true)
    earth.update(camera, renderer, 1 / 60)
    expect(placeTile.mock.calls.map(([placed]) => placed)).toContain(tile)
  })
})

describe('Tileset.material', () => {
  it('replaces the material of each tile', async () => {
    const made: NodeMaterial[] = []
    const material = () => {
      made.push(new MeshStandardNodeMaterial({ color: 'white' }))

      return made.at(-1)!
    }
    const { earth } = await load({ material })
    const hit = earth.pickTileset(earth.project([-90, 0, 3980])!)!

    expect(made).toContain((hit.object as unknown as { material: NodeMaterial }).material)
  })

  it('refuses one material for several tiles, saying why', async () => {
    const shared = new MeshStandardNodeMaterial()
    const onError = vi.fn<(failure: TilesetLoadError) => void>()

    await load({ material: () => shared, onError })
    expect(onError.mock.calls[0]![0].error.message).toContain('Return a new one per call')
  })
})
