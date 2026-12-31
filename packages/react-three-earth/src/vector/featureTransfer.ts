import { EditedTable } from './shapes/editedTable.js'
import { isPosted, toPostedData } from './shapes/sourceData.js'
import type { StyleCommand } from './worker/types.js'

/**
 * Large GeoJSON sent to the vector tile worker in pieces: one structured clone of a whole 100 000 feature collection
 * holds the main thread for most of 100 ms, the same work spread over several tasks does not. The style command keeps
 * the collection without its features and this key naming the transfer; the features go first, in `features`
 * messages, and the worker puts them back before it applies the command.
 */
export const TRANSFERRED_FEATURES_KEY = '__earthkitTransferredFeatures__'

/** Collections with more features than this are sent in pieces (sized by how long they take to copy). */
export const FEATURES_PER_PIECE = 4096

/** The features of one collection, to send before the commands that name them. */
export interface FeatureTransfer {
  transfer: number
  features: readonly unknown[]
}

type DataMapper = (data: unknown) => unknown

/** A GeoJSON `data` value with a large `features` array, as a transferred stand-in; anything else as it is. */
const standIn = (value: unknown, transfers: FeatureTransfer[], nextTransfer: () => number): unknown => {
  // A table's typed arrays copy fast: it goes whole.
  const data = toPostedData(value)

  // Its changed features are objects, which take as long to copy as a collection's
  if (value instanceof EditedTable) {
    const posted = data as { edits: object }

    return { ...posted, edits: standIn(posted.edits, transfers, nextTransfer) }
  }

  if (data !== value) return data

  if (typeof data !== 'object' || data === null) return data

  const features = (data as { features?: unknown }).features

  if (!Array.isArray(features) || features.length <= FEATURES_PER_PIECE) return data

  const transfer = nextTransfer()

  transfers.push({ transfer, features })

  return { ...data, features: [], [TRANSFERRED_FEATURES_KEY]: transfer }
}

/** The commands with every GeoJSON `data` mapped (a copy where one changed; the caller's objects stay as they are). */
export const mapCommandGeoJsonData = (commands: readonly StyleCommand[], map: DataMapper): StyleCommand[] => {
  const mapped = commands.map(command => mapCommandData(command, map))

  return mapped.every((command, index) => command === commands[index]) ? (commands as StyleCommand[]) : mapped
}

const mapCommandData = (command: StyleCommand, map: DataMapper): StyleCommand => {
  if (command.command === 'setGeoJSONSourceData') {
    const data = map(command.args[1])

    return data === command.args[1] ? command : { command: command.command, args: [command.args[0], data as never] }
  }

  if (command.command === 'addSource' || command.command === 'setSource') {
    const source = mapSourceData(command.args[1], map)

    return source === command.args[1] ? command : { command: command.command, args: [command.args[0], source as object] }
  }

  return command
}

/** The style document with every GeoJSON source's `data` mapped (a copy where one changed). */
export const mapStyleGeoJsonData = (style: unknown, map: DataMapper): unknown => {
  const sources = (style as { sources?: Record<string, unknown> } | null)?.sources

  if (typeof sources !== 'object' || sources === null) return style

  const changed = new Map<string, unknown>()

  for (const [id, source] of Object.entries(sources)) {
    const next = mapSourceData(source, map)

    if (next !== source) changed.set(id, next)
  }

  return changed.size === 0 ? style : { ...(style as object), sources: { ...sources, ...Object.fromEntries(changed) } }
}

const mapSourceData = (source: unknown, map: DataMapper): unknown => {
  if (typeof source !== 'object' || source === null || (source as { type?: unknown }).type !== 'geojson') return source

  const data = (source as { data?: unknown }).data
  const next = map(data)

  return next === data ? source : { ...source, data: next }
}

/** Main thread: the commands with their large collections as stand-ins, and the features to send first. */
export const splitLargeCollections = <Value>(
  value: Value,
  mapValue: (value: Value, map: DataMapper) => Value,
  nextTransfer: () => number,
): { value: Value; transfers: FeatureTransfer[] } => {
  const transfers: FeatureTransfer[] = []
  const mapped = mapValue(value, data => standIn(data, transfers, nextTransfer))

  return { value: mapped, transfers }
}

/** Worker: puts the received features back into a stand-in (and forgets them); anything else as it is. */
export const restoreTransferredFeatures = (data: unknown, received: Map<number, unknown[][]>): unknown => {
  // Asked of tables only: a collection may have a member of that name. The changes hold their features the same way
  const edits: unknown = isPosted(data) ? data.edits : undefined

  if (edits !== undefined) {
    const restored = restoreTransferredFeatures(edits, received)

    return restored === edits ? data : { ...(data as object), edits: restored }
  }

  if (typeof data !== 'object' || data === null || typeof (data as Record<string, unknown>)[TRANSFERRED_FEATURES_KEY] !== 'number') return data

  const { [TRANSFERRED_FEATURES_KEY]: transfer, ...collection } = data as Record<string, unknown>
  const pieces = received.get(transfer as number) ?? []

  received.delete(transfer as number)

  return { ...collection, features: pieces.flat() }
}
