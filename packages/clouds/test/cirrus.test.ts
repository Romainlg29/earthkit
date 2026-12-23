import { describe, expect, it } from 'vitest'

import { Clouds, type CloudQuality } from '../src/index.js'
import { CIRRUS_THINNEST_METERS } from '../src/cloudSettings.js'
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

  it('stays in view of a camera inside it where its thickness is drawn, and fades where it is a sheet', () => {
    for (const [quality, shown] of [
      ['high', 1],
      ['ultra', 1],
      ['low', 0],
    ] as const) {
      const clouds = cirrus(quality)

      expect(layerNearFade(shadingOf(clouds), clouds.state, 9400)).toBe(shown)
    }
  })
})
