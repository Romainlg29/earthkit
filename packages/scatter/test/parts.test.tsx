// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

import { Scatter } from '../src/Scatter.js'
import { ScatterContext } from '../src/react/context.js'
import { ScatterContactShadow, ScatterGroundTint, ScatterWindSway } from '../src/react/index.js'
import { geometry } from './harness.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('scatter parts', () => {
  it('turn their settings on while mounted, keep each other and the rest, and restore the defaults', () => {
    const scatter = new Scatter({ geometry, createWorker: null, spacingMeters: 40 })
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
    expect(scatter.settings).toMatchObject({ spacingMeters: 40, groundTint: '#123456', contactShadowOpacity: 0.5, windSwayDegrees: 4 })
    act(() =>
      root.render(
        <ScatterContext value={scatter}>
          <ScatterWindSway degrees={4} />
        </ScatterContext>,
      ),
    )
    expect(scatter.settings).toMatchObject({ spacingMeters: 40, groundTint: null, contactShadowOpacity: 0, windSwayDegrees: 4 })
    act(() => root.unmount())
    expect(scatter.settings.windSwayDegrees).toBe(0)
  })

  it('throws, stating the fix, outside <Scatter>', () => {
    const root = createRoot(document.createElement('div'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(() => act(() => root.render(<ScatterWindSway />))).toThrow('<ScatterWindSway> must sit inside <Scatter>.')
    error.mockRestore()
  })
})
