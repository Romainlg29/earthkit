import type { BufferAttribute, Intersection, Mesh, Object3D } from 'three'

/** The feature (a building, a tree, a room) at a point of a tileset: its number in the tile and its properties. */
export interface TilesetFeature {
  /** The feature's number within its tile's table, or null where the tile names none. */
  featureId: number | null
  /** Its properties by name, as the tileset's author wrote them. Empty without metadata. Untrusted: escape them as HTML. */
  properties: Record<string, unknown>
}

/** The batch table of a b3dm, i3dm or pnts tile (3DTilesRenderer's `BatchTable`). */
interface BatchTable {
  count: number
  getDataFromId(id: number): Record<string, unknown>
}

interface FeatureSet {
  attribute?: number
  texture?: unknown
  propertyTable: number | null
  nullFeatureId: number | null
}

interface TileMetadata {
  meshFeatures?: { getFeatureInfo(): FeatureSet[] }
  structuralMetadata?: { getPropertyTableData(table: number, id: number): Record<string, unknown> }
}

const NO_FEATURE: TilesetFeature = { featureId: null, properties: {} }

const batchTableOf = (object: Object3D): BatchTable | null => {
  for (let node: Object3D | null = object; node !== null; node = node.parent) {
    const { batchTable } = node as { batchTable?: BatchTable }

    if (batchTable !== undefined) return batchTable
  }

  return null
}

/** The vertex (or point) hit. The three corners of a triangle belong to one feature. */
const vertexOf = ({ face, index }: Intersection): number | null => face?.a ?? index ?? null

const batchIdOf = ({ object, instanceId, index }: Intersection, vertex: number | null): number | null => {
  const ids = (object as Mesh).geometry.getAttribute('_batchid') as BufferAttribute | undefined

  if (ids !== undefined) return vertex === null ? null : ids.getX(vertex)

  // Instances of an i3dm and points of a pnts are numbered in order.
  return instanceId ?? index ?? null
}

/**
 * Reads the feature under a raycast's hit from its tile's batch table or glTF metadata.
 *
 * @internal
 * @example
 */
export const readFeature = (hit: Intersection): TilesetFeature => {
  const { object } = hit
  const vertex = vertexOf(hit)
  const { meshFeatures, structuralMetadata } = object.userData as TileMetadata

  for (const { attribute, texture, propertyTable, nullFeatureId } of meshFeatures?.getFeatureInfo() ?? []) {
    // Feature numbers in a texture cannot be read back at once on WebGPU: the next set is used.
    if (texture !== undefined || vertex === null) continue

    const featureId = attribute === undefined ? vertex : ((object as Mesh).geometry.getAttribute(`_feature_id_${attribute}`) as BufferAttribute).getX(vertex)

    if (featureId === nullFeatureId) continue

    return { featureId, properties: propertyTable === null ? {} : { ...structuralMetadata?.getPropertyTableData(propertyTable, featureId) } }
  }

  const batchTable = batchTableOf(object)
  const batchId = batchTable === null ? null : batchIdOf(hit, vertex)

  if (batchTable === null || batchId === null || batchId >= batchTable.count) return NO_FEATURE

  return { featureId: batchId, properties: { ...batchTable.getDataFromId(batchId) } }
}
