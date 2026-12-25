// @vitest-environment happy-dom
import { act, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'

import type { CloudBand as CloudBandImpl } from '../src/cloudBands.js'
import { Clouds, StormClouds } from '../src/index.js'
import { CloudsContext } from '../src/react/context.js'
import { CloudBand } from '../src/react/index.js'
import { groundCamera, install } from './installClouds.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('@earthkit/globe/react', async importOriginal => {
  const earth = { requestFrame: () => {} }

  return { ...(await importOriginal<object>()), useEarth: () => earth }
})

const shadingOf = (clouds: Clouds) => (clouds as unknown as { shading: { coverage: { value: number }; bands: { bands: Set<CloudBandImpl> } } }).shading

describe('Clouds.createBand', () => {
  it('draws a clear layer for its band, dims the sky under it, and stays so through setSettings', () => {
    const clouds = new Clouds({ coverage: 0, quality: 'high' })
    const atmosphere = { sunOcclusion: 0, overcastTopMeters: 0, sunDirectionECEF: new Vector3(1, 0, 0) }
    const camera = groundCamera()
    const { update } = install(clouds, atmosphere, { camera })

    update()
    expect(shadingOf(clouds).coverage.value).toBe(0)
    expect(atmosphere.sunOcclusion).toBe(0)
    const band = clouds.createBand()

    band.position.copy(camera.position)
    band.startMeters = -100_000
    update()
    expect(shadingOf(clouds).coverage.value).toBeGreaterThan(0)
    expect(atmosphere.sunOcclusion).toBeGreaterThan(0.5)
    clouds.setSettings({ coverage: 0, altitudeMeters: 2000 })
    update()
    expect(shadingOf(clouds).coverage.value).toBeGreaterThan(0)
    band.dispose()
    update()
    expect(shadingOf(clouds).coverage.value).toBe(0)
  })

  it('states the fix on a layer of storms', () => {
    expect(() => new StormClouds().createBand()).toThrow(/createBand\(\) on a Clouds layer/)
  })
})

describe('<CloudBand>', () => {
  it('has one band while mounted, and puts a prop taken away back to its default', () => {
    const clouds = new Clouds()
    const { bands } = shadingOf(clouds).bands
    const root = createRoot(document.createElement('div'))
    const render = (props: { coverage?: number }) =>
      act(() =>
        root.render(
          <StrictMode>
            <CloudsContext value={clouds}>
              <CloudBand position={[0, 0]} headingDegrees={45} {...props} />
            </CloudsContext>
          </StrictMode>,
        ),
      )

    render({ coverage: 0.4 })
    expect(bands.size).toBe(1)
    const [band] = bands

    expect(band).toMatchObject({ headingDegrees: 45, coverage: 0.4 })
    expect(band!.position.x).toBeCloseTo(6_378_137)
    render({})
    expect([...bands]).toEqual([band])
    expect(band!.coverage).toBe(1)
    act(() => root.unmount())
    expect(bands.size).toBe(0)
  })
})
