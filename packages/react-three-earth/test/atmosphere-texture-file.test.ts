import { describe, expect, it } from 'vitest'
import { DataUtils } from 'three'

import { AtmosphereParameters } from '../src/atmosphere/AtmosphereParameters.js'
import type { AtmosphereTextureData } from '../src/atmosphere/AtmosphereTextureCache.js'
import { decodeAtmosphereTextures, encodeAtmosphereTextures } from '../src/atmosphere/AtmosphereTextureFile.js'

function sampleData(halfFloat: boolean): AtmosphereTextureData {
  const transmittance = Float32Array.from({ length: 12 }, (_, index) => index / 12)
  const irradiance = Float32Array.from({ length: 8 }, (_, index) => index * 0.5)
  const values = Array.from({ length: 16 }, (_, index) => index * 0.25)
  const scattering = halfFloat ? Uint16Array.from(values, value => DataUtils.toHalfFloat(value)) : Float32Array.from(values)
  return { transmittance, irradiance, scattering, scatteringHalfFloat: halfFloat }
}

describe('atmosphere texture files', () => {
  it('round-trips the textures, with the scattering in half floats', () => {
    const parameters = new AtmosphereParameters()
    for (const halfFloat of [true, false]) {
      const data = sampleData(halfFloat)
      const decoded = decodeAtmosphereTextures(encodeAtmosphereTextures(data, parameters), parameters)
      if (typeof decoded === 'string') throw new Error(decoded)
      expect(Array.from(decoded.transmittance)).toEqual(Array.from(data.transmittance))
      expect(Array.from(decoded.irradiance)).toEqual(Array.from(data.irradiance))
      expect(decoded.scatteringHalfFloat).toBe(true)
      expect(Array.from(decoded.scattering, word => DataUtils.fromHalfFloat(word))).toEqual(Array.from({ length: 16 }, (_, index) => index * 0.25))
    }
  })

  it('refuses other parameters and other files', () => {
    const parameters = new AtmosphereParameters()
    const file = encodeAtmosphereTextures(sampleData(true), parameters)
    const other = new AtmosphereParameters()
    other.groundAlbedo.set(0.3, 0.3, 0.3)
    expect(decodeAtmosphereTextures(file, other)).toBe('parameters')
    expect(decodeAtmosphereTextures(new ArrayBuffer(4), parameters)).toBe('format')
    expect(decodeAtmosphereTextures(new TextEncoder().encode('not a texture file at all').buffer, parameters)).toBe('format')
    expect(decodeAtmosphereTextures(file.slice(0, file.byteLength - 8), parameters)).toBe('format')
  })
})
