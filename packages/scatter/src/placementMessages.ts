import type { PlacementSettings } from './placementSettings.js'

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

/**
 * Internal: the buffers a request transfers (its copies of the mesh's attributes).
 * @example
 * // no-check
 * worker.postMessage(request, placementRequestTransferables(request))
 */
export const placementRequestTransferables = (request: PlacementRequest): Transferable[] => {
  const buffers: Transferable[] = [request.positions.buffer as ArrayBuffer, request.index.buffer as ArrayBuffer]
  const optional = [request.avoid, request.normals, request.surfaces, request.lifts, request.densityGrid]

  for (const array of optional) if (array !== undefined && array !== null) buffers.push(array.buffer as ArrayBuffer)

  if (request.propertyGrids !== null) for (const grid of Object.values(request.propertyGrids)) buffers.push(grid.buffer as ArrayBuffer)

  return buffers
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
