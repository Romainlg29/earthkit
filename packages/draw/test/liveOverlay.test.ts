import type { Earth } from '@earthkit/globe'
import { PerspectiveCamera, type Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'

import * as positions from '../src/geometry/positions.js'
import { HeightSampler } from '../src/render/HeightSampler.js'
import { LiveOverlay, type OverlayContent } from '../src/render/LiveOverlay.js'
import type { ShapePoint } from '../src/render/ShapeBatch.js'
import { DEFAULT_DRAW_STYLE } from '../src/style.js'
import { feature } from './helpers/shapeFixtures.js'

/** A flat map a degree to the unit, seen from 10 above. */
const flatEarth = () => {
  const queryTerrainElevation = vi.fn(() => 0)
  const earth = {
    camera: {
      viewportWidthPixels: 800,
      viewportHeightPixels: 800,
      ready: true,
      toScenePosition: ([longitude, latitude]: readonly number[], target: Vector3) => target.set(longitude!, latitude!, 0),
    },
    view: { morph: 1 },
    queryTerrainElevation,
  }

  return { earth: earth as unknown as Earth, queryTerrainElevation }
}

describe('HeightSampler', () => {
  it('remembers a height per position, to a centimetre, and forgets', () => {
    const { earth, queryTerrainElevation } = flatEarth()
    const heights = new HeightSampler(earth)

    heights.remember(6.14, -46.2, 372)
    expect(heights.heightAt(6.14, -46.2)).toBe(372)
    expect(heights.heightAt(6.14 + 1e-9, -46.2)).toBe(372)
    expect(queryTerrainElevation).not.toHaveBeenCalled()
    // The same longitude at another latitude, and the other sign, are other places.
    expect(heights.heightAt(6.14, 46.2)).toBe(0)
    expect(heights.heightAt(-6.14, -46.2)).toBe(0)
    expect(queryTerrainElevation).toHaveBeenCalledTimes(2)
    heights.clear()
    heights.heightAt(6.14, -46.2)
    expect(queryTerrainElevation).toHaveBeenCalledTimes(3)
  })
})

describe('LiveOverlay', () => {
  it('fills a polygon with a hole where it stands, and triangulates it once while the camera moves', () => {
    const triangulate = vi.spyOn(positions, 'triangulatePolygon')
    const { earth } = flatEarth()
    const overlay = new LiveOverlay(earth)
    const batch = (overlay as unknown as { batch: { triangle(...corners: ShapePoint[]): void } }).batch
    let area = 0

    vi.spyOn(batch, 'triangle').mockImplementation((...corners: ShapePoint[]) => {
      const [first, second, third] = corners as [ShapePoint, ShapePoint, ShapePoint]

      area += Math.abs((second.x - first.x) * (third.y - first.y) - (third.x - first.x) * (second.y - first.y)) / 2
    })
    const camera = new PerspectiveCamera(90, 1, 0.1, 100)

    camera.position.set(0, 0, 10)
    const square = (half: number): [number, number][] => [
      [-half, -half],
      [half, -half],
      [half, half],
      [-half, half],
      [-half, -half],
    ]
    const polygon = feature({ type: 'Polygon', coordinates: [square(2), square(1).reverse()] })
    const content: OverlayContent = {
      features: [{ feature: polygon, style: { ...DEFAULT_DRAW_STYLE, fillOpacity: 0.5, lineOpacity: 0 } }],
      lines: [],
      handles: [],
    }

    overlay.draw(camera, content)
    // 40 pixels a unit: a square of 4 by 4 less one of 2 by 2.
    expect(area).toBeCloseTo(12 * 40 * 40, 1)
    camera.position.x = 1
    area = 0
    overlay.draw(camera, content)
    expect(area).toBeCloseTo(12 * 40 * 40, 1)
    expect(triangulate).toHaveBeenCalledTimes(1)
    // An edit replaces the geometry.
    const smaller = feature({ type: 'Polygon', coordinates: [square(1)] })

    area = 0
    overlay.draw(camera, { ...content, features: [{ ...content.features[0]!, feature: smaller }] })
    expect(area).toBeCloseTo(4 * 40 * 40, 1)
    overlay.dispose()
  })
})
