import { float, uniform } from 'three/tsl'
import { MeshStandardNodeMaterial } from 'three/webgpu'
import { describe, expect, it } from 'vitest'

import { isMatte } from '../src/atmosphere/AtmosphereLight.js'

describe('isMatte', () => {
  it('is true for a constant roughness node at or above the reflection range', () => {
    const material = new MeshStandardNodeMaterial()

    material.roughnessNode = float(1)
    expect(isMatte(material)).toBe(true)
    material.roughnessNode = float(0.6)
    expect(isMatte(material)).toBe(true)
  })

  it('keeps the reflection for glossy constants, the roughness property and computed nodes', () => {
    const material = new MeshStandardNodeMaterial({ roughness: 1 })

    expect(isMatte(material)).toBe(false)
    material.roughnessNode = float(0.2)
    expect(isMatte(material)).toBe(false)
    material.roughnessNode = uniform(1)
    expect(isMatte(material)).toBe(false)
    expect(isMatte(null)).toBe(false)
  })
})
