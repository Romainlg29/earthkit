// @vitest-environment happy-dom
import { Clouds, StormClouds } from '@earthkit/clouds'
import { act, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'

import { FrontClouds as FrontCloudsImpl, type Storm } from '../src/index.js'
import { FrontClouds, SquallLine } from '../src/react/index.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({ clouds: null as unknown, stormClouds: null as unknown, installed: new Set<unknown>() }))

vi.mock('@earthkit/clouds/react', () => ({ useCloudsInstance: () => mocks.clouds, useStormCloudsInstance: () => mocks.stormClouds }))
vi.mock('@earthkit/globe/react', async importOriginal => {
  const { useLayoutEffect } = await import('react')

  return {
    ...(await importOriginal<object>()),
    useInstallPlugin: (plugin: unknown) =>
      useLayoutEffect(() => {
        mocks.installed.add(plugin)

        return () => void mocks.installed.delete(plugin)
      }, [plugin]),
  }
})

const mount = () => {
  const root = createRoot(document.createElement('div'))

  return { render: (children: ReactNode) => act(() => root.render(<StrictMode>{children}</StrictMode>)), unmount: () => act(() => root.unmount()) }
}

beforeEach(() => {
  mocks.clouds = new Clouds()
  mocks.stormClouds = new StormClouds()
  mocks.installed.clear()
})

it('<FrontClouds> keeps one front over its props’ changes, and takes it off with it', () => {
  const { render, unmount } = mount()

  render(<FrontClouds position={[2, 48]} date={new Date(0)} />)
  const [front] = [...mocks.installed] as [FrontCloudsImpl]

  expect(front).toBeInstanceOf(FrontCloudsImpl)
  const setSettings = vi.spyOn(front, 'setSettings')

  render(<FrontClouds position={[2, 48]} date={new Date(0)} />)
  expect(setSettings).not.toHaveBeenCalled()
  render(<FrontClouds position={[2, 48]} date={new Date(1000)} kind="warm" />)
  expect(front.state).toMatchObject({ kind: 'warm', date: new Date(1000) })
  expect([...mocks.installed]).toEqual([front])
  unmount()
  expect(mocks.installed.size).toBe(0)
})

it('<SquallLine> keeps its storms as the front changes, and has as many as its length holds', () => {
  const { render, unmount } = mount()
  const storms = () => [...mocks.installed] as Storm[]

  render(<SquallLine position={[2, 48]} headingDegrees={90} />)
  const before = storms()

  expect(before).toHaveLength(8)
  render(<SquallLine position={[2, 48]} headingDegrees={100} />)
  expect(storms()).toEqual(before)
  expect(before[0]!.state.windDirectionDegrees).toBeCloseTo(280, 0)
  render(<SquallLine position={[2, 48]} lengthMeters={20_000} />)
  expect(storms()).toHaveLength(3)
  unmount()
})
