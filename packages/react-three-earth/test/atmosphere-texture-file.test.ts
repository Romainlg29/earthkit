import { DataUtils } from 'three'
import { describe, expect, it } from 'vitest'

import { AtmosphereParameters } from '../src/atmosphere/AtmosphereParameters.js'
import type { AtmosphereTextureData } from '../src/atmosphere/AtmosphereTextureCache.js'
import {
  decodeAtmosphereTextures,
  decodeScattering,
  encodeAtmosphereTextures,
  encodeScattering,
  gzipAtmosphereTextures,
  readAtmosphereTextureFile,
} from '../src/atmosphere/AtmosphereTextureFile.js'

const sampleData = (halfFloat: boolean): AtmosphereTextureData => {
  const transmittance = Float32Array.from({ length: 12 }, (_value, index) => index / 12)
  const irradiance = Float32Array.from({ length: 8 }, (_value, index) => index * 0.5)
  const values = Array.from({ length: 16 }, (_value, index) => index * 0.25)
  const scattering = halfFloat ? Uint16Array.from(values, value => DataUtils.toHalfFloat(value)) : Float32Array.from(values)

  return { transmittance, irradiance, scattering, scatteringHalfFloat: halfFloat }
}

describe('atmosphere texture files, round trips and refused files', () => {
  it('round-trips the textures, with the scattering in half floats', () => {
    const parameters = new AtmosphereParameters()

    for (const halfFloat of [true, false]) {
      const data = sampleData(halfFloat)
      const decoded = decodeAtmosphereTextures(encodeAtmosphereTextures(data, parameters), parameters)

      if (typeof decoded === 'string') throw new Error(decoded)

      expect(Array.from(decoded.transmittance)).toEqual(Array.from(data.transmittance))
      expect(Array.from(decoded.irradiance)).toEqual(Array.from(data.irradiance))
      expect(decoded.scatteringHalfFloat).toBe(true)
      expect(Array.from(decoded.scattering, word => DataUtils.fromHalfFloat(word))).toEqual(Array.from({ length: 16 }, (_value, index) => index * 0.25))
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

describe('atmosphere texture files, full-size textures', () => {
  // Gzips a full-size texture: about 5 s on CI, over vitest's default 5 s timeout.
  it('stores a full-size scattering texture losslessly, and gzips it to well under half', { timeout: 20_000 }, async () => {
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

    const data: AtmosphereTextureData = {
      transmittance: new Float32Array(16),
      irradiance: new Float32Array(16),
      scattering: values,
      scatteringHalfFloat: false,
    }
    const file = encodeAtmosphereTextures(data, parameters)
    const decoded = decodeAtmosphereTextures(file, parameters)

    if (typeof decoded === 'string') throw new Error(decoded)

    const expected = Uint16Array.from(values, value => DataUtils.toHalfFloat(value))

    // Compared in a loop: `toEqual` takes seconds on arrays of this size
    const firstDifference = (scattering: ArrayLike<number>) => expected.findIndex((word, index) => word !== scattering[index])

    expect(decoded.scattering).toHaveLength(expected.length)
    expect(firstDifference(decoded.scattering)).toBe(-1)
    const gzipped = await gzipAtmosphereTextures(file)

    expect(gzipped.byteLength).toBeLessThan(file.byteLength / 2)
    const read = await readAtmosphereTextureFile(gzipped, parameters)

    if (typeof read === 'string') throw new Error(read)

    expect(read.scattering).toHaveLength(expected.length)
    expect(firstDifference(read.scattering)).toBe(-1)
  })
})

describe('atmosphere texture files, version 1 files and half floats', () => {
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

  it('predicts and restores any half floats exactly, for any row length', () => {
    let seed = 1
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647

    for (const rowValues of [1, 3, 4, 5, 8, 13]) {
      for (const rows of [0, 1, 2, 5]) {
        const values = Uint16Array.from({ length: rowValues * rows }, (_value, index) => (index % 7 === 0 ? 65535 : Math.floor(random() * 65536)))
        const bytes = new Uint8Array(values.length * 2)

        encodeScattering(values, rowValues, bytes)
        expect(decodeScattering(bytes, values.length, rowValues)).toEqual(values)
      }
    }
  })
})

describe('atmosphere texture files, bad headers and missing decompression', () => {
  it('refuses version 2 headers with a bad row length', () => {
    const parameters = new AtmosphereParameters()
    const file = encodeAtmosphereTextures(sampleData(true), parameters)
    const withRowValues = (rowValues: unknown): ArrayBuffer => {
      const bytes = new Uint8Array(file)
      const headerLength = new DataView(file).getUint32(8, true)
      const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + headerLength))) as Record<string, unknown>

      header.scatteringRowValues = rowValues
      // The same length, so the arrays stay where they are.
      const text = JSON.stringify(header).padEnd(headerLength, ' ')

      if (text.length !== headerLength) throw new Error('header grew')

      const copy = file.slice(0)

      new Uint8Array(copy).set(new TextEncoder().encode(text), 12)

      return copy
    }

    for (const bad of [-1, 0, 5, 32]) expect(decodeAtmosphereTextures(withRowValues(bad), parameters)).toBe('format')
  })

  it('says when this browser cannot decompress a gzipped file', async () => {
    const parameters = new AtmosphereParameters()
    const gzipped = await gzipAtmosphereTextures(encodeAtmosphereTextures(sampleData(true), parameters))
    const original = globalThis.DecompressionStream

    // @ts-expect-error: a browser without it
    delete globalThis.DecompressionStream
    try {
      expect(await readAtmosphereTextureFile(gzipped, parameters)).toBe('decompression')
    } finally {
      globalThis.DecompressionStream = original
    }
  })
})
