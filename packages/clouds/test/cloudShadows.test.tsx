// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'

import type { Clouds } from '../src/Clouds.js'
import { CloudsContext } from '../src/react/context.js'
import { CloudShadows } from '../src/react/index.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('<CloudShadows>', () => {
  it('is on while mounted and off after', () => {
    const setSettings = vi.fn()
    const root = createRoot(document.createElement('div'))
    act(() => root.render(<CloudsContext value={{ setSettings } as unknown as Clouds}><CloudShadows /></CloudsContext>))
    expect(setSettings).toHaveBeenLastCalledWith({ shadows: true })
    act(() => root.unmount())
    expect(setSettings).toHaveBeenLastCalledWith({ shadows: false })
  })
})
