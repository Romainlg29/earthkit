import { PerspectiveCamera } from 'three'
import { Fn, vec3, vec4 } from 'three/tsl'
import { describe, expect, it } from 'vitest'

import { getIlluminancePerVertex } from '../src/atmosphere/AtmosphereLight.js'
import { AtmosphereContext, AtmosphereParameters } from '../src/atmosphere/index.js'
import { generateFragmentShader } from './helpers/generateFragmentShader.js'

const lookups = (shader: string): number => shader.match(/\btexture(SampleLevel|Load)\(/g)?.length ?? 0

describe('AtmosphereLight, per vertex', () => {
  it('leaves no transmittance or irradiance lookup in the fragment shader', () => {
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
        const { sun, moon, skyFacingUp, upAndAltitude } = getIlluminancePerVertex(context, positionKilometers, 'test')
        const sky = context.getSkyIlluminanceOnNormal(skyFacingUp, upAndAltitude.xyz.normalize(), normal)

        return vec4(sun.add(sky).add(moon).mul(upAndAltitude.w), 1)
      })(),
    )

    expect(lookups(perPixel)).toBeGreaterThanOrEqual(4)
    expect(lookups(perVertex)).toBe(0)
    expect(perVertex).toContain('v_atmosphereSkytest')
    expect(perVertex).toContain('exp2')
  })
})
