import { Clouds, type CloudFlash } from '@earthkit/clouds'
import { Earth } from '@earthkit/globe'
import type { PluginFrame } from '@earthkit/globe/plugin'
import { PerspectiveCamera, Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { Lightning } from '../src/effects/index.js'
import type { LightningDischarge, LightningEventMap, LightningThunder } from '../src/index.js'
import { ThunderQueue } from '../src/thunder.js'

const discharge = (start: Vector3, end: Vector3): LightningDischarge => ({ kind: 'ground', position: start.clone(), start, end })

describe('ThunderQueue', () => {
  it('sounds once the sound has covered the way to the nearest part, and rolls to the farthest', () => {
    const queue = new ThunderQueue()
    const heard: LightningThunder[] = []
    const hear = (thunder: LightningThunder): void => void heard.push(thunder)

    queue.add(discharge(new Vector3(3400, 0, 0), new Vector3(6800, 0, 0)), 10)
    queue.update(19.9, new Vector3(), hear)
    expect(heard).toHaveLength(0)
    queue.update(20, new Vector3(), hear)
    expect(heard).toHaveLength(1)
    expect(heard[0]).toMatchObject({ distanceMeters: 3400, durationSeconds: 10 })
    expect(heard[0]!.loudness).toBeCloseTo(1 / 3.4)
    queue.update(60, new Vector3(), hear)
    expect(heard).toHaveLength(1)
  })

  it('meets a listener who flies towards it sooner, and never reaches one too far away', () => {
    const queue = new ThunderQueue()
    const hear = vi.fn()

    queue.add(discharge(new Vector3(6800, 0, 0), new Vector3(6800, 0, 100)), 0)
    queue.update(10, new Vector3(3400, 0, 0), hear)
    expect(hear).toHaveBeenCalledTimes(1)
    queue.add(discharge(new Vector3(30_000, 0, 0), new Vector3(30_000, 0, 100)), 0)
    for (let seconds = 0; seconds < 200; seconds++) queue.update(seconds, new Vector3(), hear)

    expect(hear).toHaveBeenCalledTimes(1)
  })
})

interface OpenLightning {
  update(frame: PluginFrame): boolean
  glow: { flashes: Map<Clouds, CloudFlash> }
}

/** A storm of `boltShare` bolts over the equator, stepped by hand. */
const openStorm = (boltShare: number) => {
  const earth = new Earth()
  const clouds = new Clouds({ altitudeMeters: 1500, thicknessMeters: 4000 })
  const high = new Clouds({ name: 'high', altitudeMeters: 8000, thicknessMeters: 1000 })
  const lightning = new Lightning({ flashesPerMinute: 30, boltShare, cloudBaseMeters: 1500 })
  const camera = new PerspectiveCamera()

  camera.position.set(6_378_137 + 100, 0, 0)
  for (const plugin of [clouds, high, lightning]) earth.addPlugin(plugin)

  const inner = lightning as unknown as OpenLightning & { removePass: unknown }
  const renderer = { toneMappingExposure: 0.5, getDrawingBufferSize: (size: { set(x: number, y: number): void }) => size.set(800, 600) }
  const step = (seconds: number): void => {
    for (let elapsed = 0; elapsed < seconds; elapsed += 0.02) {
      inner.update({ earth, camera, renderer, morph: 0, deltaSeconds: 0.02 } as unknown as PluginFrame)
    }
  }

  return { earth, clouds, high, lightning, step, inner }
}

describe('Lightning with a position', () => {
  it('strikes from inside the clouds to the ground, and its thunder follows at the speed of sound', () => {
    const { lightning, step } = openStorm(1)
    const flashes: LightningEventMap['flash'][] = []
    const thunders: LightningThunder[] = []

    lightning.addEventListener('flash', event => flashes.push(event))
    lightning.addEventListener('thunder', ({ thunder }) => thunders.push(thunder))
    step(60)

    const { discharge: first } = flashes[0]!
    const heightMeters = (point: Vector3): number => point.length() - 6_378_137

    expect(first.kind).toBe('ground')
    expect(heightMeters(first.position)).toBeGreaterThan(2800)
    expect(heightMeters(first.position)).toBeLessThan(3000)
    expect(Math.abs(heightMeters(first.end))).toBeLessThan(5)
    const heard = thunders.find(thunder => thunder.discharge === first)!

    expect(heard.distanceMeters).toBeGreaterThan(2400)
    expect(heard.distanceMeters).toBeLessThan(12_100)
  })

  it('keeps the others in the clouds', () => {
    const { lightning, step } = openStorm(0)
    const kinds = new Set<string>()

    lightning.addEventListener('flash', event => kinds.add(event.discharge.kind))
    step(20)

    expect([...kinds]).toEqual(['cloud'])
  })

  it('lights the layer that holds its base while it flashes, and leaves it dark when removed', () => {
    const { earth, clouds, high, lightning, step, inner } = openStorm(1)
    const flashed: string[] = []

    lightning.addEventListener('flash', ({ discharge: { kind } }) => flashed.push(kind))
    step(0.02)
    expect(inner.glow.flashes.has(high)).toBe(false)
    const flash = inner.glow.flashes.get(clouds)!

    expect(flash.illuminance.length()).toBe(0)
    while (flashed.length === 0) step(0.02)

    expect(flash.illuminance.x).toBeGreaterThan(10)
    expect(flash.position.length()).toBeGreaterThan(6_378_137 + 2000)
    step(0.9)
    earth.removePlugin(lightning)
    expect(inner.glow.flashes.size).toBe(0)
  })
})
