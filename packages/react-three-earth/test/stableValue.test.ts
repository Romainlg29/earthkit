import { describe, expect, it } from 'vitest'

import { valuesEqual } from '../src/react/useStableValue.js'

describe('valuesEqual', () => {
  it('compares arrays and plain objects deeply', () => {
    expect(valuesEqual({ swell: { heightMeters: 1, directionDegrees: [1, 2] } }, { swell: { heightMeters: 1, directionDegrees: [1, 2] } })).toBe(true)
    expect(valuesEqual({ first: 1 }, { first: 1, second: undefined })).toBe(false)
    expect(valuesEqual([1, 2], [1, 2, 3])).toBe(false)
    expect(valuesEqual({ first: { second: 1 } }, { first: { second: 2 } })).toBe(false)
  })

  it('treats functions and class instances as equal only to themselves', () => {
    const create = () => 1

    expect(valuesEqual({ create }, { create })).toBe(true)
    expect(valuesEqual({ create }, { create: () => 1 })).toBe(false)
    expect(valuesEqual(new Date(0), new Date(0))).toBe(false)
  })
})
