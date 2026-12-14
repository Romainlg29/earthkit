// Adapted from takram three-geospatial (MIT, (c) 2024 Shota Matsuda), storybook-webgpu at b012ad06.
import type { Tile, TilesRenderer } from '3d-tiles-renderer'
import { Mesh, type Material, type Object3D } from 'three'
import { float } from 'three/tsl'
import { MeshStandardNodeMaterial } from 'three/webgpu'

import { BackgroundCompilationGroup, compileInBackground, compilesInBackground } from '../core/backgroundCompilation.js'
import { attachTerrainShadings, type TerrainShadingSet } from './terrainMaterialSlots.js'

/**
 * Makes the node material of one terrain tile.
 *
 * @example
 * ```ts
 * import type { MaterialFactory } from '@earthkit/globe/tiles'
 * import { MeshStandardNodeMaterial } from 'three/webgpu'
 *
 * const createMaterial: MaterialFactory = () => new MeshStandardNodeMaterial({ roughness: 1, metalness: 0 })
 * ```
 */
export type MaterialFactory = () => Material

// Roughness as a constant node: the atmosphere's light leaves the sky's mirror reflection (and the clouds' lookup in it)
// out of a matte material's shader. A terrain shading can still give the terrain its own roughness. One node for every
// tile: a node's cache key is its id, so a node per tile would give each tile its own shader build.
const MATTE_ROUGHNESS = float(1)
const defaultMaterialFactory: MaterialFactory = () => {
  const material = new MeshStandardNodeMaterial({ roughness: 1, metalness: 0 })

  material.roughnessNode = MATTE_ROUGHNESS

  return material
}

/**
 * Replaces every tile's material with a node material, keeping its `map`. Loaders such as the
 * quantized-mesh one create classic materials; node materials are what TSL slots hang on.
 *
 * @example
 * ```ts
 * import { EarthTilesRenderer, TileMaterialReplacementPlugin } from '@earthkit/globe/tiles'
 * import { MeshStandardNodeMaterial } from 'three/webgpu'
 *
 * declare const tiles: EarthTilesRenderer
 *
 * // Every tile gets a node material of this kind; its `map` (the loader's texture) is kept.
 * tiles.registerPlugin(new TileMaterialReplacementPlugin(() => new MeshStandardNodeMaterial({ roughness: 1, metalness: 0 })))
 * ```
 */
export class TileMaterialReplacementPlugin {
  readonly name = 'TILE_MATERIAL_REPLACEMENT_PLUGIN'
  readonly priority = -1000
  tiles: TilesRenderer | null = null
  /** The tiles' materials: they compile in the background until the first tile is drawn. */
  readonly compilationGroup = new BackgroundCompilationGroup()

  constructor(
    protected readonly createMaterial: MaterialFactory = defaultMaterialFactory,
    /** The terrain's shadings (plugins), applied over each material's own nodes. */
    protected readonly shadings: TerrainShadingSet | null = null,
  ) {}

  init(tiles: TilesRenderer): void {
    this.tiles = tiles
    tiles.forEachLoadedModel((scene: Object3D, tile: Tile) => this.processTileModel(scene, tile))
  }

  processTileModel(scene: Object3D, _tile: Tile): void {
    scene.traverse(object => {
      if (!(object instanceof Mesh)) return

      const previous = object.material as Material & { map?: unknown }

      if (Array.isArray(previous)) throw new Error('TileMaterialReplacementPlugin: multi-material meshes are not supported yet.')

      const next = this.createMaterial() as Material & { map?: unknown }

      if ('map' in previous && previous.map != null && 'map' in next) next.map = previous.map

      attachTerrainShadings(next, this.shadings)
      // The terrain's shader is large (the atmosphere's light, the sun shadows): the first tiles wait for its compile
      // instead of freezing the frame, as they wait for their imagery. Once a tile is drawn, a change compiles at once.
      // A material the app's factory marked itself keeps its own options (and the terrain waits for no group).
      if (!compilesInBackground(next)) compileInBackground(next, { onlyBeforeFirstDraw: this.compilationGroup })
      else this.compilationGroup.drawn = true

      object.material = next
      previous.dispose()
    })
  }
}
