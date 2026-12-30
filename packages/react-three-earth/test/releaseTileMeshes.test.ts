import { MeshBasicNodeMaterial } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { BucketMeshes } from '../src/vector/VectorTileMeshes.js'

describe('BucketMeshes.dispose', () => {
  it('sends dispose on every mesh and placement copy, so three lets go of their render objects', () => {
    const plain = new MeshBasicNodeMaterial()
    const bucket = {
      shapes: null,
      text: null,
      layers: [
        {
          layerId: 'custom',
          layerType: 'fill',
          group: 0,
          attributes: [{ name: 'position', array: new Float32Array([0, 0, 1, 0, 0, 1]), itemSize: 2, normalized: false }],
          indices: new Uint32Array([0, 1, 2]),
        },
      ],
    }
    const meshes = new BucketMeshes(bucket as never, { plain } as never, new MeshBasicNodeMaterial())
    const mesh = meshes.custom[0]!.mesh
    const copy = meshes.placement(mesh, 1)
    const disposed: string[] = []

    mesh.addEventListener('dispose' as never, () => disposed.push('mesh'))
    copy.addEventListener('dispose' as never, () => disposed.push('copy'))
    meshes.dispose()
    expect(disposed.sort()).toEqual(['copy', 'mesh'])
  })
})
