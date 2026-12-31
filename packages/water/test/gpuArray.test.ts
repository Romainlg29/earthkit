import { describe, expect, it } from 'vitest'

import { gpuArray } from '../src/waves/gpuArray.js'

describe('gpuArray', () => {
  it('shares the zeros of the buffers only the GPU writes, each at its own size and type', () => {
    const large = gpuArray(1000, 'vec4').value
    const small = gpuArray(10, 'vec2').value
    const whole = gpuArray(500, 'uint').value

    expect([large.count, large.itemSize, small.count, small.itemSize, whole.count]).toEqual([1000, 4, 10, 2, 500])
    expect(small.array.length).toBe(20)
    expect(whole.array).toBeInstanceOf(Uint32Array)
    expect(small.array.buffer).toBe(large.array.buffer)
    expect(whole.array.buffer).toBe(large.array.buffer)
    // A larger one starts new zeros; those in use stay as they are.
    expect(gpuArray(2000, 'vec4').value.array.length).toBe(8000)
    expect(large.array.length).toBe(4000)
  })
})
