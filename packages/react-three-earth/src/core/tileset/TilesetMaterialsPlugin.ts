import type { Tile } from '3d-tiles-renderer'
import {
  Line,
  LineBasicMaterial,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Points,
  type BufferGeometry,
  type Material,
  type Object3D,
} from 'three'
import { float } from 'three/tsl'
import { LineBasicNodeMaterial, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, NodeMaterial } from 'three/webgpu'

import { excludeFromFade, leaveFadeUncompiled } from '../../tiles/FadeMaterialManager.js'
import { setBaseOutputNode } from '../../tiles/wrapFadeNodeMaterial.js'
import { BackgroundCompilationGroup, compileInBackground } from '../backgroundCompilation.js'
import { createPointCloud } from './pointCloud.js'
import { groundNormalNode, litOutputNode, unlitOutputNode } from './tilesetNodes.js'
import { setTileDrawState, type TilesetDrawState } from './tilesetState.js'
import { engineDataOf, type TilesetPlacement } from './TilesetPlacement.js'

/**
 * Changes a tile's material as it loads: edit the node material it is given, or return a new one. Called once per
 * material of each tile, with one of the meshes it is on. Never return the same material twice: it is disposed with
 * its tile. Nodes and textures of your own may be shared.
 *
 * @example
 * ```ts
 * import type { TilesetMaterialCallback } from '@earthkit/globe'
 * import { MeshStandardNodeMaterial } from 'three/webgpu'
 *
 * // White buildings, as an architect's model.
 * const material: TilesetMaterialCallback = () => new MeshStandardNodeMaterial({ color: 'white', roughness: 0.9 })
 * ```
 */
export type TilesetMaterialCallback = (material: NodeMaterial, mesh: Object3D) => NodeMaterial | void

const MATTE_ROUGHNESS = float(1)
/** Fields that belong to one material and must not be copied to another. */
const OWN_FIELDS = new Set(['uuid', 'id', 'type', 'version', '_listeners', 'isMeshBasicMaterial'])

/** Copies a classic material's settings (colours, textures, blending) onto a node material, as three's renderer does itself. */
const copySettings = (source: Material, target: NodeMaterial): void => {
  const from = source as unknown as Record<string, unknown>
  const to = target as unknown as Record<string, unknown>

  for (const key of Object.keys(source)) if (!OWN_FIELDS.has(key)) to[key] = from[key]
}

/**
 * Prepares each tile's materials: node materials lit by the atmosphere, and sized points for point clouds.
 *
 * @internal
 * @example
 */
export class TilesetMaterialsPlugin {
  readonly name = 'TILESET_MATERIALS_PLUGIN'
  /** Before the fade, which wraps the materials it finds. */
  readonly priority = -1000
  /** The tiles' shaders by kind: each compiles in the background until a tile that has it is drawn. */
  protected readonly compilationGroups = new Map<string, BackgroundCompilationGroup>()
  /** The tiles that hold something to draw. */
  protected readonly drawnTiles = new WeakSet<Tile>()

  protected readonly finished = new WeakSet<NodeMaterial>()

  constructor(
    protected readonly placement: TilesetPlacement,
    protected readonly drawState: TilesetDrawState,
    /** `Tileset.material`, read as each tile loads. */
    protected readonly customize: () => TilesetMaterialCallback | null,
  ) {}

  /** Whether tiles are shown but nothing of the tileset was drawn yet: their first shader has still to compile. */
  waiting(visibleTiles: Iterable<Tile>): boolean {
    for (const group of this.compilationGroups.values()) if (group.drawn) return false

    // A tile may hold nothing to draw: an empty model compiles no shader to wait for.
    for (const tile of visibleTiles) if (this.drawnTiles.has(tile) && engineDataOf(tile).scene?.visible === true) return true

    return false
  }

  processTileModel(scene: Object3D, tile: Tile): void {
    const { geometricError } = tile
    const hasGeometricError = Number.isFinite(geometricError) && geometricError >= 0
    const geometricErrorMeters = hasGeometricError ? geometricError * engineDataOf(tile).transform.getMaxScaleOnAxis() : null
    const draw = { tileset: this.drawState, morph: 0, hidden: false, geometricErrorMeters }
    const converted = new Map<Material, NodeMaterial>()
    const clouds: Points[] = []

    scene.traverse(object => {
      setTileDrawState(object, draw)
      if (object instanceof Points) clouds.push(object as Points)
      else if (object instanceof Mesh || object instanceof Line) this.prepareObject(object as Mesh, converted, tile)
    })
    if (clouds.length > 0) this.drawnTiles.add(tile)

    for (const points of clouds) {
      const cloud = createPointCloud(points)

      setTileDrawState(cloud, draw)
      this.finish(cloud, cloud.material as NodeMaterial)
    }

    this.placement.track(tile, scene, draw)
  }

  /** GPU bytes of a tile that 3DTilesRenderer's estimate does not see: the buffers of its splats. */
  calculateBytesUsed(_tile: Tile, scene: Object3D | null): number {
    let bytes = 0

    scene?.traverse(object => {
      bytes += (object.userData as { splatBytes?: number }).splatBytes ?? 0
    })

    return bytes
  }

  protected prepareObject(object: Mesh, converted: Map<Material, NodeMaterial>, tile: Tile): void {
    this.drawnTiles.add(tile)
    const { material } = object

    if (!(material instanceof NodeMaterial)) {
      this.convertObject(object, converted)

      return
    }

    // Splats: they blend over each other already, and a dither through them would only thin them.
    excludeFromFade(material)
    compileInBackground(material, { onlyBeforeFirstDraw: this.groupOf(material, object.geometry) })
  }

  protected convertObject(mesh: Mesh, converted: Map<Material, NodeMaterial>): void {
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    const next = materials.map(material => {
      let result = converted.get(material)

      if (result === undefined) {
        result = this.finish(mesh, convertMaterial(material, mesh))
        converted.set(material, result)
      }

      return result
    })

    mesh.material = Array.isArray(mesh.material) ? next : next[0]!
  }

  /** The app's own changes, then what every material of a tile needs. */
  protected finish(object: Object3D, material: NodeMaterial): NodeMaterial {
    const result = this.customizeMaterial(object, material)

    if (this.finished.has(result)) {
      throw new Error(
        'Tileset: material returned the same material for two tiles, and each is disposed with its tile. Return a new one per call, sharing its nodes.',
      )
    }

    this.finished.add(result)
    setBaseOutputNode(result, result.outputNode ?? litOutputNode)
    if (result !== material && (object as Mesh).material === material) (object as Mesh).material = result

    compileInBackground(result, { onlyBeforeFirstDraw: this.groupOf(result, (object as Mesh).geometry) })

    return result
  }

  /** Runs the app's callback, and keeps nodes it adds to a textured material from outliving the tile: they may sample its textures. */
  protected customizeMaterial(object: Object3D, material: NodeMaterial): NodeMaterial {
    const customize = this.customize()

    if (customize === null) return material

    const known = new Set(nodesOf(material))
    const textured = texturesOf(material) !== ''
    const result = customize(material, object) ?? material

    if ((textured || texturesOf(result) !== '') && nodesOf(result).some(node => !known.has(node))) leaveFadeUncompiled(result)

    return result
  }

  /** The compilation group of a material's shader: tiles whose materials have the same features share the shader. */
  protected groupOf(material: NodeMaterial, geometry: BufferGeometry): BackgroundCompilationGroup {
    const key = `${material.type}:${material.side}:${material.transparent}:${material.alphaTest > 0}:${material.vertexColors}:${texturesOf(material)}:${Object.keys(geometry.attributes).join(',')}`
    let group = this.compilationGroups.get(key)

    if (group === undefined) {
      group = new BackgroundCompilationGroup()
      this.compilationGroups.set(key, group)
    }

    return group
  }
}

const nodesOf = (material: Material): unknown[] => Object.values(material).filter(value => (value as { isNode?: boolean } | null)?.isNode === true)

const texturesOf = (material: Material): string => {
  return Object.entries(material)
    .filter(([, value]) => (value as { isTexture?: boolean } | null)?.isTexture === true)
    .map(([key]) => key)
    .join(',')
}

const convertMaterial = (source: Material, object: Object3D): NodeMaterial => {
  if (source instanceof LineBasicMaterial) {
    const line = new LineBasicNodeMaterial()

    copySettings(source, line)
    line.outputNode = unlitOutputNode

    return line
  }

  if (source instanceof MeshBasicMaterial) {
    const matte = new MeshStandardNodeMaterial({ metalness: 0 })

    copySettings(source, matte)
    // The sky's reflection is left out of a matte material's shader (see TileMaterialReplacementPlugin).
    matte.roughnessNode = MATTE_ROUGHNESS
    matte.normalNode = groundNormalNode
    matte.outputNode = unlitOutputNode

    return matte
  }

  if (source instanceof MeshStandardMaterial) {
    const lit = source instanceof MeshPhysicalMaterial ? new MeshPhysicalNodeMaterial() : new MeshStandardNodeMaterial()

    copySettings(source, lit)
    lit.outputNode = litOutputNode

    return lit
  }

  throw new Error(
    `Tileset: a tile has a ${source.type} on "${object.name || object.type}", which it cannot draw. ` +
      'Convert it to a node material in a plugin of createPlugins (processTileModel, priority below -1000).',
  )
}
