// The cloud noise worker: fills the volumetric noise textures' texels off the main thread and transfers them back.
import { CLOUD_DETAIL_NOISE_SIZE, CLOUD_SHAPE_NOISE_SIZE, fillCloudNoise, type CloudNoiseResponse, type CloudNoiseVoxels } from './noiseVoxels.js'

const scope = self as unknown as {
  onmessage: (() => void) | null
  postMessage(message: CloudNoiseResponse, transfer?: Transferable[]): void
}

/** The answers, written in place: the textures are made once per page. */
const voxels: { shape: CloudNoiseVoxels; detail: CloudNoiseVoxels } = { shape: new Uint8Array(0), detail: new Uint8Array(0) }
const failure = { error: '' }
const transfer: ArrayBuffer[] = []

scope.onmessage = () => {
  try {
    const shape = new Uint8Array(CLOUD_SHAPE_NOISE_SIZE ** 3)
    const detail = new Uint8Array(CLOUD_DETAIL_NOISE_SIZE ** 3)

    fillCloudNoise(shape, detail)
    voxels.shape = shape
    voxels.detail = detail
    transfer[0] = shape.buffer
    transfer[1] = detail.buffer
    scope.postMessage(voxels, transfer)
  } catch (error) {
    failure.error = error instanceof Error ? error.message : String(error)
    scope.postMessage(failure)
  }
}
