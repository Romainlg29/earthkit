import { Color, Group, Mesh, OrthographicCamera, RenderTarget, Scene } from 'three'
import { MeshBasicNodeMaterial, type WebGPURenderer } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'

import { QuantizedMeshSource } from '../src/core/sources.js'
import { Terrain } from '../src/core/Terrain.js'
import { TERRAIN_LAYER } from '../src/core/terrainSupport.js'

describe('Terrain.renderTiles, drawing tiles alone', () => {
  it('draws the tiles alone with the material given, without walking or changing the app scene, then puts the renderer back', () => {
    const terrain = new Terrain({ sources: [new QuantizedMeshSource({ url: 'https://t.test/' })] })
    const camera = new OrthographicCamera()
    const target = new RenderTarget(4, 4)
    const material = new MeshBasicNodeMaterial()
    const renderer = {
      getRenderTarget: vi.fn(() => null),
      getMRT: vi.fn(() => 'mrt'),
      setMRT: vi.fn(),
      autoClear: true,
      getClearAlpha: () => 0.5,
      getClearColor: (color: Color) => color.set(0x123456),
      setRenderTarget: vi.fn(),
      setClearColor: vi.fn(),
      clear: vi.fn(),
      render: vi.fn((drawn: Scene, seen: OrthographicCamera) => {
        expect(drawn).not.toBe(scene)
        expect(drawn.overrideMaterial).toBe(material)
        expect(drawn.children).toEqual(earth.visible ? [terrain.object] : [])
        // The tiles keep their place in the app's scene.
        expect(terrain.object.parent).toBe(earth)
        expect(seen.layers.mask).toBe(1 << TERRAIN_LAYER)
      }),
    }
    const scene = new Scene()
    const earth = new Group()
    const marker = new Mesh()

    // Not in a scene yet: nothing drawn.
    expect(terrain.renderTiles(renderer as unknown as WebGPURenderer, camera, target, { material, clearColor: new Color(1, 0, 0), clearAlpha: 0 })).toBe(false)
    scene.background = new Color('white')
    earth.position.set(1, 2, 3)
    earth.add(terrain.object)
    scene.add(earth)
    marker.name = 'marker'
    scene.add(marker)
    expect(terrain.renderTiles(renderer as unknown as WebGPURenderer, camera, target, { material, clearColor: new Color(1, 0, 0), clearAlpha: 0 })).toBe(true)
    expect(renderer.render).toHaveBeenCalledTimes(1)
    expect(renderer.setRenderTarget).toHaveBeenNthCalledWith(1, target)
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(null)
    expect(renderer.setMRT).toHaveBeenLastCalledWith('mrt')
    expect(renderer.autoClear).toBe(true)
    expect(renderer.setClearColor.mock.lastCall![1]).toBe(0.5)
    expect(scene.overrideMaterial).toBeNull()
    expect(scene.background).toEqual(new Color('white'))
    expect(scene.children).toEqual([earth, marker])
    // The tiles' world matrices follow their real parents.
    expect(terrain.object.matrixWorld.elements.slice(12, 15)).toEqual([1, 2, 3])
    expect(camera.layers.mask).toBe(1)
    // Hidden with its earth, the terrain draws nothing (the target is still cleared).
    earth.visible = false
    expect(terrain.renderTiles(renderer as unknown as WebGPURenderer, camera, target, { material, clearColor: new Color(1, 0, 0), clearAlpha: 0 })).toBe(true)
    expect(renderer.clear).toHaveBeenCalledTimes(2)
  })
})

describe('Terrain.renderTiles, the terrain layer', () => {
  it('puts every tile mesh on the terrain layer as it loads', () => {
    const terrain = new Terrain({ sources: [new QuantizedMeshSource({ url: 'https://t.test/' })] })
    const tile = new Mesh()

    ;(terrain.tiles as unknown as { dispatchEvent(event: object): void }).dispatchEvent({ type: 'load-model', scene: tile, tile: {} })
    expect(tile.layers.isEnabled(TERRAIN_LAYER)).toBe(true)
    expect(tile.layers.isEnabled(0)).toBe(true)
  })
})
