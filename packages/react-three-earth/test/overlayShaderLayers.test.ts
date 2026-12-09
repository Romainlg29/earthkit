import { BufferAttribute, BufferGeometry, Group, Mesh } from 'three'
import { MeshStandardNodeMaterial } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { ImageOverlayPlugin, padLayerAttributes } from '../src/tiles/ImageOverlayPlugin.js'
import { wrapOverlaysNodeMaterial } from '../src/tiles/wrapOverlaysNodeMaterial.js'

function tileMesh(plugin: ImageOverlayPlugin): Mesh<BufferGeometry, MeshStandardNodeMaterial> {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(4 * 3), 3))
  const mesh = new Mesh(geometry, new MeshStandardNodeMaterial())
  plugin.meshParams.set(mesh, wrapOverlaysNodeMaterial(mesh.material, plugin))
  return mesh
}

function setLayerCount(mesh: Mesh<BufferGeometry, MeshStandardNodeMaterial>, count: number): void {
  ;(mesh.material.defines as Record<string, number>).LAYER_COUNT = count
}

describe('ImageOverlayPlugin shader layer count', () => {
  it('keeps the tiles on their shader until the owner takes a larger count, then builds them all for it', () => {
    const plugin = new ImageOverlayPlugin()
    const wanted: number[] = []
    plugin.onShaderLayersWanted = count => (wanted.push(count), false)
    const meshes = [tileMesh(plugin), tileMesh(plugin)]
    const scene = new Group()
    scene.add(...meshes)
    plugin.processedTiles = new Set([{ engineData: { scene } }])

    setLayerCount(meshes[0]!, 1)
    setLayerCount(meshes[1]!, 1)
    // One request for the count, and no blend yet: the tiles keep the shader they draw with.
    expect(wanted).toEqual([1])
    expect(plugin.pendingShaderLayers).toBe(1)
    expect(meshes[0]!.material.colorNode).toBeNull()

    plugin.takeWantedShaderLayers()
    expect(plugin.pendingShaderLayers).toBe(0)
    expect(meshes[0]!.material.colorNode).not.toBeNull()
    expect(meshes[0]!.material.colorNode).toBe(meshes[1]!.material.colorNode)
    // The layer UVs the shader reads, on a tile whose overlay has not set them yet.
    expect(meshes[1]!.geometry.getAttribute('layer_uv_0')?.count).toBe(4)
  })

  it('keeps the slot when a layer goes, and builds a new tile for it, so nothing compiles', () => {
    const plugin = new ImageOverlayPlugin()
    const mesh = tileMesh(plugin)
    setLayerCount(mesh, 2)
    const blend = mesh.material.colorNode
    expect(blend).not.toBeNull()

    setLayerCount(mesh, 1)
    setLayerCount(mesh, 0)
    expect(mesh.material.colorNode).toBe(blend)
    const late = tileMesh(plugin)
    setLayerCount(late, 0)
    expect(late.material.colorNode).toBe(blend)
    expect(late.material.customProgramCacheKey()).toBe(mesh.material.customProgramCacheKey())
  })

  it('pads only the missing layer UVs', () => {
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(3 * 3), 3))
    const own = new BufferAttribute(new Float32Array(3 * 3), 3)
    geometry.setAttribute('layer_uv_0', own)
    padLayerAttributes(geometry, 2)
    expect(geometry.getAttribute('layer_uv_0')).toBe(own)
    expect(geometry.getAttribute('layer_uv_1')?.itemSize).toBe(3)
    expect(geometry.getAttribute('layer_uv_2')).toBeUndefined()
  })
})
