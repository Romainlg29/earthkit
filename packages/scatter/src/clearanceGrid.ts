/** Numbers per object to keep clear of: x, y, z, reach and gap. */
const AVOIDED_STRIDE = 5

/**
 * Internal: other objects to keep clear of, bucketed in a grid of cubes in the mesh's frame as wide as the largest
 * clearance, so a candidate tests only the 27 cubes around it.
 * @internal
 */
export class ClearanceGrid {
  protected readonly cellSize: number
  protected readonly cells = new Map<number, number[]>()
  /** The candidate being tested, in mesh units: its point and its reach. */
  protected pointX = 0
  protected pointY = 0
  protected pointZ = 0
  protected reach = 0

  /**
   * @param objects Per object: x, y, z and reach in mesh units, and the gap in metres (`PlacementRequest.avoid`).
   * @param unitsPerMeter The mesh's units per metre (1 / its scale).
   */
  constructor(
    protected readonly objects: Float32Array,
    protected readonly unitsPerMeter: number,
  ) {
    let widest = 0

    for (let at = 0; at < objects.length; at += AVOIDED_STRIDE) widest = Math.max(widest, objects[at + 3]! + objects[at + 4]! * unitsPerMeter)

    // At least half a metre: tiny objects with no gap would otherwise make cells too small to walk.
    this.cellSize = Math.max(widest * 2, 0.5 * unitsPerMeter)
    for (let at = 0; at < objects.length; at += AVOIDED_STRIDE) {
      const key = this.key(Math.floor(objects[at]! / this.cellSize), Math.floor(objects[at + 1]! / this.cellSize), Math.floor(objects[at + 2]! / this.cellSize))
      let cell = this.cells.get(key)

      if (cell === undefined) this.cells.set(key, (cell = []))

      cell.push(at)
    }
  }

  /**
   * Whether an object at a point, reaching `reachMeters` from its axis, comes closer to any than its gap.
   * @hot
   */
  blocks(x: number, y: number, z: number, reachMeters: number): boolean {
    this.pointX = x
    this.pointY = y
    this.pointZ = z
    this.reach = reachMeters * this.unitsPerMeter
    // A reach past half a cell needs more cubes around; past as many cubes as there are objects, every object is tested.
    const span = this.reach > this.cellSize / 2 ? Math.ceil((this.reach + this.cellSize / 2) / this.cellSize) : 1

    if ((2 * span + 1) ** 3 > this.objects.length / AVOIDED_STRIDE) return this.blocksAny()

    const column = Math.floor(x / this.cellSize)
    const row = Math.floor(y / this.cellSize)
    const layer = Math.floor(z / this.cellSize)

    for (let columnOffset = -span; columnOffset <= span; columnOffset++) {
      for (let rowOffset = -span; rowOffset <= span; rowOffset++) {
        for (let layerOffset = -span; layerOffset <= span; layerOffset++) {
          if (this.blocksCell(this.key(column + columnOffset, row + rowOffset, layer + layerOffset))) return true
        }
      }
    }

    return false
  }

  /**
   * Whether any object of the cube at `key` is too close to the candidate.
   * @hot
   */
  protected blocksCell(key: number): boolean {
    const cell = this.cells.get(key)

    if (cell === undefined) return false

    for (const at of cell) if (this.blocksObject(at)) return true

    return false
  }

  /**
   * Whether the object stored at `at` is too close to the candidate, counting its reach beyond the object's own radius.
   * @hot
   */
  protected blocksObject(at: number): boolean {
    const clearance = this.objects[at + 3]! + this.objects[at + 4]! * this.unitsPerMeter + this.reach
    const offsetX = this.objects[at]! - this.pointX
    const offsetY = this.objects[at + 1]! - this.pointY
    const offsetZ = this.objects[at + 2]! - this.pointZ

    return offsetX * offsetX + offsetY * offsetY + offsetZ * offsetZ < clearance * clearance
  }

  /**
   * Every object tested, for a candidate reaching across more cubes than there are objects.
   * @hot
   */
  protected blocksAny(): boolean {
    for (let at = 0; at < this.objects.length; at += AVOIDED_STRIDE) {
      if (this.blocksObject(at)) return true
    }

    return false
  }

  /** @hot */
  protected key(column: number, row: number, layer: number): number {
    // 10 bits per axis, a small integer: cubes 1024 apart share a key, which only adds objects to test.
    return ((column & 1023) << 20) | ((row & 1023) << 10) | (layer & 1023)
  }
}
