import { Mesh, Vector3, Vector4 } from 'three'
import type { NodeMaterial } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '../src/tiles/wrapOverlaysNodeMaterial.js'
import { createHillshadeMaterial, createRasterMaterial } from '../src/vector/raster/rasterMaterials.js'

interface UpdatedNode {
  value: unknown
  update(frame: { object: Mesh; material: NodeMaterial }): unknown
}

/** Every uniform made by the code under test: a material's shader functions hide theirs until it compiles. */
const { uniforms } = vi.hoisted(() => ({ uniforms: [] as unknown[] }))

vi.mock('three/tsl', async importOriginal => {
  const tsl = await importOriginal<typeof import('three/tsl')>()
  const uniform = (...options: Parameters<typeof tsl.uniform>) => {
    const node = tsl.uniform(...options)

    uniforms.push(node)

    return node
  }

  return { ...tsl, uniform }
})

/** The uniforms every terrain material shares, made as its module loads. */
const overlayUniforms = [...(uniforms as UpdatedNode[])]

/** Runs the per-object update of each uniform, as three does before it draws `object`. */
const update = (nodes: readonly UpdatedNode[], object: Mesh, material: NodeMaterial): unknown[] =>
  nodes.map(node => {
    node.update({ object, material })

    return node.value
  })

const updateUniforms = (create: () => NodeMaterial, mesh: Mesh): unknown[] => {
  uniforms.length = 0
  const material = create()

  return update(uniforms as UpdatedNode[], mesh, material)
}

// V8 keeps three's arrays unboxed only while its shared `fromArray` never reads an array from a worker, and its uniform
// groups never hold a boolean: `allocations/moving` in the browser checks measures what follows when they do.
describe('uniforms that keep numbers unboxed', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it("copies paint values from the worker without three's fromArray", () => {
    const readers = [vi.spyOn(Vector3.prototype, 'fromArray'), vi.spyOn(Vector4.prototype, 'fromArray')]
    const mesh = new Mesh()

    mesh.userData.raster = { paint: { spinWeights: [0.5, 0.25, 0.125] } }
    expect(updateUniforms(createRasterMaterial, mesh)).toContainEqual(new Vector3(0.5, 0.25, 0.125))

    mesh.userData.raster = {
      paint: {
        directionsRadians: [1],
        altitudesRadians: [1],
        shadowColors: [[0.1, 0.2, 0.3, 0.4]],
        highlightColors: [[0.5, 0.6, 0.7, 0.8]],
        accentColor: [0.9, 0.8, 0.7, 0.6],
      },
    }
    const values = updateUniforms(createHillshadeMaterial, mesh)

    expect(values).toContainEqual(new Vector4(0.1, 0.2, 0.3, 0.4))
    expect(values).toContainEqual(new Vector4(0.5, 0.6, 0.7, 0.8))
    expect(values).toContainEqual(new Vector4(0.9, 0.8, 0.7, 0.6))
    for (const reader of readers) expect(reader).not.toHaveBeenCalled()
  })

  it("writes the overlays' yes or no per layer as 1 or 0", () => {
    // Node has none; any class no layer map is an instance of will do.
    vi.stubGlobal('ImageBitmap', Blob)
    const values = update(overlayUniforms, new Mesh(), {} as NodeMaterial)

    expect(values.length).toBeGreaterThan(0)
    expect(values.filter(value => typeof value === 'boolean')).toEqual([])
  })
})
