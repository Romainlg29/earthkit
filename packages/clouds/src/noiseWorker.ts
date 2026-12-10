// The cloud noise worker: fills the volumetric noise textures' texels off the main thread and transfers them back.
import { CLOUD_DETAIL_NOISE_SIZE, CLOUD_SHAPE_NOISE_SIZE, fillCloudNoise, type CloudNoiseResponse } from './noiseVoxels.js'

const scope = self as unknown as {
  onmessage: (() => void) | null
  postMessage(message: CloudNoiseResponse, transfer?: Transferable[]): void
}

scope.onmessage = () => {
  try {
    const shape = new Uint8Array(CLOUD_SHAPE_NOISE_SIZE ** 3)
    const detail = new Uint8Array(CLOUD_DETAIL_NOISE_SIZE ** 3)

    fillCloudNoise(shape, detail)
    scope.postMessage({ shape, detail }, [shape.buffer, detail.buffer])
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
