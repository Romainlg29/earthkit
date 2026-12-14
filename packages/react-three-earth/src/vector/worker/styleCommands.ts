import { GeoJsonTileSource } from './geoJsonSource.js'
import type { ProcessorState } from './processorState.js'
import type { RawTileCache } from './rawTileCache.js'
import { applyStyleCommand, type StyleDocument } from './styleDocument.js'
import { compileStyleLayer, type CompiledStyleLayer, type StyleLayerSpecification } from './styleLayers.js'
import type { StyleSources } from './styleSources.js'
import type { SourceArea, StyleCommand } from './types.js'

/** What one `applyCommands` call gathers while it applies its commands in order. */
export interface CommandBatch {
  /** The compiled layers after the commands so far; becomes `ProcessorState.layers` once all are applied. */
  layers: CompiledStyleLayer[]
  /** Sources whose tiles must be processed again. */
  rebuilt: Set<string>
  sourceLoads: Array<Promise<void>>
  errors: string[]
  areas: SourceArea[]
}

/**
 * The live `global-state` values compiled expressions read, from the style's `state` defaults and the values set at
 * runtime over them.
 */
export class GlobalState {
  /**
   * The values, mutated in place, never replaced: MapLibre's expressions hold this object and read its own keys, so it
   * stays a plain object, written with `Reflect`.
   */
  readonly values: Record<string, unknown> = {}
  /** Values set at runtime with `setGlobalStateProperty`, over the style's `state` defaults. */
  readonly overrides = new Map<string, unknown>()

  /** Sets a value at runtime; `undefined` returns it to the style's default (applied by `refresh`). */
  setOverride(name: string, value: unknown): void {
    if (value === undefined) this.overrides.delete(name)
    else this.overrides.set(name, value)
  }

  /** Recomputes the values in place from the style's defaults and the overrides; returns the names whose value changed. */
  refresh(defaults: NonNullable<StyleDocument['state']>): Set<string> {
    const names = new Set([...Object.keys(this.values), ...Object.keys(defaults), ...this.overrides.keys()])
    const changed = new Set<string>()

    for (const name of names) {
      const value = this.overrides.has(name) ? this.overrides.get(name) : defaults[name]?.default

      if (JSON.stringify(value) === JSON.stringify(this.values[name])) continue

      changed.add(name)
      if (value === undefined) Reflect.deleteProperty(this.values, name)
      else Reflect.set(this.values, name, value)
    }

    return changed
  }
}

/** What style commands change besides the document: the processor's sources, raw tiles and global state. */
export interface CommandContext {
  state: ProcessorState
  sources: StyleSources
  rawTiles: RawTileCache
  globalState: GlobalState
}

/** Per source, its layers in order with their groups: a change means the source's buckets are stale. */
export const layerOrderBySource = (layers: readonly CompiledStyleLayer[]): Map<string, string> => {
  const order = new Map<string, string>()

  for (const layer of layers) {
    if (layer.source === undefined || layer.type === 'background') continue

    order.set(layer.source, `${order.get(layer.source) ?? ''}${layer.id}\u0000${layer.group}\u0000`)
  }

  return order
}

/** Adds to `rebuilt` the sources whose layer order or groups differ between the two. */
export const addReorderedSources = (before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>, rebuilt: Set<string>): void => {
  for (const source of new Set([...before.keys(), ...after.keys()])) if (before.get(source) !== after.get(source)) rebuilt.add(source)
}

/** Recomputes the global state and rebuilds the sources of layers that read a changed name. */
const refreshGlobalState = ({ state, globalState }: CommandContext, batch: CommandBatch): void => {
  const changed = globalState.refresh(state.document.state ?? {})

  if (changed.size === 0) return

  for (const layer of batch.layers) {
    if (layer.source !== undefined && layer.type !== 'background' && layer.readsGlobalState(changed)) batch.rebuilt.add(layer.source)
  }
}

/** The layer a command changes, as it was before the command; undefined for a new layer. */
const layerBefore = (document: StyleDocument, command: StyleCommand) => {
  const layerId = command.command !== 'addLayer' && typeof command.args[0] === 'string' ? command.args[0] : null

  return layerId === null ? undefined : document.layers.find(layer => layer.id === layerId)
}

/** Compiles a layer that was added or changed again; a failing expression skips the layer, as at load. */
const recompileLayer = (context: CommandContext, id: string, batch: CommandBatch, previous: { source?: string } | undefined): void => {
  const { document, layerTypes } = context.state
  const position = document.layers.findIndex(layer => layer.id === id)
  const next = document.layers[position]! as StyleLayerSpecification
  const existing = batch.layers.findIndex(layer => layer.id === id)

  if (existing !== -1) batch.layers.splice(existing, 1)

  const compiled = compileStyleLayer(next, position, context.globalState.values, { onError: message => batch.errors.push(message), customTypes: layerTypes })

  if (compiled !== null) batch.layers.push(compiled)

  if (previous?.source !== undefined) batch.rebuilt.add(previous.source)

  if (next.source !== undefined) batch.rebuilt.add(next.source)
}

const removeLayer = (layerId: string, batch: CommandBatch, previous: { source?: string } | undefined): void => {
  const existing = batch.layers.findIndex(layer => layer.id === layerId)

  if (existing !== -1) batch.layers.splice(existing, 1)

  if (previous?.source !== undefined) batch.rebuilt.add(previous.source)
}

/** A source removed or replaced loads again (in `applyCommands`) when a layer reads it. */
const forgetSource = ({ state, rawTiles }: CommandContext, sourceId: string, batch: CommandBatch): void => {
  state.fetchers.delete(sourceId)
  rawTiles.dropSource(sourceId)
  batch.rebuilt.add(sourceId)
}

type GeoJsonCommand = Extract<StyleCommand, { command: 'setGeoJSONSourceData' | 'updateGeoJSONSourceData' | 'setGeoJSONSourceHiddenFeatures' }>

/** Changes a loaded GeoJSON source's data; the areas it changed are rebuilt once the change is cut. */
const changeGeoJson = ({ state, rawTiles }: CommandContext, command: GeoJsonCommand, batch: CommandBatch): void => {
  const [sourceId] = command.args
  const provider = state.fetchers.get(sourceId)

  // Not loaded yet: it loads from the document, which holds the new data, when a layer reads it
  if (!(provider instanceof GeoJsonTileSource)) return

  rawTiles.dropSource(sourceId)
  const change =
    command.command === 'setGeoJSONSourceData'
      ? provider.setData(command.args[1])
      : command.command === 'updateGeoJSONSourceData'
        ? provider.updateData(command.args[1])
        : provider.setHiddenFeatures(command.args[1])

  batch.sourceLoads.push(
    change.then(
      ({ rectangles, marginTiles }) => void batch.areas.push({ sourceId, rectangles, marginTiles }),
      (error: unknown) => {
        const message = `MapStyleSource: the data of source "${sourceId}" did not change, it keeps the previous data. ${(error as Error).message}`

        console.warn(message)
        batch.errors.push(message)
      },
    ),
  )
}

/** Loads an added source now when a layer already reads it. */
const addSource = ({ sources }: CommandContext, sourceId: string, batch: CommandBatch): void => {
  if (batch.layers.some(layer => layer.source === sourceId)) batch.sourceLoads.push(sources.load(sourceId, batch.errors))
}

type LayerCommand = Extract<
  StyleCommand,
  { command: 'setPaintProperty' | 'setLayoutProperty' | 'setFilter' | 'setLayerZoomRange' | 'addLayer' | 'removeLayer' | 'moveLayer' }
>

const LAYER_COMMANDS: ReadonlySet<StyleCommand['command']> = new Set<LayerCommand['command']>([
  'setPaintProperty',
  'setLayoutProperty',
  'setFilter',
  'setLayerZoomRange',
  'addLayer',
  'removeLayer',
  'moveLayer',
])

const isLayerCommand = (command: StyleCommand): command is LayerCommand => LAYER_COMMANDS.has(command.command)

const applyLayerCommand = (context: CommandContext, command: LayerCommand, batch: CommandBatch, previous: { source?: string } | undefined): void => {
  switch (command.command) {
    case 'setPaintProperty':
    case 'setLayoutProperty':
    case 'setFilter':
    case 'setLayerZoomRange':
      recompileLayer(context, command.args[0], batch, previous)
      break
    case 'addLayer':
      recompileLayer(context, (command.args[0] as StyleLayerSpecification).id, batch, previous)
      break
    case 'removeLayer':
      removeLayer(command.args[0], batch, previous)
      break
    case 'moveLayer':
      break // the order comparison in applyCommands rebuilds what moved
  }
}

const applySourceOrStateCommand = (context: CommandContext, command: Exclude<StyleCommand, LayerCommand>, batch: CommandBatch): void => {
  switch (command.command) {
    case 'addSource':
      addSource(context, command.args[0], batch)
      break
    case 'removeSource':
    case 'setSource':
      forgetSource(context, command.args[0], batch)
      break
    case 'setGeoJSONSourceData':
    case 'updateGeoJSONSourceData':
    case 'setGeoJSONSourceHiddenFeatures':
      changeGeoJson(context, command, batch)
      break
    case 'setGlobalState':
      refreshGlobalState(context, batch)
      break
    case 'setGlobalStateProperty':
      context.globalState.setOverride(command.args[0], command.args[1])
      refreshGlobalState(context, batch)
      break
  }
}

/** Applies one style command (the main thread validated it) to the document, and records what it changes in `batch`. */
export const applyCommand = (context: CommandContext, command: StyleCommand, batch: CommandBatch): void => {
  const previous = layerBefore(context.state.document, command)

  applyStyleCommand(context.state.document, command)
  if (isLayerCommand(command)) applyLayerCommand(context, command, batch, previous)
  else applySourceOrStateCommand(context, command, batch)
}
