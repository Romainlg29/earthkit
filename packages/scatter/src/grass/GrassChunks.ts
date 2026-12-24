import { Box3, Frustum, type Camera, type Matrix4 } from 'three'

/** Blades along a chunk's side, at every level: a chunk is one instance of the blades' geometry. */
export const GRASS_CHUNK_BLADES = 32
/** The most levels: each halves the blades along a side and doubles the chunk. */
const GRASS_MAXIMUM_LEVELS = 7

/** How far a chunk must be to be drawn at its level, in its own sides: nearer, it splits into four of the level below. */
export const GRASS_SPLIT_SIDES = 2
/** The last level drawn with the curved blades (`GRASS_NEAR_SEGMENTS`): farther ones are triangles. */
const GRASS_LAST_NEAR_LEVEL = 1

/** The most chunks drawn at once, in each of the two draws. */
export const GRASS_CHUNK_CAPACITY = 384
/** The side of the lattice of places the grass is laid from, degrees of latitude: about 11 km. */
const GRASS_FIELD_DEGREES = 0.1
/** Metres of clearance round a chunk when it is culled: blades lean out of it. */
const CHUNK_MARGIN_METERS = 1.5
/** How steeply the ground may rise or fall from the camera's and its chunks still be kept in view. */
const GROUND_RISE = 0.8

/**
 * Internal: the place the grass around a geographic position is laid from, on a lattice over the globe, so that a
 * place grows the same blades on every visit (but for a walk a little past its border). Radians, and a seed of its own.
 * @example
 * // no-check
 * const { longitude, latitude, seed } = grassFieldAt(0.1, 0.7)
 */
export const grassFieldAt = (longitudeRadians: number, latitudeRadians: number): { longitude: number; latitude: number; seed: number } => {
  const step = (GRASS_FIELD_DEGREES * Math.PI) / 180
  const row = Math.floor(latitudeRadians / step)
  const latitude = (row + 0.5) * step
  // Whole columns round the Earth, about as wide as the rows are high.
  const columns = Math.max(Math.floor((2 * Math.PI * Math.cos(latitude)) / step), 1)
  const width = (2 * Math.PI) / columns
  const column = Math.floor((longitudeRadians + Math.PI) / width) % columns

  return { longitude: (column + 0.5) * width - Math.PI, latitude, seed: Math.imul(row, 0x9e3779b1) ^ Math.imul(column, 0x85ebca77) }
}

/** The nearest distance from a point to a segment, along one axis. @hot */
const axisDistance = (point: number, minimum: number, size: number): number => Math.max(minimum - point, point - minimum - size, 0)

/**
 * Internal: which chunks of blades to draw, and at which level, around the camera: a quadtree over the plane. A chunk is
 * split while the camera is within `GRASS_SPLIT_SIDES` of its sides, so the blades on screen stay about as many a pixel.
 * @internal
 */
export class GrassChunks {
  /** Per chunk drawn: its south-west corner in cells of the finest level from the origin (x, y), and its level (z). Curved blades first. */
  readonly near = new Float32Array(GRASS_CHUNK_CAPACITY * 3)
  /** The same for the levels drawn as triangles. */
  readonly far = new Float32Array(GRASS_CHUNK_CAPACITY * 3)
  nearCount = 0
  farCount = 0
  /** The origin of the chunks' corners, in cells of the finest level from the plane's anchor. */
  originColumn = 0
  originRow = 0
  protected spacingMeters = 1
  protected distanceMeters = 1
  protected levels = 1
  protected cameraEast = 0
  protected cameraNorth = 0
  protected heightAboveGround = 0
  protected groundUp = 0
  protected readonly frustum = new Frustum()
  protected readonly box = new Box3()

  /** The finest level's spacing and the farthest blades: how many levels it takes. */
  configure(spacingMeters: number, distanceMeters: number): void {
    this.spacingMeters = spacingMeters
    this.distanceMeters = distanceMeters
    this.levels = 1
    while (this.levels < GRASS_MAXIMUM_LEVELS && this.splitDistance(this.levels) < distanceMeters) this.levels++
  }

  get levelCount(): number {
    return this.levels
  }

  /** The side of a chunk, metres. @hot */
  chunkMeters(level: number): number {
    return GRASS_CHUNK_BLADES * this.spacingMeters * 2 ** level
  }

  /** The least distance a chunk of a level is drawn at, metres. @hot */
  splitDistance(level: number): number {
    return level === 0 ? 0 : GRASS_SPLIT_SIDES * this.chunkMeters(level)
  }

  /**
   * Fills `near` and `far` for a camera at a point of the plane (`east`, `north` metres of the anchor), `heightAboveGround`
   * metres over the ground, which lies `groundUp` metres over the plane there. `planeToClip` is the plane's frame through
   * the camera's projection.
   *
   * @hot
   */
  select(view: GrassView, planeToClip: Matrix4, camera: Camera): void {
    this.nearCount = 0
    this.farCount = 0
    this.cameraEast = view.east
    this.cameraNorth = view.north
    this.heightAboveGround = Math.max(view.heightAboveGround, 0)
    this.groundUp = view.groundUp
    this.frustum.setFromProjectionMatrix(planeToClip, camera.coordinateSystem, camera.reversedDepth)
    const top = this.levels - 1
    const cells = GRASS_CHUNK_BLADES * 2 ** top
    const side = cells * this.spacingMeters
    const column = Math.floor(view.east / side)
    const row = Math.floor(view.north / side)
    const reach = Math.ceil(this.distanceMeters / side)

    this.originColumn = column * cells
    this.originRow = row * cells
    for (let y = -reach; y <= reach; y++) {
      for (let x = -reach; x <= reach; x++) this.visit(x * cells, y * cells, top)
    }
  }

  /** Draws a chunk, splits it, or drops it out of reach or out of view. @hot */
  protected visit(columnOffset: number, rowOffset: number, level: number): void {
    const side = this.chunkMeters(level)
    const west = (this.originColumn + columnOffset) * this.spacingMeters
    const south = (this.originRow + rowOffset) * this.spacingMeters
    const eastward = axisDistance(this.cameraEast, west, side)
    const northward = axisDistance(this.cameraNorth, south, side)
    const distance = Math.sqrt(eastward * eastward + northward * northward + this.heightAboveGround * this.heightAboveGround)

    if (distance > this.distanceMeters || !this.inView(west, south, side)) return

    if (level === 0 || distance >= this.splitDistance(level)) return this.add(columnOffset, rowOffset, level)

    const half = (GRASS_CHUNK_BLADES * 2 ** level) / 2

    this.visit(columnOffset, rowOffset, level - 1)
    this.visit(columnOffset + half, rowOffset, level - 1)
    this.visit(columnOffset, rowOffset + half, level - 1)
    this.visit(columnOffset + half, rowOffset + half, level - 1)
  }

  /** @hot */
  protected add(columnOffset: number, rowOffset: number, level: number): void {
    const near = level <= GRASS_LAST_NEAR_LEVEL
    const count = near ? this.nearCount : this.farCount

    if (count >= GRASS_CHUNK_CAPACITY) return

    const chunks = near ? this.near : this.far

    chunks[count * 3] = columnOffset
    chunks[count * 3 + 1] = rowOffset
    chunks[count * 3 + 2] = level
    if (near) this.nearCount++
    else this.farCount++
  }

  /** Whether a chunk may show, its ground anywhere within `GROUND_RISE` of the camera's. @hot */
  protected inView(west: number, south: number, side: number): boolean {
    const eastward = west + side / 2 - this.cameraEast
    const northward = south + side / 2 - this.cameraNorth
    const farthest = Math.sqrt(eastward * eastward + northward * northward) + side
    const rise = farthest * GROUND_RISE + 3

    this.box.min.set(west - CHUNK_MARGIN_METERS, south - CHUNK_MARGIN_METERS, this.groundUp - rise)
    this.box.max.set(west + side + CHUNK_MARGIN_METERS, south + side + CHUNK_MARGIN_METERS, this.groundUp + rise)

    return this.frustum.intersectsBox(this.box)
  }
}

/** Where the camera stands on the plane (`GrassChunks.select`), metres. */
export interface GrassView {
  east: number
  north: number
  heightAboveGround: number
  groundUp: number
}
