import { describe, expect, it, vi } from 'vitest'

import { ScaleControl } from '../src/controls/ScaleControl.js'
import { Earth } from '../src/core/Earth.js'

describe('ScaleControl while the camera moves', () => {
  it('reads the ground at most every 100 ms during a move, and always at its end', () => {
    const earth = new Earth()
    const scale = new ScaleControl({ earth })
    const read = vi.spyOn(scale as unknown as { computeState(): unknown }, 'computeState')
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    const stop = scale.subscribe(() => {})

    read.mockClear()
    earth.dispatchEvent({ type: 'move' })
    earth.dispatchEvent({ type: 'move' })
    earth.dispatchEvent({ type: 'zoom' })
    const readsWhileMoving = read.mock.calls.length

    now.mockReturnValue(1150)
    earth.dispatchEvent({ type: 'move' })
    earth.dispatchEvent({ type: 'moveend' })

    expect(readsWhileMoving).toBe(1)
    expect(read).toHaveBeenCalledTimes(3)

    stop()
    now.mockRestore()
  })
})
