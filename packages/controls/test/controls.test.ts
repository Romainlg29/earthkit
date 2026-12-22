import { Earth, toCartesian } from '@earthkit/globe'
import type { Vector3 } from 'three'
import { MathUtils, PerspectiveCamera } from 'three'
import { afterEach, describe, expect, it } from 'vitest'

import { FirstPersonController } from '../src/FirstPersonController.js'
import { FlyController } from '../src/FlyController.js'
import { clampAboveTerrain, geodeticFromCartesian } from '../src/geodesy.js'
import { OrbitTargetController } from '../src/OrbitTargetController.js'
import { orientCamera, readHeadingPitch } from '../src/orientation.js'
import { GAMEPAD_BUTTONS, GamepadInput } from '../src/GamepadInput.js'

const PARIS: [number, number] = [2.35, 48.86]

/** An earth whose terrain stands `groundMeters` high everywhere. */
const createEarth = (groundMeters: number | null = 100) => {
  const earth = new Earth()

  ;(earth as unknown as { terrain: object }).terrain = { sampleElevation: () => groundMeters }
  const camera = new PerspectiveCamera(60, 4 / 3, 0.1, 1e8)

  return { earth, camera }
}

const heightOf = (position: Vector3): number => {
  return geodeticFromCartesian(position).heightMeters
}

const press = (element: HTMLElement, code: string): void => {
  element.dispatchEvent(new KeyboardEvent('keydown', { code }))
}

const frames = (controller: { update(deltaSeconds: number): void }, count: number): void => {
  for (let frame = 0; frame < count; frame++) controller.update(1 / 60)
}

describe('clampAboveTerrain over a tileset below the ellipsoid', () => {
  /** Tilesets answer null from above every top, here -115 m, and the roof at -120 m below it. */
  const createSunkenEarth = (): Earth => {
    const earth = new Earth()

    earth.sampleGroundElevation = (_longitude, _latitude, belowMeters = -Infinity) => (belowMeters > -115 ? null : -120)

    return earth
  }

  it.each([-113, -60, -10, 5])('leaves a camera above the roof at %s m', heightMeters => {
    const camera = new PerspectiveCamera()

    camera.position.copy(toCartesian([...PARIS, heightMeters]))
    expect(clampAboveTerrain(createSunkenEarth(), camera, 2)).toBe(false)
  })

  it('lifts a camera inside the roof', () => {
    const camera = new PerspectiveCamera()

    camera.position.copy(toCartesian([...PARIS, -130]))
    expect(clampAboveTerrain(createSunkenEarth(), camera, 2)).toBe(true)
    expect(heightOf(camera.position)).toBeCloseTo(-118, 2)
  })
})

describe('geodesy and orientation', () => {
  it('turns ECEF positions back into longitude, latitude and height', () => {
    for (const position of [
      [2.35, 48.86, 35],
      [-122.4, -37.8, 8848],
      [45, 89.999, 400_000],
    ] satisfies [number, number, number][]) {
      const [longitudeDegrees, latitudeDegrees, heightMeters] = position
      const geodetic = geodeticFromCartesian(toCartesian(position))

      expect(MathUtils.radToDeg(geodetic.longitudeRadians)).toBeCloseTo(longitudeDegrees, 9)
      expect(MathUtils.radToDeg(geodetic.latitudeRadians)).toBeCloseTo(latitudeDegrees, 9)
      expect(geodetic.heightMeters).toBeCloseTo(heightMeters, 3)
    }
  })

  it('orients a camera level at a heading and pitch, and reads them back, straight down included', () => {
    const camera = new PerspectiveCamera()

    camera.position.copy(toCartesian([...PARIS, 500]))
    orientCamera(camera, MathUtils.degToRad(30), MathUtils.degToRad(-20))
    const view = readHeadingPitch(camera)

    expect(MathUtils.radToDeg(view.headingRadians)).toBeCloseTo(30, 6)
    expect(MathUtils.radToDeg(view.pitchRadians)).toBeCloseTo(-20, 6)
    orientCamera(camera, MathUtils.degToRad(-60), -Math.PI / 2)
    expect(MathUtils.radToDeg(readHeadingPitch(camera).headingRadians)).toBeCloseTo(-60, 6)
  })

  it('lifts a camera under the terrain to the minimum height above it', () => {
    const { earth, camera } = createEarth(300)

    camera.position.copy(toCartesian([...PARIS, 250]))
    expect(clampAboveTerrain(earth, camera, 2)).toBe(true)
    expect(heightOf(camera.position)).toBeCloseTo(302, 3)
    expect(clampAboveTerrain(earth, camera, 2)).toBe(false)
  })
})

describe('FirstPersonController', () => {
  it('walks where it looks at walking speed, eyes above the ground', () => {
    const { earth, camera } = createEarth(100)

    camera.position.copy(toCartesian([...PARIS, 101.7]))
    orientCamera(camera, 0, MathUtils.degToRad(-10))
    const walker = new FirstPersonController(earth)
    const element = document.createElement('div')

    walker.setCamera(camera)
    walker.attach(element)
    let starts = 0

    walker.onStart = () => starts++
    const start = camera.position.clone()

    press(element, 'KeyW')
    expect(starts).toBe(1)
    frames(walker, 60)
    // A second at 5 m/s, north, along the ground whatever the pitch.
    expect(camera.position.distanceTo(start)).toBeCloseTo(5, 1)
    expect(geodeticFromCartesian(camera.position).latitudeRadians).toBeGreaterThan(geodeticFromCartesian(start).latitudeRadians)
    expect(heightOf(camera.position)).toBeCloseTo(101.7, 2)
    expect(MathUtils.radToDeg(readHeadingPitch(camera).pitchRadians)).toBeCloseTo(-10, 4)
    walker.dispose()
  })

  it('comes down from the sky to the ground, and never goes under it', () => {
    const { earth, camera } = createEarth(100)

    camera.position.copy(toCartesian([...PARIS, 5000]))
    orientCamera(camera, 0, 0)
    const walker = new FirstPersonController(earth)

    walker.setCamera(camera)
    frames(walker, 120)
    expect(heightOf(camera.position)).toBeCloseTo(101.7, 0)
    camera.position.copy(toCartesian([...PARIS, 50]))
    frames(walker, 1)
    expect(heightOf(camera.position)).toBeCloseTo(101.7, 3)
  })
})

describe('FirstPersonController over terrain that loads', () => {
  it('does not follow a coarse tile far under the ground while finer ones load', () => {
    const { earth, camera } = createEarth()
    const terrain = { ground: -1239, loading: true, sampleElevation: () => terrain.ground }

    ;(earth as unknown as { terrain: object }).terrain = terrain
    camera.position.copy(toCartesian([...PARIS, 847]))
    orientCamera(camera, 0, 0)
    const walker = new FirstPersonController(earth)

    walker.setCamera(camera)
    frames(walker, 120)
    expect(heightOf(camera.position)).toBeCloseTo(847, 2)
    // The frame between a tile and the finer ones it asks for.
    terrain.loading = false
    frames(walker, 1)
    terrain.loading = true
    frames(walker, 60)
    expect(heightOf(camera.position)).toBeCloseTo(847, 2)
    // A slope is followed while tiles stream in.
    terrain.ground = 840
    frames(walker, 60)
    expect(heightOf(camera.position)).toBeCloseTo(841.7, 1)
    // Somewhere else, over a coarse tile that has not asked for its finer ones yet.
    terrain.loading = false
    frames(walker, 60)
    terrain.ground = -1239
    camera.position.copy(toCartesian([...PARIS, 947]))
    frames(walker, 1)
    expect(heightOf(camera.position)).toBeCloseTo(947, 2)
    // Loaded, a deep drop is real.
    terrain.ground = 100
    terrain.loading = false
    frames(walker, 180)
    expect(heightOf(camera.position)).toBeCloseTo(101.7, 1)
  })
})

describe('FlyController', () => {
  it('climbs with E, faster the higher it is, and slows to a stop when let go', () => {
    const { earth, camera } = createEarth(0)

    camera.position.copy(toCartesian([...PARIS, 100]))
    orientCamera(camera, 0, 0)
    const drone = new FlyController(earth)
    const element = document.createElement('div')

    drone.setCamera(camera)
    drone.attach(element)
    press(element, 'KeyE')
    frames(drone, 60)
    const climbed = heightOf(camera.position) - 100

    // Speed 0.5 × height, eased in: more than at 100 m alone over a second's ease, less than unbounded.
    expect(climbed).toBeGreaterThan(20)
    expect(climbed).toBeLessThan(200)
    element.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyE' }))
    frames(drone, 180)
    expect(drone.velocity.length()).toBe(0)
    drone.dispose()
  })

  it('stays above the terrain when flying down into it', () => {
    const { earth, camera } = createEarth(100)

    camera.position.copy(toCartesian([...PARIS, 110]))
    orientCamera(camera, 0, 0)
    const drone = new FlyController(earth)
    const element = document.createElement('div')

    drone.setCamera(camera)
    drone.attach(element)
    press(element, 'KeyQ')
    frames(drone, 300)
    expect(heightOf(camera.position)).toBeCloseTo(102, 3)
    drone.dispose()
  })
})

describe('OrbitTargetController', () => {
  it('orbits the target at its distance, follows it, and turns on its own', () => {
    const { earth, camera } = createEarth(0)
    let target: [number, number, number] = [...PARIS, 0]
    const orbit = new OrbitTargetController(earth, { target: () => target, distanceMeters: 300, headingDegrees: 20, pitchDegrees: -30 })

    orbit.setCamera(camera)
    orbit.update(1 / 60)
    expect(camera.position.distanceTo(toCartesian(target))).toBeCloseTo(300, 3)
    const view = readHeadingPitch(camera)

    expect(MathUtils.radToDeg(view.pitchRadians)).toBeCloseTo(-30, 0)
    target = [target[0] + 0.001, target[1], target[2]]
    frames(orbit, 120)
    expect(camera.position.distanceTo(toCartesian(target))).toBeCloseTo(300, 0)
    orbit.autoRotateRadiansPerSecond = Math.PI / 2
    const heading = orbit.headingRadians

    frames(orbit, 60)
    expect(orbit.headingRadians - heading).toBeCloseTo(Math.PI / 2, 6)
  })

  it('keeps a distance set at run time', () => {
    const { earth, camera } = createEarth(0)
    const orbit = new OrbitTargetController(earth, { target: [...PARIS, 0], distanceMeters: 300 })

    orbit.setCamera(camera)
    frames(orbit, 2)
    orbit.distanceMeters = 900
    frames(orbit, 120)
    expect(orbit.distanceMeters).toBe(900)
    expect(camera.position.distanceTo(toCartesian([...PARIS, 0]))).toBeCloseTo(900, 3)
  })
})

describe('input', () => {
  it('ignores the pointer while turned off, so a drag on the flat map does not turn the view on return', () => {
    const { earth, camera } = createEarth()

    camera.position.copy(toCartesian([...PARIS, 500]))
    orientCamera(camera, 0, MathUtils.degToRad(-10))
    const controller = new FlyController(earth)
    const element = document.createElement('div')

    controller.setCamera(camera)
    controller.attach(element)
    controller.enabled = false
    element.dispatchEvent(new PointerEvent('pointerdown', { isPrimary: true, button: 0, pointerId: 1, clientX: 0, clientY: 0 }))
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 400, clientY: 0, buttons: 1 }))
    controller.enabled = true
    controller.update(1 / 60)
    expect(MathUtils.radToDeg(readHeadingPitch(camera).headingRadians)).toBeCloseTo(0, 3)
    controller.dispose()
  })

  it('keeps held keys through stopMotion, drops the velocity, and keeps Space from scrolling', () => {
    const { earth, camera } = createEarth()

    camera.position.copy(toCartesian([...PARIS, 500]))
    const controller = new FlyController(earth)
    const element = document.createElement('div')

    controller.setCamera(camera)
    controller.attach(element)
    press(element, 'KeyW')
    frames(controller, 10)
    controller.stopMotion()
    expect(controller.velocity.lengthSq()).toBe(0)
    expect(controller.keys.isHeld('KeyW')).toBe(true)
    const space = new KeyboardEvent('keydown', { code: 'Space', cancelable: true })

    element.dispatchEvent(space)
    expect(space.defaultPrevented).toBe(true)
    const input = document.createElement('input')

    element.append(input)
    input.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyD', bubbles: true }))
    expect(controller.keys.isHeld('KeyD')).toBe(false)
    controller.dispose()
  })
})

/** Connects a gamepad whose sticks and buttons the test sets: `axes` left x, left y, right x, right y. */
const connectGamepad = () => {
  const axes = [0, 0, 0, 0]
  const buttons = Array.from({ length: 17 }, () => ({ value: 0, pressed: false }))
  const gamepad = { index: 0, mapping: 'standard', connected: true, axes, buttons }

  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [null, gamepad] })

  return { axes, gamepad, push: (button: number, value: number) => (buttons[button] = { value, pressed: value > 0.5 }) }
}

describe('GamepadInput', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'getGamepads')
  })

  it('reads a stick past its dead zone, growing from 0 to 1, and calls onStart once per use', () => {
    const { axes, push } = connectGamepad()
    const input = new GamepadInput()
    let starts = 0

    input.onStart = () => starts++
    input.poll()
    expect(input.active).toBe(false)
    input.attach()
    axes[0] = 0.08
    axes[1] = 0.08
    input.poll()
    expect(input.leftStick).toEqual({ x: 0, y: 0 })
    axes[0] = 1
    axes[1] = 1
    input.poll()
    input.poll()
    expect(Math.hypot(input.leftStick.x, input.leftStick.y)).toBeCloseTo(1, 6)
    expect(starts).toBe(1)
    axes[0] = axes[1] = 0
    input.poll()
    expect(input.active).toBe(false)
    push(GAMEPAD_BUTTONS.rightTrigger, 0.6)
    input.poll()
    expect(input.pressure(GAMEPAD_BUTTONS.rightTrigger)).toBeCloseTo(0.5, 6)
    expect(starts).toBe(2)
    input.enabled = false
    expect(input.pressure(GAMEPAD_BUTTONS.rightTrigger)).toBe(0)
  })

  it('lets a worn stick rest at the edge of its dead zone, and still sees other input begin', () => {
    const { axes, push } = connectGamepad()
    const input = new GamepadInput()
    let starts = 0

    input.onStart = () => starts++
    input.attach()
    for (let frame = 0; frame < 60; frame++) {
      axes[0] = frame % 2 === 0 ? 0.195 : 0.205
      input.poll()
    }

    expect(starts).toBe(0)
    axes[0] = 0.4
    input.poll()
    expect(starts).toBe(1)
    push(GAMEPAD_BUTTONS.bottom, 1)
    input.poll()
    input.poll()
    expect(starts).toBe(2)
  })
})

describe('GamepadInput, without a gamepad', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'getGamepads')
  })

  it('goes quiet where the browser has no gamepad, or takes it away', () => {
    const input = new GamepadInput()

    input.attach()
    input.poll()
    expect(input.active).toBe(false)
    const { axes, gamepad } = connectGamepad()

    window.dispatchEvent(new Event('gamepadconnected'))
    axes[0] = 1
    input.poll()
    expect(input.active).toBe(true)
    gamepad.connected = false
    input.poll()
    expect(input.active).toBe(false)
    expect(input.leftStick.x).toBe(0)
  })
})

/** A controller with the gamepad connected, at eye height over Paris. */
const start = (createController: (earth: Earth) => FirstPersonController | FlyController | OrbitTargetController) => {
  const connected = connectGamepad()
  const { earth, camera } = createEarth(100)

  camera.position.copy(toCartesian([...PARIS, 101.7]))
  orientCamera(camera, 0, 0)
  const controller = createController(earth)

  controller.setCamera(camera)
  controller.attach(document.createElement('div'))

  return { ...connected, camera, controller }
}

describe('controllers on a gamepad', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'getGamepads')
  })

  it('walks with the left stick, slower when pushed part way, and runs with the bumper', () => {
    const { axes, push, camera, controller } = start(earth => new FirstPersonController(earth))
    const walked = (): number => {
      const before = camera.position.clone()

      frames(controller, 60)

      return camera.position.distanceTo(before)
    }

    axes[1] = -1
    expect(walked()).toBeCloseTo(5, 1)
    axes[1] = -0.6
    expect(walked()).toBeCloseTo(2.5, 1)
    axes[1] = -1
    push(GAMEPAD_BUTTONS.rightBumper, 1)
    expect(walked()).toBeCloseTo(20, 1)
    controller.dispose()
  })

  it('looks with the right stick: right turns clockwise, up looks up', () => {
    const { axes, camera, controller } = start(earth => new FirstPersonController(earth))

    axes[2] = 1
    frames(controller, 30)
    expect(readHeadingPitch(camera).headingRadians).toBeCloseTo(1.25, 2)
    axes[2] = 0
    axes[3] = -1
    frames(controller, 12)
    expect(readHeadingPitch(camera).pitchRadians).toBeCloseTo(0.5, 2)
    controller.dispose()
  })
})

describe('the drone and the orbit on a gamepad', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'getGamepads')
  })

  it('climbs a drone with the right trigger, and ignores the gamepad when turned off', () => {
    const { push, camera, controller } = start(earth => new FlyController(earth))

    push(GAMEPAD_BUTTONS.rightTrigger, 1)
    frames(controller, 60)
    const climbed = heightOf(camera.position)

    expect(climbed).toBeGreaterThan(103)
    controller.enabled = false
    controller.enabled = true
    ;(controller as FlyController).gamepad.enabled = false
    frames(controller, 60)
    expect(heightOf(camera.position)).toBeCloseTo(climbed, 3)
    controller.dispose()
  })

  it('orbits with the right stick and comes closer with the right trigger', () => {
    const { axes, push, controller } = start(earth => new OrbitTargetController(earth, { target: [...PARIS, 0], distanceMeters: 900 }))
    const orbit = controller as OrbitTargetController

    axes[2] = 1
    push(GAMEPAD_BUTTONS.rightTrigger, 1)
    frames(orbit, 60)
    expect(orbit.headingRadians).toBeCloseTo(2, 3)
    axes[2] = 0
    push(GAMEPAD_BUTTONS.rightTrigger, 0)
    frames(orbit, 60)
    expect(orbit.distanceMeters).toBeCloseTo(300, 0)
    controller.dispose()
  })
})
