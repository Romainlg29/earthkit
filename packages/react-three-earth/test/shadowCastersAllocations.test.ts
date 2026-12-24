import { BoxGeometry, Group, Mesh, MeshStandardMaterial, PerspectiveCamera } from 'three'
import { expect, it } from 'vitest'

import { DrawnValues } from '../src/atmosphere/DrawnValues.js'
import { followCaster, ShadowCasterList } from '../src/atmosphere/shadowCasters.js'
import { expectNoAllocations } from './helpers/expectNoAllocations.js'

it('following what casts shadows allocates nothing per caster', () => {
  const scene = new Group()
  const casterCount = 40

  for (let index = 0; index < casterCount; index++) {
    const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial())

    mesh.castShadow = true
    mesh.position.set(index * 10.5, 0.25, -index)
    mesh.scale.setScalar(1.5 + index / 7)
    scene.add(mesh)
  }

  scene.updateMatrixWorld(true)
  const casters = new ShadowCasterList()

  casters.collect(scene, new PerspectiveCamera())
  expect(casters.length).toBe(casterCount)
  const values = new DrawnValues(Infinity)

  values.placeToleranceMeters = 0.05

  // Under a boxed number (16 bytes) for each caster.
  expectNoAllocations(
    () => {
      values.begin()
      for (let index = 0; index < casters.length; index++) followCaster(casters.at(index), values)

      values.drawn()
    },
    5000,
    casterCount * 8,
  )
  expect(values.stale).toBe(false)
})
