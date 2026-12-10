import { describe, expect, it, vi } from 'vitest'

import type { Earth } from '../src/core/Earth.js'
import { disposeEarth, markConnected, markDisconnected } from '../src/react/earthConnection.js'

const fakeEarth = () => ({ dispose: vi.fn() }) as unknown as Earth & { dispose: ReturnType<typeof vi.fn> }

describe('earthConnection', () => {
  it('disposes at once when no <Earth> is connected', () => {
    const earth = fakeEarth()

    disposeEarth(earth)
    expect(earth.dispose).toHaveBeenCalledTimes(1)
  })

  it('waits for <Earth> to leave the canvas, then disposes once', async () => {
    const earth = fakeEarth()

    markConnected(earth)
    disposeEarth(earth)
    expect(earth.dispose).not.toHaveBeenCalled()
    markDisconnected(earth)
    await Promise.resolve()
    expect(earth.dispose).toHaveBeenCalledTimes(1)
  })

  it('does not dispose when <Earth> reconnects in the same commit', async () => {
    const earth = fakeEarth()

    markConnected(earth)
    disposeEarth(earth)
    markDisconnected(earth)
    markConnected(earth)
    await Promise.resolve()
    expect(earth.dispose).not.toHaveBeenCalled()
  })
})
