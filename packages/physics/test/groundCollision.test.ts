import * as RAPIER from '@dimforge/rapier3d-compat'
import { Earth, toCartesian, type GeographicTuple } from '@earthkit/globe'
import { earthCenteredToGeodetic } from '@earthkit/globe/geodesy'
import { Vector3 } from 'three'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { GroundCollision, GroundSampler, type GroundBody, type GroundCollisionOptions, type GroundPatch, type GroundPhysics } from '../src/index.js'
import { rapierBody, RapierGround } from '../src/rapier.js'

const ORIGIN: GeographicTuple = [6.87, 45.92, 1000]
const DEGREES = Math.PI / 180

type Elevation = (longitudeRadians: number, latitudeRadians: number) => number | null

/** A terrain that only has heights: `set` changes them as a tile load or an edit does. */
class FakeTerrain {
  visibleTilesVersion = 0

  constructor(protected elevation: Elevation) {}

  sampleElevation(longitude: number, latitude: number): number | null {
    return this.elevation(longitude, latitude)
  }

  set(elevation: Elevation): void {
    this.elevation = elevation
    this.visibleTilesVersion++
  }
}

/** Exposes the per-frame step `Earth.update` runs. */
class TestGround<Collider> extends GroundCollision<Collider> {
  frameUpdate(): boolean {
    return this.update()
  }
}

const createGround = <Collider>(terrain: FakeTerrain, physics: GroundPhysics<Collider>, options: Partial<GroundCollisionOptions<Collider>> = {}) => {
  const earth = new Earth()
  const ground = new TestGround({ origin: ORIGIN, physics, ...options })

  ;(earth as unknown as { terrain: FakeTerrain }).terrain = terrain
  earth.addPlugin(ground)

  return { earth, ground }
}

const recordingPhysics = () => {
  const patches = new Map<number, GroundPatch>()
  let next = 0
  const physics: GroundPhysics<number> = {
    addPatch: patch => {
      patches.set(++next, { ...patch, heightsMeters: patch.heightsMeters.slice() })

      return next
    },
    removePatch: collider => {
      if (!patches.delete(collider)) throw new Error(`collider ${collider} was not there`)
    },
  }

  return { patches, physics }
}

const bodyAt = (x: number, y: number, z: number) => {
  const position = new Vector3(x, y, z)
  const setHeld = vi.fn<(held: boolean) => void>()
  const body: GroundBody = { readPosition: target => target.copy(position), setHeld, raise: upMeters => (position.z += upMeters) }

  return { body, position, setHeld }
}

const settle = (ground: TestGround<number>): void => {
  for (let frame = 0; frame < 200 && ground.frameUpdate(); frame++);
}

describe('GroundSampler', () => {
  it('counts the curve of the Earth: level ground drops away under the flat frame', () => {
    const ground = new GroundSampler([6.87, 45.92, 0], () => 0)

    expect(ground.upMeters(0, 0)).toBeCloseTo(0, 6)
    expect(ground.upMeters(1000, 0)).toBeCloseTo(-0.0783, 3)
    expect(ground.upMeters(0, 10_000)).toBeCloseTo(-7.85, 1)
  })

  it('finds the ground straight along the frame, far from the origin on a steep slope', () => {
    const slope: Elevation = (_longitude, latitude) => 1000 + (latitude - ORIGIN[1] * DEGREES) * 6_371_000 * 0.7
    const ground = new GroundSampler(ORIGIN, slope)
    const upMeters = ground.upMeters(3000, 5000)!
    const earth = new Earth()
    const anchor = earth.createAnchor(ORIGIN)

    anchor.updateMatrixWorld()
    const point = anchor.localToWorld(new Vector3(3000, 5000, upMeters))
    const place = earthCenteredToGeodetic(point.x, point.y, point.z, { longitude: 0, latitude: 0, heightMeters: 0 })

    expect(place.heightMeters).toBeCloseTo(slope(place.longitude, place.latitude)!, 2)
  })

  it('is null where the terrain is not loaded', () => {
    expect(new GroundSampler(ORIGIN, () => null).upMeters(0, 0)).toBeNull()
  })
})

describe('the patches of a GroundCollision', () => {
  it('surround each body, are shared between bodies and go when the last one leaves', () => {
    const { patches, physics } = recordingPhysics()
    const { ground } = createGround(new FakeTerrain(() => 1000), physics)
    const first = bodyAt(1, 1, 5)
    const second = bodyAt(3, 3, 5)

    ground.track(first.body)
    settle(ground)
    const alone = patches.size
    const untrack = ground.track(second.body)

    settle(ground)
    expect(alone).toBeGreaterThan(3)
    expect(patches.size).toBe(alone)
    // Every point within the radius has ground
    for (const [x, y] of [
      [25, 1],
      [-23, 1],
      [1, 25],
      [1, -23],
    ] as const) {
      const over = [...patches.values()].some(
        patch => x >= patch.westMeters && x <= patch.westMeters + 32 && y >= patch.southMeters && y <= patch.southMeters + 32,
      )

      expect(over).toBe(true)
    }

    ground.untrack(first.body)
    expect(patches.size).toBe(alone)
    untrack()
    expect(patches.size).toBe(0)
  })

  it('follow a body that moves, without growing', () => {
    const { patches, physics } = recordingPhysics()
    const { ground } = createGround(new FakeTerrain(() => 1000), physics)
    const { body, position } = bodyAt(0, 0, 5)

    ground.track(body)
    settle(ground)
    for (position.x = 0; position.x < 2000; position.x += 5) ground.frameUpdate()

    settle(ground)
    expect(patches.size).toBeLessThanOrEqual(16)
    expect(Math.min(...[...patches.values()].map(patch => patch.westMeters))).toBeGreaterThan(1900)
    position.x = Number.NaN
    ground.frameUpdate()
    expect(patches.size).toBe(0)
  })
})

describe('the patches of a GroundCollision, as the terrain changes', () => {
  it('are rebuilt when the ground changes, and only then', () => {
    const { patches, physics } = recordingPhysics()
    const terrain = new FakeTerrain(() => 1000)
    const { ground } = createGround(terrain, physics)

    ground.track(bodyAt(0, 0, 5).body)
    settle(ground)
    const before = [...patches.keys()]

    terrain.set(() => 1000.001)
    settle(ground)
    expect([...patches.keys()]).toEqual(before)
    terrain.set(() => 1003)
    settle(ground)
    expect(patches.size).toBe(before.length)
    expect([...patches.keys()].some(key => before.includes(key))).toBe(false)
    // The terrain unloads for a moment: the ground stays
    terrain.set(() => null)
    settle(ground)
    expect(patches.size).toBe(before.length)
  })
})

describe('the patches of a GroundCollision, as time runs', () => {
  it('take turns while the ground changes every frame', () => {
    const { patches, physics } = recordingPhysics()
    const terrain = new FakeTerrain(() => 1000)
    const { ground } = createGround(terrain, physics, { budgetMilliseconds: 0 })

    ground.track(bodyAt(0, 0, 5).body)
    settle(ground)
    for (let frame = 1; frame <= 2 * patches.size; frame++) {
      terrain.set(() => 1000 + frame)
      ground.frameUpdate()
    }

    // Each was read again in the last round
    expect(Math.min(...[...patches.values()].map(patch => patch.heightsMeters[0]!))).toBeGreaterThan(patches.size - 1)
  })

  it('follow the ground beside patches that never load', () => {
    const { physics } = recordingPhysics()
    const halfLoaded =
      (heightMeters: number): Elevation =>
      longitude =>
        longitude > ORIGIN[0] * DEGREES + 1e-6 ? null : heightMeters
    const terrain = new FakeTerrain(halfLoaded(1000))
    const { ground } = createGround(terrain, physics, { budgetMilliseconds: 0 })
    // West of the ground's edge, near enough to want the patches beyond it
    const crate = bodyAt(-40, 5, 0.5)

    ground.track(crate.body, { radiusMeters: 60 })
    settle(ground)
    for (let frame = 0; frame < 60; frame++) {
      terrain.set(halfLoaded(1005))
      ground.frameUpdate()
    }

    expect(crate.position.z).toBeCloseTo(5.5, 1)
  })

  it('go with the plugin, and the bodies are let go', () => {
    const { patches, physics } = recordingPhysics()
    const { earth, ground } = createGround(new FakeTerrain(() => 1000), physics)
    const { body, setHeld } = bodyAt(0, 0, 5)

    ground.track(body)
    settle(ground)
    earth.removePlugin(ground)
    expect(patches.size).toBe(0)
    expect(setHeld).not.toHaveBeenCalledWith(true)
    // Installed again (React's StrictMode), the same bodies get ground again
    earth.addPlugin(ground)
    settle(ground)
    expect(patches.size).toBeGreaterThan(0)
  })
})

describe('the bodies of a GroundCollision', () => {
  it('are held until the ground under them is loaded', () => {
    const { physics } = recordingPhysics()
    const terrain = new FakeTerrain(() => null)
    const { ground } = createGround(terrain, physics)
    const { body, setHeld } = bodyAt(0, 0, 5)

    ground.track(body)
    ground.frameUpdate()
    expect(setHeld.mock.calls).toEqual([[true]])
    expect(ground.inspect()).toEqual({ bodies: 1, heldBodies: 1, patches: 0 })
    terrain.set(() => 1000)
    ground.frameUpdate()
    expect(setHeld.mock.calls).toEqual([[true], [false]])
  })

  it('fly on over ground that is not loaded, but are held near it', () => {
    const { physics } = recordingPhysics()
    const { ground } = createGround(new FakeTerrain(longitude => (longitude < (ORIGIN[0] + 0.001) * DEGREES ? 1000 : null)), physics)
    const flying = bodyAt(0, 0, 500)
    const driving = bodyAt(0, 0, 1)

    ground.track(flying.body)
    ground.track(driving.body)
    ground.frameUpdate()
    flying.position.x = driving.position.x = 500
    ground.frameUpdate()
    expect(flying.setHeld).not.toHaveBeenCalled()
    expect(driving.setHeld.mock.calls).toEqual([[true]])
  })

  it('are lifted by ground that rises into them, and left alone above it', () => {
    const { physics } = recordingPhysics()
    const terrain = new FakeTerrain(() => 1000)
    const { ground } = createGround(terrain, physics)
    const resting = bodyAt(0, 0, 0.5)
    const flying = bodyAt(5, 5, 300)
    // Its position at its feet, sunk a little as engines allow
    const standing = bodyAt(-5, 5, -0.01)
    const inTunnel = bodyAt(-5, -5, -30)

    ground.track(resting.body)
    ground.track(flying.body)
    ground.track(standing.body)
    ground.track(inTunnel.body)
    settle(ground)
    terrain.set(() => 1008)
    settle(ground)
    expect(resting.position.z).toBeCloseTo(8.5, 2)
    expect(flying.position.z).toBe(300)
    expect(standing.position.z).toBeCloseTo(7.99, 2)
    expect(inTunnel.position.z).toBe(-30)
  })
})

describe('RapierGround', () => {
  beforeAll(async () => {
    await RAPIER.init()
  })

  /** Ground that rises to the east by 0.3 and to the north by 0.1, with a bump north-east of the origin. */
  const uneven: Elevation = (longitude, latitude) => {
    const east = (longitude - ORIGIN[0] * DEGREES) * 6_388_000 * Math.cos(ORIGIN[1] * DEGREES)
    const north = (latitude - ORIGIN[1] * DEGREES) * 6_367_000

    return 1000 + 0.3 * east + 0.1 * north + 5 * Math.exp(-((east - 10) ** 2 + (north - 15) ** 2) / 50)
  }

  it('puts the ground where the terrain is: a ray down meets it at every place', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: -9.81 })
    const { ground } = createGround(new FakeTerrain(uneven), new RapierGround({ world, rapier: RAPIER }), { cellSizeMeters: 1 })

    ground.track(rapierBody(world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 0, 100))))
    for (let frame = 0; frame < 200 && ground.frameUpdate(); frame++);

    world.step()
    // Round numbers included: Rapier's rays miss a heightfield on its own grid lines
    for (let index = 0; index < 400; index++) {
      const x = (index % 20) * 2 - 20
      const y = Math.floor(index / 20) * 2 - 20
      const hit = world.castRay(new RAPIER.Ray({ x, y, z: 200 }, { x: 0, y: 0, z: -1 }), 1000, true)

      expect(hit, `the ray at ${x}, ${y}`).not.toBeNull()
      expect(Math.abs(200 - hit!.timeOfImpact - ground.groundUpMeters(x, y)!)).toBeLessThan(0.15)
    }

    world.free()
  })

  it('stops a falling crate on the ground, and lets it ride an edit up', () => {
    const world = new RAPIER.World({ x: 0, y: 0, z: -9.81 })
    const terrain = new FakeTerrain(() => null)
    const { ground } = createGround(terrain, new RapierGround({ world, rapier: RAPIER, configureCollider: collider => collider.setFriction(1) }))
    const crate = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 0, 4))
    const simulate = (frames: number): void => {
      for (let frame = 0; frame < frames; frame++) {
        ground.frameUpdate()
        world.step()
      }
    }

    world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 0.5), crate)
    ground.track(rapierBody(crate))
    simulate(60)
    expect(crate.translation().z).toBe(4)
    terrain.set(() => 1000)
    simulate(240)
    expect(crate.translation().z).toBeCloseTo(0.5, 1)
    terrain.set(() => 1006)
    simulate(60)
    expect(crate.translation().z).toBeCloseTo(6.5, 1)
    terrain.set(() => 990)
    simulate(300)
    expect(crate.translation().z).toBeCloseTo(-9.5, 1)
    world.free()
  })
})

describe('the frame of a GroundCollision', () => {
  it('stands on the origin, z up, under the earth', () => {
    const { physics } = recordingPhysics()
    const { earth, ground } = createGround(new FakeTerrain(() => 1000), physics)

    earth.updateMatrixWorld(true)
    const above = ground.frame.localToWorld(new Vector3(0, 0, 50))

    expect(above.distanceTo(toCartesian([ORIGIN[0], ORIGIN[1], 1050]))).toBeLessThan(0.01)
  })
})
