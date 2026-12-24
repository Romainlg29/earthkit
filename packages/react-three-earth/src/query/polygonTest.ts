/** Bands of latitude at most: a position is tested against the edges of its band only. */
const MOST_BANDS = 256
/** Numbers held per edge: its south and north latitude, its longitude in the south, and the longitude it gains per degree north. */
const STRIDE = 4
/** Outlines round a pole are closed past it, for the pole itself to be inside. */
const PAST_POLE_DEGREES = 91

type Ring = readonly (readonly number[])[]

/** The way from one longitude to the next: the short one, and as written for half a turn (0 to 180 goes east). */
const stepDegrees = (from: number, to: number): number => {
  const step = to - from

  return Math.abs(step) <= 180 ? step : step - 360 * Math.round(step / 360)
}

/** The whole turn a side of an outline makes along a parallel, or 0. */
const wholeTurnDegrees = (ring: Ring, index: number): number => {
  const from = ring[index - 1]!
  const to = ring[index % ring.length]!
  const step = to[0]! - from[0]!

  return Math.abs(step) === 360 && from[1] === to[1] ? step : 0
}

/** The pole an outline round the Earth holds: the one it has points at, or else the one on its side of the equator. */
const poleOf = (ring: Ring): number => {
  const isAtSouth = ring.some(position => position[1] === -90)
  const isAtNorth = ring.some(position => position[1] === 90)

  if (isAtSouth !== isAtNorth) return isAtSouth ? -PAST_POLE_DEGREES : PAST_POLE_DEGREES

  return ring.reduce((sum, position) => sum + position[1]!, 0) < 0 ? -PAST_POLE_DEGREES : PAST_POLE_DEGREES
}

/**
 * Whether an outline is a box around the world: whole turns there and back, and up and down one meridian between them.
 * Any other whole turn is taken as joining 180 to -180, at no distance.
 */
const isAroundTheWorld = (ring: Ring): boolean => {
  let turns = 0
  let isTurned = false

  for (let index = 1; index <= ring.length; index++) {
    const turn = wholeTurnDegrees(ring, index)

    if (turn === 0 && ring[index - 1]![0] !== ring[index % ring.length]![0]) return false

    turns += turn
    isTurned ||= turn !== 0
  }

  return isTurned && turns === 0
}

/** A GeoJSON `Polygon` or `MultiPolygon` geometry. */
export type PolygonGeometry =
  | { readonly type: 'Polygon'; readonly coordinates: readonly Ring[] }
  | { readonly type: 'MultiPolygon'; readonly coordinates: readonly (readonly Ring[])[] }

/**
 * Tests positions against the outlines of a polygon by the even-odd rule, so holes are outside.
 *
 * @internal
 */
export class PolygonTest {
  /** The box around the outlines; west from -180 to 180, east past 180 across the antimeridian. */
  westDegrees = Infinity
  eastDegrees = -Infinity
  southDegrees = Infinity
  northDegrees = -Infinity
  protected edges = new Float64Array(STRIDE * 64)
  protected edgeCount = 0
  protected bandCount = 1
  protected bandsPerDegree = 0
  /** Where each band's edges start in `bandEdges`. */
  protected readonly bandStarts = new Uint32Array(MOST_BANDS + 1)
  protected bandEdges = new Uint32Array(64)

  set({ type, coordinates }: PolygonGeometry): void {
    this.westDegrees = this.southDegrees = Infinity
    this.eastDegrees = this.northDegrees = -Infinity
    this.edgeCount = 0
    if (type === 'Polygon') this.addPolygon(coordinates)
    else for (const polygon of coordinates) this.addPolygon(polygon)

    this.sortIntoBands()
  }

  /** @hot */
  contains(longitudeDegrees: number, latitudeDegrees: number): boolean {
    if (!(latitudeDegrees >= this.southDegrees && latitudeDegrees <= this.northDegrees)) return false

    const longitude = longitudeDegrees >= 180 ? longitudeDegrees - 360 : longitudeDegrees
    const band = this.bandAt(latitudeDegrees)
    const { edges, bandEdges } = this
    const end = this.bandStarts[band + 1]!
    let crossings = 0

    for (let place = this.bandStarts[band]!; place < end; place++) {
      const at = bandEdges[place]!
      const south = edges[at]!

      crossings +=
        Number(latitudeDegrees >= south) &
        Number(latitudeDegrees < edges[at + 1]!) &
        Number(longitude < edges[at + 2]! + (latitudeDegrees - south) * edges[at + 3]!)
    }

    return (crossings & 1) === 1
  }

  protected addPolygon(rings: readonly Ring[]): void {
    let pole = 0

    for (const [index, ring] of rings.entries()) {
      const closedAt = this.addRing(ring, pole)

      // The holes of an outline round the Earth are closed at its pole, which leaves the band between them.
      if (index === 0) pole = closedAt
    }
  }

  /**
   * Adds an outline, with its longitudes each the short way from the one before. One round the Earth is closed at a pole: the
   * one given, or for 0 the one it holds. Returns that pole, or 0.
   */
  protected addRing(ring: Ring, givenPole: number): number {
    if (ring.length < 3) return 0

    const first = this.edgeCount
    const keepsWholeTurns = isAroundTheWorld(ring)
    const startLongitude = ring[0]![0]!
    const startLatitude = ring[0]![1]!
    let longitude = startLongitude
    let latitude = startLatitude
    let west = longitude
    let east = longitude
    let pole = 0

    for (let index = 1; index <= ring.length; index++) {
      const position = ring[index % ring.length]!
      const nextLatitude = position[1]!
      const wholeTurn = keepsWholeTurns ? wholeTurnDegrees(ring, index) : 0
      const nextLongitude = longitude + (wholeTurn === 0 ? stepDegrees(ring[index - 1]![0]!, position[0]!) : wholeTurn)

      if (!Number.isFinite(nextLongitude) || !Number.isFinite(nextLatitude)) {
        throw new Error(`queryVolume: a polygon needs finite positions, got [${position.join(', ')}].`)
      }

      this.addEdge(longitude, latitude, nextLongitude, nextLatitude)
      longitude = nextLongitude
      latitude = nextLatitude
      west = Math.min(west, longitude)
      east = Math.max(east, longitude)
      this.southDegrees = Math.min(this.southDegrees, latitude)
      this.northDegrees = Math.max(this.northDegrees, latitude)
    }

    // One that goes round the Earth, closed along the meridian it starts at.
    if (Math.abs(longitude - startLongitude) > 180) {
      pole = givenPole === 0 ? poleOf(ring) : givenPole
      this.addEdge(longitude, latitude, longitude, pole)
      this.addEdge(startLongitude, pole, startLongitude, startLatitude)
      this.southDegrees = Math.min(this.southDegrees, pole)
      this.northDegrees = Math.max(this.northDegrees, pole)
    }

    this.placeRing(first, west, east)

    return pole
  }

  /** Moves an outline by whole turns to start from -180 to 180, and repeats it to the west for each turn it has past 180. */
  protected placeRing(first: number, west: number, east: number): void {
    const turn = -360 * Math.floor((west + 180) / 360)
    const end = this.edgeCount

    for (let edge = first; edge < end; edge++) this.edges[edge * STRIDE + 2]! += turn

    this.westDegrees = Math.min(this.westDegrees, west + turn)
    this.eastDegrees = Math.max(this.eastDegrees, east + turn)
    for (let copyEast = east + turn, from = first; copyEast >= 180; copyEast -= 360) {
      const start = this.edgeCount

      this.reserve(start + end - first)
      this.edges.copyWithin(start * STRIDE, from * STRIDE, start * STRIDE)
      this.edgeCount = start + end - first
      for (let edge = start; edge < this.edgeCount; edge++) this.edges[edge * STRIDE + 2]! -= 360

      from = start
    }
  }

  protected addEdge(fromLongitude: number, fromLatitude: number, toLongitude: number, toLatitude: number): void {
    // One along a parallel is never crossed.
    if (fromLatitude === toLatitude) return

    this.reserve(this.edgeCount + 1)
    const at = this.edgeCount++ * STRIDE

    this.edges[at] = Math.min(fromLatitude, toLatitude)
    this.edges[at + 1] = Math.max(fromLatitude, toLatitude)
    this.edges[at + 2] = fromLatitude < toLatitude ? fromLongitude : toLongitude
    this.edges[at + 3] = (toLongitude - fromLongitude) / (toLatitude - fromLatitude)
  }

  protected reserve(edgeCount: number): void {
    if (edgeCount * STRIDE <= this.edges.length) return

    const grown = new Float64Array(Math.max(edgeCount * STRIDE, this.edges.length * 2))

    grown.set(this.edges)
    this.edges = grown
  }

  /** @hot */
  protected bandAt(latitudeDegrees: number): number {
    return Math.min(Math.floor((latitudeDegrees - this.southDegrees) * this.bandsPerDegree), this.bandCount - 1)
  }

  protected sortIntoBands(): void {
    const { edges, edgeCount, bandStarts } = this
    const height = this.northDegrees - this.southDegrees

    this.bandCount = Math.min(Math.max(edgeCount >> 1, 1), MOST_BANDS)
    this.bandsPerDegree = height > 0 ? this.bandCount / height : 0
    bandStarts.fill(0)
    for (let edge = 0; edge < edgeCount; edge++) {
      const last = this.bandAt(edges[edge * STRIDE + 1]!)

      for (let band = this.bandAt(edges[edge * STRIDE]!); band <= last; band++) bandStarts[band]!++
    }

    for (let band = 1; band <= MOST_BANDS; band++) bandStarts[band]! += bandStarts[band - 1]!

    if (bandStarts[MOST_BANDS]! > this.bandEdges.length) this.bandEdges = new Uint32Array(bandStarts[MOST_BANDS]! * 2)

    for (let edge = 0; edge < edgeCount; edge++) {
      const last = this.bandAt(edges[edge * STRIDE + 1]!)

      for (let band = this.bandAt(edges[edge * STRIDE]!); band <= last; band++) this.bandEdges[--bandStarts[band]!] = edge * STRIDE
    }
  }
}
