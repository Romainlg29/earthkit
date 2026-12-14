import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { getEastNorthUpAxes, getHeightAboveEllipsoidMeters } from '../src/nodes.js'

describe('getHeightAboveEllipsoidMeters', () => {
  it('measures from the equator and the poles', () => {
    expect(getHeightAboveEllipsoidMeters(new Vector3(6_378_137 + 500, 0, 0))).toBeCloseTo(500, 6)
    expect(getHeightAboveEllipsoidMeters(new Vector3(0, 0, -(6_356_752.314245 + 1200)))).toBeCloseTo(1200, 6)
  })
})

describe('getEastNorthUpAxes', () => {
  it('gives east, north and up at the equator', () => {
    const east = new Vector3(),
      north = new Vector3(),
      up = new Vector3()

    getEastNorthUpAxes(new Vector3(6_378_137, 0, 0), east, north, up)
    expect(up.toArray().map(component => +component.toFixed(9))).toEqual([1, 0, 0])
    expect(east.toArray().map(component => +component.toFixed(9))).toEqual([0, 1, 0])
    expect(north.toArray().map(component => +component.toFixed(9))).toEqual([0, 0, 1])
  })

  it('keeps an orthonormal frame at the pole', () => {
    const east = new Vector3(),
      north = new Vector3(),
      up = new Vector3()

    getEastNorthUpAxes(new Vector3(0, 0, 6_356_752), east, north, up)
    expect(up.z).toBeCloseTo(1)
    expect(east.length()).toBeCloseTo(1)
    expect(east.dot(up)).toBeCloseTo(0)
    expect(north.dot(east)).toBeCloseTo(0)
  })
})
