import type { ResourceAnswer, ResourceKind, ResourceRequest } from './worker/types.js'

/**
 * Rewrites a request before it is made: another URL, extra headers (on top of `requestHeaders`). Return nothing to
 * keep it as it is. Runs on the main thread, for the style, TileJSON, tiles, glyphs and sprites.
 * @example
 * ```ts
 * import type { TransformRequest } from '@earthkit/globe/vector'
 *
 * declare const token: string
 *
 * const transformRequest: TransformRequest = (url, kind) => (kind === 'Tile' ? { headers: { Authorization: `Bearer ${token}` } } : undefined)
 * ```
 */
export type TransformRequest = (url: string, kind: ResourceKind) => { url?: string; headers?: Record<string, string> } | undefined | void

/** What a protocol loader receives. */
export interface ProtocolRequest {
  url: string
  kind: ResourceKind
  headers: Record<string, string>
  signal: AbortSignal
}

/**
 * Loads URLs of a custom scheme (`addProtocol('offline', loader)` serves `offline://…`): the response body, or null
 * when there is nothing there (a missing tile). JSON resources (style, TileJSON) are returned as their bytes.
 */
export type ProtocolLoader = (request: ProtocolRequest) => Promise<ArrayBuffer | Uint8Array | null>

/** How requests are rewritten: the `MapStyleOptions` fields that apply to every request. */
export interface RequestRewriting {
  requestHeaders?: Record<string, string>
  transformRequest?: TransformRequest
}

/** A style to load, and what loading it takes. */
export interface StyleLoading {
  baseUrl: string | undefined
  fetchFunction: typeof fetch | undefined
  resolveResource: (request: ResourceRequest) => Promise<ResourceAnswer>
}

/** A scheme as `addProtocol` takes it (`offline`, `offline:` or `offline://`), as protocols are keyed. */
export const protocolName = (scheme: string): string => scheme.replace(/:\/\/$|:$/, '').toLowerCase()

/** Where to load a request from: the rewritten URL and headers, or the bytes a protocol loader answered. */
export const resolveStyleResource = async (
  request: ResourceRequest,
  signal: AbortSignal,
  rewriting: RequestRewriting,
  protocols: ReadonlyMap<string, ProtocolLoader>,
): Promise<ResourceAnswer> => {
  let { url } = request
  let headers = { ...rewriting.requestHeaders, ...request.headers }
  const transformed = rewriting.transformRequest?.(url, request.kind)

  if (transformed) {
    url = transformed.url ?? url
    headers = { ...headers, ...transformed.headers }
  }

  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase()
  const loader = scheme === undefined ? undefined : protocols.get(scheme)

  if (loader !== undefined) {
    const data = await loader({ url, kind: request.kind, headers, signal })

    if (data === null) return { data: null }

    // A copy: the bytes are transferred to the worker, which would empty the loader's own buffer.
    return { data: data instanceof Uint8Array ? data.slice() : new Uint8Array(data.slice(0)) }
  }

  if (scheme !== undefined && !['http', 'https', 'data', 'blob'].includes(scheme)) {
    throw new Error(`MapStyleSource: nothing loads "${scheme}://" URLs (${url}); register a loader with addProtocol('${scheme}', loader).`)
  }

  return { url, headers }
}

/** The style document behind a URL or object, and the base URL its relative URLs resolve against. */
export const loadStyle = async (style: string | object, loading: StyleLoading): Promise<{ style: unknown; baseUrl: string }> => {
  const pageUrl = typeof location === 'undefined' ? undefined : location.href

  if (typeof style !== 'string') {
    const baseUrl = loading.baseUrl ?? pageUrl

    if (baseUrl === undefined) throw new Error('MapStyleSource: pass `baseUrl` with a style object outside a browser page.')

    return { style, baseUrl }
  }

  const url = /^[a-z][a-z0-9+.-]*:/i.test(style) ? style : new URL(style, pageUrl).href
  const answer = await loading.resolveResource({ url, kind: 'Style', headers: {} })

  if ('data' in answer) {
    if (answer.data === null) throw new Error(`MapStyleSource: the protocol loader found no style at ${url}.`)

    return { style: JSON.parse(new TextDecoder().decode(answer.data)), baseUrl: url }
  }

  const { fetchFunction } = loading

  if (fetchFunction === undefined) throw new Error('MapStyleSource: no fetch to load the style with.')

  const response = await fetchFunction(answer.url, { headers: answer.headers })

  if (!response.ok) throw new Error(`MapStyleSource: style ${answer.url} answered ${response.status}.`)

  return { style: await response.json(), baseUrl: url }
}
