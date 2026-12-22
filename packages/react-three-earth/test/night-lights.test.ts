import { Matrix4, Object3D, Vector3 } from 'three'
import type { Node } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { NightLights } from '../src/core/earth/nightLights.js'
import { Imagery } from '../src/core/Imagery.js'
import { nightShare, nightShareAt } from '../src/core/nightLight.js'
import { MapStyleSource, RasterTileSource } from '../src/core/sources.js'
import { TerrainShadingRegistry } from '../src/plugins/terrainShadings.js'
import { DEFAULT_WINDOW_LIGHTS } from '../src/vector/extrusions/windowLights.js'

const raster = () => new RasterTileSource({ url: 'https://tiles.test/{z}/{x}/{y}.png' })
const elevationSine = (degrees: number) => Math.sin((degrees * Math.PI) / 180)
const style = () => new MapStyleSource({ style: { version: 8, sources: {}, layers: [] }, createWorker: null })

describe('nightShare', () => {
  it('is 0 by day, 1 in the dark, and grows through dusk', () => {
    expect(nightShare(elevationSine(30))).toBe(0)
    expect(nightShare(elevationSine(1.5))).toBe(0)
    expect(nightShare(elevationSine(-8))).toBe(1)
    const dusk = [0, -2, -4, -6].map(degrees => nightShare(elevationSine(degrees)))

    expect(dusk).toEqual(dusk.toSorted((left, right) => left - right))
    expect(dusk[0]).toBeGreaterThan(0)
    expect(dusk[3]).toBeLessThan(1)
  })

  it('falls on the side of the Earth the sun has left', () => {
    const sun = new Vector3(1, 0, 0)

    expect(nightShareAt(new Vector3(6_378_137, 0, 0), sun)).toBe(0)
    expect(nightShareAt(new Vector3(-6_378_137, 0, 0), sun)).toBe(1)
  })
})

describe('Imagery.nightLights', () => {
  it('reaches every overlay, and back to an ordinary layer', () => {
    const imagery = new Imagery({ sources: [raster(), raster()], nightLights: 0.5 })

    expect(imagery.overlays.map(overlay => overlay.nightLights)).toEqual([0.5, 0.5])
    imagery.nightLights = null
    expect(imagery.overlays.map(overlay => overlay.nightLights)).toEqual([null, null])
  })

  it('states the fix for a wrong brightness', () => {
    expect(() => new Imagery({ sources: [raster()], nightLights: -1 })).toThrow('nightLights must be 0 or more')
  })

  it('shades the terrain only while a layer asks for it', () => {
    const shadings = new TerrainShadingRegistry()
    const layer = new Imagery({ sources: [raster()] })
    const lights = new NightLights({ shadings, imagery: new Set([layer]), earth: new Object3D() })
    const sun = new Vector3(1, 0, 0)

    lights.update(sun)
    expect(shadings.ordered()).toHaveLength(0)
    layer.nightLights = 1
    lights.update(sun)
    lights.update(sun)
    expect(shadings.ordered().map(shading => shading.name)).toEqual(['earthkit:night-lights'])
    layer.nightLights = null
    lights.update(sun)
    expect(shadings.ordered()).toHaveLength(0)
  })

  it('turns the sun into the axes of an earth that is itself turned', () => {
    const earth = new Object3D()
    const lights = new NightLights({ shadings: new TerrainShadingRegistry(), imagery: new Set([new Imagery({ sources: [raster()], nightLights: 1 })]), earth })

    earth.matrixWorld.copy(new Matrix4().makeRotationZ(Math.PI / 2))
    lights.update(new Vector3(1, 0, 0))
    const { sunDirection } = lights as unknown as { sunDirection: Node & { value: Vector3 } }

    expect(sunDirection.value.y).toBeCloseTo(1)
  })
})

describe('MapStyleSource.setWindowLights', () => {
  it('lights and darkens the buildings of overlays made before and after', () => {
    const source = style()
    const before = source.createOverlay({ opacity: 1 })

    source.setWindowLights(true)
    const after = source.createOverlay({ opacity: 1 })

    expect(before.extrusions?.windows.lights).toEqual(DEFAULT_WINDOW_LIGHTS)
    expect(after.extrusions?.windows.lights).toEqual(DEFAULT_WINDOW_LIGHTS)
    source.setWindowLights({ litShare: 0.7 })
    expect(before.extrusions?.windows.lights?.litShare).toBe(0.7)
    source.setWindowLights(false)
    expect(after.extrusions?.windows.lights).toBeNull()
    before.dispose()
    after.dispose()
  })

  it('states the fix for wrong settings', () => {
    expect(() => new MapStyleSource({ style: { version: 8, sources: {}, layers: [] }, windowLights: { litShare: 2 } })).toThrow('litShare must be from 0 to 1')
    expect(() => style().setWindowLights({ spacingMeters: 0 })).toThrow('more than half a metre')
  })
})
