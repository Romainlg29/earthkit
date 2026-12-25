import { Data3DTexture, LinearFilter, RedFormat, RepeatWrapping, UnsignedByteType } from 'three'

import {
  CLOUD_CELLS_SIZE,
  CLOUD_DETAIL_NOISE_SIZE,
  CLOUD_SHAPE_NOISE_SIZE,
  cellNoise,
  detailNoise,
  equalizeVoxels,
  shapeNoise,
  stretchVoxels,
  type CloudNoiseResponse,
  type CloudNoiseTexels,
  type CloudNoiseVoxels,
} from './noiseVoxels.js'

export * from './noiseVoxels.js'

/**
 * Tileable 3D noise for the volumetric clouds, generated once per page on the CPU, in a worker: the
 * library ships no texture and fetches none. The shape noise (`CLOUD_SHAPE_NOISE_SIZE`³ texels) is Perlin-Worley, for
 * rounded cauliflower heads; the detail noise (`CLOUD_DETAIL_NOISE_SIZE`³) is Worley in three octaves, eroding the
 * edges into wisps; the cells (`CLOUD_CELLS_SIZE`³) say where single clouds stand. All repeat seamlessly along each axis, so the shader tiles them over the globe at any scale.
 */
/** The noise textures, one channel each, empty until `generateCloudNoise` fills them. */
export interface CloudNoiseTextures {
  shape: Data3DTexture
  detail: Data3DTexture
  /** Where single heaped clouds stand (`cellNoise`), spread evenly over 0 to 1. */
  cells: Data3DTexture
}

let shared: CloudNoiseTextures | null = null
let generating: Promise<CloudNoiseTextures> | null = null

/**
 * Internal: the page's noise textures, created empty on first use; shared by every `Clouds` (just over half a megabyte in all).
 *
 * @example
 * // no-check
 * // Usage sketch: const { shape, detail, cells } = cloudNoiseTextures()
 */
export const cloudNoiseTextures = (): CloudNoiseTextures => {
  shared ??= {
    shape: createNoiseTexture(CLOUD_SHAPE_NOISE_SIZE),
    detail: createNoiseTexture(CLOUD_DETAIL_NOISE_SIZE),
    cells: createNoiseTexture(CLOUD_CELLS_SIZE),
  }

  return shared
}

/**
 * Starts the cloud noise worker shipped with the package. Bundlers that do not follow `new Worker(new URL(…,
 * import.meta.url))` pass their own factory as `CloudOptions.createNoiseWorker`.
 *
 * @example
 * import { Clouds, createCloudNoiseWorker } from '@earthkit/clouds'
 *
 * earth.addPlugin(new Clouds({ createNoiseWorker: createCloudNoiseWorker }))
 */
export const createCloudNoiseWorker = (): Worker => {
  // The build rewrites this path to the bundled worker (dist/noise-worker.js).
  return new Worker(new URL('./noiseWorker.ts', import.meta.url), { type: 'module', name: 'earthkit cloud noise' })
}

/**
 * Fills the page's noise textures, once: resolves when they are ready. The texels are generated in a worker (from
 * `createWorker`, the package's own by default), so the page never waits on them; where no worker can start (null, no
 * `Worker`, a bundler or a policy that stops it loading), on the main thread in slices of about `budgetMilliseconds`
 * between which the page keeps running. Only the first call generates: later ones share its promise, whatever factory they pass.
 * Internal: `Clouds` calls it.
 *
 * @example
 * // no-check
 * // Usage sketch: const { shape, detail, cells } = await generateCloudNoise(6, null)
 */
export const generateCloudNoise = (budgetMilliseconds = 6, createWorker: (() => Worker) | null = createCloudNoiseWorker): Promise<CloudNoiseTextures> => {
  generating ??= (async () => {
    const textures = cloudNoiseTextures()
    const texels: CloudNoiseTexels = {
      shape: textures.shape.image.data as CloudNoiseVoxels,
      detail: textures.detail.image.data as CloudNoiseVoxels,
      cells: textures.cells.image.data as CloudNoiseVoxels,
    }
    const fromWorker = createWorker === null || typeof Worker === 'undefined' ? null : await generateInWorker(createWorker)

    if (fromWorker !== null) {
      texels.shape.set(fromWorker.shape)
      texels.detail.set(fromWorker.detail)
      texels.cells.set(fromWorker.cells)
    } else {
      await generateOnMainThread(texels, budgetMilliseconds)
    }

    textures.shape.needsUpdate = true
    textures.detail.needsUpdate = true
    textures.cells.needsUpdate = true

    return textures
  })()
  // A failed generation is tried again by the next Clouds installed.
  generating.catch(() => {
    generating = null
  })

  return generating
}

/** The texels from a worker, or null if it could not start or failed (a console warning says why). */
const generateInWorker = (createWorker: () => Worker): Promise<CloudNoiseTexels | null> => {
  return new Promise(resolve => {
    let worker: Worker

    try {
      worker = createWorker()
    } catch (error) {
      console.warn(
        `Clouds: the noise worker could not start, so the noise is generated on the main thread. ${error instanceof Error ? error.message : String(error)}`,
      )
      resolve(null)

      return
    }

    const finish = (result: CloudNoiseTexels | null): void => {
      worker.terminate()
      resolve(result)
    }

    worker.onmessage = ({ data }: MessageEvent<CloudNoiseResponse>) => {
      if ('error' in data) {
        console.warn(`Clouds: the noise worker failed, so the noise is generated on the main thread. ${data.error}`)
        finish(null)
      } else {
        finish(data)
      }
    }
    // A module worker that cannot load (a bundler that does not follow `new URL(…, import.meta.url)`, a CSP) fails here.
    worker.onerror = event => {
      event.preventDefault()
      console.warn(
        `Clouds: the noise worker did not load, so the noise is generated on the main thread; pass createNoiseWorker (a factory for your bundler's worker, or null) to the clouds. ${event.message ?? ''}`,
      )
      finish(null)
    }
    worker.onmessageerror = () => {
      console.warn('Clouds: the noise worker answered with data that could not be read, so the noise is generated on the main thread.')
      finish(null)
    }
    worker.postMessage(null)
  })
}

/** Fills the texels on the main thread, a row at a time between which the page runs every `budgetMilliseconds`. */
const generateOnMainThread = async ({ shape, detail, cells }: CloudNoiseTexels, budgetMilliseconds: number): Promise<void> => {
  const rows = [
    ...cloudNoiseRows(shape, CLOUD_SHAPE_NOISE_SIZE, shapeNoise),
    ...cloudNoiseRows(detail, CLOUD_DETAIL_NOISE_SIZE, detailNoise),
    ...cloudNoiseRows(cells, CLOUD_CELLS_SIZE, cellNoise),
  ]
  let start = performance.now()

  for (const row of rows) {
    row()
    if (performance.now() - start > budgetMilliseconds) {
      await new Promise(resolve => {
        setTimeout(resolve, 0)
      })
      start = performance.now()
    }
  }

  stretchVoxels(shape)
  stretchVoxels(detail)
  equalizeVoxels(cells)
}

/** One function per row (a y and a z) of `voxels`: a slice is too long a task while the code is not yet optimised. */
const cloudNoiseRows = (voxels: CloudNoiseVoxels, size: number, noise: (x: number, y: number, z: number) => number): (() => void)[] => {
  const rows: (() => void)[] = []

  for (let z = 0; z < size; z++) {
    for (let y = 0; y < size; y++) {
      rows.push(() => {
        for (let x = 0; x < size; x++) {
          const value = noise((x + 0.5) / size, (y + 0.5) / size, (z + 0.5) / size)

          voxels[x + size * (y + size * z)] = Math.round(Math.min(Math.max(value, 0), 1) * 255)
        }
      })
    }
  }

  return rows
}

const createNoiseTexture = (size: number): Data3DTexture => {
  const texture = new Data3DTexture(new Uint8Array(size * size * size), size, size, size)

  texture.format = RedFormat
  texture.type = UnsignedByteType
  texture.minFilter = LinearFilter
  texture.magFilter = LinearFilter
  texture.wrapS = RepeatWrapping
  texture.wrapT = RepeatWrapping
  texture.wrapR = RepeatWrapping
  texture.unpackAlignment = 1
  texture.needsUpdate = true

  return texture
}

/**
 * Generates the volume's noise, then calls `onReady`; a failure warns, and the clouds draw without their volume.
 *
 * @internal
 */
export const loadCloudNoise = async (createWorker: (() => Worker) | null, onReady: () => void): Promise<void> => {
  try {
    await generateCloudNoise(undefined, createWorker)
  } catch (error) {
    console.warn(
      `Clouds: the volumetric noise could not be generated, so the clouds draw without their volume; reinstall them to try again. ${error instanceof Error ? error.message : String(error)}`,
    )

    return
  }

  onReady()
}
