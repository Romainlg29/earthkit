import type { Color, OrthographicCamera, RenderTarget } from 'three'
import { Group, Matrix4, Vector2, Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { WaveMesh } from '../src/waves/WaveMesh.js'
import { laidSurface, shade, webgpu } from './helpers/meshFixtures.js'

/** A terrain stand-in that records its draws and says where its ground is. */
const fakeTerrain = (groundMeters: number | null = 0) => {
  return {
    visibleTilesVersion: 0,
    renderTiles: vi.fn(() => true),
    sampleElevation: vi.fn(() => groundMeters),
  }
}

describe('WaveDepthCache', () => {
  it('draws the ground again only when the mesh moves, or now and then when tiles change', () => {
    const renderer = webgpu()
    const surface = laidSurface(30, renderer)
    const mesh = new WaveMesh(surface, shade)
    const terrain = fakeTerrain()
    const earth = new Group()
    const source = { renderer, terrain: terrain as never, earth }
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)

    mesh.update(true, source)
    expect(terrain.renderTiles).toHaveBeenCalledTimes(1)
    expect(mesh.ground.valid.value).toBe(1)
    // The shore pass follows each draw, in one submit: the cracks filled, seeds, the water's level and its six passes, the
    // jump flood's ten steps (768 texels), the ground, and the shore's blur across and down.
    expect((vi.mocked(renderer.compute).mock.lastCall![0] as unknown[]).length).toBe(22)
    expect(() => mesh.setSurf(-1, 8)).toThrow(/surf's height/)
    expect(() => mesh.setSurf(1, 0)).toThrow(/surf's period/)
    // Covers the outer ring: 2 × 48 of its 128 m cells.
    expect(mesh.ground.halfSizeMeters.value).toBe(48 * 128)
    expect(mesh.ground.target.width).toBe(96 * 8)
    mesh.update(true, source)
    expect(terrain.renderTiles).toHaveBeenCalledTimes(1)
    // Tiles changed: not before the refresh interval.
    terrain.visibleTilesVersion++
    now.mockReturnValue(1900)
    mesh.update(true, source)
    expect(terrain.renderTiles).toHaveBeenCalledTimes(1)
    now.mockReturnValue(2000)
    mesh.update(true, source)
    expect(terrain.renderTiles).toHaveBeenCalledTimes(2)
    // Lower: finer cells, a smaller square, drawn at once.
    surface.cameraHeightMeters = 3
    surface.cameraHeightAboveSeaMeters = 3
    mesh.update(true, source)
    expect(terrain.renderTiles).toHaveBeenCalledTimes(3)
    expect(mesh.ground.halfSizeMeters.value).toBe((48 * 128) / 8)
    // Without a terrain nothing is known: the mesh lies at sea level over everything.
    mesh.update(true, { renderer, terrain: null, earth })
    expect(mesh.ground.valid.value).toBe(0)
    now.mockRestore()
  })
})

describe('WaveDepthCache, bathymetry', () => {
  it('draws the bathymetry with the ground, and again now and then when its tiles change', () => {
    const renderer = webgpu()
    const surface = laidSurface(30, renderer)
    const mesh = new WaveMesh(surface, shade)
    const terrain = fakeTerrain()
    const bathymetry = { terrain: fakeTerrain(), seaLevelMeters: 0 }
    const earth = new Group()
    const source = { renderer, terrain: terrain as never, earth, bathymetry: bathymetry as never }
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)

    mesh.update(true, source)
    expect(bathymetry.terrain.renderTiles).toHaveBeenCalledTimes(1)
    expect(mesh.ground.bathymetryValid.value).toBe(1)
    // Drawn at the cache's size into the terrain's target (copied out in between), cleared to nothing known with elevation
    // 0, so it filters weighted by what was drawn.
    expect((mesh.ground.seafloor.image as { width: number }).width).toBe(mesh.ground.texels)
    const call = bathymetry.terrain.renderTiles.mock.lastCall as unknown as [unknown, unknown, unknown, { clearColor: Color; clearAlpha: number }]

    expect(call[2]).toBe(mesh.ground.target)
    expect(call[3].clearColor.getHex()).toBe(0)
    expect(call[3].clearAlpha).toBe(0)
    bathymetry.terrain.visibleTilesVersion++
    now.mockReturnValue(1500)
    mesh.update(true, source)
    expect(bathymetry.terrain.renderTiles).toHaveBeenCalledTimes(1)
    now.mockReturnValue(2100)
    mesh.update(true, source)
    expect(bathymetry.terrain.renderTiles).toHaveBeenCalledTimes(2)
    // Its tiles alone changing draw the terrain's again too (one view of the place for both).
    expect(terrain.renderTiles).toHaveBeenCalledTimes(2)
    // Without it, nothing is known of it.
    mesh.update(true, { renderer, terrain: terrain as never, earth })
    expect(mesh.ground.bathymetryValid.value).toBe(0)
    now.mockRestore()
  })
})

// 768 texels across 12 288 m: 16 m a texel.
const halfSizeMeters = 6144
const texelMeters = 16
/** A cache over a terrain that records each draw: the strip's size in the target and what its camera covers. */
const scrollingCache = (bathymetry = false) => {
  const renderer = webgpu()
  const surface = laidSurface(30, renderer)
  const ground = new WaveMesh(surface, shade).ground
  const draws: { width: number; height: number; widthMeters: number; heightMeters: number; east: number; north: number }[] = []
  const record = (_renderer: unknown, camera: OrthographicCamera, target: RenderTarget) => {
    // The camera's place on the plane: its world matrix over the plane's frame (the earth's is the identity here).
    const local = new Matrix4().copy(surface.planeFrame).invert().multiply(camera.matrixWorld)
    const position = new Vector3().setFromMatrixPosition(local)

    draws.push({
      width: target.viewport.z,
      height: target.viewport.w,
      widthMeters: camera.right - camera.left,
      heightMeters: camera.top - camera.bottom,
      east: position.x,
      north: position.y,
    })

    return true
  }
  const terrain = { visibleTilesVersion: 0, exaggeration: 1, renderTiles: vi.fn(record) }
  const seafloor = bathymetry ? { terrain: { visibleTilesVersion: 0, exaggeration: 1, renderTiles: vi.fn(() => true) }, seaLevelMeters: 0 } : null
  const earth = new Group()
  const update = (east: number, north: number) =>
    ground.update({ renderer, terrain: terrain as never, earth, bathymetry: seafloor as never }, new Vector2(east, north), halfSizeMeters)

  return { renderer, surface, ground, terrain, seafloor, draws, update }
}
const area = (draws: { width: number; height: number }[]) => draws.reduce((sum, draw) => sum + draw.width * draw.height, 0)

describe('WaveDepthCache, scrolling strips', () => {
  it('draws only the strips a move uncovers, each from a camera over it alone', () => {
    const { renderer, ground, draws, update } = scrollingCache()

    update(0, 0)
    expect(draws).toHaveLength(1)
    expect(area(draws)).toBe(768 * 768)
    draws.length = 0
    // Two of the outer ring's cells east (16 texels): a column strip along the east edge.
    update(16 * texelMeters, 0)
    expect(draws).toEqual([
      { width: 16, height: 768, widthMeters: 16 * texelMeters, heightMeters: 768 * texelMeters, east: halfSizeMeters + 8 * texelMeters, north: 0 },
    ])
    // Copied out, then the shore pass over the whole square.
    const copy = vi.mocked(renderer.compute).mock.calls.at(-2)![0] as unknown as { count: number }

    expect(copy.count).toBe(16 * 768)
    expect((vi.mocked(renderer.compute).mock.lastCall![0] as unknown[]).length).toBe(22)
    draws.length = 0
    // South-west by 32 and 16 texels: an L, the columns along the west edge and the rows along the south edge between.
    update(-16 * texelMeters, -16 * texelMeters)
    expect(draws.map(({ width, height }) => [width, height])).toEqual([
      [32, 768],
      [768 - 32, 16],
    ])
    // The square now spans -6400 to 5888 m east, -6400 to 5888 m north; it spanned -5888 to 6400 m east, -6144 to 6144 m north.
    expect(draws[0]!.east).toBeCloseTo(-6400 + 16 * texelMeters, 6)
    expect(draws[1]!.east).toBeCloseTo((-5888 + 5888) / 2, 6)
    expect(draws[1]!.north).toBeCloseTo(-6400 + 8 * texelMeters, 6)
    expect(area(draws)).toBe(32 * 768 + 736 * 16)
    expect(ground.valid.value).toBe(1)
  })
})

describe('WaveDepthCache, scrolling moves', () => {
  it('draws the whole square for a move longer than it, a plane laid again, or tiles changed', () => {
    const { surface, terrain, seafloor, draws, update } = scrollingCache(true)
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)

    update(0, 0)
    draws.length = 0
    update(768 * texelMeters, 0)
    expect(area(draws)).toBe(768 * 768)
    draws.length = 0
    update(768 * texelMeters, 16 * texelMeters)
    expect(area(draws)).toBe(768 * 16)
    // The bathymetry draws the same strips, after the terrain's.
    expect(seafloor!.terrain.renderTiles).toHaveBeenCalledTimes(3)
    draws.length = 0
    surface.anchorVersion++
    update(768 * texelMeters, 32 * texelMeters)
    expect(area(draws)).toBe(768 * 768)
    draws.length = 0
    // Tiles changed and the interval passed: whole, even with a move.
    terrain.visibleTilesVersion++
    now.mockReturnValue(3000)
    update(768 * texelMeters, 48 * texelMeters)
    expect(area(draws)).toBe(768 * 768)
    // Nothing changed: nothing drawn.
    draws.length = 0
    update(768 * texelMeters, 48 * texelMeters)
    expect(draws).toHaveLength(0)
    now.mockRestore()
  })
})

describe('WaveDepthCache, scrolling texels', () => {
  it('keeps each point of the plane in the same texel as it scrolls, its edges on whole texels', () => {
    const { ground, update } = scrollingCache()

    // Off the texel grid: laid on it.
    update(5, -3)
    expect(ground.centre.value.x).toBe(0)
    expect(ground.centre.value.y).toBe(0)
    const point = new Vector2(1234.5, -2345.25)
    const before = new Vector2()
    const after = new Vector2()

    expect(ground.texelOf(point, before)).toBe(true)
    // The texel is the point's on the plane, modulo the square: whichever way the square scrolls.
    expect(before.x).toBe(((Math.floor(point.x / texelMeters) % 768) + 768) % 768)
    expect(before.y).toBe(((Math.floor(point.y / texelMeters) % 768) + 768) % 768)
    update(48 * texelMeters, -80 * texelMeters)
    expect(ground.texelOf(point, after)).toBe(true)
    expect(after).toEqual(before)
    // The square's corner moved with it, in the wrapping textures too.
    expect(ground.originColumn.value).toBe((48 - 384 + 768) % 768)
    expect(ground.originRow.value).toBe(-80 - 384 + 768)
    // Out of the square: unknown.
    expect(ground.texelOf(new Vector2(-halfSizeMeters - 1, 0), after)).toBe(false)
  })
})

describe('WaveDepthCache, mesh size', () => {
  it('sizes the mesh by the camera height over the ground drawn under it, a lake below sea level included', () => {
    const surface = laidSurface(30)

    surface.cameraHeightMeters = -400
    surface.cameraHeightAboveSeaMeters = -400
    const mesh = new WaveMesh(surface, shade)
    const cellSize = (mesh as unknown as { cellSize: { value: number } }).cellSize

    // 30 m over the Dead Sea's surface at -430 m.
    mesh.update(true, { renderer: webgpu(), terrain: fakeTerrain(-430) as never, earth: new Group() })
    expect(mesh.mesh.visible).toBe(true)
    expect(cellSize.value).toBe(1 / 4)
    // 3 m over a sea whose seafloor the terrain draws 2 km down: by the sea's level.
    surface.cameraHeightMeters = 3
    surface.cameraHeightAboveSeaMeters = 3
    mesh.update(true, { renderer: webgpu(), terrain: fakeTerrain(-2000) as never, earth: new Group() })
    expect(mesh.mesh.visible).toBe(true)
    expect(cellSize.value).toBe(1 / 32)
  })
})
