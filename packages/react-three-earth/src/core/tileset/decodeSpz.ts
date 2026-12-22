// Decodes SPZ-compressed Gaussian splats, in the splat worker or on the main thread without one.
import type { BufferAttribute, BufferGeometry } from 'three'
import { SPZLoader } from 'three/addons/loaders/SPZLoader.js'

type SplatArray = Float32Array<ArrayBuffer> | Uint8ClampedArray<ArrayBuffer> | Uint8Array<ArrayBuffer> | Uint32Array<ArrayBuffer>

/** One vertex attribute of decoded splats, as it crosses from the worker. */
export interface SplatAttribute {
  name: string
  array: SplatArray
  itemSize: number
  normalized: boolean
}

/** What the splat worker is asked: the bytes of one `.spz` file. */
export interface SplatRequest {
  id: number
  bytes: ArrayBuffer
}

/** The splat worker's answer: exactly one of the attributes and the error's message is set. */
export interface SplatResponse {
  id: number
  attributes: SplatAttribute[] | undefined
  error: string | undefined
}

/** Decodes an `.spz` file into the attributes three's `GaussianSplat` reads. */
export const decodeSpz = async (bytes: ArrayBuffer): Promise<SplatAttribute[]> => {
  const geometry = (await new SPZLoader().parse(bytes)) as BufferGeometry

  return Object.entries(geometry.attributes).map(([name, value]) => {
    const { array, itemSize, normalized } = value as BufferAttribute

    return { name, array: array as SplatArray, itemSize, normalized }
  })
}

/** Answers one request of the worker through `post`, handing over the decoded arrays. */
export const answerSplatRequest = async ({ id, bytes }: SplatRequest, post: (response: SplatResponse, transfer: Transferable[]) => void): Promise<void> => {
  try {
    const attributes = await decodeSpz(bytes)

    post({ id, attributes, error: undefined }, [...new Set(attributes.map(({ array }) => array.buffer))])
  } catch (error) {
    post({ id, attributes: undefined, error: (error as Error).message }, [])
  }
}
