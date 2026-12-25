// @vitest-environment happy-dom
import { StormClouds } from '@earthkit/clouds'
import { act, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

import type { Storm as StormImpl } from '../src/index.js'
import { Storm } from '../src/react/index.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({ stormClouds: null as unknown, installed: new Set<unknown>() }))

vi.mock('@earthkit/clouds/react', () => ({ useStormCloudsInstance: () => mocks.stormClouds }))
vi.mock('@earthkit/globe/react', async importOriginal => ({
  ...(await importOriginal<object>()),
  useInstallPlugin: (plugin: unknown) => void mocks.installed.add(plugin),
}))

it('keeps one storm over renders with the same values, and passes its events on', () => {
  mocks.stormClouds = new StormClouds()
  let storm: StormImpl | null = null
  const onFlash = vi.fn()
  const root = createRoot(document.createElement('div'))
  const render = (rain: number) =>
    act(() =>
      root.render(
        <StrictMode>
          <Storm ref={instance => void (storm = instance)} position={[2, 48]} rain={rain} onFlash={onFlash} />
        </StrictMode>,
      ),
    )

  render(1)
  const first = storm! as StormImpl
  const setSettings = vi.spyOn(first, 'setSettings')

  render(1)
  expect(storm).toBe(first)
  expect(setSettings).not.toHaveBeenCalled()
  render(0.5)
  expect(first.state.rain).toBe(0.5)

  const discharge = { kind: 'cloud' }

  ;(first as unknown as { events: { dispatchEvent: (event: object) => void } }).events.dispatchEvent({ type: 'flash', discharge })
  expect(onFlash).toHaveBeenCalledExactlyOnceWith(discharge)
  act(() => root.unmount())
})
