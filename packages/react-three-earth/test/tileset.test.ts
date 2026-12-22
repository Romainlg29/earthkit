import { WebGLCoordinateSystem, PerspectiveCamera, Raycaster, Vector3 } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { tilesetJson, tilesetTile } from '../../../apps/playground/fixtures/tileset.js'
import { setCameraView, toCartesian } from '../src/core/camera.js'
import { Earth } from '../src/core/Earth.js'
import { GlobeController } from '../src/core/GlobeController.js'
import { Tileset, type TilesetLoadError, type TilesetOptions } from '../src/core/Tileset.js'

const URL_OF_FIXTURE = 'https://tiles.test/tileset.json'
const renderer = {
  coordinateSystem: WebGLCoordinateSystem,
  getSize: (target: { set(x: number, y: number): void }) => target.set(800, 600),
  getPixelRatio: () => 1,
} as unknown as WebGPURenderer
const SUMMIT = { longitudeRadians: -Math.PI / 2, latitudeRadians: 0 }

/** The fixture tileset of the playground, changed by `edit`, served from memory. */
const serve = (edit: (json: ReturnType<typeof tilesetJson>) => object = json => json): void => {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string | URL) => {
      const name = String(url).split('/').at(-1)!

      if (name === 'tileset.json') return Promise.resolve(Response.json(edit(tilesetJson())))

      const tile = tilesetTile(name.replace('.glb', ''))

      return Promise.resolve(tile === null ? new Response(null, { status: 404, statusText: 'Not Found' }) : new Response(tile as BodyInit))
    }),
  )
}

/** The fixture without its splats, which need a WebGPU device. */
const withoutSplats = (json: ReturnType<typeof tilesetJson>): object => {
  return { ...json, root: { ...json.root, children: json.root.children.filter(({ content }) => content.uri !== 'splats.glb') } }
}

const createEarth = () => {
  const earth = new Earth()
  const camera = new PerspectiveCamera(60, 800 / 600, 1, 1e8)

  setCameraView(camera, { center: [-90, 0, 3900], distanceMeters: 500, headingDegrees: 30, pitchDegrees: -30 })
  camera.updateMatrixWorld()

  return { earth, camera }
}

/** Runs frames until nothing of the tileset is loading. */
const settle = async (earth: Earth, camera: PerspectiveCamera, tileset: Tileset): Promise<void> => {
  await vi.waitFor(
    () => {
      earth.update(camera, renderer, 1 / 60)
      camera.updateMatrixWorld()
      expect(tileset.loading).toBe(false)
    },
    { timeout: 5000, interval: 5 },
  )
  earth.update(camera, renderer, 1 / 60)
}

const load = async (options: Partial<TilesetOptions> = {}) => {
  const { earth, camera } = createEarth()
  const tileset = new Tileset({ url: URL_OF_FIXTURE, fade: false, createSplatWorker: null, ...options })

  earth.addTileset(tileset)
  await settle(earth, camera, tileset)

  return { earth, camera, tileset }
}

beforeEach(() => {
  // 3DTilesRenderer schedules its work on animation frames; GLTFLoader reads the browser's name.
  vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => setTimeout(() => callback(performance.now()), 0))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  vi.stubGlobal('self', globalThis)
  vi.stubGlobal('window', { location: { href: 'https://app.test/' } })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  serve(withoutSplats)
})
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
