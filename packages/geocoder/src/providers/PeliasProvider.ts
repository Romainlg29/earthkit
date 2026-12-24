import type { GeographicTuple } from '@earthkit/globe'

import type { GeocoderResult, GeocoderReverseOptions, GeocoderSearchOptions } from '../types.js'
import { asString, buildUrl, joinDescription, languageParameter, pointOf, toBounds, type HttpProviderOptions } from './http.js'
import { HttpProvider } from './HttpProvider.js'

/**
 * The options of a `PeliasProvider`.
 *
 * @example
 * ```ts
 * import { type PeliasProviderOptions } from '@earthkit/geocoder'
 * const options: PeliasProviderOptions = { url: 'https://api.geocode.earth/v1', apiKey: 'YOUR_KEY' }
 * ```
 */
export interface PeliasProviderOptions extends HttpProviderOptions {
  /** Sent as `api_key`, for hosted Pelias services (geocode.earth, openrouteservice). */
  apiKey?: string
  /** Whether search as you type may call it (through its `/autocomplete` endpoint). Default: true. */
  autocomplete?: boolean
}

/**
 * Pelias: geocode.earth (`url: 'https://api.geocode.earth/v1'`), openrouteservice
 * (`'https://api.openrouteservice.org/geocode'`) or your own. Search as you type uses its `/autocomplete` endpoint,
 * a submitted search its `/search`.
 *
 * @example
 * ```ts
 * import { Geocoder, PeliasProvider } from '@earthkit/geocoder'
 * const geocoder = new Geocoder({ provider: new PeliasProvider({ url: 'https://api.geocode.earth/v1', apiKey: 'YOUR_KEY' }) })
 * ```
 */
export class PeliasProvider extends HttpProvider<PeliasProviderOptions> {
  constructor(options: PeliasProviderOptions) {
    super(options, 'pelias', options.autocomplete ?? true)
  }

  async search(query: string, { signal, limit, autocomplete, language, proximity, bounds }: GeocoderSearchOptions): Promise<GeocoderResult[]> {
    const results = await this.fetchFeatures(
      buildUrl(this.options.url, autocomplete ? 'autocomplete' : 'search', {
        text: query,
        size: limit,
        lang: languageParameter(language),
        'focus.point.lon': proximity?.[0],
        'focus.point.lat': proximity?.[1],
        'boundary.rect.min_lon': bounds?.westDegrees,
        'boundary.rect.min_lat': bounds?.southDegrees,
        'boundary.rect.max_lon': bounds?.eastDegrees,
        'boundary.rect.max_lat': bounds?.northDegrees,
        api_key: this.options.apiKey,
        ...this.options.parameters,
      }),
      signal,
    )

    // `/autocomplete` ignores `size` and returns up to 10.
    return results.slice(0, limit)
  }

  reverse([longitudeDegrees, latitudeDegrees]: GeographicTuple, { signal, limit, language }: GeocoderReverseOptions): Promise<GeocoderResult[]> {
    return this.fetchFeatures(
      buildUrl(this.options.url, 'reverse', {
        'point.lon': longitudeDegrees,
        'point.lat': latitudeDegrees,
        size: limit,
        lang: languageParameter(language),
        api_key: this.options.apiKey,
        ...this.options.parameters,
      }),
      signal,
    )
  }

  protected toResult(feature: Record<string, unknown>): GeocoderResult[] {
    const point = pointOf(feature)

    if (point === null) return []

    const properties = (feature.properties ?? {}) as Record<string, unknown>
    const name = asString(properties.name) ?? asString(properties.label) ?? ''
    const bbox = Array.isArray(feature.bbox) ? feature.bbox : []

    return [
      {
        id: `${this.name}:${asString(properties.gid) ?? asString(properties.id) ?? `${point[0]},${point[1]}`}`,
        name,
        description: joinDescription(name, [properties.locality, properties.region, properties.country]),
        position: [point[0], point[1]],
        bounds: toBounds(bbox[0], bbox[1], bbox[2], bbox[3]),
        category: asString(properties.layer),
        provider: this.name,
        raw: feature,
      },
    ]
  }
}
