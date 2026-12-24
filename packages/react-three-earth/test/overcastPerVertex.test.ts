import { PerspectiveCamera } from 'three'
import { float, Fn, vec3, vec4 } from 'three/tsl'
import { describe, expect, it } from 'vitest'

import { AtmosphereContext, AtmosphereParameters } from '../src/atmosphere/index.js'
import { generateFragmentShader } from './helpers/generateFragmentShader.js'

describe('AtmosphereContext.getAerialPerspective, under an overcast', () => {
  it('looks the deck light over the camera up per vertex, not per pixel', () => {
    const context = new AtmosphereContext(AtmosphereParameters.create())
    const shaderFor = (camera: ReturnType<AtmosphereContext['createCameraNodes']>): string => {
      const shaded = Fn(() => {
        const air = context.getAerialPerspective(camera, vec3(0, 0, 1), float(3))

        return vec4(air.radiance.add(air.transmittance), 1)
      })()

      return generateFragmentShader(shaded)
    }
    const camera = context.createCameraNodes(new PerspectiveCamera())
    const { overcastRadiance: _perVertex, ...pointNodes } = camera
    const perVertex = shaderFor(camera)
    const perPixel = shaderFor(pointNodes)

    // The lookup is about a fifth of the pixel's shader.
    expect(perVertex.length).toBeLessThan(perPixel.length * 0.85)
  })
})
