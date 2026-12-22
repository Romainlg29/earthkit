import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLOUD_FRAME_SAMPLES,
  CLOUD_GIVE_UP_FRAME_SECONDS,
  CLOUD_QUALITY_LEVELS,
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

  it('draws ultra at lower resolutions while frames near the clouds are very slow, then as at high for good', () => {
    stubPointer(false)
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { clouds, internals, frames } = nearClouds()
    const followed = vi.spyOn(internals.pass, 'followResolutionScale')

    for (const scale of CLOUD_ULTRA_RESOLUTION_SCALES) {
      expect(clouds.quality).toBe('ultra')
      expect(clouds.resolutionScale).toBe(scale)
      frames(CLOUD_GIVE_UP_FRAME_SECONDS * 1.1)
    }

    expect(clouds.quality).toBe('high')
    expect(clouds.resolutionScale).toBe(CLOUD_QUALITY_LEVELS.high.resolutionScale)
    expect(internals.adaptive.deciding).toBe(false)
    expect(internals.shading.volumeRangeKilometers.value).toBe(0)
    expect(followed).toHaveBeenCalledTimes(CLOUD_ULTRA_RESOLUTION_SCALES.length)
    expect(info).toHaveBeenCalledTimes(CLOUD_ULTRA_RESOLUTION_SCALES.length)
    info.mockRestore()
  })

  it('keeps the volume at the lowest resolution, where high would save nothing, unless frames are very slow', () => {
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

  it('goes back to the first resolution when lower ones shorten nothing: a display capped at 30 frames per second', () => {
    stubPointer(false)
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { clouds, internals, frames } = nearClouds()

    for (let step = 0; step < CLOUD_ULTRA_RESOLUTION_SCALES.length; step++) frames(1 / 30)

    expect(clouds.quality).toBe('ultra')
    expect(clouds.resolutionScale).toBe(CLOUD_ULTRA_RESOLUTION_SCALES[0])
    expect(internals.adaptive.deciding).toBe(false)
    expect(info).toHaveBeenLastCalledWith(expect.stringContaining('something else sets the frame rate'))
    info.mockRestore()
  })

  it('keeps the first resolution that is fast enough', () => {
    stubPointer(false)
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const { clouds, internals, frames } = nearClouds()

    frames(1 / 30)
    frames(1 / 120)
    expect(clouds.quality).toBe('ultra')
    expect(clouds.resolutionScale).toBe(CLOUD_ULTRA_RESOLUTION_SCALES[1])
    expect(internals.adaptive.deciding).toBe(false)
    expect(CLOUD_ULTRA_RESOLUTION_SCALES[0]).toBe(CLOUD_QUALITY_LEVELS.ultra.resolutionScale)
    info.mockRestore()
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
