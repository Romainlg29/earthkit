import type { GeoJSON } from 'geojson'

import { EditedTable } from '../shapes/editedTable.js'
import { editedTableOf, shapeTableOf, toGeoJsonData } from '../shapes/sourceData.js'
import { applyGeoJsonDiff, toFeatures } from './geoJsonData.js'
import type { StyleCommand } from './types.js'

/** The parts of a style layer the style API reads and edits. */
export interface StyleDocumentLayer {
  id: string
  type: string
  source?: string
  'source-layer'?: string
  minzoom?: number
  maxzoom?: number
  filter?: unknown
  layout?: Record<string, unknown>
  paint?: Record<string, unknown>
  [key: string]: unknown
}

/** A MapLibre style document (version 8), as far as the style API edits it. */
export interface StyleDocument {
  version?: number
  sources: Record<string, { type: string; [key: string]: unknown }>
  layers: StyleDocumentLayer[]
  glyphs?: string
  sprite?: unknown
  state?: Record<string, { default?: unknown }>
  [key: string]: unknown
}

/**
 * A copy whose `layers` array, layers and `sources` map can be edited without touching the original.
 *
 * @internal
 */
export const copyStyleDocument = (style: unknown): StyleDocument => {
  const document = style as Partial<StyleDocument> | null

  if (typeof document !== 'object' || document === null || !Array.isArray(document.layers)) {
    throw new Error('MapStyleSource: the style must be a MapLibre style document (version 8) with a `layers` array.')
  }

  return { ...document, layers: document.layers.map(layer => ({ ...layer })), sources: { ...document.sources } } as StyleDocument
}

const findLayer = (document: StyleDocument, layerId: string, command: string): number => {
  const position = document.layers.findIndex(layer => layer.id === layerId)

  if (position === -1) {
    throw new Error(`MapStyleSource.${command}: there is no layer "${layerId}". Add it first with addLayer, or check the id against getLayerIds().`)
  }

  return position
}

/** Sets or (for `undefined`) deletes a key, on a copy. */
const withValue = <Target extends object>(object: Target | undefined, name: string, value: unknown): Target => {
  const copy = { ...object } as Record<string, unknown>

  if (value === undefined) delete copy[name]
  else copy[name] = value

  return copy as Target
}

/**
 * Applies one command to a style document in place, after checking it can apply: an unknown layer or source, a
 * duplicate id or a source still in use throws an error that states the fix, and leaves the document unchanged.
 * Expressions are not checked here: the worker compiles them, and reports those that fail.
 * Runtime `global-state` values (`setGlobalStateProperty`) are not part of the document: nothing changes.
 *
 * @internal
 */
export const applyStyleCommand = (document: StyleDocument, command: StyleCommand): void => {
  const handler = Object.hasOwn(COMMAND_HANDLERS, command.command) ? COMMAND_HANDLERS[command.command] : undefined

  if (handler === undefined) {
    const unknown: { command: string } = command

    throw new Error(`MapStyleSource: unknown style command "${unknown.command}".`)
  }

  ;(handler as (document: StyleDocument, command: StyleCommand) => void)(document, command)
}

type CommandOf<Name extends StyleCommand['command']> = Extract<StyleCommand, { command: Name }>

const setLayerProperty = (document: StyleDocument, command: CommandOf<'setPaintProperty' | 'setLayoutProperty'>): void => {
  const [layerId, name, value] = command.args
  const position = findLayer(document, layerId, command.command)
  const kind = command.command === 'setPaintProperty' ? 'paint' : 'layout'
  const layer = document.layers[position]!

  document.layers[position] = { ...layer, [kind]: withValue(layer[kind], name, value) }
}

const setLayerZoomRange = (document: StyleDocument, command: CommandOf<'setLayerZoomRange'>): void => {
  const [layerId, minimumZoom, maximumZoom] = command.args
  const position = findLayer(document, layerId, command.command)

  if (minimumZoom !== undefined && maximumZoom !== undefined && minimumZoom > maximumZoom) {
    throw new Error(`MapStyleSource.setLayerZoomRange: the minimum zoom (${minimumZoom}) is above the maximum (${maximumZoom}) for "${layerId}".`)
  }

  document.layers[position] = withValue(withValue(document.layers[position]!, 'minzoom', minimumZoom), 'maxzoom', maximumZoom)
}

const addLayer = (document: StyleDocument, command: CommandOf<'addLayer'>): void => {
  const { layers } = document
  const [specification, beforeId] = command.args
  const layer = specification as StyleDocumentLayer

  if (typeof layer !== 'object' || layer === null || typeof layer.id !== 'string' || typeof layer.type !== 'string') {
    throw new Error('MapStyleSource.addLayer: a layer needs a string `id` and `type`, as in a MapLibre style.')
  }

  if (layers.some(existing => existing.id === layer.id)) {
    throw new Error(`MapStyleSource.addLayer: a layer "${layer.id}" already exists. Pick another id, or removeLayer it first.`)
  }

  if (layer.type !== 'background' && (layer.source === undefined || document.sources[layer.source] === undefined)) {
    throw new Error(
      `MapStyleSource.addLayer: layer "${layer.id}" reads source "${String(layer.source)}", which the style does not have. Add it first with addSource.`,
    )
  }

  const position = beforeId === undefined ? layers.length : findLayer(document, beforeId, command.command)

  layers.splice(position, 0, { ...layer })
}

const moveLayer = (document: StyleDocument, command: CommandOf<'moveLayer'>): void => {
  const { layers } = document
  const [layerId, beforeId] = command.args
  const position = findLayer(document, layerId, command.command)

  if (beforeId !== undefined) findLayer(document, beforeId, command.command)

  const [moved] = layers.splice(position, 1)

  layers.splice(beforeId === undefined ? layers.length : layers.findIndex(layer => layer.id === beforeId), 0, moved!)
}

const addSource = (document: StyleDocument, command: CommandOf<'addSource'>): void => {
  const [sourceId, source] = command.args

  if (document.sources[sourceId] !== undefined) {
    throw new Error(`MapStyleSource.addSource: a source "${sourceId}" already exists. Pick another id, or removeSource it first.`)
  }

  if (typeof source !== 'object' || source === null || typeof (source as { type?: unknown }).type !== 'string') {
    throw new Error(
      `MapStyleSource.addSource: source "${sourceId}" needs a \`type\` ('vector' for vector tiles, 'geojson' for GeoJSON), as in a MapLibre style.`,
    )
  }

  document.sources[sourceId] = ownData(source) as StyleDocument['sources'][string]
}

/** A source with edited data of its own: the same command also reaches other documents, which change theirs. */
const ownData = (source: unknown): unknown => {
  const data = (source as { data?: unknown }).data

  return data instanceof EditedTable ? { ...(source as object), data: data.fork() } : source
}

const removeSource = (document: StyleDocument, command: CommandOf<'removeSource'>): void => {
  const [sourceId] = command.args

  if (document.sources[sourceId] === undefined) {
    throw new Error(`MapStyleSource.removeSource: there is no source "${sourceId}"; check the id against getStyle().sources.`)
  }

  const users = document.layers.filter(layer => layer.source === sourceId).map(layer => layer.id)

  if (users.length > 0) {
    throw new Error(`MapStyleSource.removeSource: layers ${users.map(id => `"${id}"`).join(', ')} still read source "${sourceId}"; removeLayer them first.`)
  }

  delete document.sources[sourceId]
}

const updateGeoJsonSourceData = (document: StyleDocument, command: CommandOf<'updateGeoJSONSourceData'>): void => {
  const [sourceId, diff] = command.args
  const source = findGeoJsonSource(document, sourceId, 'updateGeoJsonSourceData')

  if (typeof source.data === 'string') {
    throw new Error(
      `MapStyleSource.updateGeoJsonSourceData: source "${sourceId}" loads its data from a URL, which only the worker holds. Fetch the GeoJSON in the app and pass it with setGeoJsonSourceData, then update it by id.`,
    )
  }

  const promoteId = typeof source.promoteId === 'string' ? source.promoteId : undefined
  const table = shapeTableOf(source.data)
  const edited = editedTableOf(source.data) ?? (table === null ? null : new EditedTable(table, promoteId))

  // A table is kept, with its changes beside it
  if (edited !== null) {
    edited.apply(diff, sourceId)
    document.sources[sourceId] = { ...source, data: edited as never }

    return
  }

  const { features } = applyGeoJsonDiff(toFeatures(toGeoJsonData(source.data) as GeoJSON | undefined), diff, promoteId, sourceId)

  document.sources[sourceId] = { ...source, data: { type: 'FeatureCollection', features } }
}

const setSource = (document: StyleDocument, command: CommandOf<'setSource'>): void => {
  const [sourceId, source] = command.args

  if (typeof source !== 'object' || source === null || typeof (source as { type?: unknown }).type !== 'string') {
    throw new Error(`MapStyleSource.setSource: source "${sourceId}" needs a \`type\` ('vector' or 'geojson'), as in a MapLibre style.`)
  }

  document.sources[sourceId] = ownData(source) as StyleDocument['sources'][string]
}

/** One handler per style command; runtime `global-state` values (`setGlobalStateProperty`) change nothing here. */
const COMMAND_HANDLERS: { readonly [Name in StyleCommand['command']]: (document: StyleDocument, command: CommandOf<Name>) => void } = {
  setPaintProperty: setLayerProperty,
  setLayoutProperty: setLayerProperty,
  setFilter: (document, command) => {
    const [layerId, filter] = command.args
    const position = findLayer(document, layerId, command.command)

    document.layers[position] = withValue(document.layers[position]!, 'filter', filter === null ? undefined : filter)
  },
  setLayerZoomRange,
  addLayer,
  removeLayer: (document, command) => {
    document.layers.splice(findLayer(document, command.args[0], command.command), 1)
  },
  moveLayer,
  addSource,
  removeSource,
  setGeoJSONSourceData: (document, command) => {
    const [sourceId, data] = command.args
    const source = findGeoJsonSource(document, sourceId, 'setGeoJsonSourceData')

    document.sources[sourceId] = ownData({ ...source, data }) as StyleDocument['sources'][string]
  },
  updateGeoJSONSourceData: updateGeoJsonSourceData,
  setGeoJSONSourceHiddenFeatures: (document, command) => {
    const [sourceId, ids] = command.args
    const { hiddenFeatureIds: _previous, ...source } = findGeoJsonSource(document, sourceId, 'setGeoJsonSourceHiddenFeatures')

    document.sources[sourceId] = ids.length === 0 ? source : { ...source, hiddenFeatureIds: [...ids] }
  },
  setSource,
  setGlobalState: (document, command) => {
    document.state = command.args[0]
  },
  setGlobalStateProperty: () => {},
}

const findGeoJsonSource = (document: StyleDocument, sourceId: string, method: string): StyleDocument['sources'][string] => {
  const source = document.sources[sourceId]

  if (source === undefined) throw new Error(`MapStyleSource.${method}: there is no source "${sourceId}"; add it first (addSource or a GeoJsonSource).`)

  if (source.type !== 'geojson') throw new Error(`MapStyleSource.${method}: source "${sourceId}" is a ${source.type} source; only geojson sources take data.`)

  return source
}

/** Style commands the renderer can apply in place; any other difference reloads the style. */
export const APPLICABLE_COMMANDS: ReadonlySet<string> = new Set<StyleCommand['command']>([
  'setPaintProperty',
  'setLayoutProperty',
  'setFilter',
  'setLayerZoomRange',
  'addLayer',
  'removeLayer',
  'moveLayer',
  'addSource',
  'removeSource',
  'setGeoJSONSourceData',
  'setGlobalState',
])

/**
 * Style `diff` commands that change nothing the renderer draws (camera, transitions, and root properties the
 * earth reads from the style itself, `readStyleRoot`): skipped rather than reloading the style.
 */
export const IGNORED_COMMANDS: ReadonlySet<string> = new Set([
  'setCenter',
  'setCenterAltitude',
  'setZoom',
  'setBearing',
  'setPitch',
  'setRoll',
  'setTransition',
  'setLight',
  'setTerrain',
  'setSky',
  'setProjection',
])
