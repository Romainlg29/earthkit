import { Object3D, PerspectiveCamera } from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { GeographicBounds } from '../../src/core/camera.js'
import { createFlightPath, cubicBezier, fitBoundsOnMap, flightDurationSeconds, mercatorDistancePixels, toViewPadding } from '../../src/core/cameraAnimation.js'
import { Earth } from '../../src/core/Earth.js'
import { EarthViewControls } from '../../src/core/EarthViewControls.js'
import { CameraMotionDetector, EarthEventTracker, type EarthEventType } from '../../src/core/events.js'
import { formatViewHash, parseViewHash } from '../../src/core/viewHash.js'

export const WIDTH_PIXELS = 800
export const HEIGHT_PIXELS = 600
export const renderer = { getSize: (target: { set(x: number, y: number): void }) => target.set(WIDTH_PIXELS, HEIGHT_PIXELS) } as unknown as WebGPURenderer

export const createEarth = (view: '2d' | '3d' = '3d') => {
  const earth = new Earth()
  const camera = new PerspectiveCamera(60, WIDTH_PIXELS / HEIGHT_PIXELS, 1, 1e8)

  earth.camera.setCamera(camera)
  earth.camera.setViewportSize(WIDTH_PIXELS, HEIGHT_PIXELS)
  earth.camera.jumpTo({ center: [139.69, 35.69], zoom: 10, headingDegrees: 0, pitchDegrees: -90 })
  if (view === '2d') {
    earth.setView('2d', { durationSeconds: 0 })
    earth.view.update(camera, 0)
    earth.view.updateWorldCopies(camera)
  }

  return { earth, camera }
}

/** Runs the camera animation to its end at 60 frames a second; returns the frames it took. */
export const runAnimation = (earth: Earth, onFrame?: () => void): number => {
  let frames = 0

  while (earth.camera.advanceAnimation(1 / 60)) {
    frames++
    onFrame?.()
    if (frames > 100_000) throw new Error('animation never ends')
  }

  return frames
}

export const angleDifference = (firstAngle: number, secondAngle: number) => ((((firstAngle - secondAngle + 180) % 360) + 360) % 360) - 180

export const TOKYO = { center: [139.69, 35.69] as [number, number] }
export const PARIS = { center: [2.35, 48.86] as [number, number] }

/** Screen positions of points along a box's edges. */
export const projectBoundsEdges = (earth: Earth, { westDegrees, southDegrees, eastDegrees, northDegrees }: GeographicBounds) => {
  const east = eastDegrees < westDegrees ? eastDegrees + 360 : eastDegrees
  const points: { xPixels: number; yPixels: number; visible: boolean }[] = []

  for (let index = 0; index <= 16; index++) {
    const amount = index / 16
    const longitudeDegrees = westDegrees + (east - westDegrees) * amount
    const latitudeDegrees = southDegrees + (northDegrees - southDegrees) * amount

    for (const position of [
      [longitudeDegrees, southDegrees] as [number, number],
      [longitudeDegrees, northDegrees] as [number, number],
      [westDegrees, latitudeDegrees] as [number, number],
      [east, latitudeDegrees] as [number, number],
    ]) {
      points.push({ ...earth.project(position) })
    }
  }

  return points
}

/** A minimal element: listeners by type, and a bounding box. */
export const createElement = () => {
  const listeners = new Map<string, ((event: unknown) => void)[]>()

  return {
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    removeEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter(item => item !== listener),
      ),
    getBoundingClientRect: () => ({ left: 10, top: 20, width: WIDTH_PIXELS, height: HEIGHT_PIXELS }),
    fire: (type: string, event: object) => listeners.get(type)?.forEach(listener => listener(event)),
    count: () => [...listeners.values()].reduce((sum, list) => sum + list.length, 0),
  }
}
