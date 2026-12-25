// The cloud noise worker: fills the volumetric noise textures' texels off the main thread and transfers them back.
import {
  CLOUD_CELLS_SIZE,
  CLOUD_DETAIL_NOISE_SIZE,
  CLOUD_SHAPE_NOISE_SIZE,
  fillCloudNoise,
  type CloudNoiseResponse,
  type CloudNoiseTexels,
} from './noiseVoxels.js'

const scope = self as unknown as {
  onmessage: (() => void) | null
  postMessage(message: CloudNoiseResponse, transfer?: Transferable[]): void
}

/** The answers, written in place: the textures are made once per page. */
const voxels: CloudNoiseTexels = { shape: new Uint8Array(0), detail: new Uint8Array(0), cells: new Uint8Array(0) }
const failure = { error: '' }
const transfer: ArrayBuffer[] = []

scope.onmessage = () => {
  try {
    voxels.shape = new Uint8Array(CLOUD_SHAPE_NOISE_SIZE ** 3)
    voxels.detail = new Uint8Array(CLOUD_DETAIL_NOISE_SIZE ** 3)
    voxels.cells = new Uint8Array(CLOUD_CELLS_SIZE ** 3)
    fillCloudNoise(voxels)
    transfer[0] = voxels.shape.buffer
    transfer[1] = voxels.detail.buffer
    transfer[2] = voxels.cells.buffer
    scope.postMessage(voxels, transfer)
  } catch (error) {
    failure.error = error instanceof Error ? error.message : String(error)
    scope.postMessage(failure)
  }
}
