import type { GeographicTuple } from '@earthkit/globe'

import type { GeocoderService, GeocoderResult, GeocoderReverseOptions, GeocoderSearchOptions } from '../types.js'
import { asString, boundsParameter, buildUrl, featuresOf, fetchJson, joinDescription, pointOf, toBounds, type HttpProviderOptions } from './http.js'

/**
 * The options of a `PhotonProvider`.
 *
 * @example
 * ```ts
 * import { type PhotonProviderOptions } from '@earthkit/geocoder'
 * const options: PhotonProviderOptions = { url: 'https://photon.komoot.io' }
 * ```
 */
export interface PhotonProviderOptions extends HttpProviderOptions {
  /** Whether search as you type may call it. Default: true (Photon is built for it). */
  autocomplete?: boolean
}

/**
 * Photon (komoot's OpenStreetMap geocoder, built for search as you type): the public server at
 * `https://photon.komoot.io` for fair use, or your own. Its languages are those the server was built with
 * (the public one: English, German, French and the local names).
 *
 * @example
 * ```ts
 * import { Geocoder, PhotonProvider } from '@earthkit/geocoder'
 * const geocoder = new Geocoder({ provider: new PhotonProvider({ url: 'https://photon.komoot.io' }) })
 * ```
 */
export class PhotonProvider implements GeocoderService {
  readonly name: string
  readonly autocomplete: boolean
  protected readonly options: PhotonProviderOptions

  constructor(options: PhotonProviderOptions) {
    this.options = options
    this.name = options.name ?? 'photon'
    this.autocomplete = options.autocomplete ?? true
  }

  async search(query: string, { signal, limit, language, proximity, bounds }: GeocoderSearchOptions): Promise<GeocoderResult[]> {
    const json = await this.fetch(
      // The service's query parameters are `q` and `lat`: computed keys, as the names are too short for the lint rule.
      buildUrl(this.options.url, 'api', {
        ['q']: query,
        limit,
        lang: photonLanguage(language),
        lon: proximity?.[0],
        ['lat']: proximity?.[1],
        bbox: boundsParameter(bounds),
        ...this.options.parameters,
      }),
      signal,
    )

    return featuresOf(this.name, json).flatMap(feature => this.toResult(feature))
  }

  async reverse([longitudeDegrees, latitudeDegrees]: GeographicTuple, { signal, limit, language }: GeocoderReverseOptions): Promise<GeocoderResult[]> {
    const json = await this.fetch(
      buildUrl(this.options.url, 'reverse', {
        lon: longitudeDegrees,
        // The service's parameter is `lat`: a computed key, as the name is too short for the lint rule.
        ['lat']: latitudeDegrees,
        limit,
        lang: photonLanguage(language),
        ...this.options.parameters,
      }),
      signal,
    )

    return featuresOf(this.name, json).flatMap(feature => this.toResult(feature))
  }

  protected fetch(url: string, signal: AbortSignal | undefined): Promise<unknown> {
    return fetchJson(this.name, url, { fetch: this.options.fetch, headers: this.options.headers, signal })
  }

  protected toResult(feature: Record<string, unknown>): GeocoderResult[] {
    const point = pointOf(feature)
    const properties = (feature.properties ?? {}) as Record<string, unknown>

    if (point === null) return []

    const street = asString(properties.street)
    const houseNumber = asString(properties.housenumber)
    const address = street === null ? null : houseNumber === null ? street : `${houseNumber} ${street}`
    const name = asString(properties.name) ?? address ?? asString(properties.city) ?? ''
    // `extent` is west, north, east, south.
    const extent = Array.isArray(properties.extent) ? properties.extent : []
    const osmType = asString(properties.osm_type)
    const osmId = asString(properties.osm_id)

    return [
      {
        id: `${this.name}:${osmType ?? ''}${osmId ?? `${point[0]},${point[1]}`}`,
        name,
        description: joinDescription(name, [
          name === address ? null : address,
          properties.postcode,
          properties.city,
          properties.county,
          properties.state,
          properties.country,
        ]),
        position: [point[0], point[1]],
        bounds: toBounds(extent[0], extent[3], extent[2], extent[1]),
        category: asString(properties.osm_value) ?? asString(properties.type),
        provider: this.name,
        raw: feature,
      },
    ]
  }
}

/**
 * The language Photon takes: the primary subtag only (`'fr-CH'` → `'fr'`). A server answers 400 for a language it was
 * not built with (the public one: `en`, `de`, `fr`), so pick one it has in the geocoder's `language`.
 */
const photonLanguage = (language: string | undefined): string | undefined => {
  if (language === undefined || language === '') return undefined

  return language.split(/[-_]/)[0]?.toLowerCase()
}
