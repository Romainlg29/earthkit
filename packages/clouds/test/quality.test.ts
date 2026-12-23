import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLOUD_FRAME_SAMPLES,
  CLOUD_GIVE_UP_FRAME_SECONDS,
  CLOUD_LOW_RESOLUTION_SCALES,
  CLOUD_ULTRA_RESOLUTION_SCALES,
  CLOUD_SLOWEST_FRAME_SECONDS,
  Clouds,
  detectCloudQuality,
  framesTooSlow,
} from '../src/index.js'

const stubPointer = (coarse: boolean): void => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' && coarse }))
}

/** The protected parts the adaptive quality reads and writes. */
interface AdaptiveClouds {
  qualityValue: string
  adaptive: { deciding: boolean; samples: number[] }
  pass: { followResolutionScale(): void }
  shading: { volumeRangeKilometers: { value: number } }
  cameraPositionMeters: { set(x: number, y: number, z: number): void }
  measureFrame(deltaSeconds: number): void
}

/** Automatic clouds a kilometre up, within reach of the volume, and what draws a decision's worth of frames there. */
const nearClouds = () => {
  const clouds = new Clouds()
  const internals = clouds as unknown as AdaptiveClouds

  internals.shading.volumeRangeKilometers.value = 50
  internals.cameraPositionMeters.set(6_378_137 + 1000, 0, 0)
  const frames = (seconds: number): void => {
    for (let frame = 0; frame < CLOUD_FRAME_SAMPLES; frame++) internals.measureFrame(seconds)
  }

  return { clouds, internals, frames }
}

describe('quality: auto', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('picks low on touch screens, ultra on desktops, high without a window', () => {
    stubPointer(true)
    expect(detectCloudQuality()).toBe('low')
    stubPointer(false)
    expect(detectCloudQuality()).toBe('ultra')
    vi.unstubAllGlobals()
    expect(detectCloudQuality()).toBe('high')
  })

  it('judges frames by their median', () => {
    expect(framesTooSlow([])).toBe(false)
    const fast = Array.from({ length: 9 }, () => 1 / 60)

    expect(framesTooSlow([...fast, 0.09, 0.09])).toBe(false)
    expect(framesTooSlow(Array.from({ length: 9 }, () => CLOUD_SLOWEST_FRAME_SECONDS * 1.5))).toBe(true)
  })
})

describe('quality: auto, slow frames', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('draws ultra at lower resolutions while frames near the clouds are very slow, then without their volume for good', () => {
    stubPointer(false)
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { clouds, internals, frames } = nearClouds()
    const followed = vi.spyOn(internals.pass, 'followResolutionScale')

    for (const [step, scale] of CLOUD_ULTRA_RESOLUTION_SCALES.entries()) {
      expect(clouds.quality).toBe('ultra')
      expect(clouds.resolutionScale).toBe(scale)
      frames(CLOUD_GIVE_UP_FRAME_SECONDS * (1.6 - step * 0.2))
    }

    expect(clouds.inspect().volume).toBe('off')
    expect(clouds.resolutionScale).toBe(CLOUD_ULTRA_RESOLUTION_SCALES[0])
    expect(internals.adaptive.deciding).toBe(false)
    expect(internals.shading.volumeRangeKilometers.value).toBe(0)
    expect(followed).toHaveBeenCalledTimes(CLOUD_ULTRA_RESOLUTION_SCALES.length)
    expect(info).toHaveBeenCalledTimes(CLOUD_ULTRA_RESOLUTION_SCALES.length)
    info.mockRestore()
  })

  it('keeps the volume on phones only where frames stay quick at the lowest resolution', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const phoneAfter = (milliseconds: readonly number[]) => {
      stubPointer(true)
      const { clouds, frames } = nearClouds()

      for (const time of milliseconds) frames(time / 1000)

      return [clouds.quality, clouds.inspect().volume, clouds.resolutionScale]
    }
    const [first, lowest] = CLOUD_LOW_RESOLUTION_SCALES

    expect(phoneAfter([16])).toEqual(['low', 'generating', first])
    expect(phoneAfter([28, 18])).toEqual(['low', 'generating', lowest])
    expect(phoneAfter([40, 25])).toEqual(['low', 'off', first])
    expect(phoneAfter([33, 33, 33])).toEqual(['low', 'generating', first])
    info.mockRestore()
  })

  it('keeps the volume on desktops at the lowest resolution, unless frames are very slow', () => {
    stubPointer(false)
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { clouds, internals, frames } = nearClouds()

    for (let step = 0; step < CLOUD_ULTRA_RESOLUTION_SCALES.length; step++) frames(1 / (26 + step * 5))

    expect(clouds.quality).toBe('ultra')
    expect(clouds.resolutionScale).toBe(CLOUD_ULTRA_RESOLUTION_SCALES.at(-1))
    expect(internals.adaptive.deciding).toBe(false)
    info.mockRestore()
  })
})

describe('quality: auto, which frames count', () => {
  afterEach(() => vi.unstubAllGlobals())

  /** The clouds after windows of frames of these times, milliseconds, and whether they still measure. */
  const after = (milliseconds: readonly number[]) => {
    stubPointer(false)
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { clouds, internals, frames } = nearClouds()

    for (const time of milliseconds) frames(time / 1000)

    info.mockRestore()

    return [clouds.inspect().volume === 'off' ? 'no volume' : clouds.quality, clouds.resolutionScale, internals.adaptive.deciding]
  }

  it('goes back to the first resolution when lower ones shorten nothing: a capped display, a busy main thread', () => {
    const [first] = CLOUD_ULTRA_RESOLUTION_SCALES

    expect(after([33, 33, 33])).toEqual(['ultra', first, true])
    expect(after([33, 33, 33, 33])).toEqual(['ultra', first, false])
    expect(after([60, 60, 60, 60])).toEqual(['ultra', first, false])
  })

  it('returns to the lowest resolution when the first proves slower: the view had grown heavier meanwhile', () => {
    expect(after([22, 30, 25, 45])).toEqual(['ultra', CLOUD_ULTRA_RESOLUTION_SCALES.at(-1), false])
    expect(after([45, 60, 50, 90])).toEqual(['no volume', CLOUD_ULTRA_RESOLUTION_SCALES[0], false])
  })

  it('measures nothing far above the clouds, nor gaps between frames, nor an explicit quality', () => {
    stubPointer(false)
    const clouds = new Clouds()
    const internals = clouds as unknown as AdaptiveClouds

    internals.shading.volumeRangeKilometers.value = 50
    internals.cameraPositionMeters.set(6_378_137 + 400_000, 0, 0)
    internals.measureFrame(1 / 30)
    internals.cameraPositionMeters.set(6_378_137 + 1000, 0, 0)
    internals.measureFrame(3)
    expect(internals.adaptive.samples).toEqual([])
    expect((new Clouds({ quality: 'ultra' }) as unknown as AdaptiveClouds).adaptive.deciding).toBe(false)
  })
})
