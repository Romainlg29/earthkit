import { describe, expect, it } from 'vitest'

import { VOLUME_NEAR_STRETCH_KILOMETERS } from '../src/cloudNodes.js'
import { CLOUD_QUALITY_LEVELS, CLOUD_VOLUME_RANGE_METERS } from '../src/index.js'
import { StormShading } from '../src/storms/StormShading.js'
import { mostFarSteps } from '../src/volumeSteps.js'

describe('the volume’s far steps', () => {
  it('reach the end of the volume in fewer steps than the near stretch takes', () => {
    for (const { volumetricSteps } of Object.values(CLOUD_QUALITY_LEVELS)) {
      const farSteps = mostFarSteps(VOLUME_NEAR_STRETCH_KILOMETERS, volumetricSteps)
      const stepKilometers = CLOUD_VOLUME_RANGE_METERS / 1000 / volumetricSteps

      expect(farSteps).toBeLessThan(volumetricSteps)
      expect(VOLUME_NEAR_STRETCH_KILOMETERS + farSteps * stepKilometers).toBeGreaterThanOrEqual(CLOUD_VOLUME_RANGE_METERS / 1000)
    }
  })

  it('are none for placed storms, whose rays are narrowed to them', () => {
    expect(mostFarSteps(new StormShading(() => 'high').nearStretchKilometers, CLOUD_QUALITY_LEVELS.high.volumetricSteps)).toBe(0)
  })
})
