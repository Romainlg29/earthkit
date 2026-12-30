/** A static R-tree over boxes, packed along a Hilbert curve: a few bytes per box, built once. Worker-safe. */

const NODE_SIZE = 16
/** Cells per side of the Hilbert curve. */
const HILBERT_SIDE = 1024

const hilbertIndex = (column: number, row: number): number => {
  let x = column
  let y = row
  let index = 0

  for (let side = HILBERT_SIDE >> 1; side > 0; side >>= 1) {
    const rightX = (x & side) > 0 ? 1 : 0
    const rightY = (y & side) > 0 ? 1 : 0

    index += side * side * ((3 * rightX) ^ rightY)

    if (rightY === 0) {
      if (rightX === 1) {
        x = side - 1 - x
        y = side - 1 - y
      }

      const swap = x

      x = y
      y = swap
    }
  }

  return index
}

type Boxes = Int32Array | Float64Array

/** The items ordered by where their centres fall on the curve. */
const hilbertOrder = (boxes: Boxes, count: number): Uint32Array => {
  let minimumX = Infinity
  let minimumY = Infinity
  let maximumX = -Infinity
  let maximumY = -Infinity

  for (let at = 0; at < count * 4; at += 4) {
    minimumX = Math.min(minimumX, boxes[at]!)
    minimumY = Math.min(minimumY, boxes[at + 1]!)
    maximumX = Math.max(maximumX, boxes[at + 2]!)
    maximumY = Math.max(maximumY, boxes[at + 3]!)
  }

  const scaleX = (HILBERT_SIDE - 1) / (maximumX - minimumX || 1)
  const scaleY = (HILBERT_SIDE - 1) / (maximumY - minimumY || 1)
  // One sortable number per item: the curve index above the item's own, which the typed sort keeps natively
  const keys = new Float64Array(count)

  for (let item = 0; item < count; item++) {
    const column = (((boxes[item * 4]! + boxes[item * 4 + 2]!) / 2 - minimumX) * scaleX) | 0
    const row = (((boxes[item * 4 + 1]! + boxes[item * 4 + 3]!) / 2 - minimumY) * scaleY) | 0

    keys[item] = hilbertIndex(column, row) * 2 ** 32 + item
  }

  keys.sort()

  const order = new Uint32Array(count)

  // A loop: `Uint32Array.from` with a mapping function takes over 20 times as long
  for (let item = 0; item < count; item++) order[item] = keys[item]! % 2 ** 32

  return order
}

/** Grows the box at `into` of `boxes` around the box at `at` of `source`. */
const widen = (boxes: Boxes, into: number, source: Boxes, at: number): void => {
  boxes[into] = Math.min(boxes[into]!, source[at]!)
  boxes[into + 1] = Math.min(boxes[into + 1]!, source[at + 1]!)
  boxes[into + 2] = Math.max(boxes[into + 2]!, source[at + 2]!)
  boxes[into + 3] = Math.max(boxes[into + 3]!, source[at + 3]!)
}

export class BoxTree {
  protected readonly boxes: Boxes
  /** Items in curve order: each run of `NODE_SIZE` is a leaf. */
  protected readonly order: Uint32Array
  /** Node boxes per level, leaves first, the root last. */
  protected readonly levels: Boxes[] = []
  /** One bit per item found, so results come in item order without sorting. */
  protected readonly found: Uint32Array
  protected minimumX = 0
  protected minimumY = 0
  protected maximumX = 0
  protected maximumY = 0

  constructor(boxes: Boxes) {
    const count = boxes.length / 4

    this.boxes = boxes
    this.order = hilbertOrder(boxes, count)
    this.found = new Uint32Array(Math.ceil(count / 32))

    let children = count

    while (children > 1 || (children === 1 && this.levels.length === 0)) {
      this.levels.push(this.level(children))
      children = Math.ceil(children / NODE_SIZE)
    }
  }

  /** The boxes around each run of `NODE_SIZE` children of the level below. */
  protected level(children: number): Boxes {
    const below = this.levels.at(-1)
    const source = below ?? this.boxes
    const Values = this.boxes.constructor as Int32ArrayConstructor | Float64ArrayConstructor
    const level = new Values(Math.ceil(children / NODE_SIZE) * 4)

    for (let node = 0; node * 4 < level.length; node++) {
      const first = node * NODE_SIZE
      const end = Math.min(first + NODE_SIZE, children)

      for (let child = first; child < end; child++) {
        const at = (below === undefined ? this.order[child]! : child) * 4

        if (child === first) level.set(source.subarray(at, at + 4), node * 4)
        else widen(level, node * 4, source, at)
      }
    }

    return level
  }

  /**
   * Writes the items touching the window into `into`, ascending, and answers how many. The window holds its minimum
   * edges and not its maximum ones, as the clip does.
   */
  search(window: readonly [number, number, number, number], into: Uint32Array): number {
    ;[this.minimumX, this.minimumY, this.maximumX, this.maximumY] = window

    if (this.levels.length === 0) return 0

    this.visit(this.levels.length - 1, 0)

    return this.drain(into)
  }

  protected touches(boxes: Boxes, at: number): boolean {
    return boxes[at + 2]! >= this.minimumX && boxes[at + 3]! >= this.minimumY && boxes[at]! < this.maximumX && boxes[at + 1]! < this.maximumY
  }

  protected visit(depth: number, node: number): void {
    if (!this.touches(this.levels[depth]!, node * 4)) return

    const children = depth === 0 ? this.order.length : this.levels[depth - 1]!.length / 4
    const end = Math.min((node + 1) * NODE_SIZE, children)

    for (let child = node * NODE_SIZE; child < end; child++) {
      if (depth > 0) {
        this.visit(depth - 1, child)
      } else {
        const item = this.order[child]!

        if (this.touches(this.boxes, item * 4)) this.found[item >>> 5]! |= 1 << (item & 31)
      }
    }
  }

  protected drain(into: Uint32Array): number {
    let count = 0

    for (let word = 0; word < this.found.length; word++) {
      let bits = this.found[word]!

      while (bits !== 0) {
        into[count++] = word * 32 + (31 - Math.clz32(bits & -bits))
        bits &= bits - 1
      }

      this.found[word] = 0
    }

    return count
  }
}
