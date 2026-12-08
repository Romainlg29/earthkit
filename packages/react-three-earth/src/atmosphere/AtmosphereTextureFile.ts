import { DataUtils } from 'three'

import type { AtmosphereParameters } from './AtmosphereParameters.js'
import { createAtmosphereCacheKey, type AtmosphereTextureData } from './AtmosphereTextureCache.js'

/** The first bytes of an atmosphere texture file ("EKATMOS" and the format's version). */
const MAGIC = 'EKATMOS1'
const MAGIC_BYTES = MAGIC.length

/**
 * Packs generated lookup textures into one binary file that `AtmosphereOptions.precomputedTextures` loads, so a first
 * visit skips their generation. The scattering is stored in half floats (8 MB with the default sizes, plus 260 KB for
 * the rest), whatever the GPU generated. The file holds the parameters' key: it only loads for the same parameters
 * and the same version of the precomputation. Get the textures with `atmosphere.exportTextures()`.
 */
export function encodeAtmosphereTextures(data: AtmosphereTextureData, parameters: AtmosphereParameters): ArrayBuffer {
  const scattering = data.scatteringHalfFloat ? (data.scattering as Uint16Array) : toHalfFloats(data.scattering as Float32Array)
  const header = new TextEncoder().encode(
    JSON.stringify({
      key: createAtmosphereCacheKey(parameters, true),
      transmittance: data.transmittance.length,
      irradiance: data.irradiance.length,
      scattering: scattering.length,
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
  new Uint16Array(buffer, scatteringOffset, scattering.length).set(scattering)
  return buffer
}

/** Why `decodeAtmosphereTextures` could not use a file. */
export type AtmosphereTextureFileProblem = 'format' | 'parameters'

/**
 * The lookup textures of a file `encodeAtmosphereTextures` wrote, or why it cannot serve these parameters: `'format'`
 * (not such a file, or a truncated one) or `'parameters'` (made for other parameters, or by another version of the
 * precomputation: bake it again).
 */
export function decodeAtmosphereTextures(buffer: ArrayBuffer, parameters: AtmosphereParameters): AtmosphereTextureData | AtmosphereTextureFileProblem {
  if (buffer.byteLength < MAGIC_BYTES + 4) return 'format'
  if (new TextDecoder().decode(new Uint8Array(buffer, 0, MAGIC_BYTES)) !== MAGIC) return 'format'
  const headerLength = new DataView(buffer).getUint32(MAGIC_BYTES, true)
  if (MAGIC_BYTES + 4 + headerLength > buffer.byteLength) return 'format'
  let header: { key?: unknown; transmittance?: unknown; irradiance?: unknown; scattering?: unknown }
  try {
    header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, MAGIC_BYTES + 4, headerLength))) as typeof header
  } catch {
    return 'format'
  }
  const { key, transmittance, irradiance, scattering } = header
  if (!isCount(transmittance) || !isCount(irradiance) || !isCount(scattering)) return 'format'
  if (key !== createAtmosphereCacheKey(parameters, true)) return 'parameters'
  const transmittanceOffset = align4(MAGIC_BYTES + 4 + headerLength)
  const irradianceOffset = transmittanceOffset + transmittance * 4
  const scatteringOffset = irradianceOffset + irradiance * 4
  if (scatteringOffset + scattering * 2 > buffer.byteLength) return 'format'
  return {
    transmittance: new Float32Array(buffer, transmittanceOffset, transmittance),
    irradiance: new Float32Array(buffer, irradianceOffset, irradiance),
    scattering: new Uint16Array(buffer, scatteringOffset, scattering),
    scatteringHalfFloat: true,
  }
}

function isCount(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0
}

function align4(byteOffset: number): number {
  return (byteOffset + 3) & ~3
}

function toHalfFloats(values: Float32Array): Uint16Array {
  const result = new Uint16Array(values.length)
  for (let index = 0; index < values.length; index++) result[index] = DataUtils.toHalfFloat(values[index]!)
  return result
}
