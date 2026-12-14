import { type BufferGeometry, Mesh } from 'three'
import type { MeshBasicNodeMaterial, TextureNode } from 'three/webgpu'

import type { StyleLayerTypeDefinition, StyleLayerTypeRegistry, WorkerLayerTypeDescriptor } from '../../plugins/styleLayerTypes.js'
import { createCompositeMaterial, createCustomLayerMaterial } from '../customLayerMaterials.js'
import { HeatmapLayers } from '../heatmap/HeatmapLayers.js'
import { HEATMAP_LAYER_TYPE } from '../heatmap/heatmapLayerType.js'
import type { CustomLayerType } from '../mapStyleOverlaySupport.js'
import type { MapStyleSummary } from '../worker/types.js'

/** Frees a custom layer type's materials. */
const disposeCustomLayerType = (entry: CustomLayerType): void => {
  entry.material?.dispose()
  ;(entry.composite?.material as MeshBasicNodeMaterial | undefined)?.dispose()
}

/**
 * The style layer types a `MapStyleOverlay` draws beyond MapLibre's: plugins' types (`earth.styleLayerTypes`) and the
 * built-in `heatmap`, with the GPU side of each built on first use.
 *
 * @internal
 */
export class StyleLayerTypes {
  /** The built-in `heatmap` type: drawn like a plugin's offscreen layer, coloured per layer. */
  readonly heatmap = new HeatmapLayers()

  /** Custom style layer types from plugins, handed over by `ImageOverlayPlugin`. */
  protected registry: StyleLayerTypeRegistry | null = null

  protected unsubscribe: (() => void) | null = null

  protected scheduled = false

  protected readonly types = new Map<string, CustomLayerType>()

  protected readonly warnedTypes = new Set<string>()

  /** `send` hands the current types to the backend: called once per task after the registry changed. */
  constructor(protected readonly send: () => void) {}

  /** Follows another registry (or none): its changes reach the backend as they are made. */
  setRegistry(registry: StyleLayerTypeRegistry | null): void {
    if (registry === this.registry) return

    this.unsubscribe?.()
    this.unsubscribe = null
    this.registry = registry
    if (registry !== null) this.unsubscribe = registry.subscribe(() => this.schedule())

    this.schedule()
  }

  /** The registered types, as the backend reads them. */
  describe(): WorkerLayerTypeDescriptor[] {
    return this.registry?.describe() ?? []
  }

  /** Sends the layer types once per task: plugins installed together cost one recompile. */
  protected schedule(): void {
    if (this.scheduled) return

    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      this.send()
    })
  }

  /** Frees the GPU side of types that were removed or registered again, or of every type when `all`. */
  prune(all = false): void {
    for (const [type, entry] of this.types) {
      if (this.definition(type) === entry.definition && !all) continue

      disposeCustomLayerType(entry)
      this.types.delete(type)
    }
  }

  /**
   * A registered layer type's material (and composite over `layerTexture`, on `quad`), built on first use; null when
   * it cannot draw.
   */
  get(type: string, quad: BufferGeometry, layerTexture: TextureNode): CustomLayerType | null {
    const definition = this.definition(type)

    if (definition === undefined) return null

    const known = this.types.get(type)

    if (known?.definition === definition) return known.material === null ? null : known

    if (known !== undefined) disposeCustomLayerType(known)

    const entry = this.build(type, definition, quad, layerTexture)

    this.types.set(type, entry)

    return entry.material === null ? null : entry
  }

  protected build(type: string, definition: StyleLayerTypeDefinition, quad: BufferGeometry, layerTexture: TextureNode): CustomLayerType {
    const entry: CustomLayerType = { definition, material: null, composite: null }

    if (definition === this.heatmap.definition) {
      entry.prepareDraw = (object, layerId, zoom) => this.heatmap.prepareDraw(object, layerId, zoom)
      entry.prepareComposite = (object, layerId, zoom) => this.heatmap.prepareComposite(object, layerId, zoom)
    }

    try {
      entry.material = createCustomLayerMaterial(definition)
      if (definition.offscreen !== undefined) {
        entry.composite = new Mesh(quad, createCompositeMaterial(definition, layerTexture))
        entry.composite.position.set(0.5, 0.5, 0)
        entry.composite.frustumCulled = false
      }
    } catch (error) {
      entry.material = null
      console.error(`MapStyleSource: layer type "${type}" could not build its material, its layers are skipped. Fix its createMaterial.`, error)
    }

    return entry
  }

  /** Warns once per type about style layers whose type no installed plugin provides. */
  reportMissing(summary: MapStyleSummary): void {
    const byType = new Map<string, string[]>()

    for (const [layerId, type] of summary.missingLayerTypes) byType.set(type, [...(byType.get(type) ?? []), layerId])

    for (const [type, layerIds] of byType) {
      if (this.warnedTypes.has(type)) continue

      this.warnedTypes.add(type)
      console.warn(
        `MapStyleSource: style layer "${layerIds[0]}"${layerIds.length > 1 ? ` (and ${layerIds.length - 1} more)` : ''} has type "${type}", which no installed plugin provides: install the plugin that registers it.`,
      )
    }
  }

  /** A plugin's layer type, or a built-in one (`heatmap`). */
  definition(type: string): StyleLayerTypeDefinition | undefined {
    return type === HEATMAP_LAYER_TYPE ? this.heatmap.definition : this.registry?.get(type)
  }

  /** The largest reach of the custom layers the style draws at a zoom, in pixels. */
  maximumReachPixelsAt(summary: MapStyleSummary | null, level: number): number {
    this.heatmap.setLayers(summary?.heatmapLayers)
    let reach = 0

    for (const type of summary?.customLayerTypes ?? []) {
      reach = Math.max(reach, type === HEATMAP_LAYER_TYPE ? this.heatmap.reachPixelsAt(level) : (this.registry?.get(type)?.maximumReachPixels ?? 0))
    }

    return reach
  }

  /** Stops following the registry and frees every type's GPU side. */
  dispose(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    this.registry = null
    this.prune(true)
    this.heatmap.dispose()
  }
}
