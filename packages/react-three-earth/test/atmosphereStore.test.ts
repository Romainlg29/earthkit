import { vec3 } from 'three/tsl'
import { describe, expect, it, vi } from 'vitest'

import { AtmosphereParameters } from '../src/atmosphere/AtmosphereParameters.js'
import { Atmosphere } from '../src/core/Atmosphere.js'
import { Earth } from '../src/core/Earth.js'
import { EarthRenderPipeline } from '../src/core/EarthRenderPipeline.js'

describe('Atmosphere.store, features and readiness', () => {
  it('mirrors the features, so a part that turns one on is read by whoever watches the store', () => {
    const atmosphere = new Atmosphere({ cache: false, standInSky: true })
    const listener = vi.fn()

    atmosphere.store.subscribe(listener)
    expect(atmosphere.store.getState()).toMatchObject({
      stars: true,
      heightFog: false,
      lightShafts: false,
      aerialPerspectiveVolume: false,
      standInSky: true,
      ready: false,
    })

    atmosphere.lightShafts = true
    atmosphere.aerialPerspectiveVolume = true
    atmosphere.starIntensity = 0
    atmosphere.standInSky = false
    atmosphere.heightFog.set({ visibilityMeters: 500 })
    expect(atmosphere.store.getState()).toMatchObject({ stars: false, heightFog: true, lightShafts: true, aerialPerspectiveVolume: true, standInSky: false })

    // The same value again tells nobody.
    listener.mockClear()
    atmosphere.lightShafts = true
    atmosphere.heightFog.set({ visibilityMeters: 800 })
    expect(listener).not.toHaveBeenCalled()
  })

  it('is ready for a feature until what the render pipeline shows differs from it, then again once it shows', () => {
    const atmosphere = new Atmosphere({ cache: false })

    atmosphere.reportDrawn({ aerialPerspectiveVolume: false, lightShafts: false })
    expect(atmosphere.store.getState()).toMatchObject({ lightShafts: false, lightShaftsReady: true })
    atmosphere.lightShafts = true
    expect(atmosphere.store.getState()).toMatchObject({ lightShafts: true, lightShaftsReady: false, aerialPerspectiveVolumeReady: true })
    atmosphere.reportDrawn({ aerialPerspectiveVolume: false, lightShafts: true })
    expect(atmosphere.store.getState().lightShaftsReady).toBe(true)
    // No pipeline reports (the app composes its own): nothing waits.
    atmosphere.reportDrawn(null)
    atmosphere.lightShafts = false
    expect(atmosphere.store.getState().lightShaftsReady).toBe(true)
  })
})

describe('Atmosphere.store, render pipeline rebuilds', () => {
  it('makes a render pipeline rebuild when the volume or the light shafts change, and no other feature', () => {
    const earth = new Earth()
    const atmosphere = new Atmosphere({ cache: false })
    const pipeline = new EarthRenderPipeline(earth, { atmosphere })
    const invalidate = vi.spyOn(pipeline, 'invalidate')

    atmosphere.starIntensity = 0
    atmosphere.standInSky = false
    expect(invalidate).not.toHaveBeenCalled()
    atmosphere.lightShafts = true
    expect(invalidate).toHaveBeenCalledTimes(1)
    atmosphere.aerialPerspectiveVolume = true
    expect(invalidate).toHaveBeenCalledTimes(2)
    // Another atmosphere takes over: the old one is no longer watched.
    pipeline.atmosphere = new Atmosphere({ cache: false })
    invalidate.mockClear()
    atmosphere.lightShafts = false
    expect(invalidate).not.toHaveBeenCalled()
    pipeline.dispose()
  })

  it('makes a render pipeline rebuild when a plugin sets or clears a star field, and not for the same one again', () => {
    const earth = new Earth()
    const atmosphere = new Atmosphere({ cache: false })
    const pipeline = new EarthRenderPipeline(earth, { atmosphere })
    const invalidate = vi.spyOn(pipeline, 'invalidate')
    const field = { getRadiance: () => vec3(0) }

    atmosphere.context.nightSky.starField = field
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(atmosphere.store.getState().starFieldRevision).toBe(1)
    atmosphere.context.nightSky.starField = field
    expect(invalidate).toHaveBeenCalledTimes(1)
    atmosphere.context.nightSky.starField = null
    expect(invalidate).toHaveBeenCalledTimes(2)
    expect(atmosphere.context.nightSky.starField).toBeNull()
    pipeline.dispose()
  })
})

describe('Earth.atmosphereStore', () => {
  it('is empty before an atmosphere is set, follows the one set, and empties again', () => {
    const earth = new Earth()

    expect(earth.atmosphereStore.getState()).toMatchObject({ instance: null, lightShafts: false, ready: false })
    const atmosphere = new Atmosphere({ cache: false })

    earth.setAtmosphere(atmosphere)
    expect(earth.atmosphereStore.getState()).toMatchObject({ instance: atmosphere, standInSky: true })
    atmosphere.lightShafts = true
    expect(earth.atmosphereStore.getState().lightShafts).toBe(true)
    earth.setAtmosphere(null)
    expect(earth.atmosphereStore.getState()).toMatchObject({ instance: null, lightShafts: false, standInSky: false })
    atmosphere.lightShafts = false
    expect(earth.atmosphereStore.getState().lightShafts).toBe(false)
  })

  it('keeps a haze set before the atmosphere exists and gives it to the one that is set', () => {
    const earth = new Earth()
    const hazy = AtmosphereParameters.fromVisibility(8000)

    earth.atmosphereStore.getState().setHaze(hazy)
    const atmosphere = new Atmosphere({ cache: false })

    earth.setAtmosphere(atmosphere)
    expect(atmosphere.parameters.mieExtinctionPerMeter.equals(hazy.mieExtinctionPerMeter)).toBe(true)
    // And live afterwards.
    const clear = AtmosphereParameters.fromVisibility(60_000)

    earth.atmosphereStore.getState().setHaze(clear)
    expect(atmosphere.parameters.mieExtinctionPerMeter.equals(clear.mieExtinctionPerMeter)).toBe(true)
  })

  it('warns, stating the fix, for parameters that change more than the haze', () => {
    const earth = new Earth()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    earth.setAtmosphere(new Atmosphere({ cache: false }))
    earth.atmosphereStore.getState().setHaze(AtmosphereParameters.create({ bottomRadiusMeters: 3_000_000 }))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('initialParameters'))
    warn.mockRestore()
  })
})
