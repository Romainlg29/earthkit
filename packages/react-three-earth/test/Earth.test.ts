import { describe, expect, it, vi } from 'vitest'

import { Atmosphere } from '../src/core/Atmosphere.js'
import { Earth } from '../src/core/Earth.js'
import { Imagery } from '../src/core/Imagery.js'
import { Terrain } from '../src/core/Terrain.js'
import { QuantizedMeshSource, RasterTileSource } from '../src/core/sources.js'

describe('Earth.inspect', () => {
  it('reports an empty earth as plain JSON', () => {
    const earth = new Earth({ date: new Date('2026-11-22T07:00:00Z') })
    const inspection = earth.inspect()

    expect(inspection).toEqual({
      date: '2026-11-22T07:00:00.000Z',
      updateMilliseconds: 0,
      terrain: null,
      tilesets: [],
      imageryLayers: 0,
      camera: null,
      loaded: false,
      idle: false,
      shadersCompiling: 0,
      shadersKept: 0,
      view: { mode: '3d', morph: 0, anchorLongitudeDegrees: 0, anchorLatitudeDegrees: 0 },
      atmosphere: null,
      plugins: {},
      renderPasses: [],
      drapedLayers: [],
      terrainShadings: [],
      sunShadows: [],
      skyLayers: [],
    })
    // The browser checks read the inspection as JSON, so it must survive that round trip
    // oxlint-disable-next-line unicorn/prefer-structured-clone
    expect(JSON.parse(JSON.stringify(inspection))).toEqual(inspection)
  })

  it('reports the terrain url and memory budget before any tile loads', () => {
    const earth = new Earth()

    earth.setTerrain(new Terrain({ sources: [new QuantizedMeshSource({ url: 'https://example.com/terrain' })], memoryBudgetBytes: 100e6 }))
    expect(earth.inspect().terrain).toMatchObject({ tilesLoaded: 0, tilesDownloading: 0, memoryBudgetBytes: 100e6 })
  })
})

describe('Earth.dispose', () => {
  it('leaves the terrain and atmosphere it disposed safe to detach and dispose again, as <Terrain> and <Atmosphere> do after it', () => {
    const earth = new Earth()
    const terrain = new Terrain({ sources: [new QuantizedMeshSource({ url: 'https://example.com/terrain' })] })

    earth.setTerrain(terrain)
    earth.addImagery(new Imagery({ sources: [new RasterTileSource({ url: 'https://example.com/{z}/{x}/{y}.png' })] }))
    const atmosphere = new Atmosphere()

    earth.setAtmosphere(atmosphere)
    const tilesDispose = vi.spyOn((terrain as unknown as { tiles: { dispose(): void } }).tiles, 'dispose')
    const atmosphereDispose = vi.spyOn(atmosphere.context, 'dispose')

    // <Earth>'s clean-up runs before its children's: it disposes the terrain and atmosphere they own.
    earth.dispose()
    expect(tilesDispose).toHaveBeenCalledTimes(1)
    expect(atmosphereDispose).toHaveBeenCalledTimes(1)
    expect(() => {
      earth.setTerrain(null)
      terrain.dispose()
      earth.setAtmosphere(null)
      atmosphere.dispose()
    }).not.toThrow()
    // The tiles once; the atmosphere's context frees nothing twice (it can be installed again after a dispose).
    expect(tilesDispose).toHaveBeenCalledTimes(1)
    expect(earth.terrain).toBeNull()
    expect(earth.atmosphere).toBeNull()
  })
})
