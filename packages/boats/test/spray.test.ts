import type { Earth } from '@earthkit/globe'
import { WAVE_INTERACTION_GRAVITY } from '@earthkit/water/physics'
import { Object3D, Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { BOAT_SPRAY_FRAME_REACH_METERS, BoatSpray, type BoatSprayInput } from '../src/BoatSpray.js'
import type { HullShape } from '../src/hull/hullModel.js'
import { bowSheetSpeed, bowSprayRate, slamSprayRate, SprayParticles } from '../src/spray.js'
import { waterlineFromShape, waterlineHalfWidthAt } from '../src/waterline.js'

const shape: Required<HullShape> = { lengthMeters: 11, beamMeters: 3.6, draftMeters: 0.5, blockCoefficient: 0.4 }
const froude = (value: number) => value * Math.sqrt(WAVE_INTERACTION_GRAVITY * shape.lengthMeters)
const METERS_PER_DEGREE_LATITUDE = 110_574

describe('SprayParticles', () => {
  it("keeps each clump's seed with it when another dies", () => {
    const particles = new SprayParticles(4)

    particles.emit({ east: 0, north: 0, up: 0.1, velocityEast: 0, velocityNorth: 0, velocityUp: -1, sizeMeters: 0.5 })
    particles.emit({ east: 0, north: 0, up: 5, velocityEast: 0, velocityNorth: 0, velocityUp: 0, sizeMeters: 0.5 })
    particles.emit({ east: 0, north: 0, up: 9, velocityEast: 0, velocityNorth: 0, velocityUp: 0, sizeMeters: 0.5 })
    const last = particles.seeds[2]!

    // The first falls into the sea: the last takes its slot, its seed with it.
    particles.step(0.05, 1)
    expect(particles.count).toBe(2)
    expect(particles.seeds[0]).toBe(last)
  })

  it('throws a clump up, slows it with the air and drops it when it falls back below the water', () => {
    const particles = new SprayParticles(4)

    particles.emit({ east: 0, north: 0, up: 0.1, velocityEast: 0, velocityNorth: 0, velocityUp: 6, sizeMeters: 0.5 })
    let peak = 0

    for (let frame = 0; frame < 200 && particles.count > 0; frame++) {
      particles.step(1 / 60, 0)
      if (particles.count > 0) peak = Math.max(peak, particles.positions[2]!)
    }

    // Under the 1.8 m it would reach in a vacuum, over half of it.
    expect(peak).toBeLessThan(6 ** 2 / (2 * WAVE_INTERACTION_GRAVITY))
    expect(peak).toBeGreaterThan(0.9)
    expect(particles.count).toBe(0)
  })

  it("drifts with the wind and gives the oldest clump's place to a new one when full", () => {
    const particles = new SprayParticles(2)

    for (let index = 0; index < 2; index++) particles.emit({ east: index, north: 0, up: 50, velocityEast: 0, velocityNorth: 0, velocityUp: 0, sizeMeters: 0.5 })

    particles.step(3, -1000, 8, 0)
    expect(particles.velocities[0]).toBeCloseTo(8 * (1 - Math.exp(-1.2 * 3)), 4)
    particles.emit({ east: 99, north: 0, up: 0, velocityEast: 0, velocityNorth: 0, velocityUp: 0, sizeMeters: 1 })
    expect(particles.count).toBe(2)
    expect(Array.from(particles.ages)).toContain(0)
  })
})

describe('spray rates', () => {
  it('throws no sheet before the bow wave breaks, more as the boat speeds up', () => {
    expect(bowSprayRate(shape, froude(0.2))).toBe(0)
    expect(bowSprayRate(shape, froude(0.35))).toBeGreaterThan(0)
    expect(bowSprayRate(shape, froude(0.8))).toBeGreaterThan(bowSprayRate(shape, froude(0.35)))
  })

  it('launches the sheet at 2 U sin of the half-entrance angle, and slams only past the threshold', () => {
    const angle = Math.atan2(1.8, 2.75)

    expect(bowSheetSpeed(shape, 9)).toBeCloseTo(18 * Math.sin(angle), 6)
    expect(slamSprayRate(shape, 0.5)).toBe(0)
    expect(slamSprayRate(shape, 2)).toBeGreaterThan(0)
  })
})

const fakeEarth = (atmosphere: unknown = null) => {
  const anchor = Object.assign(new Object3D(), { setPosition: vi.fn(), update: vi.fn(), dispose: vi.fn() })

  return { anchor, earth: { createAnchor: vi.fn(() => anchor), requestFrame: vi.fn(), view: {}, atmosphere } as unknown as Earth }
}

const input = (overrides: Partial<BoatSprayInput> = {}): BoatSprayInput => {
  return {
    longitudeDegrees: 0,
    latitudeDegrees: 0,
    headingDegrees: 0,
    speedMetersPerSecond: 0,
    heightMeters: -0.5,
    pitchRadians: 0,
    floating: true,
    shape,
    windDirectionDegrees: 270,
    windSpeedMetersPerSecond: 0,
    cloudCover: 0,
    ...overrides,
  }
}

describe('BoatSpray', () => {
  it('throws spray off the bows of a fast boat, none from a slow one or before it floats', () => {
    const { earth } = fakeEarth()
    const spray = new BoatSpray(256)

    spray.install(earth, input())
    for (let frame = 0; frame < 30; frame++) spray.update(1 / 30, input({ speedMetersPerSecond: froude(0.15) }), earth)

    expect(spray.particles.count).toBe(0)
    for (let frame = 0; frame < 30; frame++) spray.update(1 / 30, input({ speedMetersPerSecond: froude(0.8), floating: false }), earth)

    expect(spray.particles.count).toBe(0)
    for (let frame = 0; frame < 15; frame++) spray.update(1 / 30, input({ speedMetersPerSecond: froude(0.8) }), earth)

    expect(spray.particles.count).toBeGreaterThan(10)
    expect(spray.mesh.count).toBe(spray.particles.count)
    expect(spray.mesh.visible).toBe(true)
    // Heading north: thrown from ahead of the hull's centre, to both sides.
    const norths = Array.from({ length: spray.particles.count }, (_value, index) => spray.particles.positions[index * 3 + 1]!)
    const easts = Array.from({ length: spray.particles.count }, (_value, index) => spray.particles.positions[index * 3]!)

    expect(Math.min(...norths)).toBeGreaterThan(0)
    expect(Math.min(...easts)).toBeLessThan(0)
    expect(Math.max(...easts)).toBeGreaterThan(0)
    expect(earth.requestFrame).toHaveBeenCalled()
    spray.dispose()
  })
})

describe('BoatSpray, bursts and frames', () => {
  it('bursts when the bow slams down, not when the boat is put somewhere', () => {
    const { earth } = fakeEarth()
    const spray = new BoatSpray(256)

    spray.install(earth, input())
    const speed = froude(0.2)

    spray.update(1 / 30, input({ speedMetersPerSecond: speed, pitchRadians: 0.1 }), earth)
    // The bow drops 5.5 × 0.1 m in a frame: over 16 m/s down.
    spray.update(1 / 30, input({ speedMetersPerSecond: speed, pitchRadians: 0 }), earth)
    expect(spray.particles.count).toBeGreaterThan(5)
    spray.particles.clear()
    spray.forgetBow()
    spray.update(1 / 30, input({ speedMetersPerSecond: speed, heightMeters: -50 }), earth)
    expect(spray.particles.count).toBe(0)
    spray.dispose()
  })

  it('lays its frame again under a boat gone far, the clumps staying where they were', () => {
    const { earth, anchor } = fakeEarth()
    const spray = new BoatSpray(16)

    spray.install(earth, input())
    spray.update(1 / 30, input(), earth)
    spray.particles.emit({ east: 5, north: 5, up: 30, velocityEast: 0, velocityNorth: 0, velocityUp: 0, sizeMeters: 0.5 })
    const far = (BOAT_SPRAY_FRAME_REACH_METERS + 10) / METERS_PER_DEGREE_LATITUDE

    spray.update(0, input({ latitudeDegrees: far }), earth)
    expect(anchor.setPosition).toHaveBeenLastCalledWith(expect.arrayContaining([far]), 0)
    expect(spray.particles.positions[1]).toBeCloseTo(5 - (BOAT_SPRAY_FRAME_REACH_METERS + 10), 0)
    // Put kilometres away: the clumps are dropped, not dragged across a flat frame.
    spray.update(0, input({ latitudeDegrees: 0.5 }), earth)
    expect(spray.particles.count).toBe(0)
    spray.uninstall()
    expect(anchor.dispose).toHaveBeenCalled()
    spray.dispose()
  })
})

describe('BoatSpray, glow', () => {
  it("points the drops' glow at the atmosphere's sun, in the frame", () => {
    // On the equator at 0° E, overhead is ECEF +x and due east +y: a sun due east, on the horizon.
    const sun = new Vector3(0, 1, 0)
    const atmosphere = {
      sunDirectionECEF: sun,
      opacity: 1,
      getSunAndSkyIlluminance: () => ({ sun: new Vector3(3, 3, 3), sky: new Vector3(), skyAvailable: false }),
    }
    const { earth } = fakeEarth(atmosphere)
    const spray = new BoatSpray(64, 1)

    spray.install(earth, input())
    for (let frame = 0; frame < 30; frame++) spray.update(1 / 20, input({ speedMetersPerSecond: 9 }), earth)

    const read = spray as unknown as { sunInFrame: { value: Vector3 }; sunIlluminance: { value: Vector3 } }

    expect(read.sunInFrame.value.x).toBeCloseTo(1)
    expect(read.sunInFrame.value.z).toBeCloseTo(0)
    expect(read.sunIlluminance.value.x).toBe(3)
    // Without an atmosphere, no glow.
    const dark = new BoatSpray(64, 1)
    const { earth: bare } = fakeEarth()

    dark.install(bare, input())
    for (let frame = 0; frame < 30; frame++) dark.update(1 / 20, input({ speedMetersPerSecond: 9 }), bare)

    expect((dark as unknown as typeof read).sunIlluminance.value.length()).toBe(0)
  })
})

describe('BoatSpray along the waterline', () => {
  it("throws the sheet from the stem and the bow's sides, not off to the side of a narrow bow", () => {
    const { earth } = fakeEarth()
    const spray = new BoatSpray(512)
    // A long ship: its bow narrows from 15 m to a point over its front 50 m.
    const ship: Required<HullShape> = { lengthMeters: 200, beamMeters: 30, draftMeters: 8, blockCoefficient: 0.7 }
    const waterline = waterlineFromShape(ship)
    const shipInput = (overrides: Partial<BoatSprayInput> = {}) =>
      input({ shape: ship, waterline, heightMeters: -8, speedMetersPerSecond: 0.6 * Math.sqrt(WAVE_INTERACTION_GRAVITY * 200), ...overrides })

    spray.install(earth, shipInput())
    // One step, then the clumps where they were thrown: still at the hull.
    spray.update(1 / 30, shipInput(), earth)
    const thrown = spray.particles.count

    expect(thrown).toBeGreaterThan(5)
    for (let index = 0; index < thrown; index++) {
      const east = spray.particles.positions[index * 3]!
      const north = spray.particles.positions[index * 3 + 1]!

      // Heading north: within the bow's entrance, and near its side there (the clumps' travel over a frame aside).
      expect(north).toBeGreaterThan(waterline.shoulderForwardMeters - 1)
      expect(north).toBeLessThan(waterline.stemForwardMeters + 2)
      expect(Math.abs(Math.abs(east) - waterlineHalfWidthAt(waterline, north))).toBeLessThan(1.5)
    }

    spray.dispose()
  })
})
