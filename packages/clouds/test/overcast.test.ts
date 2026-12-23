import type { PluginContext } from '@earthkit/globe/plugin'
import type { CloudsOnScreen } from '../src/cloudsOnScreen.js'
import { PerspectiveCamera, Vector3 } from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  CIRRUS_OPTICAL_DEPTH_SHARE,
  CloudCoverageMap,
  cloudNearFade,
  cloudSunOcclusion,
  Clouds,
  meanClampedCoverage,
  weatherCoverageMean,
} from '../src/index.js'

const compilations = vi.hoisted(() => ({ pending: 0 }))

vi.mock('@earthkit/globe/rendering', async importOriginal => ({
  ...(await importOriginal<object>()),
  backgroundCompilationsPending: () => compilations.pending,
}))

interface FakeAtmosphere {
  sunOcclusion: number
  overcastTopMeters: number
  drawnCloudShare?: number
  sunDirectionECEF: Vector3
}

interface Registrations {
  passes: Map<string, number>
  skyLayers: string[]
}

const install = (
  clouds: Clouds,
  atmosphere: FakeAtmosphere,
  {
    earth = { requestFrame: () => {}, atmosphere, date: new Date(0) },
    camera = groundCamera(),
    registrations = { passes: new Map(), skyLayers: [] } as Registrations,
  } = {},
): { update: () => void; dispose: () => void } => {
  let update = (): void => {}
  let dispose = (): void => {}
  const context = {
    earth,
    apiVersion: 1,
    registerSunShadow: () => () => {},
    registerSkyLayer: ({ name }: { name: string }) => {
      registrations.skyLayers.push(name)

      return () => registrations.skyLayers.splice(registrations.skyLayers.indexOf(name), 1)
    },
    trackLoading: () => {},
    registerRenderPass: ({ name, order }: { name: string; order: number }) => {
      registrations.passes.set(name, order)

      return () => registrations.passes.delete(name)
    },
    onUpdate: (callback: (frame: { deltaSeconds: number; morph: number; camera: PerspectiveCamera }) => boolean) =>
      void (update = () => void callback({ deltaSeconds: 0, morph: 0, camera })),
    onDispose: (callback: () => void) => void (dispose = callback),
  } as unknown as PluginContext

  clouds.install(context)

  return { update: () => update(), dispose: () => dispose() }
}

/** On the ground at the equator, under the clouds. */
const groundCamera = (): PerspectiveCamera => {
  const camera = new PerspectiveCamera()

  camera.position.set(6_378_237, 0, 0)

  return camera
}

describe('Clouds install', () => {
  it('lets an effect that outlives the clouds shine through once they are gone', () => {
    const clouds = new Clouds()
    const { installed } = (clouds as unknown as { shading: { installed: { value: number } } }).shading

    expect(installed.value).toBe(0)
    const { dispose } = install(clouds, { sunOcclusion: 0, overcastTopMeters: 0, sunDirectionECEF: new Vector3(1, 0, 0) })

    expect(installed.value).toBe(1)
    dispose()
    expect(installed.value).toBe(0)
  })
})

describe('Clouds overcast', () => {
  it('hides their cover of the sky, less what thin clouds let through', () => {
    expect(cloudSunOcclusion(0, 1)).toBe(0)
    expect(cloudSunOcclusion(0.6, 1)).toBeCloseTo(0.6, 3)
    expect(cloudSunOcclusion(1, 0.02)).toBeLessThan(0.5)
    expect(cloudSunOcclusion(2, 1)).toBeCloseTo(1, 3)
  })

  it('sets the atmosphere from the clouds while installed, and puts it back on uninstall', () => {
    const atmosphere: FakeAtmosphere = { sunOcclusion: 0.4, overcastTopMeters: 6000, drawnCloudShare: 0.25, sunDirectionECEF: new Vector3(1, 0, 0) }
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
    expect(atmosphere.drawnCloudShare).toBe(0.25)
    clouds.setSettings({ ...clouds.settings, overcast: true })
    update()
    expect(atmosphere.sunOcclusion).toBeCloseTo(0.2, 3)
    dispose()
    expect(atmosphere.sunOcclusion).toBe(0.4)
    expect(atmosphere.overcastTopMeters).toBe(6000)
    expect(atmosphere.drawnCloudShare).toBe(0.25)
  })
})

const atmosphereUnder = (): FakeAtmosphere => ({ sunOcclusion: 0, overcastTopMeters: 8000, drawnCloudShare: 0, sunDirectionECEF: new Vector3(1, 0, 0) })
/** As a build whose low-resolution pass is ready. */
const compile = (clouds: Clouds): void => (clouds as unknown as { onScreen: CloudsOnScreen }).onScreen.built(null)

describe('the drawn share of the clouds', () => {
  afterEach(() => void (compilations.pending = 0))

  it('is none while the clouds compile, all of them once drawn, and none again after an uninstall', () => {
    const atmosphere = atmosphereUnder()
    const clouds = new Clouds({ coverage: 0.7, altitudeMeters: 3000, quality: 'high' })
    const first = install(clouds, atmosphere)

    first.update()
    expect(atmosphere.sunOcclusion).toBeCloseTo(0.7, 3)
    expect(atmosphere.drawnCloudShare).toBe(0)
    compile(clouds)
    // The frame's output, with the clouds in it, still compiles: the one before it shows.
    compilations.pending = 1
    first.update()
    expect(atmosphere.drawnCloudShare).toBe(0)
    compilations.pending = 0
    first.update()
    expect(atmosphere.drawnCloudShare).toBeCloseTo(1, 6)
    first.dispose()
    install(clouds, atmosphere).update()
    expect(atmosphere.drawnCloudShare).toBe(0)
  })

  it('is none again when rain has the pass registered again, until that build shows', () => {
    const atmosphere = atmosphereUnder()
    const clouds = new Clouds({ coverage: 0.9, altitudeMeters: 3000, quality: 'high' })
    const { update } = install(clouds, atmosphere)

    compile(clouds)
    update()
    expect(atmosphere.drawnCloudShare).toBeCloseTo(1, 6)
    clouds.setSettings({ ...clouds.settings, showerVisibilityMeters: 2000 })
    update()
    expect(atmosphere.drawnCloudShare).toBe(0)
    compile(clouds)
    update()
    expect(atmosphere.drawnCloudShare).toBeCloseTo(1, 6)
  })

  it('follows a flat sheet as it fades near the camera, and stays whole for the volume', () => {
    const atmosphere = atmosphereUnder()
    const clouds = new Clouds({ coverage: 0.9, altitudeMeters: 800, quality: 'high' })
    const { update } = install(clouds, atmosphere)

    compile(clouds)
    update()
    expect(atmosphere.drawnCloudShare).toBeCloseTo(cloudNearFade(700), 3)
    clouds.setSettings({ ...clouds.settings, altitudeMeters: 200 })
    update()
    expect(atmosphere.drawnCloudShare).toBeCloseTo(0, 6)
    ;(clouds as unknown as { shading: { volumeRangeKilometers: { value: number } } }).shading.volumeRangeKilometers.value = 50
    update()
    expect(atmosphere.drawnCloudShare).toBeCloseTo(1, 6)
  })

  it('leaves the sky the cover of the layer that does not show, of two', () => {
    const atmosphere = atmosphereUnder()
    const faded = new Clouds({ name: 'low', coverage: 0.5, altitudeMeters: 200, quality: 'high' })
    const drawn = new Clouds({ name: 'above', coverage: 0.6, altitudeMeters: 5000, quality: 'high' })
    const updates = [faded, drawn].map(layer => install(layer, atmosphere).update)

    compile(faded)
    compile(drawn)
    for (const update of updates) update()

    expect(atmosphere.sunOcclusion).toBeCloseTo(0.8, 3)
    expect(atmosphere.sunOcclusion * (1 - (atmosphere.drawnCloudShare ?? 0))).toBeCloseTo(0.5, 3)
  })
})

describe('cirrus', () => {
  it('hides little of the sun, and is never volumetric', () => {
    const atmosphere: FakeAtmosphere = { sunOcclusion: 0, overcastTopMeters: 6000, sunDirectionECEF: new Vector3(1, 0, 0) }
    const cirrus = new Clouds({ cloudType: 'cirrus', coverage: 1, altitudeMeters: 9000, quality: 'ultra' })
    const { update } = install(cirrus, atmosphere)

    update()
    expect(atmosphere.sunOcclusion).toBeCloseTo(cloudSunOcclusion(1, CIRRUS_OPTICAL_DEPTH_SHARE), 3)
    expect(atmosphere.sunOcclusion).toBeLessThan(0.7)
    expect(atmosphere.sunOcclusion).toBeGreaterThan(0.3)
    expect(cirrus.inspect().volume).not.toBe('on')
  })
})

describe('stacked cloud layers', () => {
  it('share the overcast: the light both let through, up to the higher top; the last out puts it back', () => {
    const atmosphere: FakeAtmosphere = { sunOcclusion: 0.1, overcastTopMeters: 6000, sunDirectionECEF: new Vector3(1, 0, 0) }
    const earth = { requestFrame: () => {}, atmosphere, date: new Date(0) }
    const low = new Clouds({ coverage: 0.5, altitudeMeters: 1000, thicknessMeters: 1000, cloudType: 'cumulus' })
    const high = new Clouds({ name: 'high', coverage: 0.4, altitudeMeters: 6000, thicknessMeters: 1000, cloudType: 'cumulus' })
    const first = install(low, atmosphere, { earth })
    const second = install(high, atmosphere, { earth })

    first.update()
    second.update()
    expect(atmosphere.sunOcclusion).toBeCloseTo(1 - 0.5 * 0.6, 3)
    expect(atmosphere.overcastTopMeters).toBe(7000)
    second.dispose()
    first.update()
    expect(atmosphere.sunOcclusion).toBeCloseTo(0.5, 3)
    expect(atmosphere.overcastTopMeters).toBe(2000)
    first.dispose()
    expect(atmosphere.sunOcclusion).toBe(0.1)
    expect(atmosphere.overcastTopMeters).toBe(6000)
  })

  it('between two decks, only the upper one greys the sky', () => {
    const atmosphere: FakeAtmosphere = { sunOcclusion: 0, overcastTopMeters: 6000, sunDirectionECEF: new Vector3(1, 0, 0) }
    const earth = { requestFrame: () => {}, atmosphere, date: new Date(0) }
    const camera = groundCamera()

    camera.position.set(6_378_137 + 5000, 0, 0)
    const low = new Clouds({ coverage: 0.8, altitudeMeters: 1000, thicknessMeters: 300, cloudType: 'stratus' })
    const high = new Clouds({ name: 'cirrus', coverage: 1, altitudeMeters: 9000, thicknessMeters: 0, cloudType: 'cirrus' })
    const first = install(low, atmosphere, { earth, camera })
    const second = install(high, atmosphere, { earth, camera })

    first.update()
    second.update()
    expect(atmosphere.sunOcclusion).toBeCloseTo(cloudSunOcclusion(1, CIRRUS_OPTICAL_DEPTH_SHARE), 3)
    expect(atmosphere.overcastTopMeters).toBe(9800) // cirrus is drawn 800 m thick
    // Disposed in install order, the second puts back the values from before.
    first.dispose()
    second.update()
    second.dispose()
    expect(atmosphere.sunOcclusion).toBe(0)
    expect(atmosphere.overcastTopMeters).toBe(6000)
  })
})

describe('stacked cloud layers, failures and order', () => {
  it('leave no trace when a second layer without its own name fails to install', () => {
    const atmosphere: FakeAtmosphere = { sunOcclusion: 0, overcastTopMeters: 6000, sunDirectionECEF: new Vector3(1, 0, 0) }
    const earth = { requestFrame: () => {}, atmosphere, date: new Date(0) }
    const registrations: Registrations = { passes: new Map(), skyLayers: [] }
    const first = new Clouds()

    install(first, atmosphere, { earth, registrations })
    const passes = registrations.passes
    const failing = new Clouds()
    const strictRegistrations = { ...registrations, passes: new Map(passes) }

    expect(() =>
      install(failing, atmosphere, {
        earth,
        registrations: Object.assign(strictRegistrations, {
          passes: Object.assign(strictRegistrations.passes, {
            set: () => {
              throw new Error('Render pass "clouds" is already registered.')
            },
          }),
        }),
      }),
    ).toThrow(/already registered/)
    expect(() => first.setSettings({ coverage: 0.3 })).not.toThrow()
    expect(registrations.skyLayers).toEqual(['clouds'])
  })

  it('keep their passes as the camera climbs past them (building them again stutters), and reflect the lowest in front', () => {
    const atmosphere: FakeAtmosphere = { sunOcclusion: 0, overcastTopMeters: 8000, sunDirectionECEF: new Vector3(1, 0, 0) }
    const earth = { requestFrame: () => {}, atmosphere, date: new Date(0) }
    const camera = groundCamera()
    const registrations: Registrations = { passes: new Map(), skyLayers: [] }
    const high = new Clouds({ name: 'high', altitudeMeters: 6000, thicknessMeters: 1000 })
    const low = new Clouds({ altitudeMeters: 1000, thicknessMeters: 1000 })
    const highInstalled = install(high, atmosphere, { earth, camera, registrations })
    const lowInstalled = install(low, atmosphere, { earth, camera, registrations })

    expect(registrations.skyLayers).toEqual(['clouds', 'high'])
    const register = vi.spyOn(registrations.passes, 'set')

    for (const heightMeters of [0, 1500, 3900, 6500, 20_000, 2000]) {
      camera.position.set(6_378_137 + heightMeters, 0, 0)
      highInstalled.update()
      lowInstalled.update()
    }

    expect(register).not.toHaveBeenCalled()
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

class ObservableClouds extends Clouds {
  get settling(): number {
    return this.settleFrames
  }

  set settling(frames: number) {
    this.settleFrames = frames
  }
}

describe('Clouds.setSettings with the same settings', () => {
  it('leaves the settling frames and asks for no frame when the resolved state is unchanged', () => {
    const atmosphere: FakeAtmosphere = { sunOcclusion: 0, overcastTopMeters: 0, sunDirectionECEF: new Vector3(1, 0, 0) }
    let frames = 0
    const clouds = new ObservableClouds({ coverage: 0.4 })

    install(clouds, atmosphere, { earth: { requestFrame: () => void frames++, atmosphere, date: new Date(0) } })
    // The constructor's settings were applied.
    expect(clouds.settling).toBeGreaterThan(0)
    clouds.settling = 0
    frames = 0
    clouds.setSettings({ ...clouds.settings })
    clouds.setSettings({ coverage: 0.4 })
    expect(clouds.settling).toBe(0)
    expect(frames).toBe(0)
    // A change still applies.
    clouds.setSettings({ coverage: 0.6 })
    expect(clouds.settling).toBeGreaterThan(0)
    expect(frames).toBeGreaterThan(0)
    expect(clouds.state.coverage).toBe(0.6)
  })

  it('still applies the first settings and keeps the settings as given', () => {
    const clouds = new ObservableClouds()

    expect(clouds.settling).toBeGreaterThan(0)
    clouds.setSettings({ coverage: 0.5 })
    expect(clouds.settings).toEqual({ coverage: 0.5 })
  })
})

describe('rain shafts', () => {
  it('build into the pass once, the first time it rains, and come and go by a uniform after', () => {
    const atmosphere: FakeAtmosphere = { sunOcclusion: 0, overcastTopMeters: 0, sunDirectionECEF: new Vector3(1, 0, 0) }
    const passes = new Map<string, number>()
    let registered = 0
    const set = passes.set.bind(passes)

    passes.set = (name, order) => {
      registered++

      return set(name, order)
    }
    const clouds = new Clouds({ coverage: 0.7 })

    install(clouds, atmosphere, { registrations: { passes, skyLayers: [] } })
    expect(registered).toBe(1)
    clouds.setSettings({ coverage: 0.7, showerVisibilityMeters: 2000 })
    expect(registered).toBe(2)
    clouds.setSettings({ coverage: 0.7 })
    clouds.setSettings({ coverage: 0.7, showerVisibilityMeters: 500 })
    expect(registered).toBe(2)
    expect(() => clouds.setSettings({ showerVisibilityMeters: 0 })).toThrow(/showerVisibilityMeters must be 10 or more \(Infinity for no rain shafts\)/)
  })
})

describe('rain shafts, before install and on reinstall', () => {
  it('register once at install when the clouds rain from the start, once on reinstall, never again for rain', () => {
    const atmosphere: FakeAtmosphere = { sunOcclusion: 0, overcastTopMeters: 0, sunDirectionECEF: new Vector3(1, 0, 0) }
    const passes = new Map<string, number>()
    let registered = 0
    const set = passes.set.bind(passes)

    passes.set = (name, order) => {
      registered++

      return set(name, order)
    }
    const clouds = new Clouds({ coverage: 0.7, showerVisibilityMeters: 2000 })
    const { dispose } = install(clouds, atmosphere, { registrations: { passes, skyLayers: [] } })

    clouds.setSettings({ coverage: 0.7, showerVisibilityMeters: 800 })
    expect(registered).toBe(1)
    dispose()
    clouds.setSettings({ coverage: 0.7 })
    install(clouds, atmosphere, { registrations: { passes, skyLayers: [] } })
    clouds.setSettings({ coverage: 0.7, showerVisibilityMeters: 800 })
    expect(registered).toBe(2)
  })
})
