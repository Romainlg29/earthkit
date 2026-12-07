import { afterEach, describe, expect, it, vi } from 'vitest'

import { ListenerSet } from '../src/plugins/ListenerSet.js'

describe('ListenerSet', () => {
  afterEach(() => vi.restoreAllMocks())

  it('calls every listener and stops calling one after it unsubscribes', () => {
    const set = new ListenerSet()
    const first = vi.fn()
    const second = vi.fn()
    const unsubscribe = set.add(first)
    set.add(second)
    set.notify('Registry')
    unsubscribe()
    set.notify('Registry')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)
  })

  it('logs a throwing listener with the label and still calls the rest', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const set = new ListenerSet()
    const thrown = new Error('boom')
    const after = vi.fn()
    set.add(() => {
      throw thrown
    })
    set.add(after)
    set.notify('RenderPassRegistry')
    expect(error).toHaveBeenCalledWith('RenderPassRegistry: a listener threw.', thrown)
    expect(after).toHaveBeenCalledTimes(1)
  })

  it('lets a listener unsubscribe another during the call without skipping it', () => {
    const set = new ListenerSet()
    const later = vi.fn()
    let unsubscribeLater = () => {}
    set.add(() => unsubscribeLater())
    unsubscribeLater = set.add(later)
    set.notify('Registry')
    expect(later).toHaveBeenCalledTimes(1)
  })
})
