import { BufferGeometry, InterleavedBuffer, InterleavedBufferAttribute, Mesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { distanceToMesh } from '../src/scatterSurface.js'

describe('distanceToMesh', () => {
  it('measures interleaved positions, and again once they move', () => {
    const buffer = new InterleavedBuffer(new Float32Array([-1, 0, 0, 1, 0, 0]), 3)
    const position = new InterleavedBufferAttribute(buffer, 3, 0)
    const mesh = new Mesh(new BufferGeometry().setAttribute('position', position))
    const point = new Vector3(0, 0, 10)

    expect(distanceToMesh(mesh, point, 0, 1)).toBeCloseTo(9, 5)
    position.setZ(0, 5)
    position.setZ(1, 5)
    position.needsUpdate = true
    mesh.geometry.computeBoundingSphere()
    expect(distanceToMesh(mesh, point, 0, 1)).toBeCloseTo(4, 5)
  })
})
