import earcut from 'earcut'

import { eastNorthUpAxes, geodeticToEarthCentered, WGS84_FIRST_ECCENTRICITY_SQUARED, WGS84_SEMI_MAJOR_AXIS_METERS } from '../../core/geodesy.js'
import { latitudeToMercatorY, longitudeToMercatorX, mercatorScaleFactor } from '../../view/webMercator.js'
import { mercatorRowToLatitude } from '../../view/webMercatorShared.js'
import { Growable } from './Growable.js'
import type { Rgba } from './styleLayers.js'
// Type-only: the cycle with types.ts erases at build time
// oxlint-disable-next-line import/no-cycle
import { TILE_EXTENT, type ExtrusionMesh } from './types.js'

/** A point in tile units (0 to `TILE_EXTENT`, y down from the north edge). */
export interface ExtrusionPoint {
  x: number
  y: number
}

/** What one feature of a `fill-extrusion` layer stands at, from its paint properties. */
export interface ExtrusionStyle {
  /** `fill-extrusion-base` and `fill-extrusion-height` at the tile's zoom, in metres. */
  baseMeters: number
  heightMeters: number
  /** The same one zoom deeper: the main thread interpolates by the camera's zoom. */
  nextZoomBaseMeters: number
  nextZoomHeightMeters: number
  /** `fill-extrusion-color`, straight sRGB bytes. */
  color: Rgba
  /** `fill-extrusion-vertical-gradient`: walls darken towards their foot. */
  verticalGradient: boolean
  /** False: the roof alone. Default: true. */
  walls?: boolean
}

/** Normal components are stored as signed bytes. */
const NORMAL_SCALE = 127
const scratchEarthCentered = new Float64Array(3)

/** Draw ranges of one style layer in the mesh. */
interface LayerRange {
  layerId: string
  layerIndex: number
  opacity: number
  nextZoomOpacity: number
  start: number
}

/**
 * Tessellates the buildings of one tile (`fill-extrusion`): walls and flat roofs, in the tile centre's
 * east-north-up frame (metres, double precision until the final subtraction) and in Web Mercator for the flat map.
 * Polygons are clipped to the tile square first, so a building cut by a tile edge has no wall along the cut and
 * neighbouring tiles never draw the same roof twice. Vertices are at elevation 0: the main thread lifts each
 * building onto the terrain.
 */
export class ExtrusionBuilder {
  protected readonly positions = new Growable(size => new Float32Array(size))
  protected readonly flatPositions = new Growable(size => new Float32Array(size))
  protected readonly normals = new Growable(size => new Int8Array(size))
  protected readonly colors = new Growable(size => new Uint8Array(size))
  protected readonly heightDeltas = new Growable(size => new Float32Array(size))
  /** Collected as 32-bit, narrowed to 16-bit by `build` when the vertex count allows. */
  protected readonly indices = new Growable(size => new Uint32Array(size))
  protected readonly buildingVertexStarts = new Growable(size => new Uint32Array(size))
  protected readonly buildingBounds = new Growable(size => new Float32Array(size))
  protected readonly layers: LayerRange[] = []
  protected readonly ranges: ExtrusionMesh['layers'] = []
  /** Tile centre, the frame's origin. */
  protected readonly originLongitudeRadians: number
  protected readonly originLatitudeRadians: number
  protected readonly origin: [number, number, number]
  protected readonly east: [number, number, number]
  protected readonly north: [number, number, number]
  protected readonly up: [number, number, number]
  protected readonly originMercatorXMeters: number
  protected readonly originMercatorYMeters: number
  protected readonly tile: { x: number; y: number; z: number }
  /**
   * Per point of the polygon being built (its rings one after another, as earcut reads them): the east-north-up
   * position at the roof's height and at the base's, the Web Mercator offset, and the Mercator height scale. Its roof
   * and walls read them by index, so each point's trigonometry runs once.
   */
  protected topPositions = new Float64Array(0)
  protected basePositions = new Float64Array(0)
  protected flatPositionsXY = new Float64Array(0)
  protected heightScales = new Float64Array(0)
  /** Scratch: the clipped footprint's bounds of the building being added. */
  protected readonly footprintBounds = { minimumX: 0, minimumY: 0, maximumX: 0, maximumY: 0 }
  /** Scratch: the heights and colours of the building being added (`prepareShading`). */
  protected readonly shading = {
    baseMeters: 0,
    heightMeters: 0,
    baseDeltaMeters: 0,
    topDeltaMeters: 0,
    alpha: 0,
    roof: [0, 0, 0],
    bottom: [0, 0, 0],
    top: [0, 0, 0],
  }

  /** Scratch: the normal of the vertices being added (`setNormal`). */
  protected readonly normal = new Int8Array(3)

  constructor(tile: { x: number; y: number; z: number }) {
    this.tile = tile
    const { longitude, latitude } = tileToGeographic(tile, TILE_EXTENT / 2, TILE_EXTENT / 2)

    this.originLongitudeRadians = longitude
    this.originLatitudeRadians = latitude
    geodeticToEarthCentered(longitude, latitude, 0, scratchEarthCentered)
    this.origin = [scratchEarthCentered[0]!, scratchEarthCentered[1]!, scratchEarthCentered[2]!]
    const axes = eastNorthUpAxes(longitude, latitude)

    this.east = axes.east
    this.north = axes.north
    this.up = axes.up
    this.originMercatorXMeters = longitudeToMercatorX(longitude)
    this.originMercatorYMeters = latitudeToMercatorY(latitude)
  }

  get buildingCount(): number {
    return this.buildingVertexStarts.length
  }

  /** Starts the draw range of a style layer; buildings added next belong to it. */
  beginLayer(layerId: string, layerIndex: number, opacity: number, nextZoomOpacity: number): void {
    this.closeLayer()
    this.layers.push({ layerId, layerIndex, opacity, nextZoomOpacity, start: this.indices.length })
  }

  /**
   * Adds one building: polygons (an outer ring followed by its holes, rings closed or not) in tile units. Returns
   * false when nothing of it lies in the tile.
   */
  addBuilding(polygons: readonly (readonly (readonly ExtrusionPoint[])[])[], style: ExtrusionStyle): boolean {
    // Bounds of the footprint as clipped to the tile: the terrain under it is read there, so the parts of a building
    // cut by a tile edge each stand on the ground under their own part.
    const bounds = this.footprintBounds
    const clipped = clipFootprint(polygons, bounds)

    if (clipped.length === 0) return false

    this.buildingVertexStarts.push1(this.positions.length / 3)
    this.buildingBounds.push4(bounds.minimumX, bounds.minimumY, bounds.maximumX, bounds.maximumY)
    this.prepareShading(style)

    for (const rings of clipped) {
      this.preparePoints(rings, style.baseMeters, style.heightMeters)
      this.addRoof(rings)
      if (style.walls !== false) this.addWalls(rings)
    }

    return true
  }

  /** The heights, height changes and colours of the building being added (`shading`). */
  protected prepareShading({ baseMeters, heightMeters, nextZoomBaseMeters, nextZoomHeightMeters, color, verticalGradient }: ExtrusionStyle): void {
    const shading = this.shading
    const bottomShade = verticalGradient ? wallShade(0, baseMeters, heightMeters - baseMeters) : 1
    const topShade = verticalGradient ? wallShade(1, baseMeters, heightMeters - baseMeters) : 1

    shading.baseMeters = baseMeters
    shading.heightMeters = heightMeters
    shading.baseDeltaMeters = nextZoomBaseMeters - baseMeters
    shading.topDeltaMeters = nextZoomHeightMeters - heightMeters
    shading.alpha = color[3]
    for (let channel = 0; channel < 3; channel++) {
      shading.roof[channel] = Math.round(color[channel]!)
      shading.bottom[channel] = Math.round(color[channel]! * bottomShade)
      shading.top[channel] = Math.round(color[channel]! * topShade)
    }
  }

  /** The roof: one vertex per ring point, triangulated with its holes. */
  protected addRoof(rings: readonly (readonly ExtrusionPoint[])[]): void {
    const coordinates: number[] = []
    const holes: number[] = []
    const first = this.positions.length / 3

    this.setNormal(0, 0, NORMAL_SCALE)
    for (const ring of rings) {
      if (coordinates.length > 0) holes.push(coordinates.length / 2)

      for (const point of ring) {
        this.addVertex(coordinates.length / 2, true, this.shading.roof)
        coordinates.push(point.x, point.y)
      }
    }

    const triangles = earcut(coordinates, holes)

    for (let index = 0; index < triangles.length; index += 3) {
      const corner = triangles[index]!
      let second = triangles[index + 1]!
      let third = triangles[index + 2]!
      // Facing up: counter-clockwise in east and north, so clockwise in tile units (y down).
      const cross =
        (coordinates[second * 2]! - coordinates[corner * 2]!) * (coordinates[third * 2 + 1]! - coordinates[corner * 2 + 1]!) -
        (coordinates[second * 2 + 1]! - coordinates[corner * 2 + 1]!) * (coordinates[third * 2]! - coordinates[corner * 2]!)

      if (cross > 0) {
        const swapped = second

        second = third
        third = swapped
      }

      this.indices.push3(first + corner, first + second, first + third)
    }
  }

  /** The walls: a quad per edge, outward (rings wind one way, holes the other, so one rule fits both). */
  protected addWalls(rings: readonly (readonly ExtrusionPoint[])[]): void {
    const orientation = signedArea(rings[0]!) >= 0 ? 1 : -1
    let ringStart = 0

    for (const ring of rings) {
      for (let index = 0; index < ring.length; index++) this.addWall(ring, index, ringStart, orientation)

      ringStart += ring.length
    }
  }

  /** The wall along the ring's edge from point `index` to the next; `ringStart`: the ring's first prepared point. */
  protected addWall(ring: readonly ExtrusionPoint[], index: number, ringStart: number, orientation: number): void {
    const next = index + 1 === ring.length ? 0 : index + 1
    const start = ring[index]!
    const end = ring[next]!

    if (isTileEdge(start, end)) return

    const dx = end.x - start.x
    const dy = end.y - start.y
    const length = Math.sqrt(dx * dx + dy * dy)

    if (length === 0) return

    // Outward in tile units (y down), then east and north.
    this.setNormal(Math.round(((orientation * dy) / length) * NORMAL_SCALE), Math.round(((orientation * dx) / length) * NORMAL_SCALE), 0)
    const corner = this.positions.length / 3
    const { bottom, top } = this.shading

    this.addVertex(ringStart + index, false, bottom)
    this.addVertex(ringStart + next, false, bottom)
    this.addVertex(ringStart + index, true, top)
    this.addVertex(ringStart + next, true, top)
    // Counter-clockwise seen from outside.
    if (orientation > 0) {
      this.indices.push3(corner, corner + 3, corner + 1)
      this.indices.push3(corner, corner + 2, corner + 3)
    } else {
      this.indices.push3(corner, corner + 1, corner + 3)
      this.indices.push3(corner, corner + 3, corner + 2)
    }
  }

  /** The tile's mesh, or null when it has no building. */
  build(): ExtrusionMesh | null {
    this.closeLayer()
    if (this.indices.length === 0) return null

    const vertexCount = this.positions.length / 3
    // One start per building, then the end of the last.
    const buildingVertexStarts = new Uint32Array(this.buildingVertexStarts.length + 1)

    buildingVertexStarts.set(this.buildingVertexStarts.array.subarray(0, this.buildingVertexStarts.length))
    buildingVertexStarts[this.buildingVertexStarts.length] = vertexCount

    return {
      originLongitudeRadians: this.originLongitudeRadians,
      originLatitudeRadians: this.originLatitudeRadians,
      originMercatorXMeters: this.originMercatorXMeters,
      originMercatorYMeters: this.originMercatorYMeters,
      positions: this.positions.toArray(),
      flatPositions: this.flatPositions.toArray(),
      normals: this.normals.toArray(),
      colors: this.colors.toArray(),
      heightDeltas: this.heightDeltas.toArray(),
      indices: vertexCount > 65535 ? this.indices.toArray() : new Uint16Array(this.indices.array.subarray(0, this.indices.length)),
      buildingVertexStarts,
      buildingBounds: this.buildingBounds.toArray(),
      layers: this.ranges,
    }
  }

  protected closeLayer(): void {
    const layer = this.layers.pop()

    if (layer === undefined) return

    const count = this.indices.length - layer.start

    if (count > 0) this.ranges.push({ ...layer, count })
  }

  /** Grows the per-point arrays to hold `count` points. */
  protected reservePoints(count: number): void {
    if (this.heightScales.length >= count) return

    const capacity = Math.max(count, this.heightScales.length * 2)

    this.topPositions = new Float64Array(capacity * 3)
    this.basePositions = new Float64Array(capacity * 3)
    this.flatPositionsXY = new Float64Array(capacity * 2)
    this.heightScales = new Float64Array(capacity)
  }

  /** Fills the per-point arrays for the rings of one polygon (`topPositions` and the others). */
  protected preparePoints(rings: readonly (readonly ExtrusionPoint[])[], baseMeters: number, heightMeters: number): void {
    let count = 0

    for (const ring of rings) count += ring.length

    this.reservePoints(count)

    const { topPositions, basePositions, flatPositionsXY, heightScales, origin, east, north, up } = this
    const tileCount = 2 ** this.tile.z
    let point = 0

    for (const ring of rings) {
      for (const { x, y } of ring) {
        // `tileToGeographic` and `geodeticToEarthCentered`, unrolled for the two heights.
        const longitude = ((this.tile.x + x / TILE_EXTENT) / tileCount) * 2 * Math.PI - Math.PI
        const latitude = Math.atan(Math.sinh(Math.PI * (1 - (2 * (this.tile.y + y / TILE_EXTENT)) / tileCount)))
        const sinLatitude = Math.sin(latitude)
        const cosLatitude = Math.cos(latitude)
        const sinLongitude = Math.sin(longitude)
        const cosLongitude = Math.cos(longitude)
        const radius = WGS84_SEMI_MAJOR_AXIS_METERS / Math.sqrt(1 - WGS84_FIRST_ECCENTRICITY_SQUARED * sinLatitude * sinLatitude)
        const polarRadius = radius * (1 - WGS84_FIRST_ECCENTRICITY_SQUARED)

        for (let level = 0; level < 2; level++) {
          const target = level === 0 ? topPositions : basePositions
          const height = level === 0 ? heightMeters : baseMeters
          const dx = (radius + height) * cosLatitude * cosLongitude - origin[0]
          const dy = (radius + height) * cosLatitude * sinLongitude - origin[1]
          const dz = (polarRadius + height) * sinLatitude - origin[2]

          target[point * 3] = dot(east, dx, dy, dz)
          target[point * 3 + 1] = dot(north, dx, dy, dz)
          target[point * 3 + 2] = dot(up, dx, dy, dz)
        }

        flatPositionsXY[point * 2] = longitudeToMercatorX(longitude) - this.originMercatorXMeters
        flatPositionsXY[point * 2 + 1] = latitudeToMercatorY(latitude) - this.originMercatorYMeters
        heightScales[point] = mercatorScaleFactor(latitude)
        point++
      }
    }
  }

  /** The normal of the vertices added next, in signed bytes east, north and up. */
  protected setNormal(east: number, north: number, up: number): void {
    this.normal[0] = east
    this.normal[1] = north
    this.normal[2] = up
  }

  /** Adds a vertex at a point prepared by `preparePoints`, at the roof's height (`top`) or the base's, in `color`. */
  protected addVertex(point: number, top: boolean, color: readonly number[]): void {
    const positions = top ? this.topPositions : this.basePositions
    const { shading, normal } = this

    this.positions.push3(positions[point * 3]!, positions[point * 3 + 1]!, positions[point * 3 + 2]!)
    this.flatPositions.push3(
      this.flatPositionsXY[point * 2]!,
      this.flatPositionsXY[point * 2 + 1]!,
      (top ? shading.heightMeters : shading.baseMeters) * this.heightScales[point]!,
    )
    this.normals.push3(normal[0]!, normal[1]!, normal[2]!)
    this.colors.push4(color[0]!, color[1]!, color[2]!, shading.alpha)
    this.heightDeltas.push1(top ? shading.topDeltaMeters : shading.baseDeltaMeters)
  }
}

/**
 * MapLibre's `fill-extrusion-vertical-gradient` factor on a wall: `top` 0 at its foot, 1 at its top. Walls
 * darken towards their foot, more on tall buildings (MapLibre's shader, with its default light intensity of 0.5).
 */
export const wallShade = (top: 0 | 1, baseMeters: number, heightMeters: number): number => {
  const minimum = 0.7 + (0.98 - 0.7) * 0.5

  return Math.min(1, Math.max(minimum, (top + baseMeters) * Math.sqrt(Math.max(0, heightMeters) / 150)))
}

/** The polygons clipped to the tile (rings of fewer than 3 points dropped), and their bounds written to `bounds`. */
const clipFootprint = (polygons: readonly (readonly (readonly ExtrusionPoint[])[])[], bounds: ExtrusionBounds): ExtrusionPoint[][][] => {
  const clipped: ExtrusionPoint[][][] = []

  bounds.minimumX = Infinity
  bounds.minimumY = Infinity
  bounds.maximumX = -Infinity
  bounds.maximumY = -Infinity
  for (const polygon of polygons) {
    const rings = clipPolygon(polygon)

    for (const ring of rings) for (const point of ring) extendBounds(bounds, point)

    if (rings.length > 0) clipped.push(rings)
  }

  return clipped
}

interface ExtrusionBounds {
  minimumX: number
  minimumY: number
  maximumX: number
  maximumY: number
}

const extendBounds = (bounds: ExtrusionBounds, point: ExtrusionPoint): void => {
  bounds.minimumX = Math.min(bounds.minimumX, point.x)
  bounds.minimumY = Math.min(bounds.minimumY, point.y)
  bounds.maximumX = Math.max(bounds.maximumX, point.x)
  bounds.maximumY = Math.max(bounds.maximumY, point.y)
}

/** A polygon's rings clipped to the tile. An outer ring outside the tile (or with no area) drops its holes with it. */
const clipPolygon = (polygon: readonly (readonly ExtrusionPoint[])[]): ExtrusionPoint[][] => {
  const rings: ExtrusionPoint[][] = []

  for (const [ringIndex, ring] of polygon.entries()) {
    const open = openRing(ring)
    const inside = open.length < 3 ? open : clipRingToSquare(open, 0, TILE_EXTENT)

    if (inside.length >= 3) rings.push(inside)
    else if (ringIndex === 0) break
  }

  return rings
}

/** The ring without its closing point. */
const openRing = (ring: readonly ExtrusionPoint[]): ExtrusionPoint[] => {
  const last = ring.at(-1)
  const first = ring[0]

  return ring.length > 1 && first !== undefined && last !== undefined && first.x === last.x && first.y === last.y ? ring.slice(0, -1) : [...ring]
}

/** Sutherland-Hodgman against the square [minimum, maximum]². A concave ring may gain edges along the square's sides. */
export const clipRingToSquare = (ring: readonly ExtrusionPoint[], minimum: number, maximum: number): ExtrusionPoint[] => {
  let output: ExtrusionPoint[] = [...ring]
  const planes: Array<[axis: 'x' | 'y', bound: number, keepAbove: boolean]> = [
    ['x', minimum, true],
    ['x', maximum, false],
    ['y', minimum, true],
    ['y', maximum, false],
  ]

  for (const [axis, bound, keepAbove] of planes) {
    // Nothing outside this side: keep the ring as it is (most rings).
    if (output.every(point => (keepAbove ? point[axis] >= bound : point[axis] <= bound))) continue

    output = clipRingToPlane(output, axis, bound, keepAbove)
    if (output.length < 3) return []
  }

  return output
}

/** One Sutherland-Hodgman step: the ring on the kept side of `axis` = `bound`. */
const clipRingToPlane = (input: readonly ExtrusionPoint[], axis: 'x' | 'y', bound: number, keepAbove: boolean): ExtrusionPoint[] => {
  const output: ExtrusionPoint[] = []

  for (let index = 0; index < input.length; index++) {
    const current = input[index]!
    const previous = input[(index + input.length - 1) % input.length]!
    const currentInside = keepAbove ? current[axis] >= bound : current[axis] <= bound
    const previousInside = keepAbove ? previous[axis] >= bound : previous[axis] <= bound

    if (currentInside !== previousInside) {
      const share = (bound - previous[axis]) / (current[axis] - previous[axis])

      output.push(
        axis === 'x' ? { x: bound, y: previous.y + (current.y - previous.y) * share } : { x: previous.x + (current.x - previous.x) * share, y: bound },
      )
    }

    if (currentInside) output.push(current)
  }

  return output
}

/** True for an edge along a side of the tile square: a cut made by clipping, not a wall. */
const isTileEdge = (start: ExtrusionPoint, end: ExtrusionPoint): boolean => {
  return (start.x === end.x && (start.x <= 0 || start.x >= TILE_EXTENT)) || (start.y === end.y && (start.y <= 0 || start.y >= TILE_EXTENT))
}

/** Shoelace sum in tile units (y down): positive for rings clockwise on the screen. */
const signedArea = (ring: readonly ExtrusionPoint[]): number => {
  let sum = 0

  for (let index = 0; index < ring.length; index++) {
    const current = ring[index]!
    const next = ring[(index + 1) % ring.length]!

    sum += current.x * next.y - next.x * current.y
  }

  return sum
}

const dot = (axis: readonly [number, number, number], x: number, y: number, z: number): number => {
  return axis[0] * x + axis[1] * y + axis[2] * z
}

/** Longitude and latitude (radians) of a point of a Web Mercator tile, in tile units. */
const tileToGeographic = (tile: { x: number; y: number; z: number }, unitsX: number, unitsY: number): { longitude: number; latitude: number } => {
  const count = 2 ** tile.z
  const longitude = ((tile.x + unitsX / TILE_EXTENT) / count) * 2 * Math.PI - Math.PI
  const latitude = mercatorRowToLatitude((tile.y + unitsY / TILE_EXTENT) / count)

  return { longitude, latitude }
}

/** Bytes held by the mesh's arrays. */
export const extrusionMeshByteLength = (mesh: ExtrusionMesh | null | undefined): number => {
  if (mesh == null) return 0

  return extrusionMeshBuffers(mesh).reduce((sum, buffer) => sum + buffer.byteLength, 0)
}

/** The mesh's array buffers, to transfer. */
export const extrusionMeshBuffers = (mesh: ExtrusionMesh | null | undefined): ArrayBufferLike[] => {
  if (mesh == null) return []

  return [mesh.positions, mesh.flatPositions, mesh.normals, mesh.colors, mesh.heightDeltas, mesh.indices, mesh.buildingVertexStarts, mesh.buildingBounds].map(
    array => array.buffer,
  )
}
