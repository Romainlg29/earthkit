import type { Earth } from '@earthkit/globe'
import type { PluginContext } from '@earthkit/globe/plugin'
import type { Water, WaveBuoyancyHull, WavePressureOptions, WavePressurePose } from '@earthkit/water'
import { WAVE_INTERACTION_GRAVITY, WAVE_INTERACTION_WATER_DENSITY } from '@earthkit/water/physics'
import { BoxGeometry, Group, Mesh, Object3D, PointLight } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { Boat } from '../src/Boat.js'
import { bowFoamPatch, hullPressurePatch, offsetGeographic, patchWeightAt, sternFoamPatch, type HullShape } from '../src/hull/hullModel.js'

const shape: Required<HullShape> = { lengthMeters: 12, beamMeters: 4, draftMeters: 0.6, blockCoefficient: 0.5 }
const METERS_PER_DEGREE_LATITUDE = 110_574

/** The weight a patch carries: its pressure integrated over its (1 - r²)² ellipse, π a b p / 3. */
const carriedWeight = (patch: ReturnType<typeof hullPressurePatch>): number => {
  return (Math.PI * (patch.lengthMeters / 2) * (patch.widthMeters / 2) * patch.pressurePascals) / 3
}

describe('hull patches', () => {
  const displacedWeight = WAVE_INTERACTION_WATER_DENSITY * WAVE_INTERACTION_GRAVITY * 0.5 * 12 * 4 * 0.6

  it('presses with the weight of the water the hull displaces', () => {
    const patch = hullPressurePatch(shape, 0)

    expect(carriedWeight(patch) / displacedWeight).toBeCloseTo(1, 6)
    expect(patch.forwardMeters).toBe(0)
    expect(patch.lengthMeters).toBe(12)
  })

  it('rides on its aft part when planing, the weight unchanged', () => {
    const fast = 1.5 * Math.sqrt(WAVE_INTERACTION_GRAVITY * 12)
    const patch = hullPressurePatch(shape, fast)

    expect(patch.lengthMeters).toBeCloseTo(12 * 0.45, 6)
    expect(patch.forwardMeters).toBeLessThan(0)
    // The stern stays where it was.
    expect(patch.forwardMeters - patch.lengthMeters / 2).toBeCloseTo(-6, 6)
    expect(carriedWeight(patch) / displacedWeight).toBeCloseTo(1, 6)
  })

  it('whitens the stern only under way and breaks the bow wave only past a Froude number of 0.25', () => {
    expect(sternFoamPatch(shape, 0).foamPerSecond).toBe(0)
    expect(sternFoamPatch(shape, 5).foamPerSecond).toBeGreaterThan(0)
    const slow = 0.2 * Math.sqrt(WAVE_INTERACTION_GRAVITY * 12)

    expect(bowFoamPatch(shape, slow).foamPerSecond).toBe(0)
    expect(bowFoamPatch(shape, 2 * slow).foamPerSecond).toBeGreaterThan(0)
    expect(sternFoamPatch(shape, 5).forwardMeters).toBeLessThan(-6)
    expect(bowFoamPatch(shape, 5).forwardMeters).toBeGreaterThan(0)
  })

  it('weighs a point by the ellipse under it', () => {
    const patch = hullPressurePatch(shape, 0)

    expect(patchWeightAt(patch, 0, 0)).toBeCloseTo(1, 6)
    expect(patchWeightAt(patch, 6, 0)).toBeCloseTo(0, 6)
    expect(patchWeightAt(patch, 0, 1)).toBeCloseTo((1 - 0.25) ** 2, 6)
  })
})

describe('offsetGeographic', () => {
  it('goes forward along the heading and starboard to its right', () => {
    const north = offsetGeographic({ longitudeDegrees: 0, latitudeDegrees: 0, headingDegrees: 0 }, 1000)

    expect(north.longitudeDegrees).toBeCloseTo(0, 9)
    expect(north.latitudeDegrees * METERS_PER_DEGREE_LATITUDE).toBeCloseTo(1000, 0)
    // Heading east, starboard is south.
    const starboard = offsetGeographic({ longitudeDegrees: 0, latitudeDegrees: 0, headingDegrees: 90 }, 0, 1000)

    expect(starboard.latitudeDegrees * METERS_PER_DEGREE_LATITUDE).toBeCloseTo(-1000, 0)
  })
})

interface FakePressure {
  options: WavePressureOptions
  pose: WavePressurePose | null
  staticDepthMeters: number
  setOptions(options: Partial<WavePressureOptions>): void
  setPose(pose: WavePressurePose): void
  dispose: ReturnType<typeof vi.fn>
}

/** A water whose pressures and buoyancy record what the boat gives them; the buoyancy reads a sea set by the test. */
const fakeWater = () => {
  const pressures: FakePressure[] = []
  const buoyancy = {
    hull: null as WaveBuoyancyHull | null,
    state: { heightMeters: 0, pitchRadians: 0, rollRadians: 0, ready: false },
    setHull(hull: WaveBuoyancyHull) {
      this.hull = { ...hull }
    },
    dispose: vi.fn(),
  }
  const water = {
    createWavePressure(options: WavePressureOptions) {
      const pressure: FakePressure = {
        options: { ...options },
        pose: null,
        staticDepthMeters: 0,
        setOptions(changed) {
          Object.assign(this.options, changed)
        },
        setPose(pose) {
          this.pose = { ...pose, position: [pose.position[0], pose.position[1]] }
        },
        dispose: vi.fn(),
      }

      pressures.push(pressure)

      return pressure
    },
    createBuoyancy: vi.fn(() => buoyancy),
    state: { windDirectionDegrees: 270, windSpeedMetersPerSecond: 5, cloudCover: 0 },
  } as unknown as Water

  return { water, pressures, buoyancy }
}

const fakeContext = () => {
  const updates: Array<(frame: { deltaSeconds: number }) => void> = []
  const disposers: Array<() => void> = []
  const makeAnchor = () => Object.assign(new Object3D(), { setPosition: vi.fn(), update: vi.fn(), dispose: vi.fn() })
  // The boat's anchor comes first, then its spray's frame.
  const anchor = makeAnchor()
  let anchorsMade = 0
  const earth = { createAnchor: vi.fn(() => (anchorsMade++ === 0 ? anchor : makeAnchor())), requestFrame: vi.fn(), view: {} } as unknown as Earth
  const context = {
    earth,
    addObject: vi.fn(),
    onUpdate: (callback: (frame: { deltaSeconds: number }) => void) => updates.push(callback),
    onDispose: (callback: () => void) => disposers.push(callback),
  } as unknown as PluginContext
  const step = (deltaSeconds: number, count = 1) => {
    for (let index = 0; index < count; index++) for (const update of updates) update({ deltaSeconds })
  }

  return { context, earth, anchor, step, dispose: () => disposers.forEach(dispose => dispose()) }
}

describe('Boat', () => {
  it('moves on its own at its speed and turns at its rate', () => {
    const { water } = fakeWater()
    const boat = new Boat({ water, ...shape, position: [0, 0], headingDegrees: 0, speedMetersPerSecond: 5 })
    const { context, step } = fakeContext()

    boat.install(context)
    step(0.05, 200)
    expect(boat.state.latitudeDegrees * METERS_PER_DEGREE_LATITUDE).toBeCloseTo(50, 0)
    boat.setCourse({ speedMetersPerSecond: 0, rateOfTurnDegreesPerSecond: 10 })
    step(0.05, 40)
    expect(boat.state.headingDegrees).toBeCloseTo(20, 6)
    // A slow frame moves it as far as the waves step (50 ms), so it never outruns its wake.
    boat.setCourse({ speedMetersPerSecond: 10, rateOfTurnDegreesPerSecond: 0, headingDegrees: 0 })
    const before = boat.state.latitudeDegrees

    step(0.5)
    expect((boat.state.latitudeDegrees - before) * METERS_PER_DEGREE_LATITUDE).toBeCloseTo(0.5, 2)
  })
})

describe('Boat, pressure and wake', () => {
  it('presses the water under its hull, whitens it astern and at the bow, and stops when wake is off', () => {
    const { water, pressures } = fakeWater()
    const speed = 0.4 * Math.sqrt(WAVE_INTERACTION_GRAVITY * 12)
    const boat = new Boat({ water, ...shape, position: [0, 0], headingDegrees: 0, speedMetersPerSecond: speed })
    const { context, step } = fakeContext()

    boat.install(context)
    step(1 / 60)
    const [hull, stern, bow] = pressures

    expect(hull!.options.pressurePascals).toBeGreaterThan(0)
    expect(stern!.options.foamPerSecond).toBeGreaterThan(0)
    expect(bow!.options.foamPerSecond).toBeGreaterThan(0)
    // Heading north: the stern's patch lies south of the boat, the bow's north.
    expect(stern!.pose!.position[1]).toBeLessThan(boat.state.latitudeDegrees)
    expect(bow!.pose!.position[1]).toBeGreaterThan(boat.state.latitudeDegrees)
    expect(hull!.pose!.headingDegrees).toBe(0)
    // Without a wake it holds none of the sea's pressures; with it again, three new ones (pressing in anew).
    boat.setShape({ wake: false })
    expect(pressures.every(pressure => pressure.dispose.mock.calls.length === 1)).toBe(true)
    step(1 / 60)
    boat.setShape({ wake: true })
    expect(pressures).toHaveLength(6)
  })

  it('floats on the sea its buoyancy reads', () => {
    const { water, buoyancy } = fakeWater()
    const boat = new Boat({ water, ...shape, position: [0, 0] })
    const { context, anchor, step } = fakeContext()

    boat.install(context)
    step(1 / 60)
    expect(boat.state.floating).toBe(false)
    Object.assign(buoyancy.state, { heightMeters: 1.5, pitchRadians: 0.05, rollRadians: -0.02, ready: true })
    step(1 / 60)
    expect(boat.state.floating).toBe(true)
    expect(boat.state.heightMeters).toBeCloseTo(1.5, 9)
    expect(boat.hull.rotation.x).toBeCloseTo(0.05, 9)
    expect(boat.hull.rotation.y).toBeCloseTo(0.02, 9)
    expect(anchor.setPosition).toHaveBeenLastCalledWith([0, 0, boat.state.heightMeters], 0)
    // Placed again after the earth placed its anchors, so the hull shows this frame.
    expect(anchor.update).toHaveBeenCalled()
  })
})

describe('Boat, buoyancy and spray', () => {
  it('remakes its buoyancy only when the draft or the response changes', () => {
    const { water } = fakeWater()
    const boat = new Boat({ water, ...shape, position: [0, 0] })

    boat.install(fakeContext().context)
    expect(water.createBuoyancy).toHaveBeenCalledTimes(1)
    boat.setShape({ lengthMeters: 14 })
    expect(water.createBuoyancy).toHaveBeenCalledTimes(1)
    boat.setShape({ draftMeters: 0.8 })
    expect(water.createBuoyancy).toHaveBeenCalledTimes(2)
  })

  it('takes its spray off the earth when spray is turned off while installed', () => {
    const { water } = fakeWater()
    const boat = new Boat({ water, ...shape, position: [0, 0] })
    const removers: Array<ReturnType<typeof vi.fn>> = []
    const { context } = fakeContext()

    context.addObject = vi.fn(() => {
      const remove = vi.fn()

      removers.push(remove)

      return remove
    }) as unknown as typeof context.addObject
    boat.install(context)
    expect(boat.spray).not.toBeNull()
    boat.setShape({ spray: false })
    expect(boat.spray).toBeNull()
    // The boat's own anchor stays; the spray's frame (added second) is taken off.
    expect(removers[0]).not.toHaveBeenCalled()
    expect(removers[1]).toHaveBeenCalledTimes(1)
  })
})

describe('Boat, removal and steering', () => {
  it('lets go of everything it made when removed', () => {
    const { water, pressures, buoyancy } = fakeWater()
    const boat = new Boat({ water, ...shape, position: [0, 0] })
    const { context, anchor, dispose } = fakeContext()

    boat.install(context)
    dispose()
    expect(pressures.every(pressure => pressure.dispose.mock.calls.length === 1)).toBe(true)
    expect(buoyancy.dispose).toHaveBeenCalled()
    expect(anchor.dispose).toHaveBeenCalled()
    expect(boat.anchor).toBeNull()
    expect(boat.hull.parent).toBeNull()
  })

  it('asks for a frame when steered, and warns once when its sea is never read', () => {
    const { water } = fakeWater()
    const boat = new Boat({ water, ...shape, position: [0, 0] })
    const { context, earth, step } = fakeContext()

    boat.install(context)
    boat.setCourse({ speedMetersPerSecond: 3 })
    expect(earth.requestFrame).toHaveBeenCalled()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    step(0.5, 30)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toMatch(/Install its `water`/)
    warn.mockRestore()
  })

  it('states the fix for a bad hull', () => {
    const { water } = fakeWater()

    expect(() => new Boat({ water, ...shape, responseSeconds: -1, position: [0, 0] })).toThrow(/responseSeconds must be a finite number of 0 or more/)
    expect(() => new Boat({ water, ...shape, beamMeters: 0, position: [0, 0] })).toThrow(/beamMeters must be a finite number above 0/)
    expect(() => new Boat({ water, ...shape, blockCoefficient: 1.5, position: [0, 0] })).toThrow(/blockCoefficient/)
  })
})

describe('Boat waterline', () => {
  it('measures the model put in its hull, ignores lights, and falls back to a pointed bow without one', () => {
    const { water } = fakeWater()
    const boat = new Boat({ water, ...shape, position: [0, 0] })

    expect(boat.waterline.stemForwardMeters).toBeCloseTo(6, 5)
    const model = new Mesh(new BoxGeometry(3, 16, 2))

    model.position.set(0, 1, 1)
    boat.hull.add(model)
    expect(boat.waterline.stemForwardMeters).toBeCloseTo(9, 4)
    expect(boat.waterline.maximumHalfWidthMeters).toBeCloseTo(1.5, 4)
    const measured = boat.waterline

    boat.hull.add(new PointLight(), new Group())
    expect(boat.waterline).toBe(measured)
    boat.hull.remove(model)
    expect(boat.waterline.stemForwardMeters).toBeCloseTo(6, 5)
  })
})
