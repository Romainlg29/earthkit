import type { GeographicTuple } from '@earthkit/globe'

import type { GeocoderResult, GeocoderReverseOptions, GeocoderSearchOptions, GeocoderService } from '../types.js'
import { featuresOf, fetchJson, type HttpProviderOptions } from './http.js'

/**
 * What the bundled providers share: their options, name and requests. To write one of your own, implement
 * `GeocoderService` with `buildUrl` and `fetchJson`.
 *
 * @internal
 */
export abstract class HttpProvider<Options extends HttpProviderOptions> implements GeocoderService {
  readonly name: string

  constructor(
    protected readonly options: Options,
    defaultName: string,
    /** Whether search as you type may call it. */
    readonly autocomplete: boolean,
  ) {
    this.name = options.name ?? defaultName
  }

  abstract search(query: string, options: GeocoderSearchOptions): Promise<GeocoderResult[]>

  abstract reverse(position: GeographicTuple, options: GeocoderReverseOptions): Promise<GeocoderResult[]>

  /** One place of an answer as a result: none when it has no position. */
  protected abstract toResult(feature: Record<string, unknown>): GeocoderResult[]

  protected fetch(url: string, signal: AbortSignal | undefined): Promise<unknown> {
    return fetchJson(this.name, url, { fetch: this.options.fetch, headers: this.options.headers, signal })
  }

  /** The places of an answer that is a GeoJSON FeatureCollection. */
  protected async fetchFeatures(url: string, signal: AbortSignal | undefined): Promise<GeocoderResult[]> {
    const features = featuresOf(this.name, await this.fetch(url, signal))

    return features.flatMap(feature => this.toResult(feature))
  }
}
