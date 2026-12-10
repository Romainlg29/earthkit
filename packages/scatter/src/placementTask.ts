import { compileScatterExpression, type CompiledScatterExpression, type ScatterExpression, type ScatterExpressionContext } from './expression.js'
import { cellRandom, patchWeight, regionCandidates, startLevelForRegion } from './placement/seededBlocks.js'

/** The settings placing reads (a subset of `ScatterSettings`). */
export interface PlacementSettings {
  spacingMeters: number
  density: ScatterExpression
  patchCoverage: number
  patchSizeMeters: number
  slopeDegrees: readonly [number, number]
  elevationMeters: readonly [number, number]
  scale: ScatterExpression
  rotationDegrees: ScatterExpression
  alignToSurface: ScatterExpression
  tiltDegrees: ScatterExpression
  tiltDirectionDegrees: ScatterExpression
  heightOffsetMeters: ScatterExpression
  /** Which variant (geometry) each object is, from 0; null picks one at random, each as likely. */
  variant: ScatterExpression | null
  /** Numbers per object for the material, by name (at most `MAXIMUM_SCATTER_ATTRIBUTES`). */
  attributes?: Readonly<Record<string, ScatterExpression>>
  seed: number
}

/** The settings given per object, each an expression, with the salt its `['random']` and ranges read. */
export const OBJECT_SETTINGS = {
  scale: 7,
  rotationDegrees: 6,
  alignToSurface: 9,
  tiltDegrees: 10,
  tiltDirectionDegrees: 11,
  heightOffsetMeters: 12,
} as const satisfies Record<string, number>
/**
 * The names of the per-object settings: each an expression with its own random salt (`OBJECT_SETTINGS`).
 */
export type ObjectSettingName = keyof typeof OBJECT_SETTINGS
/** The salt `variant`'s `['random']` and ranges read, and the random pick without one. */
const VARIANT_RANDOM_KEY = 14

/**
 * Internal: compiles `variant` (null: none, a random pick), throwing an error that names the fix.
 * @example
 * // no-check
 * const pick = compileVariant(['step', ['random'], 0, 0.7, 1])
 */
export const compileVariant = (variant: ScatterExpression | null): CompiledScatterExpression | null => {
  return variant === null ? null : compileScatterExpression(variant, 'variant', VARIANT_RANDOM_KEY)
}

/** The most numbers per object a scatter gives its material (`attributes`): each is one more vertex buffer. */
export const MAXIMUM_SCATTER_ATTRIBUTES = 4
/** The salt of the first attribute's `['random']` and ranges; the next ones count up from it. */
const ATTRIBUTE_RANDOM_KEY = 100

/**
 * Internal: compiles the per-object attributes in their order, throwing an error that names the attribute and the fix.
 * @example
 * // no-check
 * const compiled = compileAttributes({ hue: ['random'] })
 */
export const compileAttributes = (attributes: Readonly<Record<string, ScatterExpression>> | undefined): CompiledScatterExpression[] => {
  const entries = Object.entries(attributes ?? {})

  if (entries.length > MAXIMUM_SCATTER_ATTRIBUTES) {
    throw new Error(
      `Scatter: attributes holds ${entries.length} numbers, at most ${MAXIMUM_SCATTER_ATTRIBUTES}: each is a vertex buffer of its own. Combine some in one expression, or drop those the material does not read.`,
    )
  }

  return entries.map(([name, expression], index) => {
    // Lower case first, so each name has its own attribute (`hue` is `scatterHue`, which `Hue` would be too).
    if (!/^[a-z][A-Za-z0-9]*$/.test(name)) {
      throw new Error(`Scatter: the attribute name "${name}" must be letters and digits, starting with a lower-case letter (such as "hue").`)
    }

    if (name === 'instance') {
      throw new Error('Scatter: the attribute name "instance" is the scatter\'s own (`scatterInstance`); pick another, such as "variation".')
    }

    return compileScatterExpression(expression, `attributes.${name}`, ATTRIBUTE_RANDOM_KEY + index)
  })
}

/** The salt `density`'s `['random']` and ranges read (not 4, which decides whether a cell holds an object against it). */
const DENSITY_RANDOM_KEY = 13

/**
 * Internal: compiles `density`, which a number or an expression gives, throwing an error that names the fix.
 * @example
 * // no-check
 * const density = compileDensity(0.75)
 */
export const compileDensity = (density: ScatterExpression): CompiledScatterExpression => {
  if (typeof density === 'number' && !(density >= 0 && density <= 1)) {
    throw new Error(`Scatter: density must be between 0 and 1, or an expression, got ${density}.`)
  }

  return compileScatterExpression(density, 'density', DENSITY_RANDOM_KEY)
}

/**
 * Internal: compiles the per-object settings, throwing an error that names the setting and the fix.
 * @example
 * // no-check
 * const compiled = compileObjectSettings({ scale: [0.8, 1.2], rotationDegrees: [0, 360], alignToSurface: 0, tiltDegrees: 0, tiltDirectionDegrees: 0, heightOffsetMeters: 0 })
 */
export const compileObjectSettings = (settings: Pick<PlacementSettings, ObjectSettingName>): Record<ObjectSettingName, CompiledScatterExpression> => {
  return Object.fromEntries(
    Object.entries(OBJECT_SETTINGS).map(([name, salt]) => [name, compileScatterExpression(settings[name as ObjectSettingName], name, salt)]),
  ) as Record<ObjectSettingName, CompiledScatterExpression>
}

/**
 * One terrain tile to place objects on: its mesh's attributes as plain arrays (copies: they are transferred), its
 * world matrix and its region. Posted to the scatter worker, or run on the main thread without one.
 */
export interface PlacementRequest {
  id: number
  /** The tile's bounding region, radians: west, south, east, north. */
  region: [number, number, number, number]
  /** The tile mesh's world matrix (ECEF metres), column-major as three's `Matrix4.elements`. */
  matrixWorld: number[]
  positions: Float32Array
  index: Uint16Array | Uint32Array
  /** Smooth normals in the mesh's frame; the ground's up when absent. */
  normals: Float32Array | null
  /** `terrainSurface`: elevation and the normal's east and north components; slopes from `normals` when absent. */
  surfaces: Float32Array | null
  /** `heightOffset`: each vertex's height as a vector, which exaggeration scales; none when absent. */
  lifts: Float32Array | null
  /**
   * Weights from a density map over the region, 0 to 1, on a `densitySize` × `densitySize` grid at cell centres (rows
   * from the south, columns from the west). They replace the procedural patches; null keeps the patches.
   */
  densityGrid: Float32Array | null
  densitySize: number
  /** Numbers from the density map on the same grid, by name, for `['get', name]`; null without any. */
  propertyGrids: Record<string, Float32Array> | null
  /**
   * Where triangles overlap at a point (a mesh that is not a height field: roofs over ground, bridges), stand on the
   * highest. Terrain tiles leave it off: their only overlap is skirts, which are left out.
   */
  topmost: boolean
  settings: PlacementSettings
  /** The terrain's exaggeration the matrices are written for. */
  exaggeration: number
  maximumInstances: number
  /** How many variants (geometries) objects are picked among. */
  variantCount: number
  /**
   * Other scatters' objects on the same mesh to keep clear of: per object its origin in the mesh's frame (xyz), its
   * reach in mesh units (its widest reach from its axis, at its scale) and the gap to keep from it, in metres. Null
   * without any (`avoid`).
   */
  avoid?: Float32Array | null
  /** Per variant, the object's widest reach from its axis at scale 1, in metres, for `avoid`. */
  footprintRadii?: readonly number[]
}

/**
 * The objects placed on a tile, grouped by variant (the first `variantCounts[0]` are variant 0, and so on), each group
 * sorted by rank from high to low (the order distance thins them in).
 */
export interface PlacementResult {
  id: number
  /** Per object: its instance matrix, in the tile mesh's frame. */
  matrices: Float32Array
  /** Per object: its origin in the tile mesh's frame (xyz) and its rank (w), for the material's fade. */
  instances: Float32Array
  /** Per object: its height as a vector, to lift it when the exaggeration changes. */
  lifts: Float32Array
  /** Per object: its rank, sorted from high to low within its variant. */
  ranks: Float32Array
  /** Per object: the ground's normal under it in the tile mesh's frame (unit, xyz) and its scale in mesh units (w), for its contact shadow. */
  grounds: Float32Array
  /** Per object: where the ground is from its origin (its height offset, undone), in the tile mesh's frame (xyz), and the mesh's units per metre (w). */
  groundOffsets: Float32Array
  /** How many objects of each variant, in order. */
  variantCounts: Uint32Array
  /** Per object: its `attributes`, in their order (as many per object as there are attributes). */
  attributes: Float32Array
  /** The candidates the tile walked. */
  candidates: number
  /** The largest scale of the objects placed (1 with none), for how far they reach beyond the tile. */
  maximumScale: number
  /** The largest height offset among the objects, in metres (absolute), for culling with them. */
  maximumHeightOffsetMeters: number
  /** The terrain's exaggeration the matrices are written for (the request's). */
  exaggeration: number
}

/**
 * What the placement worker answers a `PlacementRequest` with: its `result`, or an `error` message.
 */
export type PlacementResponse = { id: number; result: PlacementResult } | { id: number; error: string }

const GRID_SIZE = 16
const SLOPE_SOFT_EDGE_DEGREES = 2.5
const PATCH_SEED_SALT = 0x2545f491
const WALL_SHAPE = 1e-3
const NEAREST_TOLERANCE = 1e-4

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
  const {
    region,
    matrixWorld: m,
    positions,
    index,
    normals,
    surfaces,
    lifts,
    densityGrid,
    densitySize,
    propertyGrids,
    topmost,
    settings,
    exaggeration,
    maximumInstances,
  } = request
  const variantCount = Math.max(1, request.variantCount ?? 1)
  const [west, south, east, north] = region
  const { seed, density, patchCoverage, patchSizeMeters, slopeDegrees, elevationMeters, spacingMeters } = settings
  const object = compileObjectSettings(settings)
  const densityOf = compileDensity(density)
  const variantOf = compileVariant(settings.variant ?? null)
  const attributesOf = compileAttributes(settings.attributes)
  const attributeValues: number[] = []
  // A number is tested before the ground is looked up; an expression reads the ground, so it is tested after.
  const constantDensity = typeof density === 'number' ? density : null
  let u = 0
  let v = 0
  const get = (name: string): number => {
    const values = propertyGrids?.[name]

    if (values === undefined || densitySize === 0) return 0

    // The nearest cell: a property belongs to one feature, not a blend across its edge. An object near the edge, standing
    // on the blended weight of a cell outside, reads the weightiest cell around it instead.
    const column = Math.min(densitySize - 1, Math.max(0, Math.floor(u * densitySize)))
    const row = Math.min(densitySize - 1, Math.max(0, Math.floor(v * densitySize)))
    let at = row * densitySize + column

    if (densityGrid !== null && densityGrid[at]! <= 0) {
      for (let neighbourRow = Math.max(0, row - 1); neighbourRow <= Math.min(densitySize - 1, row + 1); neighbourRow++) {
        for (let neighbourColumn = Math.max(0, column - 1); neighbourColumn <= Math.min(densitySize - 1, column + 1); neighbourColumn++) {
          const neighbour = neighbourRow * densitySize + neighbourColumn

          if (densityGrid[neighbour]! > densityGrid[at]!) at = neighbour
        }
      }
    }

    return values[at]!
  }
  const context: ScatterExpressionContext = { elevation: 0, slope: 0, aspect: 0, longitude: 0, latitude: 0, weight: 1, random: () => 0, get }
  const grid = buildGrid(positions, index, m, west, east)
  // Directions are worked out in the world (ECEF), where slopes and sizes are true however the mesh is scaled; each
  // object's matrix is then taken into the mesh's frame by this inverse.
  const inverse = invertRotation(m)
  const world = [0, 0, 0]
  // The share of the ground the patches (or the density map) leave, to start at a level that fills the tile.
  const coverage = densityGrid === null ? patchCoverage : mean(densityGrid)
  // An expression's density is unknown here: the tile is sized as if it were 1, never walking more cells than it can hold.
  const startLevel = startLevelForRegion(west, south, east, north, spacingMeters, maximumInstances / Math.max(0.05, (constantDensity ?? 1) * coverage))
  const weights = [0, 0, 0]
  const vertices = [0, 0, 0]
  const interpolate = (values: Float32Array, size: number, component: number): number =>
    values[vertices[0]! * size + component]! * weights[0]! +
    values[vertices[1]! * size + component]! * weights[1]! +
    values[vertices[2]! * size + component]! * weights[2]!
  let cellColumn = 0
  let cellRow = 0

  context.random = salt => cellRandom(cellColumn, cellRow, seed, salt)
  const located = topmost ? { positions, m } : null
  const keepClear =
    request.avoid != null && request.avoid.length > 0 ? new ClearanceGrid(request.avoid, Math.hypot(inverse[0]!, inverse[3]!, inverse[6]!)) : null
  const footprintRadii = request.footprintRadii ?? []
  const placed: number[] = []
  let maximumHeightOffset = 0
  let candidates = 0

  for (const { longitudeRadians, latitudeRadians, column, row, level } of regionCandidates(west, south, east, north, spacingMeters, startLevel, seed)) {
    candidates++
    cellColumn = column
    cellRow = row
    u = (longitudeRadians - west) / (east - west)
    v = (latitudeRadians - south) / (north - south)
    const weight =
      densityGrid === null
        ? patchWeight(longitudeRadians, latitudeRadians, patchCoverage, patchSizeMeters, seed ^ PATCH_SEED_SALT)
        : sampleGrid(densityGrid, densitySize, u, v)
    const threshold = cellRandom(column, row, seed, 4)

    if (constantDensity !== null && threshold >= constantDensity * weight) continue

    if (grid === null || !locate(grid, index, longitudeRadians, latitudeRadians, vertices, weights, located)) continue

    // The ground's up at the point, in the world.
    const cosineLongitude = Math.cos(longitudeRadians)
    const sineLongitude = Math.sin(longitudeRadians)
    const cosine = Math.cos(latitudeRadians)
    const sine = Math.sin(latitudeRadians)
    const upX = cosine * cosineLongitude
    const upY = cosine * sineLongitude
    const upZ = sine
    // The surface's normal in the world (normals go through the inverse transpose), turned to the side of up.
    const local =
      normals !== null ? [interpolate(normals, 3, 0), interpolate(normals, 3, 1), interpolate(normals, 3, 2)] : topmost ? faceNormal(positions, vertices) : null
    let [normalX, normalY, normalZ] = local === null ? [upX, upY, upZ] : normalize(rotateTransposed(inverse, local[0]!, local[1]!, local[2]!))

    if (topmost && normalX * upX + normalY * upY + normalZ * upZ < 0) [normalX, normalY, normalZ] = [-normalX, -normalY, -normalZ]

    // The ground's north and east at the point, in the world.
    const northX = -sine * cosineLongitude
    const northY = -sine * sineLongitude
    const northZ = cosine
    const eastX = -sineLongitude
    const eastY = cosineLongitude
    let slope: number
    let elevation = Number.NaN
    // The point's position in the mesh's frame, once: worked out here for the elevation of a mesh with no terrain attributes.
    const positionKnown = surfaces === null && topmost
    let positionX = 0
    let positionY = 0
    let positionZ = 0
    // The normal's east and north components: it leans downhill.
    let normalEast: number
    let normalNorth: number

    if (surfaces === null) {
      slope = Math.acos(Math.min(1, Math.max(-1, normalX * upX + normalY * upY + normalZ * upZ)))
      normalEast = normalX * eastX + normalY * eastY
      normalNorth = normalX * northX + normalY * northY + normalZ * northZ
      if (topmost) {
        // The height above the ellipsoid of the point, from its position (a mesh with no terrain attributes).
        positionX = interpolate(positions, 3, 0)
        positionY = interpolate(positions, 3, 1)
        positionZ = interpolate(positions, 3, 2)
        transform(m, positionX, positionY, positionZ, world)
        elevation = ellipsoidHeight(world[0]!, world[1]!, world[2]!, latitudeRadians)
      }
    } else {
      elevation = interpolate(surfaces, 3, 0)
      const eastward = interpolate(surfaces, 3, 1)
      const northward = interpolate(surfaces, 3, 2)

      normalEast = eastward
      normalNorth = northward
      slope = Math.atan2(Math.sqrt(eastward * eastward + northward * northward), Math.sqrt(Math.max(0, 1 - eastward * eastward - northward * northward)))
    }

    // A soft edge where a limit cuts the slopes (not at 0° or 90°, which every slope is within).
    const slopeInDegrees = (slope * 180) / Math.PI
    const jittered = slopeInDegrees + (cellRandom(column, row, seed, 5) - 0.5) * 2 * SLOPE_SOFT_EDGE_DEGREES

    if ((slopeDegrees[0] > 0 && jittered < slopeDegrees[0]) || (slopeDegrees[1] < 90 && jittered > slopeDegrees[1])) continue

    if (elevation < elevationMeters[0] || elevation > elevationMeters[1]) continue

    context.elevation = Number.isNaN(elevation) ? 0 : elevation
    context.slope = slopeInDegrees
    context.aspect =
      Math.sqrt(normalEast * normalEast + normalNorth * normalNorth) < 1e-6 ? 0 : ((Math.atan2(normalEast, normalNorth) * 180) / Math.PI + 360) % 360
    context.longitude = (longitudeRadians * 180) / Math.PI
    context.latitude = (latitudeRadians * 180) / Math.PI
    context.weight = weight
    if (constantDensity === null && threshold >= Math.min(1, Math.max(0, densityOf(context))) * weight) continue

    const align = Math.min(1, Math.max(0, object.alignToSurface(context)))
    let direction = normalize([upX + (normalX - upX) * align, upY + (normalY - upY) * align, upZ + (normalZ - upZ) * align])
    const tilt = (object.tiltDegrees(context) * Math.PI) / 180

    if (tilt !== 0) {
      // Leaning towards a compass direction, measured on the ground the object stands square to.
      const towards = headingVector(direction, [upX, upY, upZ], northX, northY, northZ, (object.tiltDirectionDegrees(context) * Math.PI) / 180)

      direction = normalize([
        direction[0]! * Math.cos(tilt) + towards[0]! * Math.sin(tilt),
        direction[1]! * Math.cos(tilt) + towards[1]! * Math.sin(tilt),
        direction[2]! * Math.cos(tilt) + towards[2]! * Math.sin(tilt),
      ])
    }

    // The object's +z faces this compass direction (0 north, 90 east).
    const forward = headingVector(direction, [upX, upY, upZ], northX, northY, northZ, (object.rotationDegrees(context) * Math.PI) / 180)
    // Below 0 would turn the object inside out.
    const size = Math.max(0, object.scale(context))
    // Raised (or sunk) along the ground's up, taken into the mesh's frame.
    const offset = object.heightOffsetMeters(context)

    maximumHeightOffset = Math.max(maximumHeightOffset, Math.abs(offset))
    const [offsetX, offsetY, offsetZ] = offset === 0 ? [0, 0, 0] : rotate(inverse, upX * offset, upY * offset, upZ * offset)

    if (!positionKnown) {
      positionX = interpolate(positions, 3, 0)
      positionY = interpolate(positions, 3, 1)
      positionZ = interpolate(positions, 3, 2)
    }

    const picked = variantOf === null ? Math.floor(cellRandom(column, row, seed, VARIANT_RANDOM_KEY) * variantCount) : Math.floor(variantOf(context))
    const variantIndex = Math.min(variantCount - 1, Math.max(0, picked)) || 0

    // Where the object stands as placed (height offset included), as the other scatter's origins are.
    if (keepClear?.blocks(positionX + offsetX, positionY + offsetY, positionZ + offsetZ, (footprintRadii[variantIndex] ?? 0) * size)) continue

    placed.push(
      positionX + offsetX,
      positionY + offsetY,
      positionZ + offsetZ,
      lifts === null ? 0 : interpolate(lifts, 3, 0),
      lifts === null ? 0 : interpolate(lifts, 3, 1),
      lifts === null ? 0 : interpolate(lifts, 3, 2),
      direction[0]!,
      direction[1]!,
      direction[2]!,
      forward[0],
      forward[1],
      forward[2],
      size,
      level + cellRandom(column, row, seed, 8),
      variantIndex,
      normalX,
      normalY,
      normalZ,
      -offsetX,
      -offsetY,
      -offsetZ,
    )
    for (const attribute of attributesOf) attributeValues.push(attribute(context))
  }

  return writeResult(
    request.id,
    placed,
    exaggeration,
    maximumInstances,
    candidates,
    inverse,
    maximumHeightOffset,
    variantCount,
    attributeValues,
    attributesOf.length,
  )
}

/**
 * The unit vector at a compass heading (radians clockwise from north) on the plane square to `up` (unit): the ground's
 * north taken onto that plane, turned towards east.
 */
const headingVector = (
  up: number[],
  groundUp: readonly [number, number, number],
  northX: number,
  northY: number,
  northZ: number,
  heading: number,
): [number, number, number] => {
  const [upX, upY, upZ] = up as [number, number, number]
  const along = northX * upX + northY * upY + northZ * upZ
  let [x, y, z] = [northX - upX * along, northY - upY * along, northZ - upZ * along]
  let length = Math.sqrt(x * x + y * y + z * z)

  if (length < 1e-6) {
    // Up along north (laid flat towards a pole): north's limit on the plane is the ground's down (leaning north) or up.
    const sign = along > 0 ? -1 : 1

    ;[x, y, z] = [groundUp[0] * sign, groundUp[1] * sign, groundUp[2] * sign]
    length = 1
  }

  x /= length
  y /= length
  z /= length
  // East on the plane: north × up.
  const ex = y * upZ - z * upY
  const ey = z * upX - x * upZ
  const ez = x * upY - y * upX
  const cosine = Math.cos(heading)
  const sine = Math.sin(heading)

  return [x * cosine + ex * sine, y * cosine + ey * sine, z * cosine + ez * sine]
}

const mean = (values: Float32Array): number => {
  let sum = 0

  for (const value of values) sum += value

  return values.length === 0 ? 0 : sum / values.length
}

/**
 * A grid's value at u, v (0 to 1 from the west and the south), bilinear between cell centres.
 * @example
 * import { sampleGrid } from '@earthkit/scatter/placement'
 *
 * // A 2 x 2 grid of weights, read in the middle.
 * const weight = sampleGrid(new Float32Array([0, 1, 0, 1]), 2, 0.5, 0.5)
 */
export const sampleGrid = (grid: Float32Array, size: number, u: number, v: number): number => {
  if (size < 2) return grid[0] ?? 0

  const x = Math.min(size - 1, Math.max(0, u * size - 0.5))
  const y = Math.min(size - 1, Math.max(0, v * size - 0.5))
  const column = Math.min(size - 2, Math.floor(x))
  const row = Math.min(size - 2, Math.floor(y))
  const columnFraction = x - column
  const rowFraction = y - row
  const at = row * size + column
  const bottom = grid[at]! + (grid[at + 1]! - grid[at]!) * columnFraction
  const top = grid[at + size]! + (grid[at + size + 1]! - grid[at + size]!) * columnFraction

  return bottom + (top - bottom) * rowFraction
}

const STRIDE = 21

/** Sorts placed objects by rank, keeps the first `maximumInstances` and writes their matrices. */
const writeResult = (
  id: number,
  placed: number[],
  exaggeration: number,
  maximumInstances: number,
  candidates: number,
  inverse: number[],
  maximumHeightOffset: number,
  variantCount: number,
  attributeValues: number[] = [],
  attributeCount = 0,
): PlacementResult => {
  const total = placed.length / STRIDE
  const count = Math.min(total, maximumInstances)
  const variantOf = (at: number): number => Math.min(variantCount - 1, Math.max(0, placed[at * STRIDE + 14]!)) || 0
  // The highest ranks kept (a stable sort: ties stay in placing order), then grouped by variant (a counting sort, stable
  // too, so each group's ranks stay in order).
  const byRank = new Uint32Array(total)
  const rankOf = new Float64Array(total)

  for (let at = 0; at < total; at++) {
    byRank[at] = at
    rankOf[at] = placed[at * STRIDE + 13]!
  }

  byRank.sort((first, second) => rankOf[second]! - rankOf[first]!)
  const variantCounts = new Uint32Array(variantCount)

  for (let at = 0; at < count; at++) variantCounts[variantOf(byRank[at]!)]!++

  const groupStarts = new Uint32Array(variantCount)

  for (let variant = 1; variant < variantCount; variant++) groupStarts[variant] = groupStarts[variant - 1]! + variantCounts[variant - 1]!

  const order = new Uint32Array(count)

  for (let at = 0; at < count; at++) {
    const kept = byRank[at]!

    order[groupStarts[variantOf(kept)]!++] = kept
  }

  const attributes = new Float32Array(count * attributeCount)
  const matrices = new Float32Array(count * 16)
  const instances = new Float32Array(count * 4)
  const lifts = new Float32Array(count * 3)
  const ranks = new Float32Array(count)
  const grounds = new Float32Array(count * 4)
  const groundOffsets = new Float32Array(count * 4)
  const lifted = exaggeration - 1
  let maximumScale = 0

  for (let at = 0; at < count; at++) {
    const from = order[at]! * STRIDE
    const x = placed[from]! + placed[from + 3]! * lifted
    const y = placed[from + 1]! + placed[from + 4]! * lifted
    const z = placed[from + 2]! + placed[from + 5]! * lifted
    // The object's axes in the world: +y along its direction, +z forward, +x = y × z; scaled.
    const upX = placed[from + 6]!
    const upY = placed[from + 7]!
    const upZ = placed[from + 8]!
    const forwardX = placed[from + 9]!
    const forwardY = placed[from + 10]!
    const forwardZ = placed[from + 11]!
    const size = placed[from + 12]!

    maximumScale = Math.max(maximumScale, size)
    const offset = at * 16

    matrices[offset] = (upY * forwardZ - upZ * forwardY) * size
    matrices[offset + 1] = (upZ * forwardX - upX * forwardZ) * size
    matrices[offset + 2] = (upX * forwardY - upY * forwardX) * size
    matrices[offset + 4] = upX * size
    matrices[offset + 5] = upY * size
    matrices[offset + 6] = upZ * size
    matrices[offset + 8] = forwardX * size
    matrices[offset + 9] = forwardY * size
    matrices[offset + 10] = forwardZ * size
    matrices[offset + 12] = x
    matrices[offset + 13] = y
    matrices[offset + 14] = z
    matrices[offset + 15] = 1
    // From the world's axes into the mesh's frame: each column through the inverse of the mesh's 3 × 3.
    for (let column = 0; column < 3; column++) {
      const axis = offset + column * 4
      const axisX = matrices[axis]!
      const axisY = matrices[axis + 1]!
      const axisZ = matrices[axis + 2]!

      matrices[axis] = inverse[0]! * axisX + inverse[1]! * axisY + inverse[2]! * axisZ
      matrices[axis + 1] = inverse[3]! * axisX + inverse[4]! * axisY + inverse[5]! * axisZ
      matrices[axis + 2] = inverse[6]! * axisX + inverse[7]! * axisY + inverse[8]! * axisZ
    }

    instances[at * 4] = x
    instances[at * 4 + 1] = y
    instances[at * 4 + 2] = z
    instances[at * 4 + 3] = placed[from + 13]!
    lifts[at * 3] = placed[from + 3]!
    lifts[at * 3 + 1] = placed[from + 4]!
    lifts[at * 3 + 2] = placed[from + 5]!
    ranks[at] = placed[from + 13]!
    // The ground's normal under the object, into the mesh's frame (unit), and its scale; where the ground is from its origin.
    const groundX = placed[from + 15]!
    const groundY = placed[from + 16]!
    const groundZ = placed[from + 17]!
    const meshX = inverse[0]! * groundX + inverse[1]! * groundY + inverse[2]! * groundZ
    const meshY = inverse[3]! * groundX + inverse[4]! * groundY + inverse[5]! * groundZ
    const meshZ = inverse[6]! * groundX + inverse[7]! * groundY + inverse[8]! * groundZ
    const meshLength = Math.hypot(meshX, meshY, meshZ) || 1

    grounds[at * 4] = meshX / meshLength
    grounds[at * 4 + 1] = meshY / meshLength
    grounds[at * 4 + 2] = meshZ / meshLength
    // In mesh units: a mesh scaled by s takes 1 / s of them per metre (the normal's length through the inverse).
    grounds[at * 4 + 3] = size * meshLength
    groundOffsets[at * 4] = placed[from + 18]!
    groundOffsets[at * 4 + 1] = placed[from + 19]!
    groundOffsets[at * 4 + 2] = placed[from + 20]!
    groundOffsets[at * 4 + 3] = meshLength
    for (let attribute = 0; attribute < attributeCount; attribute++) {
      attributes[at * attributeCount + attribute] = attributeValues[order[at]! * attributeCount + attribute]!
    }
  }

  return {
    id,
    matrices,
    instances,
    lifts,
    ranks,
    grounds,
    groundOffsets,
    candidates,
    maximumScale: count === 0 ? 1 : maximumScale,
    maximumHeightOffsetMeters: maximumHeightOffset,
    variantCounts,
    attributes,
    exaggeration,
  }
}

/** Triangles bucketed in a grid over longitude and latitude, skirts left out (as the terrain's own height sampler). */
interface TriangleGrid {
  longitudes: Float64Array
  latitudes: Float64Array
  west: number
  south: number
  cellWidth: number
  cellHeight: number
  minimumDeterminant: number
  cells: number[][]
}

/**
 * Internal: a lookup of a tile's triangles by longitude and latitude (a 16 × 16 grid), or null for a mesh without triangles.
 * @example
 * // no-check
 * const grid = buildGrid(positions, index, matrixWorld, west, east)
 */
export const buildGrid = (positions: Float32Array, index: Uint16Array | Uint32Array, m: number[], west: number, east: number): TriangleGrid | null => {
  const count = positions.length / 3

  if (count === 0 || index.length < 3) return null

  const longitudes = new Float64Array(count)
  const latitudes = new Float64Array(count)
  let minimumX = Infinity
  let minimumY = Infinity
  let maximumX = -Infinity
  let maximumY = -Infinity
  const geodetic = [0, 0]

  for (let vertex = 0; vertex < count; vertex++) {
    const x = positions[vertex * 3]!
    const y = positions[vertex * 3 + 1]!
    const z = positions[vertex * 3 + 2]!

    toGeodetic(m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!, geodetic)
    let longitude = geodetic[0]!

    // A vertex on the antimeridian may come back on the other side of it.
    if (longitude < west - Math.PI) longitude += 2 * Math.PI
    else if (longitude > east + Math.PI) longitude -= 2 * Math.PI

    longitudes[vertex] = longitude
    latitudes[vertex] = geodetic[1]!
    minimumX = Math.min(minimumX, longitude)
    maximumX = Math.max(maximumX, longitude)
    minimumY = Math.min(minimumY, geodetic[1]!)
    maximumY = Math.max(maximumY, geodetic[1]!)
  }

  const cellWidth = Math.max((maximumX - minimumX) / GRID_SIZE, 1e-12)
  const cellHeight = Math.max((maximumY - minimumY) / GRID_SIZE, 1e-12)
  const minimumDeterminant = cellWidth * cellHeight * 1e-9
  const cells: number[][] = Array.from({ length: GRID_SIZE * GRID_SIZE }, () => [])

  for (let first = 0; first + 2 < index.length; first += 3) {
    const i0 = index[first]!
    const i1 = index[first + 1]!
    const i2 = index[first + 2]!
    const x0 = longitudes[i0]!
    const x1 = longitudes[i1]!
    const x2 = longitudes[i2]!
    const y0 = latitudes[i0]!
    const y1 = latitudes[i1]!
    const y2 = latitudes[i2]!
    const determinant = Math.abs((y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2))
    const longestEdgeSquared = Math.max((x1 - x0) ** 2 + (y1 - y0) ** 2, (x2 - x1) ** 2 + (y2 - y1) ** 2, (x0 - x2) ** 2 + (y0 - y2) ** 2)

    if (determinant <= minimumDeterminant || determinant <= WALL_SHAPE * longestEdgeSquared) continue

    if (Math.max(x0, x1, x2) - Math.min(x0, x1, x2) > Math.PI) continue

    const fromColumn = Math.max(0, Math.floor((Math.min(x0, x1, x2) - minimumX) / cellWidth))
    const toColumn = Math.min(GRID_SIZE - 1, Math.floor((Math.max(x0, x1, x2) - minimumX) / cellWidth))
    const fromRow = Math.max(0, Math.floor((Math.min(y0, y1, y2) - minimumY) / cellHeight))
    const toRow = Math.min(GRID_SIZE - 1, Math.floor((Math.max(y0, y1, y2) - minimumY) / cellHeight))

    for (let row = fromRow; row <= toRow; row++) for (let column = fromColumn; column <= toColumn; column++) cells[row * GRID_SIZE + column]!.push(first)
  }

  return { longitudes, latitudes, west: minimumX, south: minimumY, cellWidth, cellHeight, minimumDeterminant, cells }
}

/**
 * Internal: writes the triangle under a point and its barycentric weights; false where none holds it. With `highest`, of the
 * triangles holding it, the one farthest out along the ground's up.
 * @example
 * // no-check
 * const found = locate(grid, index, longitude, latitude, vertices, weights, null)
 */
export const locate = (
  grid: TriangleGrid,
  index: Uint16Array | Uint32Array,
  longitude: number,
  latitude: number,
  vertices: number[],
  weights: number[],
  highest: { positions: Float32Array; m: number[] } | null,
): boolean => {
  const column = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor((longitude - grid.west) / grid.cellWidth)))
  const row = Math.min(GRID_SIZE - 1, Math.max(0, Math.floor((latitude - grid.south) / grid.cellHeight)))
  const { longitudes, latitudes } = grid
  // On a tile's edge, float32 vertices can leave the point a hair outside every triangle: take the nearest one then.
  let nearest = -1
  let nearestWeight = -NEAREST_TOLERANCE
  let found = false
  let foundHeight = -Infinity
  let upX = 0
  let upY = 0
  let upZ = 0

  if (highest !== null) {
    const cosine = Math.cos(latitude)

    upX = cosine * Math.cos(longitude)
    upY = cosine * Math.sin(longitude)
    upZ = Math.sin(latitude)
  }

  for (const first of grid.cells[row * GRID_SIZE + column]!) {
    const i0 = index[first]!
    const i1 = index[first + 1]!
    const i2 = index[first + 2]!
    const x0 = longitudes[i0]!
    const y0 = latitudes[i0]!
    const x1 = longitudes[i1]!
    const y1 = latitudes[i1]!
    const x2 = longitudes[i2]!
    const y2 = latitudes[i2]!
    const determinant = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)

    if (Math.abs(determinant) <= grid.minimumDeterminant) continue

    const w0 = ((y1 - y2) * (longitude - x2) + (x2 - x1) * (latitude - y2)) / determinant
    const w1 = ((y2 - y0) * (longitude - x2) + (x0 - x2) * (latitude - y2)) / determinant
    const w2 = 1 - w0 - w1
    const smallest = Math.min(w0, w1, w2)

    if (smallest < -1e-9) {
      // Only without `highest`: with it the nearest triangle is never used, and its weights would overwrite those of the
      // triangle found, whose vertices stay.
      if (highest === null && smallest > nearestWeight) {
        nearestWeight = smallest
        nearest = first
        weights[0] = w0
        weights[1] = w1
        weights[2] = w2
      }

      continue
    }

    if (highest !== null) {
      const { positions, m } = highest
      const x = positions[i0 * 3]! * w0 + positions[i1 * 3]! * w1 + positions[i2 * 3]! * w2
      const y = positions[i0 * 3 + 1]! * w0 + positions[i1 * 3 + 1]! * w1 + positions[i2 * 3 + 1]! * w2
      const z = positions[i0 * 3 + 2]! * w0 + positions[i1 * 3 + 2]! * w1 + positions[i2 * 3 + 2]! * w2
      const height =
        (m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) * upX +
        (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) * upY +
        (m[2]! * x + m[6]! * y + m[10]! * z + m[14]!) * upZ

      if (height <= foundHeight) continue

      foundHeight = height
      found = true
    }

    vertices[0] = i0
    vertices[1] = i1
    vertices[2] = i2
    weights[0] = w0
    weights[1] = w1
    weights[2] = w2
    if (highest === null) return true
  }

  if (found) return true

  // Not for a surface's meshes: a point a hair off one mesh's edge belongs to the next mesh, which places it.
  if (nearest === -1 || highest !== null) return false

  vertices[0] = index[nearest]!
  vertices[1] = index[nearest + 1]!
  vertices[2] = index[nearest + 2]!

  return true
}

const WGS84_A = 6_378_137
const WGS84_F = 1 / 298.257223563
const WGS84_B = WGS84_A * (1 - WGS84_F)
const WGS84_E2 = WGS84_F * (2 - WGS84_F)
const WGS84_EP2 = WGS84_E2 / (1 - WGS84_E2)

/**
 * ECEF metres to longitude and latitude in radians (Bowring's formula, well under a millimetre near the surface).
 * @example
 * import { toGeodetic } from '@earthkit/scatter/placement'
 *
 * // A point on the equator at the prime meridian: longitude and latitude 0.
 * const [longitudeRadians, latitudeRadians] = toGeodetic(6_378_137, 0, 0, [0, 0])
 */
export const toGeodetic = (x: number, y: number, z: number, target: number[]): number[] => {
  const p = Math.hypot(x, y)
  const theta = Math.atan2(z * WGS84_A, p * WGS84_B)
  const sine = Math.sin(theta)
  const cosine = Math.cos(theta)

  target[0] = Math.atan2(y, x)
  target[1] = Math.atan2(z + WGS84_EP2 * WGS84_B * sine * sine * sine, p - WGS84_E2 * WGS84_A * cosine * cosine * cosine)

  return target
}

/** Height above the ellipsoid of an ECEF point (metres) at its geodetic latitude. */
const ellipsoidHeight = (x: number, y: number, z: number, latitude: number): number => {
  const sine = Math.sin(latitude)

  return Math.hypot(x, y) * Math.cos(latitude) + z * sine - WGS84_A * Math.sqrt(1 - WGS84_E2 * sine * sine)
}

/** A point of a mesh's frame in ECEF, into `target`. */
const transform = (m: number[], x: number, y: number, z: number, target: number[]): void => {
  target[0] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!
  target[1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!
  target[2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!
}

/** A triangle's normal in the mesh's frame (either side). */
const faceNormal = (positions: Float32Array, vertices: number[]): [number, number, number] => {
  const [a, b, c] = [vertices[0]! * 3, vertices[1]! * 3, vertices[2]! * 3]
  const firstX = positions[b]! - positions[a]!
  const firstY = positions[b + 1]! - positions[a + 1]!
  const firstZ = positions[b + 2]! - positions[a + 2]!
  const secondX = positions[c]! - positions[a]!
  const secondY = positions[c + 1]! - positions[a + 1]!
  const secondZ = positions[c + 2]! - positions[a + 2]!

  return [firstY * secondZ - firstZ * secondY, firstZ * secondX - firstX * secondZ, firstX * secondY - firstY * secondX]
}

/**
 * Other objects to keep clear of, bucketed in a grid of cubes in the mesh's frame as wide as the largest clearance, so
 * a candidate tests only the 27 cubes around it.
 */
class ClearanceGrid {
  protected readonly cellSize: number
  protected readonly cells = new Map<number, number[]>()

  /**
   * @param objects Per object: x, y, z and reach in mesh units, and the gap in metres (`PlacementRequest.avoid`).
   * @param unitsPerMeter The mesh's units per metre (1 / its scale).
   */
  constructor(
    protected readonly objects: Float32Array,
    protected readonly unitsPerMeter: number,
  ) {
    let widest = 0

    for (let at = 0; at < objects.length; at += 5) widest = Math.max(widest, objects[at + 3]! + objects[at + 4]! * unitsPerMeter)

    // At least half a metre: tiny objects with no gap would otherwise make cells too small to walk.
    this.cellSize = Math.max(widest * 2, 0.5 * unitsPerMeter)
    for (let at = 0; at < objects.length; at += 5) {
      const key = this.key(Math.floor(objects[at]! / this.cellSize), Math.floor(objects[at + 1]! / this.cellSize), Math.floor(objects[at + 2]! / this.cellSize))
      let cell = this.cells.get(key)

      if (cell === undefined) this.cells.set(key, (cell = []))

      cell.push(at)
    }
  }

  /** Whether an object at a point, reaching `reachMeters` from its axis, comes closer to any than its gap. */
  blocks(x: number, y: number, z: number, reachMeters: number): boolean {
    const reach = reachMeters * this.unitsPerMeter
    // A reach past half a cell needs more cubes around; past as many cubes as there are objects, every object is tested.
    const span = reach > this.cellSize / 2 ? Math.ceil((reach + this.cellSize / 2) / this.cellSize) : 1

    if ((2 * span + 1) ** 3 > this.objects.length / 5) return this.blocksAny(x, y, z, reach)

    const column = Math.floor(x / this.cellSize)
    const row = Math.floor(y / this.cellSize)
    const layer = Math.floor(z / this.cellSize)

    for (let dx = -span; dx <= span; dx++) {
      for (let dy = -span; dy <= span; dy++) {
        for (let dz = -span; dz <= span; dz++) {
          const cell = this.cells.get(this.key(column + dx, row + dy, layer + dz))

          if (cell === undefined) continue

          for (const at of cell) {
            const clearance = this.objects[at + 3]! + this.objects[at + 4]! * this.unitsPerMeter + reach
            const offsetX = this.objects[at]! - x
            const offsetY = this.objects[at + 1]! - y
            const offsetZ = this.objects[at + 2]! - z

            if (offsetX * offsetX + offsetY * offsetY + offsetZ * offsetZ < clearance * clearance) return true
          }
        }
      }
    }

    return false
  }

  /** Every object tested, for a candidate reaching across more cubes than there are objects. */
  protected blocksAny(x: number, y: number, z: number, reach: number): boolean {
    for (let at = 0; at < this.objects.length; at += 5) {
      const clearance = this.objects[at + 3]! + this.objects[at + 4]! * this.unitsPerMeter + reach
      const offsetX = this.objects[at]! - x
      const offsetY = this.objects[at + 1]! - y
      const offsetZ = this.objects[at + 2]! - z

      if (offsetX * offsetX + offsetY * offsetY + offsetZ * offsetZ < clearance * clearance) return true
    }

    return false
  }

  protected key(column: number, row: number, layer: number): number {
    // 10 bits per axis, a small integer: cubes 1024 apart share a key, which only adds objects to test.
    return ((column & 1023) << 20) | ((row & 1023) << 10) | (layer & 1023)
  }
}

/** A row-major 3 × 3's transpose times a vector. */
const rotateTransposed = (r: number[], x: number, y: number, z: number): [number, number, number] => {
  return [r[0]! * x + r[3]! * y + r[6]! * z, r[1]! * x + r[4]! * y + r[7]! * z, r[2]! * x + r[5]! * y + r[8]! * z]
}

/** The inverse of a matrix's upper 3 × 3 (rotation and scale), row-major. */
const invertRotation = (m: number[]): number[] => {
  const [a, b, c, d, e, f, g, h, i] = [m[0]!, m[4]!, m[8]!, m[1]!, m[5]!, m[9]!, m[2]!, m[6]!, m[10]!]
  const determinant = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  const inverse = 1 / determinant

  return [
    (e * i - f * h) * inverse,
    (c * h - b * i) * inverse,
    (b * f - c * e) * inverse,
    (f * g - d * i) * inverse,
    (a * i - c * g) * inverse,
    (c * d - a * f) * inverse,
    (d * h - e * g) * inverse,
    (b * g - a * h) * inverse,
    (a * e - b * d) * inverse,
  ]
}

const rotate = (r: number[], x: number, y: number, z: number): [number, number, number] => {
  return [r[0]! * x + r[1]! * y + r[2]! * z, r[3]! * x + r[4]! * y + r[5]! * z, r[6]! * x + r[7]! * y + r[8]! * z]
}

const normalize = ([x, y, z]: readonly number[]): [number, number, number] => {
  const length = Math.sqrt(x! * x! + y! * y! + z! * z!) || 1

  return [x! / length, y! / length, z! / length]
}

/**
 * Internal: the buffers a request transfers (its copies of the mesh's attributes).
 * @example
 * // no-check
 * worker.postMessage(request, placementRequestTransferables(request))
 */
export const placementRequestTransferables = (request: PlacementRequest): Transferable[] => {
  return [
    request.positions.buffer,
    request.index.buffer,
    request.avoid?.buffer,
    request.normals?.buffer,
    request.surfaces?.buffer,
    request.lifts?.buffer,
    request.densityGrid?.buffer,
    ...Object.values(request.propertyGrids ?? {}).map(grid => grid.buffer),
  ].filter(buffer => buffer !== undefined) as Transferable[]
}

/**
 * Internal: the buffers a result transfers.
 * @example
 * // no-check
 * self.postMessage({ id, result }, placementTransferables(result))
 */
export const placementTransferables = (result: PlacementResult): Transferable[] => {
  return [
    result.matrices.buffer,
    result.instances.buffer,
    result.lifts.buffer,
    result.ranks.buffer,
    result.grounds.buffer,
    result.groundOffsets.buffer,
    result.attributes.buffer,
  ] as Transferable[]
}
