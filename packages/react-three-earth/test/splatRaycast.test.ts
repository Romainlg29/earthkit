import { BufferAttribute, BufferGeometry, Matrix4, Raycaster, Vector3, type Intersection } from 'three'
import { GaussianSplat } from 'three/addons/objects/GaussianSplat.js'
import { describe, expect, it } from 'vitest'

import { accelerateSplatRaycast } from '../src/core/tileset/splatRaycast.js'

/** A repeatable random number from 0 to 1. */
const createRandom = (): (() => number) => {
  let state = 7

  return () => (state = (state * 16_807) % 2_147_483_647) / 2_147_483_647
}

/** Splats of every size and flatness in a box 100 m wide, some faint. */
const createSplats = (count: number): GaussianSplat => {
  const random = createRandom()
  const position = new Float32Array(count * 3).map(() => (random() - 0.5) * 100)
  const covariance = new Float32Array(count * 6)
  const color = new Float32Array(count * 4).map(() => random())
  const geometry = new BufferGeometry()

  for (let index = 0; index < count; index++) covariance.set([random(), 0.05, 0, random() * 0.2 + 0.05, 0, random() ** 4], index * 6)

  geometry.setAttribute('position', new BufferAttribute(position, 3))
  geometry.setAttribute('covariance', new BufferAttribute(covariance, 6))
  geometry.setAttribute('color', new BufferAttribute(color, 4))
  const splats = new GaussianSplat(geometry)

  splats.computeBoundingSphere()
  splats.matrixWorld.copy(new Matrix4().makeRotationY(0.7).setPosition(1000, 20, -300))

  return splats
}

const nearestOf = (splats: GaussianSplat, raycaster: Raycaster): Intersection | undefined => {
  const hits: Intersection[] = []

  splats.raycast(raycaster, hits)

  return hits.sort((first, second) => first.distance - second.distance)[0]
}

describe('the raycast of splats', () => {
  it('finds the splat that testing every one of them finds, as three does', () => {
    const plain = createSplats(5000)
    const accelerated = createSplats(5000)
    const random = createRandom()
    let hitCount = 0

    accelerateSplatRaycast(accelerated)
    for (let index = 0; index < 100; index++) {
      const origin = new Vector3(1000 + (random() - 0.5) * 80, 200, -300 + (random() - 0.5) * 80)
      const raycaster = new Raycaster(origin, new Vector3((random() - 0.5) * 0.4, -1, (random() - 0.5) * 0.4).normalize())
      const expected = nearestOf(plain, raycaster)
      const found = nearestOf(accelerated, raycaster)

      expect(found?.index).toBe(expected?.index)
      if (expected === undefined) continue

      hitCount++
      expect(found!.distance).toBeCloseTo(expected.distance, 4)
    }

    expect(hitCount).toBeGreaterThan(20)
  })

  it('misses from outside, and beyond the ray’s reach', () => {
    const splats = createSplats(500)

    accelerateSplatRaycast(splats)
    expect(nearestOf(splats, new Raycaster(new Vector3(0, 0, 0), new Vector3(0, 1, 0)))).toBeUndefined()
    expect(nearestOf(splats, new Raycaster(new Vector3(1000, 200, -300), new Vector3(0, -1, 0), 0, 10))).toBeUndefined()
  })
})
