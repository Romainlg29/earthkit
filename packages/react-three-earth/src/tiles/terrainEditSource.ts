// The source's own vertices, kept beside the edited ones on meshes that terrain edits moved.
import { BufferAttribute, type BufferGeometry } from 'three'

import { TERRAIN_ELEVATION_ATTRIBUTE } from './terrainSurface.js'

/**
 * Name of the vertex attribute keeping each vertex's position as the terrain source gave it, on meshes that terrain
 * edits moved. Only the CPU reads it (no shader does, so it is never uploaded); a tile split by the imagery overlays
 * interpolates it with the other attributes, so its pieces know their source heights too.
 */
export const TERRAIN_SOURCE_POSITION_ATTRIBUTE = 'terrainSourcePosition'
/** Name of the vertex attribute keeping each vertex's normal as the source gave it, beside `TERRAIN_SOURCE_POSITION_ATTRIBUTE`. */
export const TERRAIN_SOURCE_NORMAL_ATTRIBUTE = 'terrainSourceNormal'
/** Name of the attribute keeping `TERRAIN_ELEVATION_ATTRIBUTE` (the true height under floored seafloor) as the source gave it. */
export const TERRAIN_SOURCE_ELEVATION_ATTRIBUTE = 'terrainSourceElevation'

/** Each attribute edits change, and the one that keeps the source's values. */
export const EDITED_ATTRIBUTES: readonly (readonly [name: string, sourceName: string])[] = [
  ['position', TERRAIN_SOURCE_POSITION_ATTRIBUTE],
  ['normal', TERRAIN_SOURCE_NORMAL_ATTRIBUTE],
  [TERRAIN_ELEVATION_ATTRIBUTE, TERRAIN_SOURCE_ELEVATION_ATTRIBUTE],
]

export const attributeOf = (geometry: BufferGeometry, name: string): BufferAttribute | undefined => geometry.getAttribute(name) as BufferAttribute | undefined

/** An attribute's values as the source gave them: the kept copy, or the attribute itself while no edit moved it. */
export const sourceArray = (geometry: BufferGeometry, name: string, sourceName: string): Float32Array | null =>
  ((attributeOf(geometry, sourceName) ?? attributeOf(geometry, name))?.array as Float32Array | undefined) ?? null

/** Copies the source's values aside before the first edit writes over them. */
export const keepSource = (geometry: BufferGeometry): void => {
  for (const [name, sourceName] of EDITED_ATTRIBUTES) {
    const attribute = attributeOf(geometry, name)

    if (attribute === undefined || geometry.hasAttribute(sourceName)) continue

    geometry.setAttribute(sourceName, new BufferAttribute(Float32Array.from(attribute.array), attribute.itemSize))
  }
}

/** Puts back the source positions, normals and true heights and drops their copies. Returns true when anything changed. */
export const restoreSource = (geometry: BufferGeometry): boolean => {
  let changed = false

  for (const [name, sourceName] of EDITED_ATTRIBUTES) {
    const source = attributeOf(geometry, sourceName)

    if (source === undefined) continue

    const attribute = attributeOf(geometry, name)

    if (attribute !== undefined) {
      attribute.array.set(source.array)
      attribute.needsUpdate = true
    }

    geometry.deleteAttribute(sourceName)
    changed = true
  }

  if (changed) updateBounds(geometry)

  return changed
}

export const updateBounds = (geometry: BufferGeometry): void => {
  if (geometry.boundingSphere !== null) geometry.computeBoundingSphere()

  if (geometry.boundingBox !== null) geometry.computeBoundingBox()
}
