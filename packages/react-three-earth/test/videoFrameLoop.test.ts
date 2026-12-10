import { afterEach, describe, expect, it, vi } from 'vitest'

import { VideoSource } from '../src/core/sources.js'

const corners = [
  [0, 1],
  [1, 1],
  [1, 0],
  [0, 0],
] as never

/** Exposes the frame loop with a fake `<video>` in place of the DOM one. */
class FrameLoopProbe extends VideoSource {
  constructor(video: unknown) {
    super({ urls: ['video.mp4'], coordinates: corners })
    this.element = video as HTMLVideoElement
  }

  start(): void {
    this.startFrameLoop()
  }

  stop(): void {
    this.stopFrameLoop()
  }
}

const fakeVideo = (withVideoFrames: boolean) => {
  const video = { currentTime: 0 } as Record<string, unknown>

  if (withVideoFrames) {
    video.requestVideoFrameCallback = vi.fn(() => 7)
    video.cancelVideoFrameCallback = vi.fn()
  }

  return video
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('VideoSource frame loop, cancelling video and animation frames', () => {
  it('cancels only the video frame callback it scheduled', () => {
    const requestAnimationFrame = vi.fn(() => 7)
    const cancelAnimationFrame = vi.fn()

    vi.stubGlobal('requestAnimationFrame', requestAnimationFrame)
    vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrame)
    const video = fakeVideo(true)
    const probe = new FrameLoopProbe(video)

    probe.start()
    probe.stop()
    expect(video.cancelVideoFrameCallback).toHaveBeenCalledWith(7)
    expect(cancelAnimationFrame).not.toHaveBeenCalled()
    expect(requestAnimationFrame).not.toHaveBeenCalled()
  })

  it('cancels only the animation frame where there are no video frame callbacks', () => {
    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn(() => 9),
    )
    const cancelAnimationFrame = vi.fn()

    vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrame)
    const video = fakeVideo(false)
    const probe = new FrameLoopProbe(video)

    probe.start()
    probe.stop()
    expect(cancelAnimationFrame).toHaveBeenCalledExactlyOnceWith(9)
  })
})

describe('VideoSource frame loop, retries', () => {
  it('cancels the animation frame of a retry, not a video frame callback', () => {
    let nextAnimationFrame: (() => void) | null = null

    vi.stubGlobal(
      'requestAnimationFrame',
      vi.fn((callback: () => void) => {
        nextAnimationFrame = callback

        return 3
      }),
    )
    const cancelAnimationFrame = vi.fn()

    vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrame)
    const video = fakeVideo(true)
    const probe = new FrameLoopProbe(video)
    // A layer is showing and its last draw is still pending, so a decoded frame is retried on the next animation frame.
    const pending = { recompositionsPending: 1, invalidate: vi.fn(), layer: { readBounds: () => null } }

    ;(probe as unknown as { overlays: Set<unknown> }).overlays.add(pending)
    let onVideoFrame: () => void = () => {}

    video.requestVideoFrameCallback = vi.fn((callback: () => void) => {
      onVideoFrame = callback

      return 7
    })
    video.currentTime = 1
    probe.start()
    onVideoFrame()
    expect(nextAnimationFrame).not.toBeNull()
    probe.stop()
    expect(cancelAnimationFrame).toHaveBeenCalledExactlyOnceWith(3)
    expect(video.cancelVideoFrameCallback).not.toHaveBeenCalled()
  })
})
