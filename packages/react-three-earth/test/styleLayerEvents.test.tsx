// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

import type { LayerEventType } from '../src/core/LayerEvents.js'
import { useStyleLayerEvents } from '../src/react/styleLayerEvents.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({ earth: null as unknown }))

vi.mock('../src/react/context.js', () => ({ useEarth: () => mocks.earth }))

describe('useStyleLayerEvents', () => {
  it('subscribes only the handlers given, for the layer id, and unsubscribes on unmount', () => {
    const removes = [vi.fn(), vi.fn(), vi.fn()]
    const addEventListener = vi.fn(
      (_type: LayerEventType, _listener: unknown, _options: { layers: string[] }) => removes[addEventListener.mock.calls.length - 1]!,
    )
    const addCursor = vi.fn(() => removes[2]!)
    const earth = { layerEvents: { addEventListener, addCursor, addHoverState: vi.fn() } }

    mocks.earth = earth
    const Probe = ({ onClick }: { onClick: () => void }) => {
      useStyleLayerEvents('roads', { onClick, onPointerEnter: onClick, cursor: 'pointer' })

      return null
    }
    const root = createRoot(document.createElement('div'))
    const render = (onClick: () => void) => act(() => root.render(<Probe onClick={onClick} />))

    render(() => {})
    expect(addEventListener.mock.calls.map(call => [call[0], call[2].layers])).toEqual([
      ['click', ['roads']],
      ['pointerenter', ['roads']],
    ])
    expect(addCursor).toHaveBeenCalledWith(['roads'], 'pointer', { tolerancePixels: 0 })
    // A new arrow each render subscribes nothing again.
    render(() => {})
    expect(addEventListener).toHaveBeenCalledTimes(2)
    act(() => root.unmount())
    for (const remove of removes) expect(remove).toHaveBeenCalled()
  })
})
