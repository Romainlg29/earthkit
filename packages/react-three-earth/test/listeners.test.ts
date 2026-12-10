import { afterEach, describe, expect, it, vi } from 'vitest'

import { addListener, notifyListeners } from '../src/plugins/listeners.js'

describe('plugin registry listeners', () => {
  afterEach(() => vi.restoreAllMocks())

  it('calls every listener and stops calling one after it unsubscribes', () => {
    const set = new Set<() => void>()
    const first = vi.fn()
    const second = vi.fn()
    const unsubscribe = addListener(set, first)

    addListener(set, second)
    notifyListeners(set, 'Registry')
    unsubscribe()
    notifyListeners(set, 'Registry')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)
  })

  it('logs a throwing listener with the label and still calls the rest', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const set = new Set<() => void>()
    const thrown = new Error('boom')
    const after = vi.fn()

    addListener(set, () => {
      throw thrown
    })
    addListener(set, after)
    notifyListeners(set, 'RenderPassRegistry')
    expect(error).toHaveBeenCalledWith('RenderPassRegistry: a listener threw.', thrown)
    expect(after).toHaveBeenCalledTimes(1)
  })

  it('lets a listener unsubscribe another during the call without skipping it', () => {
    const set = new Set<() => void>()
    const later = vi.fn()
    let unsubscribeLater = () => {}

    addListener(set, () => unsubscribeLater())
    unsubscribeLater = addListener(set, later)
    notifyListeners(set, 'Registry')
    expect(later).toHaveBeenCalledTimes(1)
  })
})
