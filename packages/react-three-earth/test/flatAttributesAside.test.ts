import { Group, Matrix4, Mesh, PlaneGeometry } from 'three'
import { describe, expect, it } from 'vitest'

import { computeFlatPositions, FLAT_POSITION_ATTRIBUTE, setFlatAttributesAside } from '../src/tiles/flatPositions.js'

describe('setFlatAttributesAside', () => {
  it('leaves only the source attributes while a tile is split, then puts the same ones back', () => {
    const geometry = new PlaneGeometry(1000, 1000)
    const source = Object.keys(geometry.attributes)

    computeFlatPositions(geometry, new Matrix4().makeTranslation(6_378_137, 0, 0), null)
    const flat = geometry.getAttribute(FLAT_POSITION_ATTRIBUTE)
    const all = Object.keys(geometry.attributes)
    const putBack = setFlatAttributesAside(new Group().add(new Mesh(geometry)))

    expect(Object.keys(geometry.attributes)).toEqual(source)
    putBack()
    expect(Object.keys(geometry.attributes).sort()).toEqual(all.sort())
    expect(geometry.getAttribute(FLAT_POSITION_ATTRIBUTE)).toBe(flat)
  })
})
