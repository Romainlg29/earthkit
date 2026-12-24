import type { PluginContext } from '@earthkit/globe/plugin'
import { Texture } from 'three'
import { vec3 } from 'three/tsl'
import { describe, expect, it, vi } from 'vitest'

import { CloudCoverageMap, Clouds, coverageFromValue, mercatorRowFromLatitude, tileCount, tileUrl, validateCloudCoverageMapOptions } from '../src/index.js'

describe('coverage map options', () => {
  it('takes one image or tiles, and states the fix otherwise', () => {
    expect(() => validateCloudCoverageMapOptions({ url: 'https://example.com/clouds.png' })).not.toThrow()
    expect(() => validateCloudCoverageMapOptions({ tiles: { url: 'https://example.com/{z}/{x}/{y}.png', zoom: 2 } })).not.toThrow()
    expect(() => validateCloudCoverageMapOptions({})).toThrow(/either `url`.*or `tiles`/)
    expect(() => validateCloudCoverageMapOptions({ url: 'a', tiles: { url: '{z}/{x}/{y}', zoom: 1 } })).toThrow(/not both/)
    expect(() => validateCloudCoverageMapOptions({ tiles: { url: 'https://example.com/{z}/{x}.png', zoom: 1 } })).toThrow(/\{z\}, \{x\} and \{y\}/)
    expect(() => validateCloudCoverageMapOptions({ tiles: { url: '{z}/{x}/{y}', zoom: 5 } })).toThrow(/at most 256 tiles/)
    expect(() => validateCloudCoverageMapOptions({ tiles: { url: '{z}/{x}/{y}', zoom: 4, projection: 'EPSG:4326' } })).toThrow(/at most 256 tiles/)
    expect(() => validateCloudCoverageMapOptions({ url: 'a', channel: 'hue' as 'red' })).toThrow(/`channel` must be/)
    expect(() => validateCloudCoverageMapOptions({ url: 'a', clearValue: 0.5, overcastValue: 0.5 })).toThrow(/different values from 0 to 1/)
  })

  it('counts and names tiles in both tilings', () => {
    expect(tileCount(2, 'EPSG:3857')).toBe(16)
    expect(tileCount(2, 'EPSG:4326')).toBe(32)
    expect(tileUrl('https://t/{z}/{x}/{y}.png', { zoom: 2, x: 3, y: 1 }, 4)).toBe('https://t/2/3/1.png')
    expect(tileUrl('https://t/{z}/{x}/{-y}.png', { zoom: 2, x: 3, y: 1 }, 4)).toBe('https://t/2/3/2.png')
  })

  it('reads Mercator rows at the right latitude', () => {
    expect(mercatorRowFromLatitude(0)).toBeCloseTo(0.5, 12)
    expect(mercatorRowFromLatitude(85.0511287798)).toBeCloseTo(0, 9)
    expect(mercatorRowFromLatitude(-89)).toBeCloseTo(1, 9)
    // 45° N sits a third of the way between the equator and the top, not halfway.
    expect(mercatorRowFromLatitude(45)).toBeCloseTo(0.5 - Math.log(Math.tan((3 * Math.PI) / 8)) / (2 * Math.PI), 12)
  })

  it('maps channel values to cover between the clear and overcast values', () => {
    expect(coverageFromValue(0.1, 0.2, 0.8)).toBe(0)
    expect(coverageFromValue(0.5, 0.2, 0.8)).toBeCloseTo(0.5, 12)
    expect(coverageFromValue(0.9, 0.2, 0.8)).toBe(1)
    // Inverted: dark is cloud.
    expect(coverageFromValue(0.2, 1, 0)).toBeCloseTo(0.8, 12)
  })
})

class FakeMap extends CloudCoverageMap {
  readonly made = new Texture()
  protected override build(): Promise<Texture> {
    return Promise.resolve(this.made)
  }
}

const fakeContext = (): PluginContext & { loading: Promise<unknown>[]; shadows: Set<string>; skyLayers: Set<string> } => {
  const loading: Promise<unknown>[] = []
  const shadows = new Set<string>()
  const skyLayers = new Set<string>()

  return {
    earth: { requestFrame: () => {}, atmosphere: null },
    apiVersion: 1,
    loading,
    shadows,
    skyLayers,
    registerSkyLayer: ({ name }: { name: string }) => {
      skyLayers.add(name)

      return () => void skyLayers.delete(name)
    },
    registerSunShadow: ({ name }: { name: string }) => {
      shadows.add(name)

      return () => void shadows.delete(name)
    },
    trackLoading: (promise: Promise<unknown>) => void loading.push(promise),
    registerRenderPass: () => () => {},
    onUpdate: () => {},
    onDispose: () => {},
  } as unknown as PluginContext & { loading: Promise<unknown>[]; shadows: Set<string>; skyLayers: Set<string> }
}

describe('Clouds reflections', () => {
  it('registers a sky layer when installed, whose radiance builds a node', () => {
    const clouds = new Clouds()
    const context = fakeContext()

    clouds.install(context)
    expect([...context.skyLayers]).toEqual(['clouds'])
    const node = clouds.reflectionRadiance({ positionKilometers: vec3(6378.2, 0, 0) as never, direction: vec3(0.6, 0.8, 0) as never })

    expect(node).toBeDefined()
  })
})

describe('Clouds shadows', () => {
  const shadowsOn = (clouds: Clouds) => (clouds as unknown as { shading: { shadowsOn: { value: number } } }).shading.shadowsOn.value

  it('registers its sun shadow once installed, and turns it on and off without removing it', () => {
    const clouds = new Clouds()
    const context = fakeContext()

    clouds.install(context)
    expect([...context.shadows]).toEqual(['clouds'])
    expect(shadowsOn(clouds)).toBe(1)
    clouds.setSettings({ ...clouds.settings, shadows: false })
    expect([...context.shadows]).toEqual(['clouds'])
    expect(shadowsOn(clouds)).toBe(0)
    clouds.setSettings({ ...clouds.settings, shadows: true })
    expect([...context.shadows]).toEqual(['clouds'])
    expect(shadowsOn(clouds)).toBe(1)
  })

  it('registers none when installed with shadows off, until they are first turned on', () => {
    const clouds = new Clouds({ shadows: false })
    const context = fakeContext()

    clouds.install(context)
    expect(context.shadows.size).toBe(0)
    clouds.setSettings({ ...clouds.settings, shadows: true })
    expect([...context.shadows]).toEqual(['clouds'])
    expect(shadowsOn(clouds)).toBe(1)
  })
})

describe('Clouds.setCoverageMap', () => {
  it('loads the map once installed, and drops it for the procedural weather with null', async () => {
    const clouds = new Clouds()
    const map = new FakeMap({ url: 'https://example.com/clouds.png' })

    clouds.setCoverageMap(map)
    expect(clouds.inspect().coverageMap).toBe('loading')
    const context = fakeContext()

    clouds.install(context)
    // The map, and the volume's noise.
    expect(context.loading).toHaveLength(2)
    await Promise.all(context.loading)
    expect(clouds.inspect().coverageMap).toBe('loaded')
    clouds.setCoverageMap(null)
    expect(clouds.inspect().coverageMap).toBe('none')
  })

  it('keeps the procedural weather and warns when the map fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    class FailingMap extends CloudCoverageMap {
      protected override build(): Promise<Texture> {
        return Promise.reject(new Error('CloudCoverageMap: https://example.com/missing.png answered 404; check the URL.'))
      }
    }

    const clouds = new Clouds()
    const context = fakeContext()

    clouds.install(context)
    clouds.setCoverageMap(new FailingMap({ url: 'https://example.com/missing.png' }))
    await Promise.all(context.loading)
    expect(clouds.inspect().coverageMap).toBe('failed')
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/stays procedural.*404/))
    warn.mockRestore()
  })

  it('ignores a map replaced before it loaded', async () => {
    const clouds = new Clouds()
    const context = fakeContext()

    clouds.install(context)
    const first = new FakeMap({ url: 'https://example.com/a.png' })
    const second = new FakeMap({ url: 'https://example.com/b.png' })

    clouds.setCoverageMap(first)
    clouds.setCoverageMap(second)
    await Promise.all(context.loading)
    expect(clouds.coverageMap).toBe(second)
    expect(clouds.inspect().coverageMap).toBe('loaded')
  })
})

describe('Clouds volume', () => {
  it('generates the 3D noise when installed, tracked as loading, then turns the volume on', async () => {
    // The lowest quality: every one draws a volume.
    const clouds = new Clouds({ quality: 'low' })

    expect(clouds.inspect().volume).toBe('generating')
    const context = fakeContext()

    clouds.install(context)
    expect(context.loading).toHaveLength(1)
    await Promise.all(context.loading)
    expect(clouds.inspect().volume).toBe('on')
    clouds.setSettings({ ...clouds.settings, thicknessMeters: 0 })
    expect(clouds.inspect().volume).toBe('flat')
    clouds.setSettings({ ...clouds.settings, thicknessMeters: 1500 })
    expect(clouds.inspect().volume).toBe('on')
  }, 20_000)

  it('generates the noise only once a layer has a volume', () => {
    const clouds = new Clouds({ cloudType: 'cirrus' })
    const context = fakeContext()

    clouds.install(context)
    expect(context.loading).toHaveLength(0)
    expect(clouds.inspect().volume).toBe('flat')
    clouds.setSettings({ cloudType: 'cumulus' })
    expect(clouds.inspect().volume).toBe('generating')
    clouds.setSettings({ cloudType: 'stratus' })
    expect(context.loading).toHaveLength(1)
  })
})

describe('CloudCoverageMap conversion', () => {
  class Converter extends CloudCoverageMap {
    convert(pixels: Uint8ClampedArray, width: number, clearBeyondMercator = false): void {
      this.toCoverage(pixels, width, clearBeyondMercator)
    }
  }

  it('turns each pixel into its grey, opaque coverage through the curve, as the per-pixel formula does', () => {
    const map = new Converter({ url: 'https://example.com/c.png', clearValue: 0.2, overcastValue: 0.6 })
    const source = [
      [255, 255, 255, 255],
      [0, 0, 0, 255],
      [128, 128, 128, 255],
      [255, 255, 255, 128],
      [90, 200, 30, 200],
    ]
    const pixels = new Uint8ClampedArray(source.flat())

    map.convert(pixels, 5)
    source.forEach(([red, green, blue, alpha], index) => {
      const value = ((0.2126 * red! + 0.7152 * green! + 0.0722 * blue!) * (alpha! / 255)) / 255
      const expected = Math.round(Math.min(Math.max((value - 0.2) / 0.4, 0), 1) * 255)
      const got = Array.from(pixels.slice(index * 4, index * 4 + 4))

      expect(Math.abs(got[0]! - expected)).toBeLessThanOrEqual(1)
      expect(got.slice(1)).toEqual([got[0], got[0], 255])
    })
  })

  it('clears the rows beyond Web Mercator for Mercator tiles', () => {
    const map = new Converter({ tiles: { url: 'https://example.com/{z}/{x}/{y}.png', zoom: 0 } })
    // 1 × 400 rows: the first and last (beyond ±85.05°) clear, the middle kept.
    const pixels = new Uint8ClampedArray(400 * 4).fill(255)

    map.convert(pixels, 1, true)
    expect(pixels[0]).toBe(0)
    expect(pixels[399 * 4]).toBe(0)
    expect(pixels[200 * 4]).toBe(255)
    expect(pixels[3]).toBe(255)
  })
})
