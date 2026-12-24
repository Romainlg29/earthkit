import { WGS84_ELLIPSOID } from '3d-tiles-renderer'
import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { rayHitsTerrain } from '../src/vector/symbols/ScreenSymbols.js'
import { SYMBOL_STATE_WIDTH, SymbolStateTexture } from '../src/vector/symbols/symbolMaterial.js'
import { CollisionGrid, SymbolPlacement } from '../src/vector/symbols/SymbolPlacement.js'
import { radialAnchorOffset, textOffsetForAnchor, variableAnchorShifts } from '../src/vector/worker/labels.js'
import { candidate } from './helpers/symbolFixtures.js'

const hits = (grid: CollisionGrid, box: number[]): boolean => {
  grid.box.set(box)

  return grid.hits()
}

describe('CollisionGrid', () => {
  it('finds boxes overlapping across cells, and none that only touch', () => {
    const grid = new CollisionGrid(64)

    grid.reset(500, 300)
    grid.box.set([50, 50, 150, 80])
    grid.insert()
    expect(hits(grid, [140, 70, 200, 90])).toBe(true)
    expect(hits(grid, [150, 50, 200, 80])).toBe(false)
    // Boxes partly off the screen are clamped into the grid.
    grid.box.set([-50, -50, 10, 10])
    grid.insert()
    expect(hits(grid, [-10, -10, 0, 0])).toBe(true)
    grid.reset(500, 300)
    expect(hits(grid, [140, 70, 200, 90])).toBe(false)
  })
})

describe('SymbolPlacement, priorities and overlap', () => {
  it('places top layers first, then by sort key, and hides what collides', () => {
    const placement = new SymbolPlacement()
    const low = candidate('a', 100, 100, { layerIndex: 1 })
    const high = candidate('b', 110, 100, { layerIndex: 2 })
    const sortedFirst = candidate('c', 300, 100, { sortKey: 1 })
    const sortedSecond = candidate('d', 310, 100, { sortKey: 5, order: -1 })

    placement.place([low, high, sortedSecond, sortedFirst], 800, 600)
    expect(high.placed).toBe(true)
    expect(low.placed).toBe(false)
    expect(sortedFirst.placed).toBe(true)
    expect(sortedSecond.placed).toBe(false)
  })

  it('lets allow-overlap labels through and ignore-placement labels leave no box', () => {
    const placement = new SymbolPlacement()
    const first = candidate('a', 100, 100, { ignorePlacement: true, layerIndex: 3 })
    const second = candidate('b', 105, 100, { layerIndex: 2 })
    const third = candidate('c', 110, 100, { allowOverlap: true, layerIndex: 1 })

    placement.place([first, second, third], 800, 600)
    expect([first.placed, second.placed, third.placed]).toEqual([true, true, true])
  })

  it('does not place labels off the screen', () => {
    const placement = new SymbolPlacement()
    const outside = candidate('a', -100, 100)

    placement.place([outside], 800, 600)
    expect(outside.placed).toBe(false)
  })

  it('drops duplicates of the same label from overlapping tiles, and carries the fade to its replacement', () => {
    const placement = new SymbolPlacement({ fadeDurationSeconds: 0.2 })
    const parent = candidate('town', 200, 200, { order: 2 })
    const child = candidate('town', 203, 201, { order: 1 })

    placement.place([parent, child], 800, 600)
    // The child places first (lower order); the parent repeats it.
    expect(child.placed).toBe(true)
    expect(parent.fade).toBeNull()
    placement.fade(0.1)
    expect(child.fade!.opacity).toBeCloseTo(0.5)
    // The parent tile goes away; a new copy of the child (another zoom) takes over its fade state.
    const replacement = candidate('town', 205, 202)

    placement.place([replacement], 800, 600)
    expect(replacement.fade).toBe(child.fade)
    placement.fade(0.1)
    expect(replacement.fade!.opacity).toBeCloseTo(1)
  })
})

describe('SymbolPlacement, fading collided labels', () => {
  it('keeps a label that shows over an equal one that would replace it', () => {
    const placement = new SymbolPlacement({ fadeDurationSeconds: 0 })
    const shown = candidate('a', 100, 100, { order: 5 })

    placement.place([shown], 800, 600)
    placement.fade(0.016)
    const newcomer = candidate('b', 110, 100, { order: 0 })

    placement.place([newcomer, shown], 800, 600)
    expect(shown.placed).toBe(true)
    expect(newcomer.placed).toBe(false)
  })

  it('fades collided labels out and forgets them once hidden and unseen', () => {
    const placement = new SymbolPlacement({ fadeDurationSeconds: 0.3 })
    const label = candidate('a', 100, 100)

    placement.place([label], 800, 600)
    expect(placement.fade(0.3)).toBe(false)
    expect(label.fade!.opacity).toBe(1)
    placement.place([], 800, 600)
    expect(placement.fade(0.15)).toBe(true)
    expect(label.fade!.opacity).toBeCloseTo(0.5)
    placement.fade(0.15)
    expect(placement.fadeCount).toBe(0)
  })
})

describe('SymbolStateTexture', () => {
  it('hands out slot ranges, reuses freed ones and grows when full', () => {
    const state = new SymbolStateTexture()
    const firstAllocation = state.allocate(600)
    const secondAllocation = state.allocate(300)

    expect([firstAllocation, secondAllocation]).toEqual([0, 600])
    state.write(firstAllocation, { xPixels: 10, yPixels: 20, scale: 0.5, opacity: 1 })
    state.release(firstAllocation, 600)
    expect(state.data[3]).toBe(0)
    expect(state.allocate(500)).toBe(0)
    const thirdAllocation = state.allocate(SYMBOL_STATE_WIDTH)

    expect(thirdAllocation).toBe(900)
    expect(state.capacity).toBe(SYMBOL_STATE_WIDTH * 2)
    // Freed neighbours merge back into one range.
    state.release(0, 500)
    state.release(600, 300)
    state.release(500, 100)
    expect(state.allocate(900)).toBe(0)
  })
})

describe('placing labels with one box per glyph', () => {
  it('lets a curved label sit where its bounding box overlaps another label but none of its glyphs do', () => {
    const placement = new SymbolPlacement()
    const point = candidate('point', 200, 200, { layerIndex: 2 })
    // An L-shaped road label around the point label's corner: its bounds cover the point label, its glyphs miss it.
    const road = candidate('road', 200, 200, {
      layerIndex: 1,
      minimumXPixels: 150,
      minimumYPixels: 150,
      maximumXPixels: 260,
      maximumYPixels: 260,
      boxes: [150, 150, 260, 160, 250, 150, 260, 260],
    })
    const crossing = candidate('crossing', 200, 200, {
      layerIndex: 0,
      minimumXPixels: 100,
      minimumYPixels: 195,
      maximumXPixels: 300,
      maximumYPixels: 205,
      boxes: [100, 195, 300, 205],
    })

    placement.place([point, road, crossing], 800, 600)
    expect([point.placed, road.placed, crossing.placed]).toEqual([true, true, false])
  })

  it('fades out a hidden label where it is, leaving its room to others', () => {
    const placement = new SymbolPlacement({ fadeDurationSeconds: 1 })
    const road = candidate('road', 200, 200, { layerIndex: 2 })

    placement.place([road], 800, 600)
    placement.fade(1)
    expect(road.fade?.opacity).toBe(1)
    // Its road no longer fits it on the screen: it keeps its fade state, fading out, and a label below takes the room.
    const hidden = candidate('road', 202, 200, { layerIndex: 2, hidden: true })
    const below = candidate('below', 200, 200, { layerIndex: 1 })

    placement.place([hidden, below], 800, 600)
    expect(hidden.fade).toBe(road.fade)
    expect(hidden.placed).toBe(false)
    expect(below.placed).toBe(true)
    placement.fade(0.5)
    expect(hidden.fade?.opacity).toBeCloseTo(0.5)
  })

  it("hands a hidden label's fade to the same label from another tile that fits", () => {
    const placement = new SymbolPlacement({ fadeDurationSeconds: 1 })
    const road = candidate('road', 200, 200, { order: 0 })

    placement.place([road], 800, 600)
    placement.fade(1)
    const hidden = candidate('road', 201, 200, { order: 0, hidden: true })
    const otherTile = candidate('road', 203, 200, { order: 1 })

    placement.place([hidden, otherTile], 800, 600)
    expect(otherTile.fade).toBe(road.fade)
    expect(otherTile.placed).toBe(true)
    expect(hidden.fade).toBeNull()
  })
})

describe('variable anchors', () => {
  const box = { minimumX: -30, minimumY: -10, maximumX: 30, maximumY: 10 }

  it('shifts the centred box so the anchor names the side touching the point, then by the offset', () => {
    const shifts = variableAnchorShifts(box, ['center', 'left', 'top-right', 'bottom'], () => ({ x: 0, y: 0 }))

    expect(shifts).toEqual([0, 0, 30, 0, -30, 10, 0, -10])
    expect(variableAnchorShifts(box, ['left'], () => ({ x: 5, y: 1 }))).toEqual([35, 1])
  })

  it('points offsets away from the point (radial on a diagonal; text-offset by its size)', () => {
    expect(radialAnchorOffset('top', 2)).toEqual({ x: 0, y: 2 })
    expect(radialAnchorOffset('right', 2)).toEqual({ x: -2, y: 0 })
    const corner = radialAnchorOffset('bottom-left', 2)

    expect(corner.x).toBeCloseTo(Math.SQRT2)
    expect(corner.y).toBeCloseTo(-Math.SQRT2)
    expect(textOffsetForAnchor('top-right', { x: -1, y: -3 })).toEqual({ x: -1, y: 3 })
    expect(textOffsetForAnchor('center', { x: 1, y: 3 })).toEqual({ x: 0, y: 0 })
  })

  it('places a label at the first anchor that fits, and keeps the anchor it showed with', () => {
    const placement = new SymbolPlacement()
    const blocker = candidate('blocker', 230, 200, { layerIndex: 2 })
    // Box 40 × 16 around (200, 200); anchors: centre, then left of the point (shifted right 30), then right (shifted left 30).
    const shifts = new Float32Array([0, 0, 30, 0, -30, 0])
    const label = candidate('label', 200, 200, { layerIndex: 1, anchorShifts: shifts })

    placement.place([blocker, label], 800, 600)
    // Centre and "left" both hit the blocker at x 210-250; "right" sits at 150-190.
    expect(label.placed).toBe(true)
    expect(label.anchorIndex).toBe(2)
    expect(label.minimumXPixels).toBe(150)
    placement.fade(1)
    // The blocker gone, the label stays on the anchor it showed with rather than jumping back to the centre.
    const again = candidate('label', 200, 200, { layerIndex: 1, anchorShifts: shifts })

    placement.place([again], 800, 600)
    expect(again.anchorIndex).toBe(2)
    // Nowhere fits: not placed, left at the anchor it tried first.
    const wall = candidate('wall', 200, 200, { layerIndex: 2, minimumXPixels: 100, maximumXPixels: 300 })
    const blocked = candidate('label', 200, 200, { layerIndex: 1, anchorShifts: shifts })

    placement.place([wall, blocked], 800, 600)
    expect(blocked.placed).toBe(false)
    expect(blocked.anchorIndex).toBe(2)
  })
})

describe('labels behind terrain', () => {
  const at = (longitudeDegrees: number, heightMeters: number) =>
    WGS84_ELLIPSOID.getCartographicToPosition(0, (longitudeDegrees * Math.PI) / 180, heightMeters, new Vector3()) as Vector3
  // A camera 1 km up at 0°, a label on the ground at 0.2° east (about 22 km).
  const camera = at(0, 1000)
  const label = at(0.2, 0)

  it('hides a label where the ground rises above the line of sight', () => {
    const ridge = (longitude: number) => (Math.abs((longitude * 180) / Math.PI - 0.1) < 0.02 ? 2000 : 0)

    expect(rayHitsTerrain(camera, label, ridge)).toBe(true)
  })

  it('keeps it over flat ground, a low bump, missing tiles and the slope it stands on', () => {
    expect(rayHitsTerrain(camera, label, () => 0)).toBe(false)
    // The line of sight is about 500 m up halfway: a 450 m hill stays under it.
    expect(rayHitsTerrain(camera, label, longitude => (Math.abs((longitude * 180) / Math.PI - 0.1) < 0.005 ? 450 : 0))).toBe(false)
    expect(rayHitsTerrain(camera, label, () => null)).toBe(false)
    // A label 300 m up a slope that rises all the way from the camera's valley.
    expect(rayHitsTerrain(camera, at(0.2, 300), longitude => ((longitude * 180) / Math.PI / 0.2) * 300)).toBe(false)
    // The same label behind a 300 m wall just in front of it, on flat ground: hidden.
    expect(rayHitsTerrain(camera, label, longitude => ((longitude * 180) / Math.PI > 0.195 ? 300 : 0))).toBe(true)
  })
})
