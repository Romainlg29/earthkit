import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLOUD_FRAME_SAMPLES,
  CLOUD_LOW_RESOLUTION_SCALES,
  CLOUD_RETRY_WINDOWS,
  CLOUD_TRY_SAMPLES,
  CLOUD_ULTRA_RESOLUTION_SCALES,
  CLOUD_SLOWEST_FRAME_SECONDS,
  Clouds,
  detectCloudQuality,
  framesTooSlow,
  typicalFrameTime,
  type CloudOptions,
} from '../src/index.js'

const stubPointer = (coarse: boolean): void => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' && coarse }))
}

/** The protected parts the adaptive quality reads and writes. */
interface AdaptiveClouds {
  volumeNoiseReady: boolean
  followVolumeRange(): void
  adaptive: { deciding: boolean; comparingFrames: number; samples: number[]; windows: number }
  pass: { followResolutionScale(): void }
  shading: {
    volumeRangeKilometers: { value: number }
    volumeLookKilometers: { value: number }
    volumeReach: { targetKilometers: number; advance(deltaSeconds: number): number }
  }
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
  /** Frames of `seconds` until a window of them is judged: a try's is shorter. */
  const frames = (seconds: number): void => {
    const { windows } = internals.adaptive

    // As the plugin's frame does: the volume's reach fades first, and frames are not measured until it is there.
    for (let frame = 0; internals.adaptive.windows === windows && frame < 10_000; frame++) {
      internals.shading.volumeReach.advance(seconds)
      internals.measureFrame(seconds)
    }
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

  it('judges frames by their mean past the slowest twentieth, so frames that keep dropping count and a hitch does not', () => {
    expect(framesTooSlow([])).toBe(false)
    const fast = Array.from({ length: 9 }, () => 1 / 60)

    expect(framesTooSlow(Array.from({ length: 9 }, () => CLOUD_SLOWEST_FRAME_SECONDS * 1.5))).toBe(true)
    // A third of the frames at every other refresh: the median looks quick, the frames are not.
    expect(framesTooSlow([...fast, ...fast.slice(0, 5).map(() => 1 / 30)])).toBe(true)
    expect(typicalFrameTime([0.01, 0.02, 0.03])).toBeCloseTo(0.02)
    expect(framesTooSlow([...Array.from({ length: 85 }, () => 1 / 60), 0.5, 0.5, 0.5, 0.5])).toBe(false)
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

  return internals.adaptive.comparingFrames > 0 ? { trying: volume } : volume
}
const repeat = (milliseconds: number, windows: number): number[] => Array.from({ length: windows }, () => milliseconds)
const [half, finerThird, third, , , , sixth] = CLOUD_ULTRA_RESOLUTION_SCALES
const [phoneThird, phoneFiner, phoneQuarter, , phoneSixth] = CLOUD_LOW_RESOLUTION_SCALES

/** Of 600 windows where a seeded `share` of frames drop whatever the resolution, those of the last 300 at the finest. */
const windowsAtFinest = (share: number, seed: number): number => {
  const { clouds, internals } = nearClouds()
  let state = seed
  let finest = 0

  for (let window = 0; window < 600; window++) {
    for (let frame = 0; frame < CLOUD_FRAME_SAMPLES; frame++) {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
      internals.shading.volumeReach.advance(1 / 60)
      internals.measureFrame(state / 2_147_483_648 < share ? 1 / 30 : 1 / 60)
    }

    if (window >= 300 && clouds.resolutionScale === half) finest++
  }

  return finest
}

describe('quality: auto, slow frames', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('keeps the first resolution where frames are quick, and lowers it only as far as needed', () => {
    expect(after('desktop', [16])).toBe(half)
    expect(after('desktop', [30, 19])).toBe(finerThird)
    expect(after('desktop', [40, 30, 19])).toBe(third)
    expect(after('phone', [16])).toBe(phoneThird)
    expect(after('phone', [28, 19])).toBe(phoneFiner)
    expect(after('phone', [28, 28, 28, 28, 19])).toBe(phoneSixth)
  })

  it('still too slow at the lowest resolution, draws a round without the volume to compare', () => {
    expect(after('desktop', [...repeat(60, 6), 45])).toEqual({ trying: 'none' })
    expect(after('phone', [...repeat(40, 4), 25])).toEqual({ trying: 'none' })
  })

  it('gives the volume up where frames are shorter without it: under 25 per second on desktops, 50 on phones', () => {
    expect(after('desktop', [...repeat(60, 6), 45, 20])).toBe('none')
    expect(after('phone', [...repeat(40, 4), 25, 19])).toBe('none')
  })

  it('tells a phone the volume slows to every other refresh from a display capped at 30 per second', () => {
    // Both show 33 ms at each resolution: only the volume's absence tells them apart.
    expect(after('phone', [...repeat(33.3, 5), 16.7])).toBe('none')
    // Back to the finest resolution a step a window, so the clouds sharpen gradually.
    expect(after('phone', repeat(33.3, 6))).toBe(CLOUD_LOW_RESOLUTION_SCALES[3])
    expect(after('phone', repeat(33.3, 9))).toBe(phoneThird)
    expect(after('desktop', repeat(60, 13))).toBe(half)
  })

  it('brings the volume back at the finest resolution that was as fast as the lowest', () => {
    expect(after('desktop', [60, ...repeat(45, 11)])).toBe(finerThird)
    expect(after('phone', [33.3, ...repeat(25, 7)])).toBe(phoneFiner)
  })

  it('never takes the volume off the screen on a desktop that draws it at 25 frames per second or more', () => {
    expect(after('desktop', [38, ...repeat(33, 5), 28])).toBe(sixth)
    expect(after('desktop', [50, ...repeat(33.3, 10)])).toBe(finerThird)
    expect(after('desktop', repeat(33.3, 12))).toBe(half)
  })

  it('does not step down again at a frame time that stepping down did not shorten, until frames change', () => {
    expect(after('desktop', repeat(33.3, 40))).toBe(half)
    expect(after('phone', repeat(33.3, 40))).toBe(phoneThird)
    // Not at once after a descent that gained nothing, nor after a single quick window.
    expect(after('desktop', [...repeat(33.3, 12), 50])).toBe(half)
    expect(after('desktop', [...repeat(33.3, 6 + 2 * CLOUD_RETRY_WINDOWS), 50])).toBe(finerThird)
    expect(after('desktop', [...repeat(33.3, 12), 16.7, ...repeat(33.3, 12)])).toBe(half)
    expect(after('desktop', [...repeat(33.3, 12), 17, 17, 17, 33.3])).toBe(half)
    expect(after('desktop', [...repeat(33.3, 3 + 2 * CLOUD_RETRY_WINDOWS), 17, 17, 17, 33.3])).toBe(finerThird)
    // Windows between quick and slow do not clear that memory.
    expect(after('desktop', [...repeat(33.3, 3 + 2 * CLOUD_RETRY_WINDOWS), 19, 19, 19, 33.3])).toBe(half)
    // A descent a quick window broke still remembers the steps that gained nothing.
    expect(after('desktop', [...repeat(33.3, 3), 17, ...repeat(33.3, 10)])).toBe(half)
  })

  it('asks for the frames of the round without the volume while nothing moves, and no more', () => {
    stubPointer(true)
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const { internals, frames } = nearClouds()

    for (let window = 0; window < 4; window++) frames(0.03)

    expect(internals.adaptive.comparingFrames).toBe(0)
    frames(0.03)
    expect(internals.adaptive.comparingFrames).toBeGreaterThan(CLOUD_FRAME_SAMPLES)
    frames(0.03)
    expect(internals.adaptive.comparingFrames).toBe(0)
  })
})

describe('quality: auto, frames that keep dropping', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('stays at its finest resolution where other work drops a share of frames at every resolution', () => {
    stubPointer(false)
    vi.spyOn(console, 'info').mockImplementation(() => {})

    for (const share of [0.18, 0.2, 0.28]) {
      for (let seed = 1; seed <= 6; seed++) {
        // After the first descent and climb (frames alone cannot tell other work from the clouds' own cost), one dip at most.
        expect(windowsAtFinest(share, seed * 7919), `${share} of frames dropped, seed ${seed}`).toBeGreaterThanOrEqual(270)
      }
    }
  })

  it('steps down where a third of the frames take twice as long, though their median is quick', () => {
    stubPointer(true)
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const { clouds, internals } = nearClouds()

    const dropping = () => {
      for (let frame = 0; frame < CLOUD_FRAME_SAMPLES; frame++) internals.measureFrame(frame % 3 === 0 ? 1 / 30 : 1 / 60)
    }

    // A lone window just over the line may be other work on the device: it waits for a second.
    dropping()
    expect(clouds.resolutionScale).toBe(phoneThird)
    dropping()
    expect(clouds.resolutionScale).toBe(phoneFiner)
  })
})

describe('quality: auto, quick frames', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('steps back up one resolution at a time while frames are quick, not soon after leaving it as slow', () => {
    const left = [28, 28]

    expect(after('phone', [...left, ...repeat(16, CLOUD_RETRY_WINDOWS - 2)])).toBe(phoneQuarter)
    expect(after('phone', [...left, ...repeat(16, CLOUD_RETRY_WINDOWS)])).toBe(phoneFiner)
    expect(after('phone', [...left, ...repeat(16, CLOUD_RETRY_WINDOWS + 2)])).toBe(phoneThird)
    expect(after('phone', [...left, ...repeat(19, CLOUD_RETRY_WINDOWS + 2)])).toBe(phoneQuarter)
  })

  it('goes back where a finer resolution proved slow, and waits twice as long each time before trying it again', () => {
    const failed = [28, ...repeat(16, CLOUD_RETRY_WINDOWS), 28]

    expect(after('phone', failed)).toBe(phoneFiner)
    expect(after('phone', [...failed, ...repeat(16, CLOUD_RETRY_WINDOWS * 2 - 1)])).toBe(phoneFiner)
    expect(after('phone', [...failed, ...repeat(16, CLOUD_RETRY_WINDOWS * 2)])).toBe(phoneThird)

    const failedTwice = [...failed, ...repeat(16, CLOUD_RETRY_WINDOWS * 2), 28]

    expect(after('phone', [...failedTwice, ...repeat(16, CLOUD_RETRY_WINDOWS * 4 - 1)])).toBe(phoneFiner)
    expect(after('phone', [...failedTwice, ...repeat(16, CLOUD_RETRY_WINDOWS * 4)])).toBe(phoneThird)
  })

  it('judges a try on fewer frames than a window', () => {
    stubPointer(true)
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const { clouds, internals, frames } = nearClouds()

    frames(0.028)
    for (let window = 0; window < CLOUD_RETRY_WINDOWS; window++) frames(0.016)

    expect(clouds.resolutionScale).toBe(phoneThird)
    for (let frame = 0; frame < CLOUD_TRY_SAMPLES; frame++) internals.measureFrame(0.028)

    expect(clouds.resolutionScale).toBe(phoneFiner)
  })

  it('tries the volume again at the lowest resolution once frames have been quick for a while', () => {
    const givenUp = [...repeat(40, 4), 25, 19]

    expect(after('phone', [...givenUp, ...repeat(16, CLOUD_RETRY_WINDOWS * 2 - 1)])).toBe('none')
    expect(after('phone', [...givenUp, ...repeat(16, CLOUD_RETRY_WINDOWS * 2)])).toBe(phoneSixth)
    expect(after('phone', [...givenUp, ...repeat(16, CLOUD_RETRY_WINDOWS * 2), 30])).toBe('none')
    expect(after('phone', [...givenUp, ...repeat(16, CLOUD_RETRY_WINDOWS * 2 + 1)])).toBe(phoneSixth)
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

    for (let window = 0; window < 5; window++) frames(0.04)

    expect(internals.shading.volumeReach.targetKilometers).toBe(0)
    expect(followed).toHaveBeenCalledTimes(5)
  })

  it("shrinks the volume's reach over a few seconds instead of taking it off at once", () => {
    stubPointer(true)
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const { internals, frames } = nearClouds()
    const range = internals.shading.volumeRangeKilometers
    const full = range.value

    for (let window = 0; window < 5; window++) frames(0.04)

    expect(range.value).toBe(full)
    // Frames drawn while it fades still pay for most of the volume: the round without it waits.
    internals.measureFrame(0.04)
    expect(internals.adaptive.samples).toEqual([])
    expect(internals.shading.volumeReach.advance(1 / 60)).toBe(1)
    expect(range.value).toBeLessThan(full)
    expect(range.value).toBeGreaterThan(full * 0.9)

    let frame = 0

    // By the same share each second: halfway through, the reach is about 10 km, where the clouds that show most still are.
    for (; frame < 120; frame++) internals.shading.volumeReach.advance(1 / 60)

    expect(range.value).toBeGreaterThan(5)
    expect(range.value).toBeLessThan(20)
    while (internals.shading.volumeReach.advance(1 / 60) === 1) frame++

    expect(range.value).toBe(0)
    // The near layer keeps the volume's clouds where it reached, and their shadows.
    expect(internals.shading.volumeLookKilometers.value).toBe(full)
    // About four seconds at 60 frames per second.
    expect(frame).toBeGreaterThan(200)
    expect(frame).toBeLessThan(260)
  })

  it('caps what auto picks at highestQuality, which slow frames still lower', () => {
    stubPointer(false)
    expect(new Clouds({ highestQuality: 'high' }).quality).toBe('high')
    expect(after('desktop', [30, 30, 19], { highestQuality: 'high' })).toBe(phoneQuarter)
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
