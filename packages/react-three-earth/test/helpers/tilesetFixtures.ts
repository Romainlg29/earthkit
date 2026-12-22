import { PerspectiveCamera, WebGLCoordinateSystem } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { expect, vi } from 'vitest'

import { tilesetJson, tilesetTile } from '../../../../apps/playground/fixtures/tileset.js'
import { setCameraView } from '../../src/core/camera.js'
import { Earth } from '../../src/core/Earth.js'
import { Tileset } from '../../src/core/Tileset.js'
import type { TilesetOptions } from '../../src/core/tileset/TilesetOptions.js'

export const URL_OF_FIXTURE = 'https://tiles.test/tileset.json'
export const renderer = {
  coordinateSystem: WebGLCoordinateSystem,
  getSize: (target: { set(x: number, y: number): void }) => target.set(800, 600),
  getPixelRatio: () => 1,
} as unknown as WebGPURenderer
export const SUMMIT = { longitudeRadians: -Math.PI / 2, latitudeRadians: 0 }

/** The fixture tileset of the playground, changed by `edit`, served from memory. */
export const serve = (edit: (json: ReturnType<typeof tilesetJson>) => object = json => json): void => {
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
export const withoutSplats = (json: ReturnType<typeof tilesetJson>): object => {
  return { ...json, root: { ...json.root, children: json.root.children.filter(({ content }) => content.uri !== 'splats.glb') } }
}

export const createEarth = () => {
  const earth = new Earth()
  const camera = new PerspectiveCamera(60, 800 / 600, 1, 1e8)

  setCameraView(camera, { center: [-90, 0, 3900], distanceMeters: 500, headingDegrees: 30, pitchDegrees: -30 })
  camera.updateMatrixWorld()

  return { earth, camera }
}

/** Runs frames until nothing of the tileset is loading. */
export const settle = async (earth: Earth, camera: PerspectiveCamera, tileset: Tileset): Promise<void> => {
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

export const load = async (options: Partial<TilesetOptions> = {}) => {
  const { earth, camera } = createEarth()
  const tileset = new Tileset({ url: URL_OF_FIXTURE, fade: false, createSplatWorker: null, ...options })

  earth.addTileset(tileset)
  await settle(earth, camera, tileset)

  return { earth, camera, tileset }
}

/** Stands in for what the loaders read of a browser, and serves the fixture. Undo it with `vi.unstubAllGlobals()`. */
export const stubBrowser = (): void => {
  // 3DTilesRenderer schedules its work on animation frames; GLTFLoader reads the browser's name.
  vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => setTimeout(() => callback(performance.now()), 0))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  vi.stubGlobal('self', globalThis)
  vi.stubGlobal('window', { location: { href: 'https://app.test/' } })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  serve(withoutSplats)
}
