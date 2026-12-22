// The per-tile placing the scatter worker runs (and the main thread without one): allocation-free per candidate.
import { ClearanceGrid } from './clearanceGrid.js'
import type { CompiledScatterExpression } from './expression.js'
import type { PlacementRequest, PlacementResult } from './placementMessages.js'
import { mean, PlacementExpressionContext, sampleGrid } from './placementContext.js'
import {
  ellipsoidHeight,
  faceNormal,
  GroundFrame,
  headingVector,
  invertRotation,
  normalize,
  rotate,
  rotateTransposed,
  transformPoint,
} from './placementGeometry.js'
import { GrowableValues, PLACED_STRIDE, writeResult, type PlacementResultOptions, type PlacementTally } from './placementResult.js'
import { compileAttributes, compileDensity, compileObjectSettings, compileVariant, VARIANT_RANDOM_KEY, type ObjectSettingName } from './placementSettings.js'
import { cellRandom, patchWeight, regionCandidates, startLevelForRegion, type ScatterCandidate, type ScatterPatches } from './placement/seededBlocks.js'
import { buildGrid, PointQuery, type HighestSurface, type TriangleGrid } from './triangleGrid.js'

export { MAXIMUM_SCATTER_ATTRIBUTES, type PlacementSettings } from './placementSettings.js'
export { placementRequestTransferables, type PlacementRequest, type PlacementResponse, type PlacementResult } from './placementMessages.js'
export { sampleGrid } from './placementContext.js'
export { toGeodetic } from './placementGeometry.js'
export { buildGrid, PointQuery } from './triangleGrid.js'

const SLOPE_SOFT_EDGE_DEGREES = 2.5
const PATCH_SEED_SALT = 0x2545f491
/** Buffers grown past this many numbers for one tile are let go of after it, not kept for the next. */
const MAXIMUM_KEPT_VALUES = 1 << 20
const NO_FOOTPRINTS: readonly number[] = []
const NO_POSITIONS = new Float32Array(0)
const NO_MATRIX: number[] = []

/** Placing one tile, reused for every tile: a worker (or the main thread) places one at a time, start to end. */
class PlacementPass implements PlacementTally, PlacementResultOptions {
  readonly placed = new GrowableValues()
  readonly attributeValues = new GrowableValues()
  attributeCount = 0
  candidates = 0
  maximumHeightOffset = 0
  variantCount = 1
  id = 0
  exaggeration = 1
  maximumInstances = 0
  /** The inverse of the mesh's 3 × 3: directions are worked out in the world (ECEF), then taken into the mesh's frame. */
  readonly inverse = [0, 0, 0, 0, 0, 0, 0, 0, 0]
  protected request!: PlacementRequest
  protected grid: TriangleGrid | null = null
  protected object!: Record<ObjectSettingName, CompiledScatterExpression>
  protected densityOf!: CompiledScatterExpression
  protected variantOf: CompiledScatterExpression | null = null
  protected attributesOf: CompiledScatterExpression[] = []
  /** A number is tested before the ground is looked up; an expression reads the ground, so it is tested after. */
  protected constantDensity: number | null = null
  protected keepClear: ClearanceGrid | null = null
  protected footprintRadii: readonly number[] = NO_FOOTPRINTS
  protected readonly context = new PlacementExpressionContext()
  protected readonly query = new PointQuery()
  protected readonly highest: HighestSurface = { positions: NO_POSITIONS, matrix: NO_MATRIX }
  protected readonly frame = new GroundFrame()
  /** The settings' procedural patches, with their own seed. */
  protected readonly patches: ScatterPatches = { coverage: 0, patchSizeMeters: 0, seed: 0 }
  /** The surface's normal in the world, turned to the side of up. */
  protected readonly normal = [0, 0, 0]
  /** The object's axis (+y) and its forward (+z), in the world. */
  protected readonly direction = [0, 0, 0]
  protected readonly forward = [0, 0, 0]
  /** The height offset along the ground's up, in the mesh's frame. */
  protected readonly offset = [0, 0, 0]
  /** The point under the candidate, in the mesh's frame. */
  protected readonly position = [0, 0, 0]
  protected readonly scratch = [0, 0, 0]
  protected readonly world = [0, 0, 0]
  protected positionKnown = false
  protected slope = 0
  protected elevation = Number.NaN
  /** The normal's east and north components: it leans downhill. */
  protected normalEast = 0
  protected normalNorth = 0

  run(request: PlacementRequest): PlacementResult {
    const startLevel = this.prepare(request)
    const { region, settings } = request

    try {
      for (const candidate of regionCandidates(region, settings.spacingMeters, startLevel, settings.seed)) {
        this.consider(candidate)
      }

      return writeResult(this, this)
    } finally {
      this.placed.clear(MAXIMUM_KEPT_VALUES)
      this.attributeValues.clear(MAXIMUM_KEPT_VALUES)
      this.grid = null
      this.keepClear = null
    }
  }

  /** Compiles the settings and sets up the tile's lookups; returns the block level the tile walks from. */
  protected prepare(request: PlacementRequest): number {
    const { settings, region, densityGrid, matrixWorld } = request

    this.request = request
    this.id = request.id
    this.exaggeration = request.exaggeration
    this.maximumInstances = request.maximumInstances
    this.variantCount = Math.max(1, request.variantCount ?? 1)
    this.object = compileObjectSettings(settings)
    this.densityOf = compileDensity(settings.density)
    this.variantOf = compileVariant(settings.variant ?? null)
    this.attributesOf = compileAttributes(settings.attributes)
    this.attributeCount = this.attributesOf.length
    this.constantDensity = typeof settings.density === 'number' ? settings.density : null
    this.prepareContext(request)
    this.patches.coverage = settings.patchCoverage
    this.patches.patchSizeMeters = settings.patchSizeMeters
    this.patches.seed = settings.seed ^ PATCH_SEED_SALT
    this.grid = buildGrid(request, region[0], region[2])
    invertRotation(matrixWorld, this.inverse)
    this.prepareQuery(request)
    this.candidates = 0
    this.maximumHeightOffset = 0
    // The share of the ground the patches (or the density map) leave, to start at a level that fills the tile.
    const coverage = densityGrid === null ? settings.patchCoverage : mean(densityGrid)
    // An expression's density is unknown here: the tile is sized as if it were 1, never walking more cells than it can hold.
    const maximumCount = request.maximumInstances / Math.max(0.05, (this.constantDensity ?? 1) * coverage)

    return startLevelForRegion(region, settings.spacingMeters, maximumCount)
  }

  protected prepareContext(request: PlacementRequest): void {
    const { context } = this

    context.elevation = 0
    context.slope = 0
    context.aspect = 0
    context.longitude = 0
    context.latitude = 0
    context.weight = 1
    context.seed = request.settings.seed
    context.densityGrid = request.densityGrid
    context.densitySize = request.densitySize
    context.propertyGrids = request.propertyGrids
  }

  protected prepareQuery(request: PlacementRequest): void {
    const { avoid } = request

    this.query.index = request.index
    this.highest.positions = request.positions
    this.highest.matrix = request.matrixWorld
    this.query.highest = request.topmost ? this.highest : null
    this.keepClear =
      avoid !== undefined && avoid !== null && avoid.length > 0
        ? new ClearanceGrid(avoid, Math.sqrt(this.inverse[0]! ** 2 + this.inverse[3]! ** 2 + this.inverse[6]! ** 2))
        : null
    this.footprintRadii = request.footprintRadii ?? NO_FOOTPRINTS
    this.positionKnown = request.surfaces === null && request.topmost
  }

  /** Places an object at a candidate, unless the density, the ground or the objects to keep clear of leave it out. */
  protected consider(candidate: ScatterCandidate): void {
    const { longitudeRadians, latitudeRadians, column, row } = candidate
    const { context, constantDensity, request } = this
    const { region } = request

    this.candidates++
    context.cellColumn = column
    context.cellRow = row
    context.uCoordinate = (longitudeRadians - region[0]) / (region[2] - region[0])
    context.vCoordinate = (latitudeRadians - region[1]) / (region[3] - region[1])
    const weight = this.weightAt(longitudeRadians, latitudeRadians)
    const threshold = cellRandom(column, row, request.settings.seed, 4)

    if (constantDensity !== null && threshold >= constantDensity * weight) return

    this.query.longitude = longitudeRadians
    this.query.latitude = latitudeRadians
    if (this.grid === null || !this.query.locate(this.grid)) return

    this.frame.set(longitudeRadians, latitudeRadians)
    this.measureNormal()
    this.measureGround(latitudeRadians)
    if (!this.withinLimits(column, row)) return

    context.longitude = (longitudeRadians * 180) / Math.PI
    context.latitude = (latitudeRadians * 180) / Math.PI
    context.weight = weight
    if (constantDensity === null && threshold >= Math.min(1, Math.max(0, this.densityOf(context))) * weight) return

    this.orient()
    this.place(candidate)
  }

  /** The procedural patches' weight at a point, or the density map's. */
  protected weightAt(longitudeRadians: number, latitudeRadians: number): number {
    const { densityGrid, densitySize } = this.request

    return densityGrid === null
      ? patchWeight(longitudeRadians, latitudeRadians, this.patches)
      : sampleGrid(densityGrid, densitySize, this.context.uCoordinate, this.context.vCoordinate)
  }

  /** A vertex attribute (3 numbers per vertex) at the point found, from the triangle's barycentric weights. */
  protected interpolate(values: Float32Array, component: number): number {
    const { vertices, weights } = this.query

    return (
      values[vertices[0]! * 3 + component]! * weights[0]! +
      values[vertices[1]! * 3 + component]! * weights[1]! +
      values[vertices[2]! * 3 + component]! * weights[2]!
    )
  }

  /** The surface's normal in the world (normals go through the inverse transpose), turned to the side of up. */
  protected measureNormal(): void {
    const { normals, topmost, positions } = this.request
    const { frame, normal, scratch } = this

    if (normals !== null) {
      scratch[0] = this.interpolate(normals, 0)
      scratch[1] = this.interpolate(normals, 1)
      scratch[2] = this.interpolate(normals, 2)
    } else if (topmost) faceNormal(positions, this.query.vertices, scratch)

    if (normals !== null || topmost) {
      rotateTransposed(this.inverse, scratch, normal)
      normalize(normal, normal)
    } else {
      normal[0] = frame.upX
      normal[1] = frame.upY
      normal[2] = frame.upZ
    }

    if (topmost && normal[0]! * frame.upX + normal[1]! * frame.upY + normal[2]! * frame.upZ < 0) {
      normal[0] = -normal[0]!
      normal[1] = -normal[1]!
      normal[2] = -normal[2]!
    }
  }

  /** The slope, the elevation and the normal's east and north components under the candidate. */
  protected measureGround(latitudeRadians: number): void {
    const { surfaces, topmost, positions, matrixWorld } = this.request
    const { frame, normal, position, world } = this

    this.elevation = Number.NaN
    if (surfaces !== null) {
      const eastward = this.interpolate(surfaces, 1)
      const northward = this.interpolate(surfaces, 2)

      this.elevation = this.interpolate(surfaces, 0)
      this.normalEast = eastward
      this.normalNorth = northward
      this.slope = Math.atan2(Math.sqrt(eastward * eastward + northward * northward), Math.sqrt(Math.max(0, 1 - eastward * eastward - northward * northward)))

      return
    }

    const normalX = normal[0]!
    const normalY = normal[1]!
    const normalZ = normal[2]!

    this.slope = Math.acos(Math.min(1, Math.max(-1, normalX * frame.upX + normalY * frame.upY + normalZ * frame.upZ)))
    this.normalEast = normalX * frame.eastX + normalY * frame.eastY
    this.normalNorth = normalX * frame.northX + normalY * frame.northY + normalZ * frame.northZ
    if (!topmost) return

    // The height above the ellipsoid of the point, from its position (a mesh with no terrain attributes); kept for `place`.
    position[0] = this.interpolate(positions, 0)
    position[1] = this.interpolate(positions, 1)
    position[2] = this.interpolate(positions, 2)
    transformPoint(matrixWorld, position, world)
    this.elevation = ellipsoidHeight(world[0]!, world[1]!, world[2]!, latitudeRadians)
  }

  /** Whether the slope (with a soft edge) and the elevation are within the settings' limits; sets them on the context. */
  protected withinLimits(column: number, row: number): boolean {
    const { slopeDegrees, elevationMeters, seed } = this.request.settings
    const { context, elevation, normalEast, normalNorth } = this
    // A soft edge where a limit cuts the slopes (not at 0° or 90°, which every slope is within).
    const slopeInDegrees = (this.slope * 180) / Math.PI
    const jittered = slopeInDegrees + (cellRandom(column, row, seed, 5) - 0.5) * 2 * SLOPE_SOFT_EDGE_DEGREES

    if ((slopeDegrees[0] > 0 && jittered < slopeDegrees[0]) || (slopeDegrees[1] < 90 && jittered > slopeDegrees[1])) return false

    if (elevation < elevationMeters[0] || elevation > elevationMeters[1]) return false

    context.elevation = Number.isNaN(elevation) ? 0 : elevation
    context.slope = slopeInDegrees
    context.aspect =
      Math.sqrt(normalEast * normalEast + normalNorth * normalNorth) < 1e-6 ? 0 : ((Math.atan2(normalEast, normalNorth) * 180) / Math.PI + 360) % 360

    return true
  }

  /** The object's axis (aligned to the surface, then tilted) and the compass direction its +z faces (0 north, 90 east). */
  protected orient(): void {
    const { object, context, frame, normal, direction, scratch } = this
    const align = Math.min(1, Math.max(0, object.alignToSurface(context)))

    scratch[0] = frame.upX + (normal[0]! - frame.upX) * align
    scratch[1] = frame.upY + (normal[1]! - frame.upY) * align
    scratch[2] = frame.upZ + (normal[2]! - frame.upZ) * align
    normalize(scratch, direction)
    const tilt = (object.tiltDegrees(context) * Math.PI) / 180

    if (tilt !== 0) {
      // Leaning towards a compass direction, measured on the ground the object stands square to.
      const towards = this.forward

      headingVector(frame, direction, (object.tiltDirectionDegrees(context) * Math.PI) / 180, towards)
      scratch[0] = direction[0]! * Math.cos(tilt) + towards[0]! * Math.sin(tilt)
      scratch[1] = direction[1]! * Math.cos(tilt) + towards[1]! * Math.sin(tilt)
      scratch[2] = direction[2]! * Math.cos(tilt) + towards[2]! * Math.sin(tilt)
      normalize(scratch, direction)
    }

    headingVector(frame, direction, (object.rotationDegrees(context) * Math.PI) / 180, this.forward)
  }

  /** Sizes, raises and picks the variant of the object, and keeps it unless it comes too close to an object to keep clear of. */
  protected place(candidate: ScatterCandidate): void {
    const { object, context, frame, offset, position, scratch, request } = this
    // Below 0 would turn the object inside out.
    const size = Math.max(0, object.scale(context))
    // Raised (or sunk) along the ground's up, taken into the mesh's frame.
    const heightOffset = object.heightOffsetMeters(context)

    this.maximumHeightOffset = Math.max(this.maximumHeightOffset, Math.abs(heightOffset))
    scratch[0] = frame.upX * heightOffset
    scratch[1] = frame.upY * heightOffset
    scratch[2] = frame.upZ * heightOffset
    if (heightOffset === 0) offset.fill(0)
    else rotate(this.inverse, scratch, offset)

    if (!this.positionKnown) {
      position[0] = this.interpolate(request.positions, 0)
      position[1] = this.interpolate(request.positions, 1)
      position[2] = this.interpolate(request.positions, 2)
    }

    const variantIndex = this.pickVariant(candidate)

    // Where the object stands as placed (height offset included), as the other scatter's origins are.
    const reach = (this.footprintRadii[variantIndex] ?? 0) * size

    if (this.keepClear?.blocks(position[0]! + offset[0]!, position[1]! + offset[1]!, position[2]! + offset[2]!, reach) === true) return

    this.store(candidate, size, variantIndex)
    const start = this.attributeValues.reserve(this.attributeCount)

    for (let attribute = 0; attribute < this.attributeCount; attribute++) {
      this.attributeValues.values[start + attribute] = this.attributesOf[attribute]!(context)
    }
  }

  protected pickVariant(candidate: ScatterCandidate): number {
    const { variantOf, variantCount } = this
    const picked =
      variantOf === null
        ? Math.floor(cellRandom(candidate.column, candidate.row, this.request.settings.seed, VARIANT_RANDOM_KEY) * variantCount)
        : Math.floor(variantOf(this.context))

    return Math.min(variantCount - 1, Math.max(0, picked)) || 0
  }

  /**
   * Appends the object's `PLACED_STRIDE` numbers: origin, lift, axis, forward, scale, rank, variant, ground normal and
   * the offset back to the ground.
   */
  protected store(candidate: ScatterCandidate, size: number, variantIndex: number): void {
    const { lifts } = this.request
    const { position, offset, direction, forward, normal } = this
    const at = this.placed.reserve(PLACED_STRIDE)
    const values = this.placed.values

    values[at] = position[0]! + offset[0]!
    values[at + 1] = position[1]! + offset[1]!
    values[at + 2] = position[2]! + offset[2]!
    values[at + 3] = lifts === null ? 0 : this.interpolate(lifts, 0)
    values[at + 4] = lifts === null ? 0 : this.interpolate(lifts, 1)
    values[at + 5] = lifts === null ? 0 : this.interpolate(lifts, 2)
    for (let component = 0; component < 3; component++) {
      values[at + 6 + component] = direction[component]!
      values[at + 9 + component] = forward[component]!
      values[at + 15 + component] = normal[component]!
      values[at + 18 + component] = -offset[component]!
    }

    values[at + 12] = size
    values[at + 13] = candidate.level + cellRandom(candidate.column, candidate.row, this.request.settings.seed, 8)
    values[at + 14] = variantIndex
  }
}

const placementPass = new PlacementPass()

/**
 * Places a tile's objects. Pure: the scatter worker and the main-thread path both run it.
 * @example
 * import { runPlacement, type PlacementRequest } from '@earthkit/scatter/placement'
 *
 * // A flat 200 m square on the equator at the prime meridian, in ECEF metres (the mesh's frame is the world's here).
 * const radius = 6_378_137
 * const side = 200 / radius
 * const corner = (longitudeRadians: number, latitudeRadians: number) => [
 *   radius * Math.cos(latitudeRadians) * Math.cos(longitudeRadians),
 *   radius * Math.cos(latitudeRadians) * Math.sin(longitudeRadians),
 *   radius * Math.sin(latitudeRadians),
 * ]
 * const request: PlacementRequest = {
 *   id: 1,
 *   region: [0, 0, side, side],
 *   matrixWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
 *   positions: new Float32Array([...corner(0, 0), ...corner(side, 0), ...corner(0, side), ...corner(side, side)]),
 *   index: new Uint16Array([0, 1, 2, 1, 3, 2]),
 *   normals: null,
 *   surfaces: null,
 *   lifts: null,
 *   densityGrid: null,
 *   densitySize: 0,
 *   propertyGrids: null,
 *   topmost: false,
 *   settings: {
 *     spacingMeters: 7,
 *     density: 0.75,
 *     patchCoverage: 1,
 *     patchSizeMeters: 700,
 *     slopeDegrees: [0, 35],
 *     elevationMeters: [-1000, 9000],
 *     scale: [0.8, 1.2],
 *     rotationDegrees: [0, 360],
 *     alignToSurface: 0,
 *     tiltDegrees: 0,
 *     tiltDirectionDegrees: 0,
 *     heightOffsetMeters: 0,
 *     variant: null,
 *     seed: 1,
 *   },
 *   exaggeration: 1,
 *   maximumInstances: 1000,
 *   variantCount: 1,
 * }
 * const result = runPlacement(request)
 * console.log(result.ranks.length, 'objects')
 */
export const runPlacement = (request: PlacementRequest): PlacementResult => {
  return placementPass.run(request)
}
