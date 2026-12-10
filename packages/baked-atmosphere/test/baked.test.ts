import { readFileSync } from 'node:fs'

import { AtmosphereParameters, readAtmosphereTextureFile } from '@earthkit/globe/atmosphere'
import { describe, expect, it } from 'vitest'

import { bakedAtmosphereTexturesUrl } from '../src/index.js'

describe('baked atmosphere textures', () => {
  it('match the default parameters and ATMOSPHERE_PRECOMPUTE_VERSION (bake again with scripts/bake.mjs when this fails)', async () => {
    const bytes = readFileSync(new URL('../atmosphere.bin.gz', import.meta.url))
    const file = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    const data = await readAtmosphereTextureFile(file, new AtmosphereParameters())
    if (typeof data === 'string') {
      throw new TypeError(
        `atmosphere.bin.gz no longer loads (${data}): ATMOSPHERE_PRECOMPUTE_VERSION or the default parameters changed. Start the playground (pnpm dev) and run xvfb-run -a node packages/baked-atmosphere/scripts/bake.mjs.`,
      )
    }
    const size = new AtmosphereParameters().getScatteringTextureSizeTexels()
    expect(data.scattering.length).toBe(size.x * size.y * size.z * 4)
    // A real sky: no NaN, and light in the scattering.
    expect(data.transmittance.every(Number.isFinite)).toBe(true)
    expect(data.transmittance.some(value => value > 0.5)).toBe(true)
    expect(Array.from(data.scattering).some(word => word !== 0)).toBe(true)
  })

  it('points at the file next to the package', () => {
    expect(bakedAtmosphereTexturesUrl.pathname.endsWith('/atmosphere.bin.gz')).toBe(true)
  })
})
