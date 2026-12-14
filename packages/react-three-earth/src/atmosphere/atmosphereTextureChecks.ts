import { HalfFloatType, type RenderTarget, type RenderTarget3D } from 'three'
import type { Renderer } from 'three/webgpu'

import type { AtmosphereTextureData } from './AtmosphereTextureCache.js'

/** The lookup textures' render targets. */
export interface LookupTargets {
  transmittance: RenderTarget
  irradiance: RenderTarget
  scattering: RenderTarget3D
}

/**
 * Whether texture data fits the targets' sizes, with arrays of the right types (half floats copy into a 32-bit target
 * as well: the passes read texels, unfiltered).
 *
 * @internal
 */
export const fitsTargets = (data: AtmosphereTextureData, targets: LookupTargets): boolean => {
  const texels = (target: RenderTarget, depth = 1) => target.width * target.height * depth * 4

  return (
    data.scattering instanceof (data.scatteringHalfFloat ? Uint16Array : Float32Array) &&
    data.transmittance instanceof Float32Array &&
    data.irradiance instanceof Float32Array &&
    data.transmittance.length === texels(targets.transmittance) &&
    data.irradiance.length === texels(targets.irradiance) &&
    data.scattering.length === texels(targets.scattering, targets.scattering.depth)
  )
}

/**
 * `AtmosphereTextures.readBack`: the lookup textures read back from the GPU, RGBA, rows in WebGPU's order.
 *
 * @internal
 */
export const readLookupTargets = async (renderer: Renderer, targets: LookupTargets): Promise<AtmosphereTextureData> => {
  // The WebGL backend stores render targets upside down (its texture lookups flip them back), while
  // data textures are not flipped: rows are put in WebGPU's order, which the cached data uses.
  const flipRows = (renderer.backend as { isWebGLBackend?: boolean }).isWebGLBackend === true
  const read = async (target: RenderTarget, slice = 0) => {
    const data = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height, 0, slice)) as Float32Array | Uint16Array

    return flipRows ? reverseRows(data, target.width * 4) : data
  }
  const transmittance = await read(targets.transmittance)
  const irradiance = await read(targets.irradiance)
  const target = targets.scattering
  const sliceLength = target.width * target.height * 4
  const halfFloat = target.texture.type === HalfFloatType
  const scattering = halfFloat ? new Uint16Array(sliceLength * target.depth) : new Float32Array(sliceLength * target.depth)

  for (let slice = 0; slice < target.depth; slice++) {
    const data = await read(target, slice)

    if (data.length !== sliceLength) throw new Error(`Atmosphere: read ${data.length} values from a scattering slice, expected ${sliceLength}.`)

    scattering.set(data, slice * sliceLength)
  }

  if (!(transmittance instanceof Float32Array) || !(irradiance instanceof Float32Array) || !(scattering instanceof (halfFloat ? Uint16Array : Float32Array))) {
    throw new Error('Atmosphere: lookup textures read back with unexpected types.')
  }

  return { transmittance, irradiance, scattering, scatteringHalfFloat: halfFloat }
}

/**
 * A copy of row-major data with its rows in reverse order.
 *
 * @internal
 */
export const reverseRows = <Data extends Float32Array | Uint16Array>(data: Data, rowLength: number): Data => {
  const result = data.slice() as Data
  const rows = data.length / rowLength

  for (let row = 0; row < rows; row++) result.set(data.subarray(row * rowLength, (row + 1) * rowLength), (rows - 1 - row) * rowLength)

  return result
}

/**
 * Whether read-back textures can be right: every value finite, transmittance within [0, 1] and reaching
 * 1 somewhere (rays that leave the atmosphere at once), irradiance and scattering not negative, and
 * scattering not all zero.
 *
 * @internal
 */
export const isPlausible = (data: AtmosphereTextureData): boolean => {
  const transmittance = data.transmittance
  let transmittanceMaximum = 0

  for (let index = 0; index < transmittance.length; index++) {
    const value = transmittance[index]!

    if (!(value >= 0 && value <= 1.001)) return false

    if (value > transmittanceMaximum) transmittanceMaximum = value
  }

  if (transmittanceMaximum < 0.999) return false

  const irradiance = data.irradiance

  for (let index = 0; index < irradiance.length; index++) {
    const value = irradiance[index]!

    if (!(value >= 0) || value === Infinity) return false
  }

  // A failed readback (WebGL 2 does not guarantee half-float reads) leaves zeros: a sky must have light.
  return data.scatteringHalfFloat ? halfFloatsPlausible(data.scattering as Uint16Array) : floatsPlausible(data.scattering as Float32Array)
}

/**
 * Half floats none negative (sign bit, -0 included), infinite or NaN (exponent bits all set), and not all zero. Two
 * at a time through a 32-bit view where aligned: millions of values, read on the main thread when a file loads.
 */
const halfFloatsPlausible = (words: Uint16Array): boolean => {
  let any = 0
  let index = 0

  if (words.byteOffset % 4 === 0) {
    const pairs = new Uint32Array(words.buffer, words.byteOffset, words.length >>> 1)

    for (let pair = 0; pair < pairs.length; pair++) {
      const value = pairs[pair]!

      if ((value & 0x80008000) !== 0 || (value & 0x7c00) === 0x7c00 || (value & 0x7c000000) === 0x7c000000) return false

      any |= value
    }

    index = pairs.length * 2
  }

  for (; index < words.length; index++) {
    const word = words[index]!

    if ((word & 0x8000) !== 0 || (word & 0x7c00) === 0x7c00) return false

    any |= word
  }

  return any !== 0
}

const floatsPlausible = (values: Float32Array): boolean => {
  let nonZero = false

  for (let index = 0; index < values.length; index++) {
    const value = values[index]!

    if (!(value >= 0) || value === Infinity) return false

    if (value > 0) nonZero = true
  }

  return nonZero
}
