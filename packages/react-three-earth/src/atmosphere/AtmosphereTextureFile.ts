import { DataUtils } from 'three'

import type { AtmosphereParameters } from './AtmosphereParameters.js'
import { createAtmosphereCacheKey, type AtmosphereTextureData } from './AtmosphereTextureCache.js'

/**
 * The first bytes of an atmosphere texture file: "EKATMOS" and the format's version. Version 2 stores the scattering
 * predicted and byte-split (`encodeScattering`), which gzip compresses to about a third; version 1 stored it as is, and
 * still loads.
 */
const MAGIC = 'EKATMOS2'
const MAGIC_VERSION_1 = 'EKATMOS1'
const MAGIC_BYTES = MAGIC.length
/** The first two bytes of a gzip stream. */
const GZIP_MAGIC = [0x1f, 0x8b] as const

/**
 * Packs generated lookup textures into one binary file that `AtmosphereOptions.precomputedTextures` loads, so a first
 * visit skips their generation. The scattering is stored in half floats (8 MB with the default sizes, plus 260 KB for
 * the rest), whatever the GPU generated, each value as its difference from a prediction from its neighbours, low bytes
 * then high bytes: lossless, and about 3 MB once gzipped (`atmosphere.exportTextures()` gzips it). The file holds the
 * parameters' key: it only loads for the same parameters and the same version of the precomputation. Get the textures
 * with `atmosphere.exportTextures()`.
 *
 * @example
 * ```ts
 * import { AtmosphereParameters, encodeAtmosphereTextures, type AtmosphereTextureData } from '@earthkit/globe/atmosphere'
 *
 * declare const data: AtmosphereTextureData
 *
 * // Normally `await atmosphere.exportTextures()`; this is the same file, packed by hand.
 * const parameters = AtmosphereParameters.create()
 * const file: ArrayBuffer = encodeAtmosphereTextures(data, parameters)
 * ```
 */
export const encodeAtmosphereTextures = (data: AtmosphereTextureData, parameters: AtmosphereParameters): ArrayBuffer => {
  const scattering = data.scatteringHalfFloat ? (data.scattering as Uint16Array) : toHalfFloats(data.scattering as Float32Array)
  const rowValues = scatteringRowValues(parameters, scattering.length)
  const header = new TextEncoder().encode(
    JSON.stringify({
      key: createAtmosphereCacheKey(parameters, true),
      transmittance: data.transmittance.length,
      irradiance: data.irradiance.length,
      scattering: scattering.length,
      scatteringRowValues: rowValues,
    }),
  )
  // The arrays start on 4-byte boundaries, so they can be read in place.
  const headerEnd = align4(MAGIC_BYTES + 4 + header.length)
  const transmittanceOffset = headerEnd
  const irradianceOffset = transmittanceOffset + data.transmittance.byteLength
  const scatteringOffset = irradianceOffset + data.irradiance.byteLength
  const buffer = new ArrayBuffer(align4(scatteringOffset + scattering.byteLength))
  const bytes = new Uint8Array(buffer)

  bytes.set(new TextEncoder().encode(MAGIC), 0)
  new DataView(buffer).setUint32(MAGIC_BYTES, header.length, true)
  bytes.set(header, MAGIC_BYTES + 4)
  new Float32Array(buffer, transmittanceOffset, data.transmittance.length).set(data.transmittance)
  new Float32Array(buffer, irradianceOffset, data.irradiance.length).set(data.irradiance)
  encodeScattering(scattering, rowValues, new Uint8Array(buffer, scatteringOffset, scattering.byteLength))

  return buffer
}

/**
 * Why a file could not serve: `'format'` (not such a file, or a broken one), `'parameters'` (other parameters or another
 * version of the precomputation) or `'decompression'` (gzipped, and this browser has no `DecompressionStream`).
 */
export type AtmosphereTextureFileProblem = 'format' | 'parameters' | 'decompression'

/**
 * The lookup textures of a file `encodeAtmosphereTextures` wrote, or why it cannot serve these parameters: `'format'`
 * (not such a file, or a truncated one) or `'parameters'` (made for other parameters, or by another version of the
 * precomputation: bake it again). A gzipped file must be decompressed first (`readAtmosphereTextureFile` does both).
 *
 * @example
 * ```ts
 * import { AtmosphereParameters, decodeAtmosphereTextures } from '@earthkit/globe/atmosphere'
 *
 * declare const buffer: ArrayBuffer
 *
 * const data = decodeAtmosphereTextures(buffer, AtmosphereParameters.create())
 * if (typeof data === 'string') console.warn(`The file does not fit these parameters: ${data}`)
 * ```
 */
export const decodeAtmosphereTextures = (buffer: ArrayBuffer, parameters: AtmosphereParameters): AtmosphereTextureData | AtmosphereTextureFileProblem => {
  const read = readFileHeader(buffer)

  if (read === null) return 'format'

  const { predicted, headerLength, header } = read
  const { key, transmittance, irradiance, scattering, scatteringRowValues: rowValues } = header

  if (!isCount(transmittance) || !isCount(irradiance) || !isCount(scattering)) return 'format'

  if (predicted && !isRowLength(rowValues, scattering)) return 'format'

  if (key !== createAtmosphereCacheKey(parameters, true)) return 'parameters'

  const transmittanceOffset = align4(MAGIC_BYTES + 4 + headerLength)
  const irradianceOffset = transmittanceOffset + transmittance * 4
  const scatteringOffset = irradianceOffset + irradiance * 4

  if (scatteringOffset + scattering * 2 > buffer.byteLength) return 'format'

  // Version 2 decodes the scattering into an array of its own: the small arrays are copied out too, so the encoded bytes
  // are not kept alive with them (nor written to IndexedDB, which stores a view's whole buffer).
  const transmittanceValues = new Float32Array(buffer, transmittanceOffset, transmittance)
  const irradianceValues = new Float32Array(buffer, irradianceOffset, irradiance)

  return {
    transmittance: predicted ? transmittanceValues.slice() : transmittanceValues,
    irradiance: predicted ? irradianceValues.slice() : irradianceValues,
    scattering: predicted
      ? decodeScattering(new Uint8Array(buffer, scatteringOffset, scattering * 2), scattering, rowValues as number)
      : new Uint16Array(buffer, scatteringOffset, scattering),
    scatteringHalfFloat: true,
  }
}

/** The fields of a file's JSON header, unchecked. */
interface FileHeader {
  key?: unknown
  transmittance?: unknown
  irradiance?: unknown
  scattering?: unknown
  scatteringRowValues?: unknown
}

/** The magic's version (predicted is version 2), the header's length and its parsed JSON, or null when malformed. */
const readFileHeader = (buffer: ArrayBuffer): { predicted: boolean; headerLength: number; header: FileHeader } | null => {
  if (buffer.byteLength < MAGIC_BYTES + 4) return null

  const magic = new TextDecoder().decode(new Uint8Array(buffer, 0, MAGIC_BYTES))

  if (magic !== MAGIC && magic !== MAGIC_VERSION_1) return null

  const headerLength = new DataView(buffer).getUint32(MAGIC_BYTES, true)

  if (MAGIC_BYTES + 4 + headerLength > buffer.byteLength) return null

  try {
    const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, MAGIC_BYTES + 4, headerLength))) as FileHeader

    return { predicted: magic === MAGIC, headerLength, header }
  } catch {
    return null
  }
}

/** Whether a version 2 file's scattering row length is a count that divides the scattering into whole rows. */
const isRowLength = (rowValues: unknown, scattering: number): rowValues is number =>
  isCount(rowValues) && rowValues !== 0 && scattering % rowValues === 0 && !(scattering > 0 && rowValues > scattering)

/**
 * Whether a buffer is gzipped (a file served without `Content-Encoding`, or bytes the app read itself).
 *
 * @example
 * ```ts
 * import { isGzipped } from '@earthkit/globe/atmosphere'
 *
 * declare const buffer: ArrayBuffer
 *
 * const needsDecompressing = isGzipped(buffer)
 * ```
 */
export const isGzipped = (buffer: ArrayBuffer): boolean => {
  if (buffer.byteLength < 2) return false

  const bytes = new Uint8Array(buffer, 0, 2)

  return bytes[0] === GZIP_MAGIC[0] && bytes[1] === GZIP_MAGIC[1]
}

/**
 * Gzips a file for serving (`CompressionStream`), as `atmosphere.exportTextures()` does.
 *
 * @example
 * ```ts
 * import { gzipAtmosphereTextures } from '@earthkit/globe/atmosphere'
 *
 * declare const file: ArrayBuffer
 *
 * // Ready to serve as atmosphere.bin.gz.
 * const gzipped = await gzipAtmosphereTextures(file)
 * ```
 */
export const gzipAtmosphereTextures = (buffer: ArrayBuffer): Promise<ArrayBuffer> => {
  if (typeof CompressionStream === 'undefined') {
    return Promise.reject(new Error('gzipAtmosphereTextures needs CompressionStream: export the textures on a current browser.'))
  }

  return new Response(new Blob([buffer]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
}

/**
 * `decodeAtmosphereTextures` for a file as fetched: decompressed first when gzipped (`DecompressionStream`). A server
 * that sends it with `Content-Encoding: gzip` has the browser decompress it instead.
 *
 * @example
 * ```ts
 * import { AtmosphereParameters, readAtmosphereTextureFile } from '@earthkit/globe/atmosphere'
 *
 * declare const url: string
 *
 * const buffer = await (await fetch(url)).arrayBuffer()
 * const data = await readAtmosphereTextureFile(buffer, AtmosphereParameters.create())
 * if (typeof data === 'string') console.warn(`Generating the textures instead: ${data}`)
 * ```
 */
export const readAtmosphereTextureFile = async (
  buffer: ArrayBuffer,
  parameters: AtmosphereParameters,
): Promise<AtmosphereTextureData | AtmosphereTextureFileProblem> => {
  if (!isGzipped(buffer)) return decodeAtmosphereTextures(buffer, parameters)

  if (typeof DecompressionStream === 'undefined') return 'decompression'

  let decompressed: ArrayBuffer

  try {
    decompressed = await new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
  } catch {
    return 'format'
  }

  return decodeAtmosphereTextures(decompressed, parameters)
}

/** Values per row of the scattering texture (RGBA texels), or all of them when the sizes do not match the data. */
const scatteringRowValues = (parameters: AtmosphereParameters, count: number): number => {
  const rowValues = parameters.getScatteringTextureSizeTexels().x * 4

  return rowValues > 0 && count % rowValues === 0 ? rowValues : Math.max(count, 1)
}

/**
 * Writes each half float's bits as their difference (modulo 2¹⁶) from a prediction from the same channel's neighbours
 * (left + up - up-left, as PNG's and lossless JPEG's gradient), then all the low bytes and all the high bytes: smooth
 * data becomes small numbers in long runs, which gzip packs well. `decodeScattering` undoes it exactly. Internal: exported
 * for the tests.
 *
 * @internal
 */
export const encodeScattering = (values: Uint16Array, rowValues: number, target: Uint8Array): void => {
  const count = values.length

  for (let index = 0; index < count; index++) {
    const column = index % rowValues
    const left = column >= 4 ? values[index - 4]! : 0
    const up = index >= rowValues ? values[index - rowValues]! : 0
    const upLeft = column >= 4 && index >= rowValues ? values[index - rowValues - 4]! : 0
    const residual = (values[index]! - (left + up - upLeft)) & 0xffff

    target[index] = residual & 0xff
    target[count + index] = residual >>> 8
  }
}

/**
 * The half floats `encodeScattering` wrote. About 20 ms for the default 4 million values on a desktop.
 *
 * @internal
 */
export const decodeScattering = (bytes: Uint8Array, count: number, rowValues: number): Uint16Array => {
  const values = new Uint16Array(count)

  // The first row: from the left only. Stores wrap modulo 2¹⁶, as the encoder's residuals did.
  for (let index = 0; index < rowValues; index++) values[index] = bytes[index]! + (bytes[count + index]! << 8) + (index >= 4 ? values[index - 4]! : 0)

  for (let row = rowValues; row < count; row += rowValues) {
    // The first texel of a row: from above only.
    for (let index = row; index < row + 4; index++) values[index] = bytes[index]! + (bytes[count + index]! << 8) + values[index - rowValues]!

    const end = row + rowValues

    for (let index = row + 4; index < end; index++) {
      values[index] = bytes[index]! + (bytes[count + index]! << 8) + values[index - 4]! + values[index - rowValues]! - values[index - rowValues - 4]!
    }
  }

  return values
}

const isCount = (value: unknown): value is number => {
  return Number.isInteger(value) && (value as number) >= 0
}

const align4 = (byteOffset: number): number => {
  return (byteOffset + 3) & ~3
}

const toHalfFloats = (values: Float32Array): Uint16Array => {
  const result = new Uint16Array(values.length)

  for (let index = 0; index < values.length; index++) result[index] = DataUtils.toHalfFloat(values[index]!)

  return result
}
