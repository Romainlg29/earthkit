import type { GeographicTuple } from '@earthkit/globe'

import type { GeocoderService, GeocoderResult, GeocoderReverseOptions, GeocoderSearchOptions } from '../types.js'
import { asNumber, asString, buildUrl, fetchJson, isRecord, joinDescription, languageParameter, toBounds, type HttpProviderOptions } from './http.js'

/**
 * The options of a `NominatimProvider`.
 *
 * @example
 * ```ts
 * import { type NominatimProviderOptions } from '@earthkit/geocoder'
 * const options: NominatimProviderOptions = { url: 'https://nominatim.openstreetmap.org', email: 'you@example.com' }
 * ```
 */
export interface NominatimProviderOptions extends HttpProviderOptions {
  /**
   * Whether search as you type may call it. Default: false, as the public server's usage policy forbids
   * autocomplete (https://operations.osmfoundation.org/policies/nominatim/); set true for your own server.
   */
  autocomplete?: boolean
  /** Your email, sent as `email` so the operator can reach you about heavy use, as the public server asks. */
  email?: string
  /** Keep to these countries, ISO 3166-1 alpha-2 codes (`['fr', 'ch']`). */
  countryCodes?: readonly string[]
}

/**
 * Nominatim (OpenStreetMap's geocoder): the public server at `https://nominatim.openstreetmap.org`, or your own.
 * The public server allows at most one request a second and no search as you type, which is why `autocomplete`
 * is false by default: the geocoder asks it only when the user presses Enter.
 *
 * @example
 * ```ts
 * import { Geocoder, NominatimProvider } from '@earthkit/geocoder'
 * const geocoder = new Geocoder({ provider: new NominatimProvider({ url: 'https://nominatim.openstreetmap.org' }) })
 * ```
 */
export class NominatimProvider implements GeocoderService {
  readonly name: string
  readonly autocomplete: boolean
  protected readonly options: NominatimProviderOptions

  constructor(options: NominatimProviderOptions) {
    this.options = options
    this.name = options.name ?? 'nominatim'
    this.autocomplete = options.autocomplete ?? false
  }

  async search(query: string, { signal, limit, language, proximity, bounds }: GeocoderSearchOptions): Promise<GeocoderResult[]> {
    const { url, email, countryCodes, parameters } = this.options
    // Nominatim has no proximity bias: a box around the view only ranks places inside it first (`bounded=0`).
    const viewbox =
      bounds ??
      (proximity === null || proximity === undefined
        ? null
        : { westDegrees: proximity[0] - 1, southDegrees: proximity[1] - 1, eastDegrees: proximity[0] + 1, northDegrees: proximity[1] + 1 })
    const json = await this.fetch(
      // The service's search parameter is `q`: a computed key, as the name is too short for the lint rule.
      buildUrl(url, 'search', {
        ['q']: query,
        format: 'jsonv2',
        limit,
        addressdetails: 1,
        'accept-language': languageParameter(language),
        countrycodes: countryCodes === undefined || countryCodes.length === 0 ? undefined : countryCodes.join(','),
        viewbox: viewbox === null ? undefined : `${viewbox.westDegrees},${viewbox.northDegrees},${viewbox.eastDegrees},${viewbox.southDegrees}`,
        bounded: bounds === null || bounds === undefined ? undefined : 1,
        email,
        ...parameters,
      }),
      signal,
    )

    return Array.isArray(json) ? json.flatMap(item => this.toResult(item)) : []
  }

  async reverse([longitudeDegrees, latitudeDegrees]: GeographicTuple, { signal, language, zoom }: GeocoderReverseOptions): Promise<GeocoderResult[]> {
    const { url, email, parameters } = this.options
    const json = await this.fetch(
      buildUrl(url, 'reverse', {
        // The service's parameter is `lat`: a computed key, as for `q`.
        ['lat']: latitudeDegrees,
        lon: longitudeDegrees,
        format: 'jsonv2',
        addressdetails: 1,
        zoom: zoom === undefined ? undefined : Math.max(3, Math.min(18, Math.round(zoom))),
        'accept-language': languageParameter(language),
        email,
        ...parameters,
      }),
      signal,
    )

    // Nothing there (the sea): `{ "error": "Unable to geocode" }`.
    return this.toResult(json)
  }

  protected fetch(url: string, signal: AbortSignal | undefined): Promise<unknown> {
    return fetchJson(this.name, url, { fetch: this.options.fetch, headers: this.options.headers, signal })
  }

  /** A Nominatim place as a result: none when it has no position. */
  protected toResult(item: unknown): GeocoderResult[] {
    if (!isRecord(item)) return []

    const longitudeDegrees = asNumber(item.lon)
    const latitudeDegrees = asNumber(item.lat)

    if (longitudeDegrees === null || latitudeDegrees === null) return []

    const displayName = asString(item.display_name) ?? ''
    const parts = displayName.split(', ')
    // An address has an empty `name`: its number and road name it, not the number alone.
    const address = isRecord(item.address) ? item.address : {}
    const { road, houseNumber, street } = streetOf(address)
    const name = asString(item.name) ?? street ?? parts[0] ?? ''
    // `boundingbox` is south, north, west, east, as strings.
    const box = Array.isArray(item.boundingbox) ? item.boundingbox : []

    return [
      {
        id: `${this.name}:${identityOf(item, displayName)}`,
        name,
        description: joinDescription(name, street === name && houseNumber !== null ? parts.filter(part => part !== houseNumber && part !== road) : parts),
        position: [longitudeDegrees, latitudeDegrees],
        bounds: toBounds(box[2], box[0], box[3], box[1]),
        category: asString(item.addresstype) ?? asString(item.type),
        provider: this.name,
        raw: item,
      },
    ]
  }
}

/** The road of an address with its house number: `12 Rue de Rivoli`, or the road alone. */
const streetOf = (address: Record<string, unknown>): { road: string | null; houseNumber: string | null; street: string | null } => {
  const road = asString(address.road) ?? asString(address.pedestrian)
  const houseNumber = asString(address.house_number)
  const street = road === null ? null : houseNumber === null ? road : `${houseNumber} ${road}`

  return { road, houseNumber, street }
}

/** The OSM object's `type/id`, else its `place_id`, else the display name. */
const identityOf = (item: Record<string, unknown>, displayName: string): string => {
  const osmType = asString(item.osm_type)
  const osmId = asString(item.osm_id)

  return osmType !== null && osmId !== null ? `${osmType}/${osmId}` : (asString(item.place_id) ?? displayName)
}
