import type { DrapedLayerDrawInputs } from '@earthkit/globe/plugin'
import { Vector2 } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { DrapedFeatures } from '../src/render/DrapedFeatures.js'
import { ShapeBatch } from '../src/render/ShapeBatch.js'
import { resolveStyle } from '../src/style.js'
import type { DrawFeature } from '../src/types.js'

const SIZE = 100

/** The vertices a batch draws, in pixels. */
const drawnVertices = (batch: ShapeBatch): number => batch.mesh.geometry.drawRange.count

const createBatch = (): ShapeBatch => {
  const batch = new ShapeBatch({ flipY: false })

  batch.sizePixels.value = new Vector2(SIZE, SIZE)
  batch.skipsOutside = true

  return batch
}

const verticesOf = (draw: (batch: ShapeBatch) => void): number => {
  const batch = createBatch()

  draw(batch)
  batch.upload()

  return drawnVertices(batch)
}

describe('ShapeBatch leaving out what is outside', () => {
  it('leaves out triangles past one side, and keeps those that may cross a corner', () => {
    const triangle = (x: number, y: number) =>
      verticesOf(batch => {
        batch.triangle({ x, y }, { x: x + 10, y }, { x, y: y + 10 })
      })

    expect([triangle(-11, 50), triangle(101, 50), triangle(50, -11), triangle(50, 101)]).toEqual([0, 0, 0, 0])
    expect([triangle(-9, 50), triangle(99, 50), triangle(50, -9), triangle(50, 99)]).toEqual([3, 3, 3, 3])
    // Around the whole space: no corner inside
    expect(verticesOf(batch => batch.triangle({ x: -500, y: -10 }, { x: 600, y: -10 }, { x: 50, y: 900 }))).toBe(3)
  })

  it('keeps lines and circles whose width reaches in', () => {
    const segment = (y: number) => verticesOf(batch => batch.segment({ x: 0, y }, { x: 100, y }, 8))
    const circle = (x: number) => verticesOf(batch => batch.circle({ x, y: 50 }, 4))

    expect([segment(-4.5), segment(-6), segment(104.5), segment(106)]).toEqual([6, 0, 6, 0])
    expect([circle(-4.5), circle(-6), circle(104.5), circle(106)]).toEqual([6, 0, 6, 0])
    expect(verticesOf(batch => batch.segment({ x: -50, y: 50 }, { x: 150, y: 50 }, 8))).toBe(6)
  })

  it('draws everything unless asked to', () => {
    const batch = new ShapeBatch({ flipY: true })

    batch.triangle({ x: -30, y: -30 }, { x: -20, y: -30 }, { x: -20, y: -20 })
    batch.upload()

    expect(drawnVertices(batch)).toBe(3)
  })
})

describe('DrapedFeatures', () => {
  it('sends a region only the part of a feature that shows in it', () => {
    const ring = Array.from({ length: 2000 }, (_value, index) => [5 + 2 * Math.cos((index / 1000) * Math.PI), 2 * Math.sin((index / 1000) * Math.PI)])
    const feature: DrawFeature = { type: 'Feature', id: 'circle', properties: {}, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]!]] } }
    const draped = new DrapedFeatures()

    draped.setFeatures([{ feature, style: resolveStyle(undefined, feature, { selected: false, drawing: false }) }])

    const verticesIn = (zoom: number, longitude: number): number => {
      const size = 1 / 2 ** zoom
      const west = Math.floor((longitude / 360 + 0.5) / size) * size
      let count = 0
      const render = vi.fn((scene: { children: Array<ShapeBatch['mesh']> }) => {
        count = scene.children[0]!.geometry.drawRange.count
      })

      draped.draw({
        renderer: { render },
        region: { mercatorRange: [west, 0.5, west + size, 0.5 + size], resolutionPixels: 512, zoom, camera: null },
      } as unknown as DrapedLayerDrawInputs)

      return count
    }

    const whole = verticesIn(4, 5)
    const shore = verticesIn(10, 7)

    expect(whole).toBeGreaterThan(2000 * 6)
    expect(shore).toBeGreaterThan(0)
    expect(shore).toBeLessThan(whole / 3)
  })
})
