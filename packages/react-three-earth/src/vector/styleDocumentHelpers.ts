import { mapCommandGeoJsonData, mapStyleGeoJsonData } from './featureTransfer.js'
import { dataIdentity, EditedTable } from './shapes/editedTable.js'
import { ShapeTable } from './ShapeTable.js'
import { APPLICABLE_COMMANDS, applyStyleCommand, copyStyleDocument, IGNORED_COMMANDS, type StyleDocument } from './worker/styleDocument.js'
import type { ManagedStyleLayer, ManagedStyleSource } from './mapStyleTypes.js'
import type { StyleCommand } from './worker/types.js'

export const clone = <Value>(value: Value): Value => {
  // A JSON round trip drops undefined and function values; `structuredClone` would throw on a function
  // oxlint-disable-next-line unicorn/prefer-structured-clone
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as Value)
}

/**
 * A copy of a source object, keeping its GeoJSON `data` by reference (it can be large, and is treated as immutable).
 * An edited table changes in place, so the copy takes its own changes.
 */
export const cloneSource = (source: object): object => {
  const { data, ...rest } = source as { data?: unknown }

  if (data === undefined) return clone(rest)

  return { ...clone(rest), data: data instanceof EditedTable ? data.fork() : data }
}

/** A copy of a source as the app reads it: an edited table is GeoJSON, built only if `data` is read. */
export const readableSource = (source: object): object => {
  const copy = cloneSource(source) as { data?: unknown }
  const { data } = copy

  if (data instanceof EditedTable) Object.defineProperty(copy, 'data', { get: () => data.toGeoJson(), enumerable: true, configurable: true })

  return copy
}

/** `cloneDocument` with every source readable by the app. */
export const readableDocument = (document: StyleDocument): StyleDocument => {
  const sources = Object.fromEntries(Object.entries(document.sources).map(([sourceId, source]) => [sourceId, readableSource(source as object)]))

  return { ...clone({ ...document, sources: {} }), sources } as StyleDocument
}

/**
 * A copy of a style document, keeping its GeoJSON sources' `data` by reference: copying a large source's features
 * on every read (the earth reads the style's root on each change) took 100 ms and more for 100,000 features.
 */
export const cloneDocument = (document: StyleDocument): StyleDocument => {
  const sources = Object.fromEntries(Object.entries(document.sources).map(([sourceId, source]) => [sourceId, cloneSource(source as object)]))

  return { ...clone({ ...document, sources: {} }), sources } as StyleDocument
}

export const sameValue = (left: unknown, right: unknown): boolean => {
  return left === right || JSON.stringify(left) === JSON.stringify(right)
}

/** Root properties MapLibre's style diff sets with commands the renderer skips (`IGNORED_COMMANDS`). */
const ROOT_PROPERTIES = ['center', 'centerAltitude', 'zoom', 'bearing', 'pitch', 'roll', 'transition', 'light', 'terrain', 'sky', 'projection'] as const

/** Stands each table in a style, edited or not, for a token of its identity, and puts it back in the commands. */
class TableTokens {
  protected readonly tokens = new Map<unknown, number>()
  protected readonly tables: unknown[] = []

  hide(document: StyleDocument): unknown {
    return mapStyleGeoJsonData(document, data => {
      const identity = dataIdentity(data)

      // Plain GeoJSON is compared deeply, unless it is what an edited table of the other document read as
      if (!(data instanceof ShapeTable) && !(data instanceof EditedTable) && !this.tokens.has(identity)) return data

      let token = this.tokens.get(identity)

      if (token === undefined) {
        token = this.tables.push(data) - 1
        this.tokens.set(identity, token)
      }

      return { [TABLE_TOKEN]: token }
    })
  }

  restore(commands: StyleCommand[]): StyleCommand[] {
    return mapCommandGeoJsonData(commands, data => {
      const token = (data as { [TABLE_TOKEN]?: number } | null)?.[TABLE_TOKEN]

      return token === undefined ? data : this.tables[token]
    })
  }
}

const TABLE_TOKEN = '__earthkitShapeTableIdentity__'

/**
 * The commands that turn `current` into `target` (MapLibre's `diffStyles`), or null when one of them cannot be applied
 * and the style has to be reloaded instead.
 */
export const styleDiffCommands = (
  current: StyleDocument,
  target: StyleDocument,
  diffStyles: (before: never, after: never) => unknown[],
): StyleCommand[] | null => {
  // MapLibre's diff compares deeply, every element of a table's arrays: tables are compared by identity instead.
  const tables = new TableTokens()
  const all = diffStyles(tables.hide(current) as never, tables.hide(target) as never) as Array<{ command: string; args: unknown[] }>
  const relevant = all.filter(command => !IGNORED_COMMANDS.has(command.command))

  if (!relevant.every(command => APPLICABLE_COMMANDS.has(command.command))) return null

  const commands = tables.restore(relevant as StyleCommand[])
  // Applied to a copy first: if one does not apply, reload instead of stopping halfway.
  const scratch = copyStyleDocument(current)

  try {
    for (const command of commands) applyStyleCommand(scratch, command)
  } catch {
    return null
  }

  return commands
}

/** Copies into `document` what MapLibre's diff leaves out: layer `metadata` and the root properties it skips. */
export const takeUndiffedValues = (document: StyleDocument, target: StyleDocument): void => {
  // MapLibre's diff ignores `metadata`, which the renderer reads too (symbol effects): take the new values.
  const targetLayers = new Map(target.layers.map(layer => [layer.id, layer]))

  for (const layer of document.layers) {
    const metadata = targetLayers.get(layer.id)?.metadata

    if (metadata === undefined) delete layer.metadata
    else layer.metadata = clone(metadata)
  }

  // The diff's root commands draw nothing (`IGNORED_COMMANDS`), but `getStyle` and the earth read the new values.
  for (const key of ROOT_PROPERTIES) {
    if (target[key] === undefined) delete document[key]
    else document[key] = clone(target[key])
  }
}

/** Puts the managed sources into `next`, and the managed layers missing from it back where they were relative to `beforeId`. */
export const restoreManagedParts = (
  next: StyleDocument,
  current: StyleDocument,
  managedSources: Iterable<ManagedStyleSource>,
  managedLayers: Iterable<ManagedStyleLayer>,
): StyleDocument => {
  for (const { id } of managedSources) if (current.sources[id] !== undefined) next.sources[id] = current.sources[id]!

  for (const { id, beforeId } of managedLayers) {
    const layer = current.layers.find(existing => existing.id === id)

    if (layer === undefined || next.layers.some(existing => existing.id === id)) continue

    if (layer.source !== undefined && next.sources[layer.source] === undefined && current.sources[layer.source] !== undefined) {
      next.sources[layer.source] = current.sources[layer.source]!
    }

    const position = beforeId === undefined ? -1 : next.layers.findIndex(existing => existing.id === beforeId)

    next.layers.splice(position === -1 ? next.layers.length : position, 0, layer)
  }

  return next
}

/** Throws an error that states the fix when `feature` cannot be addressed in `document` (any feature before it loaded). */
export const checkFeatureIdentifier = (
  document: StyleDocument | null,
  feature: { source: string; sourceLayer?: string; id?: string | number },
  method: string,
  needsId: boolean,
): void => {
  if (needsId && (feature.id === undefined || feature.id === null || feature.id === '')) {
    throw new Error(`MapStyleSource.${method}: the feature needs an \`id\`. Vector tiles without ids need \`promoteId\` on their source.`)
  }

  if (document === null) return

  const source = document.sources[feature.source]

  if (source === undefined) {
    throw new Error(`MapStyleSource.${method}: there is no source "${feature.source}" in the style; use a source id from getStyle().sources.`)
  }

  if (source.type === 'vector' && feature.sourceLayer === undefined) {
    throw new Error(`MapStyleSource.${method}: source "${feature.source}" is a vector source; pass \`sourceLayer\` too.`)
  }
}
