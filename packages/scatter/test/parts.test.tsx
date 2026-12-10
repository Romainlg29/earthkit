// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

import type { Scatter, ScatterSettings } from '../src/Scatter.js'
import { ScatterContext } from '../src/react/context.js'
import { ScatterContactShadow, ScatterGroundTint, ScatterWindSway } from '../src/react/index.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('scatter parts', () => {
  it('turn their settings on while mounted and back to the defaults when unmounted', () => {
    const calls: Array<Partial<ScatterSettings>> = []
    const scatter = { setSettings: vi.fn((settings: Partial<ScatterSettings>) => calls.push(settings)) } as unknown as Scatter
    const root = createRoot(document.createElement('div'))
    act(() =>
      root.render(
        <ScatterContext value={scatter}>
          <ScatterGroundTint color="#123456" />
          <ScatterContactShadow opacity={0.5} />
          <ScatterWindSway degrees={4} />
        </ScatterContext>,
      ),
    )
    expect(calls).toEqual([
      { groundTint: '#123456', groundTintOpacity: 0.6 },
      { contactShadowOpacity: 0.5, contactShadowRadius: 1, contactShadowDistanceMeters: 300 },
      { windSwayDegrees: 4, windDirectionDegrees: 90, windSwayFrequencyHertz: 0.4 },
    ])
    calls.length = 0
    act(() => root.unmount())
    expect(calls.map(call => Object.keys(call)[0]).sort()).toEqual(['contactShadowOpacity', 'groundTint', 'windSwayDegrees'])
    expect(calls.find(call => 'windSwayDegrees' in call)!.windSwayDegrees).toBe(0)
  })

  it('throws, stating the fix, outside <Scatter>', () => {
    const root = createRoot(document.createElement('div'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(() => act(() => root.render(<ScatterWindSway />))).toThrow('<ScatterWindSway> must sit inside <Scatter>.')
    error.mockRestore()
  })
})
