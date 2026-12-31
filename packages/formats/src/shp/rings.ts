import type { Position } from 'geojson'

/** Positions tested before hole matching gives up, far past any real polygon. */
const MOST_TESTS = 50_000_000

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

const contains = ({ positions }: Ring, x: number, y: number): boolean => {
  let inside = false

  for (let index = 0, last = positions.length - 1; index < positions.length; last = index++) {
    const [ax, ay] = positions[index]! as [number, number]
    const [bx, by] = positions[last]! as [number, number]

    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside
  }

  return inside
}

const holderOf = (outers: Ring[], hole: Ring, work: { tests: number }): Ring | undefined => {
  const [x, y] = hole.positions[0]! as [number, number]
  let holder: Ring | undefined

  for (const outer of outers) {
    if (x < outer.west || x > outer.east || y < outer.south || y > outer.north) continue

    if (holder !== undefined && Math.abs(outer.area) >= Math.abs(holder.area)) continue

    work.tests += outer.positions.length
    if (work.tests > MOST_TESTS) throw new RangeError('a polygon has too many rings to tell which holds which.')

    if (contains(outer, x, y)) holder = outer
  }

  return holder
}

/** A ring turned the way GeoJSON asks: outer rings counterclockwise, holes clockwise. */
const wound = ({ positions, area }: Ring, counterclockwise: boolean): Position[] => (area >= 0 === counterclockwise ? positions : positions.reverse())

/**
 * The polygons of a shape's rings. Outer rings are clockwise and each hole goes to the smallest outer ring holding it;
 * a file that winds them all the other way is read that way, and a hole nothing holds is a polygon of its own.
 * @internal
 */
export const polygonsOf = (rings: Position[][]): Position[][][] => {
  const found = rings.map(ring => ringOf(ring))
  const clockwise = found.filter(ring => ring.area < 0)
  const outers = clockwise.length > 0 ? clockwise : found
  const work = { tests: 0 }
  const alone: Ring[] = []

  for (const ring of found) {
    if (outers.includes(ring)) continue

    const holder = holderOf(outers, ring, work)

    if (holder === undefined) alone.push(ring)
    else holder.holes.push(wound(ring, false))
  }

  return [...outers, ...alone].map(outer => [wound(outer, true), ...outer.holes])
}
