import type { Position } from 'geojson'

/** Positions and boxes tested before hole matching gives up, far past any real polygon. */
const MOST_TESTS = 50_000_000
/** A ring covering more cells than this is kept aside and tested for every query. */
const MOST_CELLS = 64

interface Ring {
  positions: Position[]
  area: number
  west: number
  south: number
  east: number
  north: number
  holes: Position[][]
}

const ringOf = (positions: Position[]): Ring => {
  const ring: Ring = { positions, area: 0, west: Infinity, south: Infinity, east: -Infinity, north: -Infinity, holes: [] }
  const [originX, originY] = positions[0]! as [number, number]

  for (let index = 0; index < positions.length; index++) {
    const [x, y] = positions[index]! as [number, number]
    const [nextX, nextY] = positions[(index + 1) % positions.length]! as [number, number]

    // Around the first position, so that large map grid coordinates keep their digits
    ring.area += (x - originX) * (nextY - originY) - (nextX - originX) * (y - originY)
    ring.west = Math.min(ring.west, x)
    ring.east = Math.max(ring.east, x)
    ring.south = Math.min(ring.south, y)
    ring.north = Math.max(ring.north, y)
  }

  return ring
}

interface Work {
  tests: number
}

const spend = (work: Work, tests: number): void => {
  work.tests += tests
  if (work.tests > MOST_TESTS) throw new RangeError('a polygon has too many rings to tell which holds which.')
}

/** Rings with more edges than this get them sorted into bands of y. */
const PLAIN_EDGES = 64
const EDGES_PER_BAND = 16
/** An edge crossing more bands than this is kept aside and tested every time. */
const MOST_BANDS = 8

/** A large ring's edges, by the y they cross, so that a test reads only those near its point. */
class Edges {
  protected readonly bands: number[][]
  protected readonly long: number[] = []
  protected readonly size: number

  protected readonly south: number

  constructor({ positions, south, north }: Ring) {
    this.south = south
    this.bands = Array.from({ length: Math.ceil(positions.length / EDGES_PER_BAND) }, () => [])
    this.size = (north - south) / this.bands.length || 1
    for (let index = 0, last = positions.length - 1; index < positions.length; last = index++) {
      const from = this.bandOf(Math.min(positions[index]![1]!, positions[last]![1]!))
      const to = this.bandOf(Math.max(positions[index]![1]!, positions[last]![1]!))

      if (to - from >= MOST_BANDS) this.long.push(index)
      else for (let band = from; band <= to; band++) this.bands[band]!.push(index)
    }
  }

  near(y: number): [number[], number[]] {
    return [this.bands[this.bandOf(y)]!, this.long]
  }

  protected bandOf(y: number): number {
    return Math.min(Math.max(Math.floor((y - this.south) / this.size), 0), this.bands.length - 1)
  }
}

const edgesOf = new WeakMap<Ring, [number[], number[]] | Edges>()

const edgesNear = (ring: Ring, y: number): [number[], number[]] => {
  let edges = edgesOf.get(ring)

  if (edges === undefined) {
    edges = ring.positions.length > PLAIN_EDGES ? new Edges(ring) : [[...ring.positions.keys()], []]
    edgesOf.set(ring, edges)
  }

  return edges instanceof Edges ? edges.near(y) : edges
}

/** 1 inside, -1 outside, 0 on the ring itself. */
const sideOf = (ring: Ring, x: number, y: number, work: Work): number => {
  const { positions, west, south, east, north } = ring
  const tolerance = Math.max(east - west, north - south) * 1e-10
  let inside = false
  const near = edgesNear(ring, y)

  spend(work, near[0].length + near[1].length)
  for (let at = 0; at < near[0].length + near[1].length; at++) {
    const index = at < near[0].length ? near[0][at]! : near[1][at - near[0].length]!
    const [ax, ay] = positions[index]! as [number, number]
    const [bx, by] = positions[index === 0 ? positions.length - 1 : index - 1]! as [number, number]
    const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax)
    const within = x >= Math.min(ax, bx) - tolerance && x <= Math.max(ax, bx) + tolerance

    const onSegment = within && y >= Math.min(ay, by) - tolerance && y <= Math.max(ay, by) + tolerance

    if (onSegment && Math.abs(cross) <= tolerance * Math.max(Math.abs(bx - ax), Math.abs(by - ay))) return 0

    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside
  }

  return inside ? 1 : -1
}

// A hole may touch its ring: the first point off the ring decides, among its vertices and then its edges' middles
const holds = (outer: Ring, { positions }: Ring, work: Work): boolean => {
  for (const half of [0, 0.5]) {
    for (let index = 0; index + 1 < positions.length; index++) {
      const [ax, ay] = positions[index]! as [number, number]
      const [bx, by] = positions[index + 1]! as [number, number]
      const side = sideOf(outer, ax + half * (bx - ax), ay + half * (by - ay), work)

      if (side !== 0) return side > 0
    }
  }

  return false
}

/** A grid over the rings, so that a hole is only tested against those near it. */
class RingIndex {
  protected readonly cells = new Map<number, Ring[]>()
  protected readonly wide: Ring[] = []
  protected readonly columns: number
  protected readonly west: number
  protected readonly south: number
  protected readonly width: number
  protected readonly height: number

  constructor(rings: Ring[]) {
    this.columns = Math.ceil(Math.sqrt(rings.length))
    this.west = rings.reduce((least, ring) => Math.min(least, ring.west), Infinity)
    this.south = rings.reduce((least, ring) => Math.min(least, ring.south), Infinity)
    this.width = (rings.reduce((most, ring) => Math.max(most, ring.east), -Infinity) - this.west) / this.columns || 1
    this.height = (rings.reduce((most, ring) => Math.max(most, ring.north), -Infinity) - this.south) / this.columns || 1
  }

  add(ring: Ring): void {
    const fromColumn = this.cellOf(ring.west, this.west, this.width)
    const toColumn = this.cellOf(ring.east, this.west, this.width)
    const fromRow = this.cellOf(ring.south, this.south, this.height)
    const toRow = this.cellOf(ring.north, this.south, this.height)

    if ((toColumn - fromColumn + 1) * (toRow - fromRow + 1) > MOST_CELLS) {
      this.wide.push(ring)

      return
    }

    for (let row = fromRow; row <= toRow; row++) {
      for (let column = fromColumn; column <= toColumn; column++) {
        const key = row * this.columns + column
        const cell = this.cells.get(key)

        if (cell === undefined) this.cells.set(key, [ring])
        else cell.push(ring)
      }
    }
  }

  /** The smallest ring added that holds `hole`. */
  holderOf(hole: Ring, work: Work): Ring | undefined {
    const [x, y] = hole.positions[0]! as [number, number]
    const near = this.cells.get(this.cellOf(y, this.south, this.height) * this.columns + this.cellOf(x, this.west, this.width)) ?? []
    let holder: Ring | undefined

    for (const rings of [near, this.wide]) {
      spend(work, rings.length)
      for (const outer of rings) {
        if (hole.west < outer.west || hole.east > outer.east || hole.south < outer.south || hole.north > outer.north) continue

        if (holder !== undefined && Math.abs(outer.area) >= Math.abs(holder.area)) continue

        if (holds(outer, hole, work)) holder = outer
      }
    }

    return holder
  }

  protected cellOf(value: number, origin: number, size: number): number {
    return Math.min(Math.max(Math.floor((value - origin) / size), 0), this.columns - 1)
  }
}

/** A ring turned the way GeoJSON asks: outer rings counterclockwise, holes clockwise. */
const wound = ({ positions, area }: Ring, counterclockwise: boolean): Position[] => (area >= 0 === counterclockwise ? positions : positions.reverse())

const polygonsFrom = (outers: Ring[]): Position[][][] => outers.map(outer => [wound(outer, true), ...outer.holes])

/** Outer rings and holes by the file's winding, or undefined when a hole has no ring to be in. */
const byWinding = (rings: Ring[], work: Work): Position[][][] | undefined => {
  const outers = rings.filter(ring => ring.area < 0)

  if (outers.length === 0) return undefined

  if (outers.length === rings.length) return polygonsFrom(outers)

  const index = new RingIndex(outers)

  for (const outer of outers) index.add(outer)

  const holes: [Ring, Ring][] = []

  for (const ring of rings) {
    if (ring.area < 0) continue

    const holder = index.holderOf(ring, work)

    if (holder === undefined) return undefined

    holes.push([holder, ring])
  }

  for (const [holder, hole] of holes) holder.holes.push(wound(hole, false))

  return polygonsFrom(outers)
}

/** Outer rings and holes by which ring lies in which, for files that do not wind them as the format says. */
const byNesting = (rings: Ring[], work: Work): Position[][][] => {
  const index = new RingIndex(rings)
  const depths = new Map<Ring, number>()
  const outers: Ring[] = []

  for (const ring of rings.toSorted((left, right) => Math.abs(right.area) - Math.abs(left.area))) {
    const holder = index.holderOf(ring, work)
    const depth = holder === undefined ? 0 : depths.get(holder)! + 1

    depths.set(ring, depth)
    index.add(ring)
    if (depth % 2 === 0) outers.push(ring)
    else holder!.holes.push(wound(ring, false))
  }

  return polygonsFrom(outers)
}

/**
 * The polygons of a shape's rings. Outer rings are clockwise and each hole goes to the smallest outer ring holding it;
 * when that leaves a hole outside every ring, the rings are sorted out by which lies in which instead.
 * @internal
 */
export const polygonsOf = (rings: Position[][]): Position[][][] => {
  const found = rings.map(ring => ringOf(ring))
  const work = { tests: 0 }

  return byWinding(found, work) ?? byNesting(found, work)
}
