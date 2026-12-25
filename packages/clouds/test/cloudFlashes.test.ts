import { describe, expect, it } from 'vitest'

import { Clouds } from '../src/index.js'
import { CloudFlashes, MOST_CLOUD_FLASHES } from '../src/cloudFlashes.js'
import type { CloudShading } from '../src/cloudShading.js'
import { atmosphereUnder, install } from './installClouds.js'

interface OpenFlashes {
  count: { value: number }
  illuminances: { x: number }[]
  positions: { x: number }[]
}

describe('cloud flashes', () => {
  it('light the clouds while they are bright, and once more as they go dark', () => {
    const flashes = new CloudFlashes()
    const flash = flashes.create()

    flash.position.set(6_380_000, 0, 0)
    expect(flashes.update()).toBe(0)
    flash.illuminance.setScalar(5)
    expect(flashes.update()).toBe(1)
    expect((flashes as unknown as OpenFlashes).positions[0]!.x).toBe(6380)
    flash.illuminance.setScalar(0)
    expect(flashes.update()).toBe(1)
    expect(flashes.update()).toBe(0)
  })

  it('keep the brightest when there are too many', () => {
    const flashes = new CloudFlashes()

    for (let index = 0; index < MOST_CLOUD_FLASHES + 2; index++) flashes.create().illuminance.setScalar(index + 1)

    flashes.update()
    const { count, illuminances } = flashes as unknown as OpenFlashes

    expect(count.value).toBe(MOST_CLOUD_FLASHES)
    expect(illuminances.map(({ x }) => x).sort()).toEqual([3, 4, 5, 6])
  })

  it('build the pass again for the first one only, and never for a layer without volume', () => {
    const built = (settings: ConstructorParameters<typeof Clouds>[0]): boolean[] => {
      const clouds = new Clouds(settings)
      const passes = new Map<string, number>()

      install(clouds, atmosphereUnder(), { registrations: { passes, skyLayers: [] } })
      const { march } = clouds as unknown as { march: { volumeLighting: { flashes: unknown; shading: CloudShading } } }

      return [1, 2].map(() => {
        passes.clear()
        clouds.createFlash()

        return passes.size > 0 && march.volumeLighting.flashes !== null
      })
    }

    expect(built({})).toEqual([true, false])
    expect(built({ cloudType: 'cirrus' })).toEqual([false, false])
  })
})
