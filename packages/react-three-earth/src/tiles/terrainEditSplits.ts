// Keeps terrain edits out of the tiles 3DTilesRenderer makes by splitting a parent's mesh.
import type { BufferAttribute, BufferGeometry, Object3D } from 'three'

import { attributeOf, EDITED_ATTRIBUTES } from './terrainEditSource.js'

/** What `keepTileSplitsOnSourceHeights` wraps: 3DTilesRenderer's `QuantizedMeshPlugin` (0.5.4). */
export interface QuantizedMeshPluginLike {
  parseToMesh(...parameters: [buffer: ArrayBuffer, tile: unknown, extension: string, url: string, ...rest: unknown[]]): unknown
}

const wrappedPlugins = new WeakSet<object>()
/** The scene each tile's model was last prepared from (`rememberTileScene`), by tile. */
const tileScenes = new WeakMap<object, Object3D>()

/**
 * Records the scene a tile's model was prepared (and edited) from. `QuantizedMeshPlugin` splits a tile from that scene
 * before 3DTilesRenderer stores it in `tile.engineData.scene` (other plugins may still be processing it), so
 * `keepTileSplitsOnSourceHeights` looks here first.
 */
export const rememberTileScene = (tile: object, scene: Object3D): void => {
  tileScenes.set(tile, scene)
}

/** Drops what `rememberTileScene` kept for a tile, when its content is disposed (tiles outlive their content). */
export const forgetTileScene = (tile: object): void => {
  tileScenes.delete(tile)
}

/**
 * `QuantizedMeshPlugin` makes the children of its deepest tiles by clipping the parent's mesh as it stands
 * (`quantized_tile_split`). While it clips, this puts the parent's source vertices in place of the edited ones, so the
 * children start from the source like any loaded tile and never take the edits twice. Overrides a private step of
 * 3d-tiles-renderer 0.5.4: re-check on upgrade.
 */
export const keepTileSplitsOnSourceHeights = (plugin: QuantizedMeshPluginLike): void => {
  if (wrappedPlugins.has(plugin)) return

  wrappedPlugins.add(plugin)
  const parseToMesh = plugin.parseToMesh.bind(plugin)

  plugin.parseToMesh = (...parameters) => {
    const [, tile, extension] = parameters
    const parentScene = extension === 'quantized_tile_split' ? parentSceneOf(tile) : null
    const restore = parentScene === null ? null : swapInSourceAttributes(parentScene)

    try {
      // The clip runs before the method's first await, so the swap covers it and nothing renders in between.
      return parseToMesh(...parameters)
    } finally {
      restore?.()
    }
  }
}

const parentSceneOf = (tile: unknown): Object3D | null => {
  const parent = (tile as { parent?: { engineData?: { scene?: Object3D | null } } | null }).parent

  return parent == null ? null : (tileScenes.get(parent) ?? parent.engineData?.scene ?? null)
}

/** Puts the source's vertices in every edited mesh of `scene`; returns the function that puts the edited ones back. */
const swapInSourceAttributes = (scene: Object3D): (() => void) => {
  const swaps: { attribute: BufferAttribute; edited: BufferAttribute['array'] }[] = []

  scene.traverse(object => {
    const geometry = (object as { geometry?: BufferGeometry }).geometry

    if (geometry === undefined) return

    for (const [name, sourceName] of EDITED_ATTRIBUTES) {
      const attribute = attributeOf(geometry, name)
      const source = attributeOf(geometry, sourceName)

      if (attribute === undefined || source === undefined) continue

      swaps.push({ attribute, edited: attribute.array })
      attribute.array = source.array
    }
  })

  return () => {
    for (const { attribute, edited } of swaps) attribute.array = edited
  }
}
