import { Earth, toCartesian } from '@earthkit/globe'
import { PerspectiveCamera, type Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { FirstPersonController } from '../src/FirstPersonController.js'
import { geodeticFromCartesian } from '../src/geodesy.js'
import { orientCamera } from '../src/orientation.js'

const PARIS: [number, number] = [2.35, 48.86]
const heightOf = (position: Vector3): number => geodeticFromCartesian(position).heightMeters

const frames = (walker: FirstPersonController, count: number): void => {
  for (let frame = 0; frame < count; frame++) walker.update(1 / 60)
}

describe('FirstPersonController over terrain that loads', () => {
  const walkOver = (heightMeters: number) => {
    const earth = new Earth()
    const camera = new PerspectiveCamera(60, 4 / 3, 0.1, 1e8)
    const terrain = {
      ground: -1239 as number | null,
      errorMeters: 2400,
      loading: true,
      sampleElevation: () => terrain.ground,
      sampleElevationErrorMeters: () => (terrain.ground === null ? null : terrain.errorMeters),
    }

    ;(earth as unknown as { terrain: object }).terrain = terrain
    camera.position.copy(toCartesian([...PARIS, heightMeters]))
    orientCamera(camera, 0, 0)
    const walker = new FirstPersonController(earth)

    walker.setCamera(camera)

    return { terrain, camera, walker }
  }

  it('does not follow a coarse tile under the real ground', () => {
    const { terrain, camera, walker } = walkOver(847)

    frames(walker, 60)
    expect(heightOf(camera.position)).toBeCloseTo(847, 2)
    // The frame between a tile and the finer ones it asks for.
    terrain.loading = false
    frames(walker, 1)
    terrain.loading = true
    frames(walker, 60)
    expect(heightOf(camera.position)).toBeCloseTo(847, 2)
    // Fine enough to walk on, more still to load.
    Object.assign(terrain, { ground: 840, errorMeters: 9 })
    frames(walker, 60)
    expect(heightOf(camera.position)).toBeCloseTo(841.7, 1)
  })

  it('comes down as finer tiles load, also while the tile below is out of view', () => {
    const { terrain, camera, walker } = walkOver(10_000)

    frames(walker, 180)
    expect(heightOf(camera.position)).toBeCloseTo(-1239 + 1.7 + 2400, 0)
    Object.assign(terrain, { ground: 700, errorMeters: 300 })
    frames(walker, 1)
    terrain.ground = null
    frames(walker, 180)
    expect(heightOf(camera.position)).toBeCloseTo(1001.7, 0)
    // The finest the source has, coarse as it is: nothing more to wait for.
    Object.assign(terrain, { ground: 750, errorMeters: 150, loading: false })
    frames(walker, 180)
    expect(heightOf(camera.position)).toBeCloseTo(751.7, 0)
  })

  it('forgets the ground it knew after a jump', () => {
    const { terrain, camera, walker } = walkOver(900)

    Object.assign(terrain, { ground: 840, errorMeters: 9, loading: false })
    frames(walker, 60)
    camera.position.copy(toCartesian([...PARIS, 5000]))
    terrain.ground = null
    frames(walker, 60)
    expect(heightOf(camera.position)).toBeCloseTo(5000, 2)
    // Over a coarse tile that has not asked for its finer ones yet.
    Object.assign(terrain, { ground: -1239, errorMeters: 9600 })
    frames(walker, 1)
    expect(heightOf(camera.position)).toBeCloseTo(5000, 2)
  })
})
