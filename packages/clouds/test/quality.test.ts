import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLOUD_FRAME_SAMPLES, CLOUD_SLOWEST_FRAME_SECONDS, Clouds, detectCloudQuality, framesTooSlow } from '../src/index.js'

const stubPointer = (coarse: boolean): void => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' && coarse }))
}

/** The protected parts the adaptive quality reads and writes. */
interface AdaptiveClouds {
  qualityValue: string
  adaptiveQuality: boolean
  frameSamples: number[]
  shading: { volumeRangeKilometers: { value: number } }
  cameraPositionMeters: { set(x: number, y: number, z: number): void }
  measureFrame(deltaSeconds: number): void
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

  it('drops to high for good after slow frames near the clouds, and keeps ultra after fast ones', () => {
    stubPointer(false)
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})

    for (const [frameSeconds, expected] of [
      [1 / 30, 'high'],
      [1 / 120, 'ultra'],
    ] as const) {
      const clouds = new Clouds()
      const internals = clouds as unknown as AdaptiveClouds

      expect(clouds.quality).toBe('ultra')
      internals.shading.volumeRangeKilometers.value = 50
      internals.cameraPositionMeters.set(6_378_137 + 1000, 0, 0)
      for (let frame = 0; frame < CLOUD_FRAME_SAMPLES; frame++) internals.measureFrame(frameSeconds)

      expect(clouds.quality).toBe(expected)
      expect(internals.adaptiveQuality).toBe(false)
      if (expected === 'high') expect(internals.shading.volumeRangeKilometers.value).toBe(0)
    }

    expect(info).toHaveBeenCalledTimes(1)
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
    expect(internals.frameSamples).toEqual([])
    expect((new Clouds({ quality: 'ultra' }) as unknown as AdaptiveClouds).adaptiveQuality).toBe(false)
  })
})
