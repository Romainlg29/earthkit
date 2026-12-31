import type { Project } from '../crs/project.js'
import type { GeoJsonFeature } from '../validate.js'

/** Where a parser puts what it reads.
 * @internal */
export interface FeatureSink {
  /** Await what it returns, when it returns something: the page or the other thread is catching up. */
  add(feature: GeoJsonFeature): Promise<void> | undefined
  /** Counts something left out or changed; one warning per key says how many. */
  warn(key: string, message: (count: number) => string): void
  layer(name: string): void
  /** Asks the app's `projection`, on the page, when it gave one. */
  readonly project?: Project
}

/** A format's reader, the same on the page and in a worker.
 * @internal */
export type FeatureParser<Options, Input = Blob> = (file: Input, options: Options, sink: FeatureSink, signal?: AbortSignal) => Promise<void>

/** @internal */
export interface FeatureNotes {
  layers: string[]
  warnings: string[]
}

/** @internal */
export abstract class NotingSink implements FeatureSink {
  protected readonly layers = new Set<string>()
  protected readonly counts = new Map<string, { count: number; message: (count: number) => string }>()

  project?: Project

  abstract add(feature: GeoJsonFeature): Promise<void> | undefined

  warn(key: string, message: (count: number) => string): void {
    const entry = this.counts.get(key)

    if (entry === undefined) this.counts.set(key, { count: 1, message })
    else entry.count++
  }

  layer(name: string): void {
    this.layers.add(name)
  }

  notes(): FeatureNotes {
    return { layers: [...this.layers], warnings: Array.from(this.counts.values(), ({ count, message }) => message(count)) }
  }
}

/** Keeps the features as they come.
 * @internal */
export class CollectingSink extends NotingSink {
  readonly features: GeoJsonFeature[] = []

  add(feature: GeoJsonFeature): Promise<void> | undefined {
    if (feature.geometry === null) {
      this.warn('no-geometry', count => `${count} ${count === 1 ? 'feature has' : 'features have'} no geometry and will not show on the map.`)
    }

    this.features.push(feature)

    return undefined
  }
}
