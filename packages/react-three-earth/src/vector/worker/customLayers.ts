// Custom style layer types (plugins) on the worker side: their property specifications, their worker modules,
// and the per-tile builders that turn a custom layer's features into a mesh.
import { classifyRings } from '@maplibre/maplibre-gl-style-spec'
import earcut from 'earcut'

import type {
  WorkerFeature,
  WorkerLayerGeometry,
  WorkerLayerType,
  WorkerLayerTypeFactory,
  WorkerLayerTypeHost,
  WorkerPoint,
  WorkerStyleLayer,
  WorkerTileBuilder,
} from '../../plugins/pluginWorker.js'
import type { StyleLayerPropertyDefinition, WorkerLayerTypeDescriptor } from '../../plugins/styleLayerTypes.js'
import { HEATMAP_DESCRIPTOR, HEATMAP_SPECIFICATIONS } from '../heatmap/heatmapLayerType.js'
import { createHeatmapWorkerLayerType } from '../heatmap/heatmapWorker.js'
import { ShapeBuilder, type LineCap, type LineJoin, type Point } from './ShapeBuilder.js'
import type { CompiledStyleLayer, StyleEvaluation, StyleFeature } from './styleLayers.js'
import { TILE_EXTENT, type CustomLayerAttribute, type CustomLayerMesh, type FeatureState } from './types.js'

/** A property specification in the style specification's own format, as `normalizePropertyExpression` reads it. */
interface PropertySpecification {
  type: string
  default?: unknown
  values?: Record<string, object>
  minimum?: number
  maximum?: number
  'property-type'?: string
  expression?: { interpolated: boolean; parameters: string[] }
  transition?: boolean
}

/** A custom layer type, loaded: its specifications and, for the geometry tier, its worker module. */
export interface LoadedLayerType {
  readonly descriptor: WorkerLayerTypeDescriptor
  readonly paint: Record<string, PropertySpecification>
  readonly layout: Record<string, PropertySpecification>
  /** The module's layer type (geometry tier), null for the material tier. */
  readonly module: WorkerLayerType | null
}

const toSpecification = (property: StyleLayerPropertyDefinition, kind: 'paint' | 'layout'): PropertySpecification => {
  const dataDriven = property.dataDriven ?? true
  const parameters = dataDriven ? (kind === 'paint' ? ['zoom', 'feature', 'feature-state'] : ['zoom', 'feature']) : ['zoom']

  return {
    type: property.type,
    default: property.default,
    ...(property.values !== undefined ? { values: Object.fromEntries(property.values.map(value => [value, {}])) } : {}),
    ...(property.minimum !== undefined ? { minimum: property.minimum } : {}),
    ...(property.maximum !== undefined ? { maximum: property.maximum } : {}),
    'property-type': dataDriven ? 'data-driven' : 'data-constant',
    expression: { interpolated: property.type === 'color' || property.type === 'number', parameters },
    transition: false,
  }
}

/**
 * MapLibre layer types the library draws through the custom layer path (`heatmap`): always loaded, with the style
 * specification's own properties. Plugins cannot register MapLibre types, so these names never collide.
 */
let builtInLayerTypes: ReadonlyMap<string, LoadedLayerType> | null = null
const getBuiltInLayerTypes = (): ReadonlyMap<string, LoadedLayerType> => {
  builtInLayerTypes ??= new Map([
    [
      HEATMAP_DESCRIPTOR.type,
      { descriptor: HEATMAP_DESCRIPTOR, ...HEATMAP_SPECIFICATIONS, module: createHeatmapWorkerLayerType(createHost(HEATMAP_DESCRIPTOR)) },
    ],
  ])

  return builtInLayerTypes
}

/** Per type, the revision whose worker module failed to load in this worker. */
const failedRevisions = new Map<string, number>()

/**
 * Loads the layer types, importing each worker module once: a type whose descriptor did not change keeps
 * its module. A module that fails to load skips its type, with a warning naming the URL. The built-in types
 * (`getBuiltInLayerTypes`) come first, always.
 */
export const loadLayerTypes = async (
  descriptors: readonly WorkerLayerTypeDescriptor[],
  previous: ReadonlyMap<string, LoadedLayerType>,
): Promise<Map<string, LoadedLayerType>> => {
  const builtIns = getBuiltInLayerTypes()
  const loaded = await Promise.all(
    descriptors
      .filter(descriptor => !builtIns.has(descriptor.type))
      .map(async (descriptor): Promise<LoadedLayerType | null> => {
        const kept = previous.get(descriptor.type)

        if (kept !== undefined && kept.descriptor.revision === descriptor.revision) return kept

        // A module that failed is retried only when its type is registered again (a new revision).
        if (failedRevisions.get(descriptor.type) === descriptor.revision) return null

        let module: WorkerLayerType | null = null

        if (descriptor.module !== null) {
          const { href, exportName } = descriptor.module

          try {
            const exports = await importWithTimeout(href)
            const factory = exports[exportName]

            if (typeof factory !== 'function') {
              throw new Error(`it has no export "${exportName}" that is a function; export the WorkerLayerTypeFactory under that name.`)
            }

            module = (factory as WorkerLayerTypeFactory)(createHost(descriptor))
            if (typeof module?.createTileBuilder !== 'function') throw new Error(`"${exportName}" must return an object with createTileBuilder(options).`)
          } catch (error) {
            console.warn(
              `MapStyleSource: the worker module of layer type "${descriptor.type}" (${href}) did not load, its layers are skipped: ${(error as Error).message}`,
            )
            failedRevisions.set(descriptor.type, descriptor.revision)

            return null
          }
        }

        const specifications = (kind: 'paint' | 'layout') =>
          Object.fromEntries(Object.entries(descriptor[kind]).map(([name, property]) => [name, toSpecification(property, kind)]))

        return { descriptor, paint: specifications('paint'), layout: specifications('layout'), module }
      }),
  )

  return new Map([...builtIns, ...loaded.flatMap(type => (type === null ? [] : [[type.descriptor.type, type] as const]))])
}

/** A worker module that takes longer than this is skipped, so it cannot hold up the whole style. */
const WORKER_MODULE_TIMEOUT_MILLISECONDS = 10_000

const importWithTimeout = async (href: string): Promise<Record<string, unknown>> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            `it took over ${WORKER_MODULE_TIMEOUT_MILLISECONDS / 1000} s; check the URL and that the server answers. Registering the type again retries.`,
          ),
        ),
      WORKER_MODULE_TIMEOUT_MILLISECONDS,
    )
  })

  try {
    return (await Promise.race([import(/* @vite-ignore */ /* webpackIgnore: true */ href), timeout])) as Record<string, unknown>
  } finally {
    clearTimeout(timer)
  }
}

const createHost = (descriptor: WorkerLayerTypeDescriptor): WorkerLayerTypeHost => {
  return {
    TILE_EXTENT,
    classifyRings: rings => classifyRings(rings as never, 500) as unknown as WorkerPoint[][][],
    earcut: (vertices, holeIndices, dimensions) => earcut(vertices as number[], holeIndices as number[] | undefined, dimensions),
    clampReach: pixels => Math.min(Math.max(pixels, 0), descriptor.maximumReachPixels),
    isInsideTile: point => point.x >= 0 && point.x < TILE_EXTENT && point.y >= 0 && point.y < TILE_EXTENT,
  }
}

/** Builds one custom layer's mesh for one tile. */
export interface CustomLayerBuilder {
  addFeature(feature: StyleFeature, state: FeatureState, geometry: Point[][]): void
  finish(): CustomLayerMesh | null
}

export interface CustomLayerBuilderOptions {
  zoom: number
  unitsPerPixel: number
  tile: { x: number; y: number; z: number }
}

const warned = new Set<string>()
const warnOnce = (key: string, message: string, error?: unknown): void => {
  if (warned.has(key)) return

  warned.add(key)
  console.warn(message, ...(error === undefined ? [] : [error]))
}

/** The builder of a custom layer, for its tier. */
export const createCustomLayerBuilder = (layer: CompiledStyleLayer, type: LoadedLayerType, options: CustomLayerBuilderOptions): CustomLayerBuilder => {
  return type.module === null ? new MaterialTierBuilder(layer, type, options) : new GeometryTierBuilder(layer, type, type.module, options)
}

/** Paint values per vertex: colours as 4 normalised bytes, everything else as one float. */
class PaintColumns {
  protected readonly columns: Array<{ name: string; property: StyleLayerPropertyDefinition; values: number[] }>

  constructor(
    protected readonly layer: CompiledStyleLayer,
    type: LoadedLayerType,
  ) {
    this.columns = Object.entries(type.descriptor.paint).map(([name, property]) => ({ name, property, values: [] }))
  }

  /** Repeats the feature's paint values for `count` new vertices. */
  push(feature: StyleFeature, state: FeatureState, zoom: number, count: number): void {
    const evaluation: StyleEvaluation = { zoom, feature, featureState: state }

    for (const { name, property, values } of this.columns) {
      if (property.type === 'color') {
        const [red, green, blue, alpha] = this.layer.evaluateColor(name, evaluation)

        for (let vertex = 0; vertex < count; vertex++) values.push(red, green, blue, alpha)

        continue
      }

      const number = paintNumber(property, this.layer.evaluate<unknown>('paint', name, evaluation))

      for (let vertex = 0; vertex < count; vertex++) values.push(number)
    }
  }

  attributes(): CustomLayerAttribute[] {
    return this.columns.map(({ property, values }, index) =>
      property.type === 'color'
        ? { name: `paint${index}`, array: Uint8Array.from(values), itemSize: 4, normalized: true }
        : { name: `paint${index}`, array: Float32Array.from(values), itemSize: 1, normalized: false },
    )
  }
}

/** A plugin's view of a feature (its state included) as what the style layer evaluates at. */
const pluginEvaluation = (zoom: number, feature: WorkerFeature | undefined): StyleEvaluation => {
  return { zoom, feature: feature as StyleFeature | undefined, featureState: feature?.state as FeatureState | undefined }
}

/** A non-colour paint value as the number its vertex attribute holds: an enum's index, a boolean's 0 or 1. */
const paintNumber = (property: StyleLayerPropertyDefinition, value: unknown): number => {
  if (property.type === 'enum') return Math.max(property.values?.indexOf(String(value)) ?? 0, 0)

  if (property.type === 'boolean') return value === true ? 1 : 0

  return Number(value)
}

/** Reuses the built-in tessellation; the paint properties become vertex attributes. */
class MaterialTierBuilder implements CustomLayerBuilder {
  protected readonly shapes = new ShapeBuilder()
  protected readonly paint: PaintColumns
  protected readonly inputs = new Map<string, string>()

  constructor(
    protected readonly layer: CompiledStyleLayer,
    protected readonly type: LoadedLayerType,
    protected readonly options: CustomLayerBuilderOptions,
  ) {
    this.paint = new PaintColumns(layer, type)
    for (const kind of ['paint', 'layout'] as const) {
      for (const [name, property] of Object.entries(type.descriptor[kind])) {
        if (property.geometryInput !== undefined) this.inputs.set(property.geometryInput, `${kind}\u0000${name}`)
      }
    }

    this.shapes.setColor([255, 255, 255, 255])
  }

  /** A geometry input's value for a feature, or the fallback when no property feeds it. */
  protected input<Value>(input: string, fallback: Value, feature: StyleFeature, state: FeatureState): Value {
    const key = this.inputs.get(input)

    if (key === undefined) return fallback

    const [kind, name] = key.split('\u0000') as ['paint' | 'layout', string]

    return this.layer.evaluate<Value>(kind, name, { zoom: this.options.zoom, feature, featureState: state }) ?? fallback
  }

  addFeature(feature: StyleFeature, state: FeatureState, geometry: Point[][]): void {
    const before = this.shapes.vertexCount
    const geometryKind = this.type.descriptor.geometry

    if (geometryKind === 'fill') this.addFill(feature, geometry)
    else if (geometryKind === 'line') this.addLines(feature, state, geometry)
    else this.addCircles(feature, state, geometry)

    const added = this.shapes.vertexCount - before

    if (added > 0) this.paint.push(feature, state, this.options.zoom, added)
  }

  protected addFill(feature: StyleFeature, geometry: Point[][]): void {
    if (feature.type !== 3) return

    this.shapes.addPolygons(classifyRings(geometry as never, 500) as unknown as Point[][][])
  }

  protected addLines(feature: StyleFeature, state: FeatureState, geometry: Point[][]): void {
    if (feature.type !== 2 && feature.type !== 3) return

    const { unitsPerPixel } = this.options
    const widthPixels = this.input<number>('line-width', 1, feature, state)

    if (!(widthPixels > 0)) return

    const style = {
      width: widthPixels * unitsPerPixel,
      offset: this.input<number>('line-offset', 0, feature, state) * unitsPerPixel,
      cap: this.input<LineCap>('line-cap', 'butt', feature, state),
      join: this.input<LineJoin>('line-join', 'miter', feature, state),
    }

    for (const line of geometry) this.shapes.addLine(line, style)
  }

  protected addCircles(feature: StyleFeature, state: FeatureState, geometry: Point[][]): void {
    if (feature.type !== 1) return

    const radius = this.input<number>('circle-radius', 5, feature, state) * this.options.unitsPerPixel

    if (!(radius > 0)) return

    for (const ring of geometry) for (const point of ring) this.shapes.addCircle(point, radius)
  }

  finish(): CustomLayerMesh | null {
    const mesh = this.shapes.build()

    if (mesh === null || mesh.indices.length === 0) return null

    return {
      layerId: this.layer.id,
      layerType: this.layer.type,
      group: this.layer.group,
      attributes: [{ name: 'position', array: mesh.positions, itemSize: 2, normalized: false }, ...this.paint.attributes()],
      indices: mesh.indices,
    }
  }
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/

/** WebGPU guarantees 8 vertex buffers; each attribute takes one. */
const MAXIMUM_VERTEX_ATTRIBUTES = 8

const ATTRIBUTE_ARRAYS = [Float32Array, Uint8Array, Uint16Array, Int16Array, Uint32Array, Int32Array] as const

/** Why an attribute has no WebGPU vertex format, or null when it has one. */
const attributeProblem = (attribute: { array: unknown; itemSize: number; normalized?: boolean }): string | null => {
  const { array, itemSize, normalized = false } = attribute

  if (!ATTRIBUTE_ARRAYS.some(constructor => array instanceof constructor)) {
    return 'needs a typed array (Float32Array, Uint8Array, Uint16Array, Int16Array, Uint32Array or Int32Array)'
  }

  if (![1, 2, 3, 4].includes(itemSize)) return `needs an itemSize of 1 to 4, not ${itemSize}`

  const bytes = (array as Float32Array).BYTES_PER_ELEMENT

  if (bytes < 4 && itemSize === 3) return 'of 8 or 16 bits needs an itemSize of 1, 2 or 4 (WebGPU has no 3-component format for them); pad it to 4'

  if (normalized && bytes === 4) return 'cannot be normalized with 32-bit values; drop `normalized`, or use 8 or 16 bits'

  if (normalized && itemSize === 1) return 'normalized with 8 or 16 bits needs an itemSize of 2 or 4 (WebGPU has no 1-component format for them); use floats'

  return null
}

/** Runs the plugin's own tessellation from its worker module. */
class GeometryTierBuilder implements CustomLayerBuilder {
  protected readonly builder: WorkerTileBuilder | null = null
  protected readonly view: WorkerStyleLayer
  protected failed = false

  constructor(
    protected readonly layer: CompiledStyleLayer,
    protected readonly type: LoadedLayerType,
    module: WorkerLayerType,
    options: CustomLayerBuilderOptions,
  ) {
    this.view = {
      id: layer.id,
      type: layer.type,
      evaluate: (kind, name, zoom, feature) => layer.evaluate(kind, name, pluginEvaluation(zoom, feature)),
      evaluateColor: (name, zoom, feature, opacity = 1) => layer.evaluateColor(name, pluginEvaluation(zoom, feature), opacity),
      has: (kind, name) => layer.has(kind, name),
    }
    try {
      this.builder = module.createTileBuilder({ layer: this.view, zoom: options.zoom, unitsPerPixel: options.unitsPerPixel, tile: options.tile })
    } catch (error) {
      this.fail('createTileBuilder threw', error)
    }
  }

  protected fail(what: string, error?: unknown): void {
    this.failed = true
    warnOnce(
      `${this.type.descriptor.type}\u0000${what}`,
      `MapStyleSource: layer type "${this.type.descriptor.type}" (layer "${this.layer.id}"): ${what}; fix its worker module. The layer is skipped in this tile.`,
      error,
    )
  }

  addFeature(feature: StyleFeature, state: FeatureState, geometry: Point[][]): void {
    if (this.failed || this.builder === null) return

    const workerFeature: WorkerFeature = {
      type: feature.type as 1 | 2 | 3,
      properties: feature.properties as Record<string, unknown>,
      state,
      ...(feature.id !== undefined ? { id: feature.id as string | number } : {}),
    }

    try {
      this.builder.addFeature(workerFeature, geometry)
    } catch (error) {
      this.fail('addFeature threw', error)
    }
  }

  finish(): CustomLayerMesh | null {
    if (this.failed || this.builder === null) return null

    let geometry

    try {
      geometry = this.builder.finish()
    } catch (error) {
      this.fail('finish threw', error)

      return null
    }

    if (geometry === null || geometry === undefined) return null

    const position = geometry.attributes.position

    if (!(position?.array instanceof Float32Array) || position.itemSize !== 2) {
      this.fail('finish() needs a `position` attribute of 2 floats per vertex (tile units)')

      return null
    }

    const vertexCount = position.array.length / 2
    const attributes = this.copyAttributes(geometry, vertexCount)

    if (attributes === null) return null

    const indices = this.copyIndices(geometry, vertexCount)

    if (indices === null || indices.length === 0) return null

    return { layerId: this.layer.id, layerType: this.layer.type, group: this.layer.group, attributes, indices }
  }

  /** The module's attributes, checked and copied; null (after a warning) when one cannot be drawn. */
  protected copyAttributes(geometry: WorkerLayerGeometry, vertexCount: number): CustomLayerAttribute[] | null {
    const paintNames = Object.keys(this.type.descriptor.paint)
    const attributes: CustomLayerAttribute[] = []
    const entries = Object.entries(geometry.attributes)

    if (entries.length > MAXIMUM_VERTEX_ATTRIBUTES) {
      this.fail(`finish() returned ${entries.length} attributes; at most ${MAXIMUM_VERTEX_ATTRIBUTES} including \`position\` (WebGPU vertex buffers)`)

      return null
    }

    for (const [name, attribute] of entries) {
      const paintIndex = paintNames.indexOf(name)
      const shaderName = paintIndex === -1 ? name : `paint${paintIndex}`
      const problem = attributeFailure(name, paintIndex, attribute, vertexCount)

      if (problem !== null) {
        this.fail(problem)

        return null
      }

      // Copied: the module may reuse its arrays across tiles, or hand views into WebAssembly or shared memory,
      // none of which can be transferred.
      attributes.push({ name: shaderName, array: attribute.array.slice(), itemSize: attribute.itemSize, normalized: attribute.normalized ?? false })
    }

    return attributes
  }

  /** The module's indices, checked and copied; null (after a warning) when one is out of range. */
  protected copyIndices(geometry: WorkerLayerGeometry, vertexCount: number): Uint16Array | Uint32Array | null {
    if (!(geometry.indices instanceof Uint16Array || geometry.indices instanceof Uint32Array)) {
      this.fail('finish() needs `indices` as a Uint16Array or Uint32Array')

      return null
    }

    const indices = geometry.indices.slice()

    for (let index = 0; index < indices.length; index++) {
      if (indices[index]! >= vertexCount) {
        this.fail(`index ${indices[index]} is past the ${vertexCount} vertices`)

        return null
      }
    }

    return indices
  }
}

/** Why a module's attribute cannot be drawn, or null when it can. */
const attributeFailure = (name: string, paintIndex: number, attribute: WorkerLayerGeometry['attributes'][string], vertexCount: number): string | null => {
  if (paintIndex === -1 ? !IDENTIFIER.test(name) || /^paint\d+$/.test(name) : !IDENTIFIER.test(`paint${paintIndex}`)) {
    return `attribute "${name}" is neither a paint property nor a shader identifier (letters, digits, _; not paintN)`
  }

  const problem = attributeProblem(attribute)

  if (problem !== null) return `attribute "${name}" ${problem}`

  if (attribute.array.length !== vertexCount * attribute.itemSize) {
    return `attribute "${name}" has ${attribute.array.length} values for ${vertexCount} vertices of ${attribute.itemSize}`
  }

  return null
}
