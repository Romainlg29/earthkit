import type { PluginContext } from '@earthkit/globe'
import { PerspectiveCamera, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { CloudCoverageMap, cloudSunOcclusion, Clouds, meanClampedCoverage, weatherCoverageMean } from '../src/index.js'

interface FakeAtmosphere {
  sunOcclusion: number
  overcastTopMeters: number
  sunDirectionECEF: Vector3
}

function install(clouds: Clouds, atmosphere: FakeAtmosphere): { update: () => void; dispose: () => void } {
  let update = (): void => {}
  let dispose = (): void => {}
  // On the ground at the equator, under the clouds.
  const camera = new PerspectiveCamera()
  camera.position.set(6_378_237, 0, 0)
  const context = {
    earth: { requestFrame: () => {}, atmosphere },
    apiVersion: 1,
    registerSunShadow: () => () => {},
    registerSkyLayer: () => () => {},
    trackLoading: () => {},
    registerRenderPass: () => () => {},
    onUpdate: (callback: (frame: { deltaSeconds: number; morph: number; camera: PerspectiveCamera }) => boolean) =>
      void (update = () => void callback({ deltaSeconds: 0, morph: 0, camera })),
    onDispose: (callback: () => void) => void (dispose = callback),
  } as unknown as PluginContext
  clouds.install(context)
  return { update: () => update(), dispose: () => dispose() }
}

describe('Clouds overcast', () => {
  it('hides their cover of the sky, less what thin clouds let through', () => {
    expect(cloudSunOcclusion(0, 1)).toBe(0)
    expect(cloudSunOcclusion(0.6, 1)).toBeCloseTo(0.6, 3)
    expect(cloudSunOcclusion(1, 0.02)).toBeLessThan(0.5)
    expect(cloudSunOcclusion(2, 1)).toBeCloseTo(1, 3)
  })

  it('sets the atmosphere from the clouds while installed, and puts it back on uninstall', () => {
    const atmosphere: FakeAtmosphere = { sunOcclusion: 0.4, overcastTopMeters: 6000, sunDirectionECEF: new Vector3(1, 0, 0) }
    const clouds = new Clouds({ coverage: 0.7, altitudeMeters: 1500, thicknessMeters: 2500 })
    const { update, dispose } = install(clouds, atmosphere)
    update()
    expect(atmosphere.sunOcclusion).toBeCloseTo(0.7, 3)
    expect(atmosphere.overcastTopMeters).toBe(4000)
    clouds.setSettings({ coverage: 0.2 })
    update()
    expect(atmosphere.sunOcclusion).toBeCloseTo(0.2, 3)
    clouds.setSettings({ ...clouds.settings, overcast: false })
    update()
    expect(atmosphere.sunOcclusion).toBe(0.4)
    expect(atmosphere.overcastTopMeters).toBe(6000)
    clouds.setSettings({ ...clouds.settings, overcast: true })
    update()
    expect(atmosphere.sunOcclusion).toBeCloseTo(0.2, 3)
    dispose()
    expect(atmosphere.sunOcclusion).toBe(0.4)
    expect(atmosphere.overcastTopMeters).toBe(6000)
  })
})

class GridMap extends CloudCoverageMap {
  constructor() {
    super({ url: 'https://example.com/cover.png' })
    // Two columns, two rows: overcast in the north-west, clear elsewhere.
    this.coverageSamples = new Uint8Array([255, 0, 0, 0])
    this.coverageSampleWidth = 2
    this.coverageSampleHeight = 2
  }
}

describe('coverage map on the CPU', () => {
  it('reads the cover at a place, wrapping in longitude', () => {
    const map = new GridMap()
    expect(map.coverageAt(45, -90)).toBeCloseTo(1, 6)
    expect(map.coverageAt(45, 90)).toBeCloseTo(0, 6)
    expect(map.coverageAt(-45, -90)).toBeCloseTo(0, 6)
    // Halfway between the two columns across the antimeridian.
    expect(map.coverageAt(45, 180)).toBeCloseTo(0.5, 6)
    expect(new CloudCoverageMap({ url: 'https://example.com/cover.png' }).coverageAt(0, 0)).toBeNull()
  })
})

describe('procedural weather coverage', () => {
  it('solves the weather mean so that the clamped local coverage averages the coverage asked for', () => {
    for (const coverage of [0.05, 0.1, 0.35, 0.5, 0.8, 0.95]) {
      expect(meanClampedCoverage(weatherCoverageMean(coverage))).toBeCloseTo(coverage, 4)
    }
    // Clear skies need a mean below the coverage (the clamp at 0 adds cloud), overcast ones above it.
    expect(weatherCoverageMean(0.1)).toBeLessThan(0.1)
    expect(weatherCoverageMean(0.9)).toBeGreaterThan(0.9)
    expect(weatherCoverageMean(0.5)).toBeCloseTo(0.5, 4)
  })
})
