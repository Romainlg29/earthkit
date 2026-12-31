import type { FeatureCollection, Geometry } from 'geojson'

import type { GeoJsonFeature } from '../validate.js'
import { runWorker } from '../workerJob.js'
import { yieldToPage } from '../yieldToPage.js'
import type { FeatureReply, FeatureRequest } from './featureSender.js'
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
export interface FeatureRead<Options> {
  file: Blob
  parse: FeatureParser<Options>
  options: Options
  createWorker: (() => Worker) | null
  /** The format's name, for the worker's errors. */
  label: string
  signal?: AbortSignal
}

const resultOf = (features: GeoJsonFeature[], notes: FeatureNotes): FeatureCollectionResult => ({
  data: { type: 'FeatureCollection', features },
  layers: notes.layers,
  warnings: notes.warnings,
})

/**
 * Reads a file into objects, in a worker or, without one, on the page with pauses.
 * @internal
 */
export const readFeatures = async <Options>({ file, parse, options, createWorker, label, signal }: FeatureRead<Options>): Promise<FeatureCollectionResult> => {
  signal?.throwIfAborted()

  if (createWorker === null) {
    const sink = new PagingSink()

    await parse(file, options, sink, signal)
    signal?.throwIfAborted()

    return resultOf(sink.features, sink.notes())
  }

  const features: GeoJsonFeature[] = []
  const decoder = new TextDecoder()
  const request: FeatureRequest<Options> = { file, options }

  // Each message is a task of its own, so the browser can paint between two batches
  return runWorker<FeatureReply, FeatureCollectionResult>(
    createWorker,
    request,
    ({ batch, notes, error }, worker, resolve) => {
      if (error !== undefined) throw new Error(error)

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
