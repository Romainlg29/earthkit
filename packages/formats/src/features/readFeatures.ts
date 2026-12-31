import type { FeatureCollection, Geometry } from 'geojson'

import type { GeoJsonFeature } from '../validate.js'
import { runWorker } from '../workerJob.js'
import { yieldToPage } from '../yieldToPage.js'
import type { Project } from '../crs/project.js'
import type { FeatureReply, FeatureRequest, ProjectReply, ProjectRequest } from './featureSender.js'
import { CollectingSink, type FeatureNotes, type FeatureParser } from './sink.js'

/** @internal */
export interface FeatureCollectionResult extends FeatureNotes {
  data: FeatureCollection<Geometry | null>
}

/** Work on the page before the browser gets a turn. */
const BUDGET_MILLISECONDS = 4

/** Collects on the page, with a pause after each few milliseconds.
 * @internal */
export class PagingSink extends CollectingSink {
  protected start = performance.now()

  override add(feature: GeoJsonFeature): Promise<void> | undefined {
    void super.add(feature)

    if (performance.now() - this.start < BUDGET_MILLISECONDS) return undefined

    return yieldToPage().then(() => {
      this.start = performance.now()
    })
  }
}

/** A read into objects, on the page or in a worker.
 * @internal */
export interface FeatureRead<Options, Input = Blob> {
  file: Input
  parse: FeatureParser<Options, Input>
  options: Options
  createWorker: (() => Worker) | null
  /** The format's name, for the worker's errors. */
  label: string
  signal?: AbortSignal
  /** Converts the positions the parser asks for. */
  project?: Project
}

/** Answers a worker that asks for positions to be converted.
 * @internal */
export const answerProject = (worker: Worker, project: Project | undefined, { project: xy, system }: ProjectRequest): Promise<void> =>
  project!(xy, system!).then(projected => worker.postMessage({ projected } satisfies ProjectReply, [projected.buffer]))

const resultOf = (features: GeoJsonFeature[], notes: FeatureNotes): FeatureCollectionResult => ({
  data: { type: 'FeatureCollection', features },
  layers: notes.layers,
  warnings: notes.warnings,
})

/**
 * Reads a file into objects, in a worker or, without one, on the page with pauses.
 * @internal
 */
export const readFeatures = async <Options, Input = Blob>(read: FeatureRead<Options, Input>): Promise<FeatureCollectionResult> => {
  const { file, parse, options, createWorker, label, signal, project } = read

  signal?.throwIfAborted()

  if (createWorker === null) {
    const sink = new PagingSink()

    sink.project = project

    await parse(file, options, sink, signal)
    signal?.throwIfAborted()

    return resultOf(sink.features, sink.notes())
  }

  const features: GeoJsonFeature[] = []
  const decoder = new TextDecoder()
  const request: FeatureRequest<Options, Input> = { file, options, projects: project !== undefined }

  // Each message is a task of its own, so the browser can paint between two batches
  return runWorker<FeatureReply, FeatureCollectionResult>(
    createWorker,
    request,
    ({ batch, notes, error, project: xy, system }, worker, resolve, reject) => {
      if (error !== undefined) throw new Error(error)

      if (xy !== undefined) {
        void answerProject(worker, project, { project: xy, system: system! }).catch(reject)

        return
      }

      if (batch === undefined) {
        resolve(resultOf(features, notes!))

        return
      }

      for (const feature of JSON.parse(decoder.decode(batch)) as GeoJsonFeature[]) features.push(feature)

      worker.postMessage(null)
    },
    { signal, label },
  )
}
