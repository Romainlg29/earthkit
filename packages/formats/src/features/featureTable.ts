import { ShapeTable, type ShapePrecision, type ShapeTableTransferable } from '@earthkit/globe/vector'

import { messageOf } from '../errors.js'
import { runWorker } from '../workerJob.js'
import type { Project } from '../crs/project.js'
import { ProjectionPort, type FeatureRequest, type ProjectReply, type ProjectRequest } from './featureSender.js'
import { answerProject, PagingSink } from './readFeatures.js'
import { CollectingSink, type FeatureNotes, type FeatureParser } from './sink.js'

/** @internal */
export interface FeatureTableRequest<Options, Input = Blob> extends FeatureRequest<Options, Input> {
  precision: ShapePrecision
}

/** The table, or the error's message.
 * @internal */
export interface FeatureTableReply extends Partial<ProjectRequest> {
  table?: ShapeTableTransferable
  notes?: FeatureNotes
  error?: string
}

/** @internal */
export interface FeatureTableResult extends FeatureNotes {
  data: ShapeTable
}

type Post = (reply: FeatureTableReply, transfer: ArrayBuffer[]) => void

const buildFeatureTable = async <Options, Input>(
  parse: FeatureParser<Options, Input>,
  { file, options, precision }: FeatureTableRequest<Options, Input>,
  { signal, sink = new CollectingSink() }: { signal?: AbortSignal; sink?: CollectingSink } = {},
): Promise<FeatureTableResult> => {
  await parse(file, options, sink, signal)
  signal?.throwIfAborted()
  const data = ShapeTable.fromGeoJson({ type: 'FeatureCollection', features: sink.features as never }, { precision })

  return { data, ...sink.notes() }
}

/**
 * The worker's side: builds the table there and moves its arrays to the page. With a `port`, the app's projection answers.
 * @internal
 */
export const answerFeatureTable = async <Options, Input = Blob>(
  parse: FeatureParser<Options, Input>,
  request: FeatureTableRequest<Options, Input>,
  post: Post,
  port?: ProjectionPort,
): Promise<void> => {
  try {
    const sink = new CollectingSink()

    if (request.projects === true) sink.project = port?.project

    const { data, layers, warnings } = await buildFeatureTable(parse, request, { sink })

    post({ table: data.toTransferable(), notes: { layers, warnings } }, data.transferables())
  } catch (error) {
    post({ error: messageOf(error) }, [])
  }
}

/** A table worker whose parser can ask the page to convert positions.
 * @internal */
export const createTableSender = <Options, Input = Blob>(
  parse: FeatureParser<Options, Input>,
  post: Post,
): ((message: FeatureTableRequest<Options, Input> | ProjectReply) => void) => {
  const port = new ProjectionPort(post)

  return message => {
    if ('projected' in message) port.answer(message)
    else void answerFeatureTable(parse, message, post, port)
  }
}

/** A table read on the page or in a worker.
 * @internal */
export interface FeatureTableRead<Options, Input = Blob> {
  parse: FeatureParser<Options, Input>
  request: FeatureTableRequest<Options, Input>
  createWorker: (() => Worker) | null
  /** The format's name, for the worker's errors. */
  label: string
  signal?: AbortSignal
  /** Converts the positions the parser asks for. */
  project?: Project
}

/** @internal */
export const readFeatureTable = async <Options, Input = Blob>(read: FeatureTableRead<Options, Input>): Promise<FeatureTableResult> => {
  const { parse, request, createWorker, label, signal, project } = read

  signal?.throwIfAborted()

  if (createWorker === null) {
    const sink = new PagingSink()

    sink.project = project

    const built = await buildFeatureTable(parse, request, { signal, sink })

    return built
  }

  const result = await runWorker<FeatureTableReply, FeatureTableResult>(
    createWorker,
    { ...request, projects: project !== undefined },
    ({ table, notes, error, project: xy, system }, worker, resolve, reject) => {
      if (xy !== undefined) {
        void answerProject(worker, project, { project: xy, system: system! }).catch(reject)

        return
      }

      if (table === undefined) throw new Error(error)

      resolve({ data: ShapeTable.fromTransferable(table), ...notes! })
    },
    { signal, label },
  )

  return result
}
