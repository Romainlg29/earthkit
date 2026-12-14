import type { Mesh, Vector3 } from 'three'
import type { MeshBasicNodeMaterial } from 'three/webgpu'

import { setScreenClipMask } from '../../core/screenClip.js'
import { getLayerSymbolEffect, type SymbolEffectDefinition, type SymbolEffectRegistry } from '../../plugins/symbolEffects.js'
import type { SymbolMesh } from '../worker/types.js'

/**
 * Splits a label mesh's triangles into consecutive runs whose labels share a material index (`materialOf`, per
 * label index), as geometry groups: `start` and `count` in indices. Draw order is unchanged.
 *
 * @internal
 */
export const splitSymbolDrawRuns = (
  indices: ArrayLike<number>,
  labelIndices: ArrayLike<number>,
  materialOf: (labelIndex: number) => number,
): Array<{ start: number; count: number; materialIndex: number }> => {
  const runs: Array<{ start: number; count: number; materialIndex: number }> = []

  for (let triangle = 0; triangle + 2 < indices.length; triangle += 3) {
    const materialIndex = materialOf(labelIndices[indices[triangle]!]!)
    const last = runs.at(-1)

    if (last?.materialIndex === materialIndex) last.count += 3
    else runs.push({ start: triangle, count: 3, materialIndex })
  }

  return runs
}

/** What `SymbolEffectMaterials` needs from `ScreenSymbols`. */
interface SymbolEffectMaterialsOptions {
  /** The plain label material, drawn for layers without an effect. */
  standard: MeshBasicNodeMaterial
  /** Builds the material of an effect (`ScreenSymbols.createMaterial`). */
  createMaterial: (effect: SymbolEffectDefinition) => MeshBasicNodeMaterial
  /** The style's layers by id, for the symbol effect a layer names in its metadata. */
  mapStyle: () => { getLayerMetadata(layerId: string): unknown } | undefined
}

/**
 * The symbol effects (plugins) `ScreenSymbols` draws with: one material per effect in use, and each label mesh's
 * draw groups by its layers' effects.
 *
 * @internal
 */
export class SymbolEffectMaterials {
  /** Symbol effects from plugins (`earth.symbolEffects`); null while detached from an earth. */
  registry: SymbolEffectRegistry | null = null
  unsubscribe: (() => void) | null = null
  readonly materials = new Map<string, { definition: SymbolEffectDefinition; material: MeshBasicNodeMaterial }>()
  /** Effect names a layer asked for that no plugin provides, warned about once each. */
  readonly missing = new Set<string>()

  constructor(protected readonly options: SymbolEffectMaterialsOptions) {}

  /** False while no effect can apply: detached, or none registered and none in use. */
  get active(): boolean {
    return this.registry !== null && (this.registry.size > 0 || this.materials.size > 0)
  }

  /** The effects changed: drops the materials of effects removed or registered again, and warns again. */
  prune(): void {
    // Detached from the earth (a terrain swap, StrictMode): keep the materials for when it comes back.
    if (this.registry !== null) {
      // A material whose effect was removed or registered again is rebuilt on its next use.
      for (const [name, entry] of this.materials) {
        if (this.registry.get(name) === entry.definition) continue

        entry.material.dispose()
        this.materials.delete(name)
      }
    }

    this.missing.clear()
  }

  /** The material of the effect a layer names, or null for the standard look (none named, or not installed). */
  materialFor(layerId: string): MeshBasicNodeMaterial | null {
    // Not attached to an earth yet: no registry to look in, and nothing to warn about.
    if (this.registry === null) return null

    const name = getLayerSymbolEffect({ metadata: this.options.mapStyle()?.getLayerMetadata(layerId) })

    if (name === null) return null

    const definition = this.registry.get(name)

    if (definition === undefined) {
      this.warnMissing(layerId, name)

      return null
    }

    let entry = this.materials.get(name)

    if (entry === undefined) {
      const material = this.options.createMaterial(definition)

      entry = { definition, material }
      this.materials.set(name, entry)
    }

    return entry.material
  }

  /**
   * Gives each label the material of its layer's effect: the tile's triangles are split into consecutive runs
   * (geometry groups) that share a material, so labels still draw in style order. Without effects, one draw.
   */
  apply(mesh: Mesh, symbols: SymbolMesh): void {
    const standard = this.options.standard
    const labelMaterials = this.labelMaterials(symbols)
    const geometry = mesh.geometry

    geometry.clearGroups()
    if (labelMaterials === null) {
      mesh.material = standard

      return
    }

    const materials: MeshBasicNodeMaterial[] = [standard]
    const groups = splitSymbolDrawRuns(symbols.indices, symbols.labelIndices, label => {
      const material = labelMaterials[label] ?? standard
      let index = materials.indexOf(material)

      if (index === -1) index = materials.push(material) - 1

      return index
    })

    for (const group of groups) geometry.addGroup(group.start, group.count, group.materialIndex)

    mesh.material = materials
  }

  /**
   * Clips the effects' materials with the imagery layer's screen clip.
   *
   * @hot
   */
  setScreenClip(plane: Vector3): void {
    for (const { material } of this.materials.values()) setScreenClipMask(material, plane)
  }

  dispose(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    for (const { material } of this.materials.values()) material.dispose()

    this.materials.clear()
  }

  /** Each label's effect material (null: standard), or null when no label has an effect. */
  protected labelMaterials(symbols: SymbolMesh): Array<MeshBasicNodeMaterial | null> | null {
    const labelMaterials: Array<MeshBasicNodeMaterial | null> = []
    const byLayer = new Map<string, MeshBasicNodeMaterial | null>()
    let anyEffect = false

    for (const key of symbols.keys) {
      const layerId = key.slice(0, key.indexOf('\u0000'))
      let material = byLayer.get(layerId)

      if (material === undefined) byLayer.set(layerId, (material = this.materialFor(layerId)))

      labelMaterials.push(material)
      if (material !== null) anyEffect = true
    }

    return anyEffect ? labelMaterials : null
  }

  protected warnMissing(layerId: string, name: string): void {
    if (this.missing.has(name)) return

    this.missing.add(name)
    console.warn(
      `MapStyleSource: style layer "${layerId}" asks for the symbol effect "${name}", which no installed plugin provides; install the plugin that registers it (context.registerSymbolEffect). Drawing it without the effect.`,
    )
  }
}
