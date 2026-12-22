import { Box3, Matrix3, Matrix4, Ray, Sphere, Vector3, type BufferAttribute, type Intersection, type Raycaster } from 'three'
import type { GaussianSplat } from 'three/addons/objects/GaussianSplat.js'

// three's own raycast tests every splat: 13 ms for a capture of 287,000, on a desktop. A grid leaves a few hundred.

/** How far a splat is drawn, in standard deviations, and the opacity below which rays pass: as three's raycast. */
const KERNEL_CUTOFF = 2
const SMALLEST_OPACITY = 0.2
/** The share of its widest variance added to a flat splat, whose covariance has no inverse otherwise. */
const FLATNESS = 1e-4
const SPLATS_PER_CELL = 64
const LARGEST_GRID = 32

const inverse = new Matrix4()
const ray = new Ray()
const sphere = new Sphere()
const box = new Box3()
const center = new Vector3()
const offset = new Vector3()
const scaledDirection = new Vector3()
const scaledOffset = new Vector3()
const covarianceMatrix = new Matrix3()

/** The splats sorted by the cell of a coarse grid their centres are in. */
interface SplatGrid {
  /** `order[starts[cell]]` to `order[starts[cell + 1]]`: the splats of a cell. */
  readonly starts: Uint32Array
  readonly order: Uint32Array
  /** Six numbers per cell: the box around its splats, as wide as they are drawn. */
  readonly boxes: Float32Array
}

/** Half the width a splat is drawn with, in the splats' own coordinates. */
const reachOf = (covariance: BufferAttribute, index: number): number => {
  return KERNEL_CUTOFF * Math.sqrt(Math.max(covariance.getComponent(index, 0), covariance.getComponent(index, 3), covariance.getComponent(index, 5), 0))
}

const centerBounds = (position: BufferAttribute): Box3 => {
  const bounds = new Box3()

  for (let index = 0; index < position.count; index++) bounds.expandByPoint(center.fromBufferAttribute(position, index))

  return bounds
}

/** Counting sort: linear in the splats, once per tile (about 30 ms for 287,000). */
const buildSplatGrid = (position: BufferAttribute, covariance: BufferAttribute): SplatGrid => {
  const { count } = position
  const size = Math.min(LARGEST_GRID, Math.max(1, Math.ceil(Math.cbrt(count / SPLATS_PER_CELL))))
  const bounds = centerBounds(position)
  const extent = bounds.getSize(new Vector3())
  const cells = new Uint32Array(count)
  const starts = new Uint32Array(size ** 3 + 1)
  const boxes = new Float32Array(size ** 3 * 6)
  const cellAlong = (value: number, start: number, length: number): number =>
    length > 0 ? Math.min(size - 1, Math.floor(((value - start) / length) * size)) : 0

  for (let cell = 0; cell < size ** 3; cell++) boxes.set([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], cell * 6)

  for (let index = 0; index < count; index++) {
    center.fromBufferAttribute(position, index)
    const x = cellAlong(center.x, bounds.min.x, extent.x)
    const y = cellAlong(center.y, bounds.min.y, extent.y)
    const cell = x + size * (y + size * cellAlong(center.z, bounds.min.z, extent.z))
    const reach = reachOf(covariance, index)

    cells[index] = cell
    starts[cell + 1]!++
    for (let axis = 0; axis < 3; axis++) {
      const value = center.getComponent(axis)

      boxes[cell * 6 + axis] = Math.min(boxes[cell * 6 + axis]!, value - reach)
      boxes[cell * 6 + 3 + axis] = Math.max(boxes[cell * 6 + 3 + axis]!, value + reach)
    }
  }

  for (let cell = 0; cell < size ** 3; cell++) starts[cell + 1]! += starts[cell]!

  const next = starts.slice()
  const order = new Uint32Array(count)

  for (let index = 0; index < count; index++) order[next[cells[index]!]!++] = index

  return { starts, order, boxes }
}

/** Distance along `ray` (the splats' own coordinates) to a splat, or null where it misses. */
const intersectSplat = (position: BufferAttribute, covariance: BufferAttribute, index: number): number | null => {
  const reach = reachOf(covariance, index)

  center.fromBufferAttribute(position, index)
  if (reach <= 0 || ray.distanceSqToPoint(center) > reach * reach) return null

  const floor = (reach / KERNEL_CUTOFF) ** 2 * FLATNESS
  const component = (entry: number): number => covariance.getComponent(index, entry)

  // Six numbers hold the upper triangle of the symmetric covariance.
  covarianceMatrix.set(
    component(0) + floor,
    component(1),
    component(2),
    component(1),
    component(3) + floor,
    component(4),
    component(2),
    component(4),
    component(5) + floor,
  )
  if (covarianceMatrix.determinant() <= 0) return null

  covarianceMatrix.invert()
  scaledDirection.copy(ray.direction).applyMatrix3(covarianceMatrix)
  offset.copy(ray.origin).sub(center)
  scaledOffset.copy(offset).applyMatrix3(covarianceMatrix)
  // The ray meets the ellipsoid where quadratic t² + 2 linear t + constant = 0.
  const quadratic = ray.direction.dot(scaledDirection)
  const linear = offset.dot(scaledDirection)
  const discriminant = linear * linear - quadratic * (offset.dot(scaledOffset) - KERNEL_CUTOFF * KERNEL_CUTOFF)

  if (quadratic <= 0 || discriminant < 0) return null

  const root = Math.sqrt(discriminant)
  const near = (-linear - root) / quadratic

  if (near >= 0) return near

  return root >= linear ? (root - linear) / quadratic : null
}

interface NearestSplat {
  distance: number
  index: number
}

/** The nearest splat `ray` meets in one cell, kept in `nearest` when it is nearer. */
const intersectCell = ({ starts, order }: SplatGrid, cell: number, splat: GaussianSplat, nearest: NearestSplat): void => {
  const position = splat.splatGeometry.getAttribute('position') as BufferAttribute
  const covariance = splat.splatGeometry.getAttribute('covariance') as BufferAttribute
  const color = splat.splatGeometry.getAttribute('color') as BufferAttribute

  for (let entry = starts[cell]!; entry < starts[cell + 1]!; entry++) {
    const index = order[entry]!
    const distance = color.getW(index) < SMALLEST_OPACITY ? null : intersectSplat(position, covariance, index)

    if (distance === null || distance >= nearest.distance) continue

    nearest.distance = distance
    nearest.index = index
  }
}

/** Gives a splat mesh a raycast that finds its nearest splat through a grid, made at the first ray that reaches it. */
export const accelerateSplatRaycast = (splat: GaussianSplat): void => {
  let grid: SplatGrid | null = null

  splat.raycast = (raycaster: Raycaster, intersects: Intersection[]): void => {
    const { matrixWorld, splatGeometry } = splat

    if (!raycaster.ray.intersectsSphere(sphere.copy(splat.boundingSphere!).applyMatrix4(matrixWorld))) return

    grid ??= buildSplatGrid(splatGeometry.getAttribute('position') as BufferAttribute, splatGeometry.getAttribute('covariance') as BufferAttribute)
    ray.copy(raycaster.ray).applyMatrix4(inverse.copy(matrixWorld).invert())
    const nearest: NearestSplat = { distance: Infinity, index: -1 }

    for (let cell = 0; cell < grid.starts.length - 1; cell++) {
      if (grid.starts[cell] === grid.starts[cell + 1]) continue

      box.min.fromArray(grid.boxes, cell * 6)
      box.max.fromArray(grid.boxes, cell * 6 + 3)
      if (ray.intersectsBox(box)) intersectCell(grid, cell, splat, nearest)
    }

    if (nearest.index === -1) return

    const point = ray.at(nearest.distance, new Vector3()).applyMatrix4(matrixWorld)
    const distance = raycaster.ray.origin.distanceTo(point)

    if (distance >= raycaster.near && distance <= raycaster.far) intersects.push({ distance, point, index: nearest.index, object: splat })
  }
}
