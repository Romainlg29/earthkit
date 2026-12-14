import { Group, PerspectiveCamera } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { vi } from 'vitest'

import type { SeaStateOptions } from '../../src/waves/spectrum.js'
import { WaveSurface } from '../../src/waves/WaveSurface.js'

export const openOcean: SeaStateOptions = {
  windSpeedMetersPerSecond: 10,
  windDirectionDegrees: 270,
  fetchKilometers: 300,
  temperatureCelsius: 15,
  salinityPartsPerThousand: 35,
}

export const webgpu = (extra: object = {}) => ({ backend: { isWebGPUBackend: true }, compute: vi.fn(), ...extra }) as unknown as WebGPURenderer

/** A surface laid under a camera `heightMeters` over the sea at longitude 0, latitude 0, on the GPU path. */
export const laidSurface = (heightMeters: number, renderer: WebGPURenderer = webgpu()): WaveSurface => {
  const surface = new WaveSurface()

  surface.setSeaState(openOcean)
  const earth = new Group()

  earth.updateMatrixWorld()
  const camera = new PerspectiveCamera()

  camera.position.set(6378137 + heightMeters, 0, 0)
  camera.updateMatrixWorld()
  surface.update(0.016, camera, earth, renderer)

  return surface
}

export const shade = () => ({ color: undefined as never, roughness: undefined as never })
