/** Bands of latitude at most: a band holds the few edges a position there can cross, however many the outline has. */
const MOST_BANDS = 256
/** Numbers held per edge: its south and north latitude, its longitude in the south, and the longitude it gains per degree north. */
const STRIDE = 4

type Ring = readonly (readonly number[])[]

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
    if (type === 'Polygon') for (const ring of coordinates) this.addRing(ring)
    else for (const polygon of coordinates) for (const ring of polygon) this.addRing(ring)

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

  /** Adds an outline, with its longitudes each the short way from the one before. */
  protected addRing(ring: Ring): void {
    if (ring.length < 3) return

    const first = this.edgeCount
    const startLongitude = ring[0]![0]!
    const startLatitude = ring[0]![1]!
    let longitude = startLongitude
    let latitude = startLatitude
    let west = longitude
    let east = longitude
    let latitudes = 0

    for (let index = 1; index <= ring.length; index++) {
      const position = ring[index % ring.length]!
      const nextLatitude = position[1]!
      const nextLongitude = position[0]! - 360 * Math.round((position[0]! - longitude) / 360)

      if (!Number.isFinite(nextLongitude) || !Number.isFinite(nextLatitude)) {
        throw new Error(`queryVolume: a polygon needs finite positions, got [${position.join(', ')}].`)
      }

      this.addEdge(longitude, latitude, nextLongitude, nextLatitude)
      longitude = nextLongitude
      latitude = nextLatitude
      latitudes += latitude
      west = Math.min(west, longitude)
      east = Math.max(east, longitude)
      this.southDegrees = Math.min(this.southDegrees, latitude)
      this.northDegrees = Math.max(this.northDegrees, latitude)
    }

    // An outline that goes round the Earth holds the pole on its side: closed along the meridian it starts at,
    // past the pole for the pole itself to be inside.
    if (Math.abs(longitude - startLongitude) > 180) {
      const pole = latitudes < 0 ? -91 : 91

      this.addEdge(longitude, latitude, longitude, pole)
      this.addEdge(startLongitude, pole, startLongitude, startLatitude)
      this.southDegrees = Math.min(this.southDegrees, pole)
      this.northDegrees = Math.max(this.northDegrees, pole)
    }

    this.placeRing(first, west, east)
  }

  /** Moves an outline by whole turns to start from -180 to 180, and repeats one past 180 a turn to the west. */
  protected placeRing(first: number, west: number, east: number): void {
    const turn = -360 * Math.floor((west + 180) / 360)
    const end = this.edgeCount

    for (let edge = first; edge < end; edge++) this.edges[edge * STRIDE + 2]! += turn

    this.westDegrees = Math.min(this.westDegrees, west + turn)
    this.eastDegrees = Math.max(this.eastDegrees, east + turn)
    if (east + turn < 180) return

    this.reserve(end + end - first)
    this.edges.copyWithin(end * STRIDE, first * STRIDE, end * STRIDE)
    this.edgeCount = end + end - first
    for (let edge = end; edge < this.edgeCount; edge++) this.edges[edge * STRIDE + 2]! -= 360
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
