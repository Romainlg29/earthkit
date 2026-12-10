// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'

import { Clouds } from '../src/Clouds.js'
import { CloudsContext } from '../src/react/context.js'
import { CloudShadows } from '../src/react/index.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('<CloudShadows>', () => {
  it('is on while mounted and off after, keeping the other settings', () => {
    const clouds = new Clouds({ coverage: 0.3, windMetersPerSecond: 7, shadows: false })
    const root = createRoot(document.createElement('div'))

    act(() =>
      root.render(
        <CloudsContext value={clouds}>
          <CloudShadows />
        </CloudsContext>,
      ),
    )
    expect(clouds.state.shadows).toBe(true)
    expect(clouds.state.coverage).toBe(0.3)
    act(() => root.unmount())
    expect(clouds.state.shadows).toBe(false)
    expect(clouds.state.windMetersPerSecond).toBe(7)
  })
})
