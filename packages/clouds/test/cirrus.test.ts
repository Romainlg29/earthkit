import { describe, expect, it } from 'vitest'

import { Clouds, type CloudQuality } from '../src/index.js'
import { CIRRUS_RESOLUTION_SCALE, CIRRUS_THINNEST_METERS, CLOUD_QUALITY_LEVELS } from '../src/cloudSettings.js'
import { layerNearFade } from '../src/cloudViewNodes.js'
import type { CloudShading } from '../src/cloudShading.js'

const shadingOf = (clouds: Clouds): CloudShading => (clouds as unknown as { shading: CloudShading }).shading
const cirrus = (quality: CloudQuality, thicknessMeters = 0): Clouds => new Clouds({ cloudType: 'cirrus', altitudeMeters: 9000, thicknessMeters, quality })

describe('a layer of cirrus', () => {
  it.each([
    [0, CIRRUS_THINNEST_METERS],
    [2000, 2000],
  ])('given %i m of thickness is drawn %i m thick', (thicknessMeters, drawnMeters) => {
    expect(shadingOf(cirrus('high', thicknessMeters)).thicknessKilometers.value * 1000).toBeCloseTo(drawnMeters, 6)
  })

  it('is drawn at a lower resolution than the other types, from the frames before, until it is another type', () => {
    const clouds = cirrus('ultra')

    expect(clouds.resolutionScale).toBe(CIRRUS_RESOLUTION_SCALE)
    clouds.setSettings({ cloudType: 'cumulus' })
    expect(clouds.resolutionScale).toBe(CLOUD_QUALITY_LEVELS.ultra.resolutionScale)
  })

  it('stays in view of a camera inside it, where a flat sheet fades', () => {
    const clouds = cirrus('low')

    expect(layerNearFade(shadingOf(clouds), clouds.state, 9400)).toBe(1)
    clouds.setSettings({ ...clouds.settings, cloudType: 'cumulus' })
    expect(layerNearFade(shadingOf(clouds), clouds.state, 9400)).toBeLessThan(0.1)
  })
})
