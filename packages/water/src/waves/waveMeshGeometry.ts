import { smoothstep } from 'three/tsl'
import type { Node } from 'three/webgpu'
import { BufferAttribute, BufferGeometry, Vector3, type Box3, type Frustum, type Matrix4, type Vector2 } from 'three'

import {
  WAVE_MESH_LOOK_AHEAD_HEIGHTS,
  WAVE_MESH_LOOK_AHEAD_SHARE,
  WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS,
  WAVE_MESH_SHALLOWS_FULL_HEIGHT_METERS,
} from './waveMeshDefinitions.js'

/**
 * A block of the mesh's index buffer (`createRings` stores them in `geometry.userData.blocks`): `count` indices from
 * `start`, the triangles of one ring's cells from `minimumX` to `maximumX` and `minimumY` to `maximumY`, in that ring's
 * cell coordinates (its vertices' positions).
 */
export interface WaveMeshBlock {
  level: number
  start: number
  count: number
  minimumX: number
  maximumX: number
  minimumY: number
  maximumY: number
}

/** Blocks a side of each ring's grid: `update` draws only those that can be in the camera's view. */
const WAVE_MESH_BLOCKS_PER_SIDE = 4

/** The rings' layout: cells from the centre to a ring's edge, vertices a side, the hole's half side and a block's cells. */
interface RingLayout {
  resolution: number
  side: number
  hole: number
  blockCells: number
}

/** Where a block lies: its ring, the ring's first vertex, and its row and column of blocks. */
interface BlockPlace {
  level: number
  first: number
  blockRow: number
  blockColumn: number
}

/** The rings' vertices, indices and blocks as they are laid. */
interface RingBuffers {
  positions: number[]
  indices: number[]
  blocks: WaveMeshBlock[]
}

/**
 * The rings: the innermost a full grid of `2 resolution` cells a side, each other ring the same grid at twice the cell
 * size with its middle left out, overlapping the ring inside by one cell (the rings snap independently, up to one cell
 * apart). Positions hold the vertex's cell coordinates in its ring (x, y) and the ring (z). The triangles run block by
 * block, a ring's grid split into `WAVE_MESH_BLOCKS_PER_SIDE` blocks a side, listed in `geometry.userData.blocks`
 * (`WaveMeshBlock`, empty blocks left out), so a camera can draw only the blocks in its view; one group draws them all.
 * @example
 * import { createRings } from '@earthkit/water/nodes'
 *
 * const geometry = createRings(64, 8)
 */
export const createRings = (resolution: number, levels: number): BufferGeometry => {
  const side = 2 * resolution + 1
  const layout: RingLayout = { resolution, side, hole: resolution / 2 - 1, blockCells: (2 * resolution) / WAVE_MESH_BLOCKS_PER_SIDE }
  const buffers: RingBuffers = { positions: [], indices: [], blocks: [] }
  const { positions, indices, blocks } = buffers

  for (let level = 0; level < levels; level++) {
    const first = positions.length / 3

    for (let row = 0; row < side; row++) {
      for (let column = 0; column < side; column++) positions.push(column - resolution, row - resolution, level)
    }

    for (let blockRow = 0; blockRow < WAVE_MESH_BLOCKS_PER_SIDE; blockRow++) {
      for (let blockColumn = 0; blockColumn < WAVE_MESH_BLOCKS_PER_SIDE; blockColumn++) addBlock(layout, { level, first, blockRow, blockColumn }, buffers)
    }
  }

  const geometry = new BufferGeometry()

  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  geometry.setIndex(new BufferAttribute(positions.length / 3 > 65535 ? new Uint32Array(indices) : new Uint16Array(indices), 1))
  geometry.addGroup(0, indices.length, 0)
  geometry.userData.blocks = blocks

  return geometry
}

/** Adds one block's triangles to the rings' indices, and the block to their list unless it is empty. */
const addBlock = (layout: RingLayout, place: BlockPlace, buffers: RingBuffers): void => {
  const { resolution, side, hole, blockCells } = layout
  const { level, first, blockRow, blockColumn } = place
  const { indices } = buffers
  const start = indices.length

  for (let row = blockRow * blockCells; row < (blockRow + 1) * blockCells; row++) {
    for (let column = blockColumn * blockCells; column < (blockColumn + 1) * blockCells; column++) {
      const x = column - resolution
      const y = row - resolution

      // Cells wholly inside the hole belong to the ring inside.
      if (level > 0 && x >= -hole && x + 1 <= hole && y >= -hole && y + 1 <= hole) continue

      const lowerLeft = first + row * side + column
      const lowerRight = lowerLeft + 1
      const upperLeft = lowerLeft + side
      const upperRight = upperLeft + 1

      // Every cell split along the same diagonal (lower left to upper right): a morphed block of four cells then takes
      // exactly the shape of the coarser ring's cell, so nothing pops when cells pass from one ring to the next.
      indices.push(lowerLeft, lowerRight, upperRight, lowerLeft, upperRight, upperLeft)
    }
  }

  if (indices.length === start) return

  const minimumX = blockColumn * blockCells - resolution
  const minimumY = blockRow * blockCells - resolution

  buffers.blocks.push({ level, start, count: indices.length - start, minimumX, maximumX: minimumX + blockCells, minimumY, maximumY: minimumY + blockCells })
}

const scratchCorners = Array.from({ length: 8 }, () => new Vector3())

/**
 * Whether a box of the plane, its corners carried into the world by `matrix`, can meet `frustum`: false only when all
 * eight corners lie outside one of its planes.
 *
 * @internal
 * @hot
 */
export const boxInFrustum = (box: Box3, matrix: Matrix4, frustum: Frustum): boolean => {
  const { min: minimum, max: maximum } = box

  for (let corner = 0; corner < 8; corner++) {
    scratchCorners[corner]!.set(corner & 1 ? maximum.x : minimum.x, corner & 2 ? maximum.y : minimum.y, corner & 4 ? maximum.z : minimum.z).applyMatrix4(matrix)
  }

  for (let index = 0; index < 6; index++) {
    const plane = frustum.planes[index]!
    let outside = 0

    for (let corner = 0; corner < 8; corner++) if (plane.distanceToPoint(scratchCorners[corner]!) < 0) outside++

    if (outside === 8) return false
  }

  return true
}

/**
 * Internal. How much of the shallows only the mesh knows shows with the camera this high over the sea, metres: all of them up to
 * `WAVE_MESH_SHALLOWS_FULL_HEIGHT_METERS`, none from `WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS`, smoothly between.
 * @example
 * // no-check
 * // const weight = shallowsWeightAt(cameraHeightMeters) // 1 low over the water, 0 from the mesh's maximum height
 */
export const shallowsWeightAt = (heightMeters: number): number => {
  const progress = Math.min(
    Math.max((heightMeters - WAVE_MESH_SHALLOWS_FULL_HEIGHT_METERS) / (WAVE_MESH_MAXIMUM_CAMERA_HEIGHT_METERS - WAVE_MESH_SHALLOWS_FULL_HEIGHT_METERS), 0),
    1,
  )

  return 1 - progress * progress * (3 - 2 * progress)
}

/**
 * Where the rings centre, into `target`: ahead of the camera on the plane along its view, by `WAVE_MESH_LOOK_AHEAD_SHARE`
 * of the distance to where the view's centre meets the sea, at most `WAVE_MESH_LOOK_AHEAD_HEIGHTS` camera heights. Under
 * the camera when it looks straight down (or up). `forward` is the view's direction in the plane's frame (x east, y
 * north, z up).
 * @example
 * import { lookAhead } from '@earthkit/water/nodes'
 * import { Vector2, Vector3 } from 'three'
 *
 * // A camera 50 m up looking north and down: the rings centre ahead of it.
 * const centre = lookAhead(new Vector2(0, 0), new Vector3(0, 0.8, -0.6), 50, new Vector2())
 */
export const lookAhead = (camera: Vector2, forward: Vector3, heightMeters: number, target: Vector2): Vector2 => {
  target.copy(camera)
  const along = Math.hypot(forward.x, forward.y)

  if (along < 1e-6 || !(heightMeters > 0)) return target

  // Where the view's centre meets the sea; the horizon when it looks level or up.
  const meetsSea = forward.z < 0 ? (heightMeters * along) / -forward.z : Infinity
  const ahead = Math.min(meetsSea * WAVE_MESH_LOOK_AHEAD_SHARE, heightMeters * WAVE_MESH_LOOK_AHEAD_HEIGHTS)

  return target.set(camera.x + (forward.x / along) * ahead, camera.y + (forward.y / along) * ahead)
}

/**
 * How far a ring's odd vertices have moved onto the next ring's grid, at `cells` of its cells from the camera: none
 * until past the next ring's hole (its edge lies up to `resolution / 2 + 1` of that ring's cells away, as the rings snap
 * apart), all of it before the next ring overlaps this one (up to 4 cells inside this ring's edge), so where both are
 * drawn they have the same shape.
 *
 * @internal
 */
export const morphAt = (cells: Node<'float'>, resolution: Node<'float'>): Node<'float'> => {
  return smoothstep(resolution.mul(0.55), resolution.sub(6), cells) as unknown as Node<'float'>
}

/** Cells a block's bounds widen by, for the GPU snapping its ring in single precision a step apart from the CPU. */
const CULL_ROUNDING_CELLS = 2
/** Metres a block's bounds reach past the lowest and the highest level, for the geoid and the terrain's rounding. */
const CULL_LEVEL_MARGIN_METERS = 20

/**
 * What a block's bounds are laid from: the innermost cell, the rings' centre, the waves' margins, the Earth's curvature
 * and the lowest and highest water levels.
 *
 * @internal
 */
export interface BlockCullBounds {
  cellMeters: number
  centre: Vector2
  horizontalMargin: number
  verticalMargin: number
  curvature: number
  lowestLevel: number
  highestLevel: number
}

/**
 * A block's bounds on the plane, into `box`: its cells as its ring snaps them, widened by the waves' pull and the GPU's
 * rounding, from below the lowest water level (sea level bending away with the Earth) to above the highest.
 *
 * @internal
 * @hot
 */
export const blockBox = (block: WaveMeshBlock, bounds: BlockCullBounds, box: Box3): Box3 => {
  const cell = bounds.cellMeters * 2 ** block.level
  const margin = bounds.horizontalMargin + CULL_ROUNDING_CELLS * cell
  const centreX = Math.floor(bounds.centre.x / (2 * cell)) * 2 * cell
  const centreY = Math.floor(bounds.centre.y / (2 * cell)) * 2 * cell
  const minimumX = centreX + block.minimumX * cell - margin
  const maximumX = centreX + block.maximumX * cell + margin
  const minimumY = centreY + block.minimumY * cell - margin
  const maximumY = centreY + block.maximumY * cell + margin
  // Sea level bends away from the plane with the Earth: by the farthest point from its anchor (the block's lowest).
  const farthestSquared = Math.max(minimumX * minimumX, maximumX * maximumX) + Math.max(minimumY * minimumY, maximumY * maximumY)
  const minimumZ = -farthestSquared * bounds.curvature + bounds.lowestLevel - CULL_LEVEL_MARGIN_METERS - bounds.verticalMargin
  const maximumZ = bounds.highestLevel + CULL_LEVEL_MARGIN_METERS + bounds.verticalMargin

  box.min.set(minimumX, minimumY, minimumZ)
  box.max.set(maximumX, maximumY, maximumZ)

  return box
}
