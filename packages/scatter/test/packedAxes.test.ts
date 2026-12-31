import { Matrix4, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { packObjectAxes } from '../src/packedAxes.js'
import { unpackDirection } from './harness.js'

describe('packObjectAxes', () => {
  it('keeps every axis within a hundredth of a degree and the scale as it is, mirrored objects included', () => {
    const matrix = new Matrix4()
    const axes = [new Vector3(), new Vector3(), new Vector3()]

    for (let turn = 0; turn < 500; turn++) {
      const rotation = new Quaternion(Math.sin(turn), Math.cos(turn * 1.7), Math.sin(turn * 2.3), Math.cos(turn * 3.1)).normalize()
      const scale = 0.1 + (turn % 17)

      matrix.compose(new Vector3(1, 2, 3), rotation, new Vector3(turn % 2 === 0 ? scale : -scale, scale, scale))
      const packed = packObjectAxes(new Float32Array(matrix.elements))

      matrix.extractBasis(axes[0]!, axes[1]!, axes[2]!)
      axes.forEach((axis, index) => expect(unpackDirection(packed[index]!).angleTo(axis)).toBeLessThan((0.01 * Math.PI) / 180))
      expect(new Float32Array(packed.buffer)[3]).toBeCloseTo(scale, 4)
    }
  })

  it('packs the axis directions exactly', () => {
    const packed = packObjectAxes(new Float32Array([-1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 5, 6, 7, 1]))

    expect(unpackDirection(packed[0]!).x).toBe(-1)
    expect(unpackDirection(packed[1]!).z).toBe(-1)
    expect(unpackDirection(packed[2]!).y).toBe(1)
  })
})
