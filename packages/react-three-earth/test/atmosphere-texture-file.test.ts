import { describe, expect, it } from 'vitest'
import { DataUtils } from 'three'

import { AtmosphereParameters } from '../src/atmosphere/AtmosphereParameters.js'
import type { AtmosphereTextureData } from '../src/atmosphere/AtmosphereTextureCache.js'
import { decodeAtmosphereTextures, encodeAtmosphereTextures, gzipAtmosphereTextures, readAtmosphereTextureFile } from '../src/atmosphere/AtmosphereTextureFile.js'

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

  it('stores a full-size scattering texture losslessly, and gzips it to well under half', async () => {
    const parameters = new AtmosphereParameters()
    const size = parameters.getScatteringTextureSizeTexels()
    const count = size.x * size.y * size.z * 4
    // A smooth field, like the real textures, with an edge.
    const values = new Float32Array(count)
    for (let index = 0; index < count; index++) {
      const texel = index >> 2
      const x = texel % size.x
      const y = Math.floor(texel / size.x) % size.y
      values[index] = Math.exp(-x / 60) * (1 + (index & 3)) * (y < 64 ? 1 : 0.4) + 1e-3
    }
    const data: AtmosphereTextureData = { transmittance: new Float32Array(16), irradiance: new Float32Array(16), scattering: values, scatteringHalfFloat: false }
    const file = encodeAtmosphereTextures(data, parameters)
    const decoded = decodeAtmosphereTextures(file, parameters)
    if (typeof decoded === 'string') throw new Error(decoded)
    const expected = Uint16Array.from(values, value => DataUtils.toHalfFloat(value))
    expect(decoded.scattering).toEqual(expected)
    const gzipped = await gzipAtmosphereTextures(file)
    expect(gzipped.byteLength).toBeLessThan(file.byteLength / 2)
    const read = await readAtmosphereTextureFile(gzipped, parameters)
    if (typeof read === 'string') throw new Error(read)
    expect(read.scattering).toEqual(expected)
  })

  it('still reads version 1 files, and refuses a broken gzip stream', async () => {
    const parameters = new AtmosphereParameters()
    const file = encodeAtmosphereTextures(sampleData(true), parameters)
    // Version 1: the same layout with the scattering stored as is.
    const bytes = new Uint8Array(file)
    const headerLength = new DataView(file).getUint32(8, true)
    const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + headerLength))) as Record<string, unknown>
    delete header.scatteringRowValues
    const headerBytes = new TextEncoder().encode(JSON.stringify(header))
    const start = (12 + headerBytes.length + 3) & ~3
    const version1 = new Uint8Array(start + 12 * 4 + 8 * 4 + 16 * 2)
    version1.set(new TextEncoder().encode('EKATMOS1'))
    new DataView(version1.buffer).setUint32(8, headerBytes.length, true)
    version1.set(headerBytes, 12)
    const data = sampleData(true)
    new Float32Array(version1.buffer, start, 12).set(data.transmittance)
    new Float32Array(version1.buffer, start + 48, 8).set(data.irradiance)
    new Uint16Array(version1.buffer, start + 80, 16).set(data.scattering as Uint16Array)
    const decoded = decodeAtmosphereTextures(version1.buffer, parameters)
    if (typeof decoded === 'string') throw new Error(decoded)
    expect(Array.from(decoded.scattering)).toEqual(Array.from(data.scattering))
    expect(await readAtmosphereTextureFile(new Uint8Array([0x1f, 0x8b, 1, 2, 3]).buffer, parameters)).toBe('format')
  })
})
