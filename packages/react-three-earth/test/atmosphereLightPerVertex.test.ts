import { PerspectiveCamera } from 'three'
import { Fn, vec3, vec4 } from 'three/tsl'
import { MeshStandardNodeMaterial } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { getIlluminancePerVertex, lightWithAtmospherePerPixel } from '../src/atmosphere/AtmosphereLight.js'
import { AtmosphereContext, AtmosphereParameters } from '../src/atmosphere/index.js'
import { generateFragmentShader } from './helpers/generateFragmentShader.js'

const lookups = (shader: string): number => shader.match(/\btexture(SampleLevel|Load)\(/g)?.length ?? 0

describe('AtmosphereLight, per vertex', () => {
  it("leaves only the Moon's transmittance lookup in the fragment shader, in two varyings", () => {
    const context = new AtmosphereContext(AtmosphereParameters.create())
    const camera = context.createCameraNodes(new PerspectiveCamera())
    const positionKilometers = camera.positionKilometers.add(vec3(0, 0, 1))
    const normal = vec3(0, 0, 1)
    const perPixel = generateFragmentShader(
      Fn(() => {
        const { sun, sky, moon } = context.getSunAndSkyIlluminance(positionKilometers, normal)

        return vec4(sun.add(sky).add(moon), 1)
      })(),
    )
    const perVertex = generateFragmentShader(
      Fn(() => {
        const { sun, moon, skyFacingUp, altitudeKilometers } = getIlluminancePerVertex(context, positionKilometers, 'test')
        const sky = context.getSkyIlluminanceOnNormal(skyFacingUp, context.ellipsoidNormal(positionKilometers), normal)

        return vec4(sun.add(sky).add(moon).mul(altitudeKilometers), 1)
      })(),
    )

    const moonOnly = generateFragmentShader(vec4(context.getMoonIlluminance(positionKilometers), 1) as never)

    expect(lookups(perPixel)).toBeGreaterThanOrEqual(4)
    expect(lookups(moonOnly)).toBeLessThan(lookups(perPixel))
    expect(lookups(perVertex)).toBe(lookups(moonOnly))
    expect(perVertex).not.toContain('v_atmosphereMoon')
    expect(perVertex).toContain('v_atmosphereSkytest')
    expect(perVertex).toContain('exp2')
    expect(perVertex).not.toContain('v_atmosphereUp')
  })
})

describe('lightWithAtmospherePerPixel', () => {
  it('sets the marked material apart in the program cache key, once', () => {
    const plain = new MeshStandardNodeMaterial()
    const marked = lightWithAtmospherePerPixel(lightWithAtmospherePerPixel(new MeshStandardNodeMaterial()))

    expect(marked.customProgramCacheKey()).not.toBe(plain.customProgramCacheKey())
    expect(marked.customProgramCacheKey()).toBe(`${plain.customProgramCacheKey()}|atmosphereLightPerPixel`)
  })
})
