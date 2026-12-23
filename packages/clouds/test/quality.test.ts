import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLOUD_FRAME_SAMPLES,
  CLOUD_ULTRA_RESOLUTION_SCALES,
  CLOUD_SLOWEST_FRAME_SECONDS,
  Clouds,
  detectCloudQuality,
  framesTooSlow,
  type CloudOptions,
} from '../src/index.js'

const stubPointer = (coarse: boolean): void => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' && coarse }))
}

/** The protected parts the adaptive quality reads and writes. */
interface AdaptiveClouds {
  volumeNoiseReady: boolean
  followVolumeRange(): void
  adaptive: { deciding: boolean; comparingFrames: number; samples: number[] }
  pass: { followResolutionScale(): void }
  shading: { volumeRangeKilometers: { value: number } }
  cameraPositionMeters: { set(x: number, y: number, z: number): void }
  measureFrame(deltaSeconds: number): void
}

/** Automatic clouds a kilometre up, within reach of the volume, and what draws a decision's worth of frames there. */
const nearClouds = (options: CloudOptions = {}) => {
  const clouds = new Clouds(options)
  const internals = clouds as unknown as AdaptiveClouds

  internals.volumeNoiseReady = true
  internals.followVolumeRange()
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

/** What the clouds draw after windows of frames of these times, milliseconds: the volume's resolution, or none. */
const after = (device: 'phone' | 'desktop', milliseconds: readonly number[], options: CloudOptions = {}) => {
  stubPointer(device === 'phone')
  vi.spyOn(console, 'info').mockImplementation(() => {})
  const { clouds, internals, frames } = nearClouds(options)

  for (const time of milliseconds) {
    expect(internals.adaptive.deciding).toBe(true)
    frames(time / 1000)
  }

  const volume = clouds.inspect().volume === 'off' ? 'none' : clouds.resolutionScale

  return internals.adaptive.deciding ? { trying: volume } : volume
}
const [half, third, quarter] = CLOUD_ULTRA_RESOLUTION_SCALES

describe('quality: auto, slow frames', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('keeps the first resolution where frames are quick, and lowers it only as far as needed', () => {
    expect(after('desktop', [16])).toBe(half)
    expect(after('desktop', [30, 18])).toBe(third)
    expect(after('desktop', [40, 30, 18])).toBe(quarter)
    expect(after('phone', [16])).toBe(third)
    expect(after('phone', [28, 18])).toBe(quarter)
  })

  it('still too slow at the lowest resolution, draws a round without the volume to compare', () => {
    expect(after('desktop', [60, 50, 45])).toEqual({ trying: 'none' })
    expect(after('phone', [40, 25])).toEqual({ trying: 'none' })
  })

  it('gives the volume up where frames are shorter without it: under 25 per second on desktops, 50 on phones', () => {
    expect(after('desktop', [60, 50, 45, 20])).toBe('none')
    expect(after('phone', [40, 25, 16])).toBe('none')
  })

  it('tells a phone the volume slows to every other refresh from a display capped at 30 per second', () => {
    // Both show 33 ms at each resolution: only the volume's absence tells them apart.
    expect(after('phone', [33.3, 33.3, 16.7])).toBe('none')
    expect(after('phone', [33.3, 33.3, 33.3])).toBe(third)
    expect(after('desktop', [60, 60, 60, 60])).toBe(half)
  })

  it('brings the volume back at the finest resolution that was as fast as the lowest', () => {
    expect(after('desktop', [60, 45, 45, 45])).toBe(third)
    expect(after('phone', [33.3, 25, 25])).toBe(quarter)
  })

  it('never takes the volume off the screen on a desktop that draws it at 25 frames per second or more', () => {
    expect(after('desktop', [38, 33, 28])).toBe(quarter)
    expect(after('desktop', [50, 33.3, 33.3])).toBe(third)
    expect(after('desktop', [33.3, 33.3, 33.3])).toBe(half)
  })

  it('asks for the frames of the round without the volume while nothing moves, and no more', () => {
    stubPointer(true)
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const { internals, frames } = nearClouds()

    frames(0.03)
    expect(internals.adaptive.comparingFrames).toBe(0)
    frames(0.03)
    expect(internals.adaptive.comparingFrames).toBeGreaterThan(CLOUD_FRAME_SAMPLES)
    frames(0.03)
    expect(internals.adaptive.comparingFrames).toBe(0)
  })
})

describe('quality: auto, steps', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('changes nothing but uniforms and target sizes, which the pass follows', () => {
    stubPointer(true)
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const { internals, frames } = nearClouds()
    const followed = vi.spyOn(internals.pass, 'followResolutionScale')

    frames(0.04)
    frames(0.04)
    expect(internals.shading.volumeRangeKilometers.value).toBe(0)
    expect(followed).toHaveBeenCalledTimes(2)
  })

  it('caps what auto picks at highestQuality, which slow frames still lower', () => {
    stubPointer(false)
    expect(new Clouds({ highestQuality: 'high' }).quality).toBe('high')
    expect(after('desktop', [30, 18], { highestQuality: 'high' })).toBe(quarter)
    stubPointer(true)
    expect(new Clouds({ highestQuality: 'high' }).quality).toBe('low')
    expect(() => new Clouds({ highestQuality: 'best' as 'high' })).toThrow(/highestQuality must be/)
  })
})

describe('quality: auto, which frames count', () => {
  afterEach(() => vi.unstubAllGlobals())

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
