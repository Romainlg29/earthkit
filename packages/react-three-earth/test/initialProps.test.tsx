// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useWarnWhenInitialPropChanges } from '../src/react/initialProps.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const Probe = ({ value }: { value: unknown }) => {
  useWarnWhenInitialPropChanges('Earth', 'initialView', value)

  return null
}

afterEach(() => vi.restoreAllMocks())

describe('useWarnWhenInitialPropChanges', () => {
  it('stays quiet while the value is the same by value, and warns once, naming the fix, when it changes', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const root = createRoot(document.createElement('div'))

    act(() => root.render(createElement(Probe, { value: { zoom: 3 } })))
    act(() => root.render(createElement(Probe, { value: { zoom: 3 } })))
    expect(warn).not.toHaveBeenCalled()
    act(() => root.render(createElement(Probe, { value: { zoom: 4 } })))
    act(() => root.render(createElement(Probe, { value: { zoom: 5 } })))
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0]![0]).toContain('key')
    act(() => root.unmount())
  })
})
