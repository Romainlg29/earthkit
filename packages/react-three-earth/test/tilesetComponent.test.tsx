// @vitest-environment happy-dom
import { act, createElement, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Earth } from '../src/core/Earth.js'
import type { Tileset as TilesetImpl } from '../src/core/Tileset.js'
import { EarthContext } from '../src/react/context.js'
import { Tileset, type TilesetProps } from '../src/react/Tileset.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CITY = 'https://tiles.test/city/tileset.json'

afterEach(() => vi.restoreAllMocks())

const mount = (strict: boolean) => {
  const earth = new Earth()
  const root = createRoot(document.createElement('div'))
  const render = (children: ReactNode): void => {
    const map = createElement(EarthContext, { value: earth }, children)

    act(() => root.render(strict ? createElement(StrictMode, null, map) : map))
  }
  const show = (props: TilesetProps): TilesetImpl => {
    render(createElement(Tileset, props))

    return [...earth.tilesets][0]!
  }

  return { earth, render, show }
}

describe('<Tileset>', () => {
  it.each([false, true])('puts one tileset on the earth and takes it away (StrictMode: %s)', strict => {
    const { earth, render, show } = mount(strict)
    const tileset = show({ url: CITY, attribution: '© City' })

    expect(earth.tilesets.size).toBe(1)
    expect(earth.getAttributions()).toEqual(['© City'])
    render(null)
    expect(earth.tilesets.size).toBe(0)
    expect(tileset.object.parent).toBeNull()
  })

  it('changes in place what needs no reload, inline arrays and functions included', () => {
    const { show } = mount(false)
    const first = show({ url: CITY, position: [2, 48, 0], onLoad: () => {} })
    const second = show({
      url: CITY,
      position: [2, 49, 0],
      headingDegrees: 90,
      heightOffsetMeters: 5,
      errorTargetPixels: 24,
      memoryBudgetBytes: 1e8,
      pointSizePixels: 5,
      ground: false,
      visible: false,
      onLoad: () => {},
    })

    expect(second).toBe(first)
    expect(second).toMatchObject({
      position: [2, 49, 0],
      headingDegrees: 90,
      heightOffsetMeters: 5,
      errorTargetPixels: 24,
      memoryBudgetBytes: 1e8,
      pointSizePixels: 5,
      ground: false,
      visible: false,
    })
  })

  it('loads another tileset for another url, and disposes the last one', async () => {
    const { earth, show } = mount(false)
    const first = show({ url: CITY })
    const dispose = vi.spyOn(first.tiles, 'dispose')
    const second = show({ url: 'https://tiles.test/town/tileset.json' })

    expect(second).not.toBe(first)
    expect(earth.tilesets.size).toBe(1)
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1))
  })
})
