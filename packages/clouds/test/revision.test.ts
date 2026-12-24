import { Texture } from 'three'
import { describe, expect, it } from 'vitest'

import { CloudRevision } from '../src/cloudRevision.js'
import { CloudShading } from '../src/cloudShading.js'
import { resolveCloudState } from '../src/cloudSettings.js'

describe('CloudRevision', () => {
  it('counts what the shadow and the reflection show: 2 m of drift, settings, the map, the volume and the fade', () => {
    const shading = new CloudShading(() => 'high')
    const revision = new CloudRevision()
    const metersToRadians = 1 / 6_378_137
    let state = resolveCloudState({})
    let driftMeters = 0
    const changed = (): boolean => {
      const before = revision.value

      revision.follow(shading, state, driftMeters * metersToRadians)

      return revision.value !== before
    }

    expect(changed()).toBe(true)
    expect(changed()).toBe(false)
    driftMeters = 1.5
    expect(changed()).toBe(false)
    driftMeters = 2.5
    expect(changed()).toBe(true)
    state = resolveCloudState({ coverage: 0.7 })
    expect(changed()).toBe(true)
    shading.coverageTexture.value = new Texture()
    expect(changed()).toBe(true)
    shading.mapWeight.value = 1
    expect(changed()).toBe(true)
    // The volume's noise came in, or 'auto' turned the volume off: the reflection shows other clouds.
    shading.volumeRangeKilometers.value = 50
    expect(changed()).toBe(true)
    shading.shadowVisibility.value = 0.5
    expect(changed()).toBe(true)
    // The last of the fade counts, however small.
    shading.shadowVisibility.value = 0.001
    expect(changed()).toBe(true)
    shading.shadowVisibility.value = 0
    expect(changed()).toBe(true)
    expect(changed()).toBe(false)
  })
})
