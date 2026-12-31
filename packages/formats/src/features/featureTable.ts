import { ShapeTable, type ShapePrecision, type ShapeTableTransferable } from '@earthkit/globe/vector'

import { messageOf } from '../errors.js'
import { runWorker } from '../workerJob.js'
import type { FeatureRequest } from './featureSender.js'
import { PagingSink } from './readFeatures.js'
import { CollectingSink, type FeatureNotes, type FeatureParser } from './sink.js'

/** @internal */
export interface FeatureTableRequest<Options> extends FeatureRequest<Options> {
  precision: ShapePrecision
}

/** The table, or the error's message.
 * @internal */
export interface FeatureTableReply {
  table?: ShapeTableTransferable
  notes?: FeatureNotes
  error?: string
}

/** @internal */
export interface FeatureTableResult extends FeatureNotes {
  data: ShapeTable
}

type Post = (reply: FeatureTableReply, transfer: ArrayBuffer[]) => void

const buildFeatureTable = async <Options>(
  parse: FeatureParser<Options>,
  { file, options, precision }: FeatureTableRequest<Options>,
  { signal, sink = new CollectingSink() }: { signal?: AbortSignal; sink?: CollectingSink } = {},
): Promise<FeatureTableResult> => {
  await parse(file, options, sink, signal)
  signal?.throwIfAborted()
  const data = ShapeTable.fromGeoJson({ type: 'FeatureCollection', features: sink.features as never }, { precision })

  return { data, ...sink.notes() }
}

/**
 * The worker's side: builds the table there and moves its arrays to the page.
 * @internal
 */
export const answerFeatureTable = async <Options>(parse: FeatureParser<Options>, request: FeatureTableRequest<Options>, post: Post): Promise<void> => {
  try {
    const { data, layers, warnings } = await buildFeatureTable(parse, request)

    post({ table: data.toTransferable(), notes: { layers, warnings } }, data.transferables())
  } catch (error) {
    post({ error: messageOf(error) }, [])
  }
}

/** A table read on the page or in a worker.
 * @internal */
export interface FeatureTableRead<Options> {
  parse: FeatureParser<Options>
  request: FeatureTableRequest<Options>
  createWorker: (() => Worker) | null
  /** The format's name, for the worker's errors. */
  label: string
  signal?: AbortSignal
}

/** @internal */
export const readFeatureTable = async <Options>({ parse, request, createWorker, label, signal }: FeatureTableRead<Options>): Promise<FeatureTableResult> => {
  signal?.throwIfAborted()

  if (createWorker === null) {
    const built = await buildFeatureTable(parse, request, { signal, sink: new PagingSink() })

    return built
  }

  const result = await runWorker<FeatureTableReply, FeatureTableResult>(
    createWorker,
    request,
    ({ table, notes, error }, _worker, resolve) => {
      if (table === undefined) throw new Error(error)

      resolve({ data: ShapeTable.fromTransferable(table), ...notes! })
    },
    { signal, label },
  )

  return result
}
