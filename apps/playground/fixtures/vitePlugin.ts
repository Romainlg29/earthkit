import type { ServerResponse } from 'node:http'

import type { Plugin } from 'vite'

import { imageryTile } from './png.ts'
import { encodeQuantizedMeshTile, layerJson } from './quantizedMesh.ts'
import { terrariumTile } from './dem.ts'
import { tilesetJson, tilesetTile } from './tileset.ts'
import {
  fixtureBuildingStyle,
  fixtureLabelStyle,
  fixturePatternStyle,
  fixtureReliefStyle,
  fixtureScriptStyle,
  fixtureSprite,
  fixtureStyle,
  vectorTile,
} from './vectorTiles.ts'

const WEB_MERCATOR_HALF_EXTENT_METERS = 20037508.342789244

interface FixtureState {
  liveWaterColor: string | undefined
}

interface FixtureRoute {
  pattern: RegExp
  respond: (match: RegExpExecArray, query: URLSearchParams, response: ServerResponse, state: FixtureState) => void
}

const sendJson = (response: ServerResponse, body: unknown): void => {
  response.setHeader('Content-Type', 'application/json')
  response.end(JSON.stringify(body))
}

const tileCoordinates = (match: RegExpExecArray, firstGroup: number): [number, number, number] => {
  const [z, x, y] = match.slice(firstGroup, firstGroup + 3).map(Number)

  return [z ?? 0, x ?? 0, y ?? 0]
}

/** Terrain (quantized-mesh, with a water mask for the sea fixture), imagery and elevation tiles. */
const TILE_ROUTES: FixtureRoute[] = [
  {
    pattern: /^\/fixtures\/terrain(-water)?\/layer\.json$/,
    respond: (match, query, response) => sendJson(response, layerJson({ water: match[1] !== undefined })),
  },
  {
    pattern: /^\/fixtures\/terrain(-water)?\/(\d+)\/(\d+)\/(\d+)\.terrain$/,
    respond: (match, query, response) => {
      const [z, x, y] = tileCoordinates(match, 2)

      response.setHeader('Content-Type', 'application/vnd.quantized-mesh')
      response.end(Buffer.from(encodeQuantizedMeshTile(z, x, y, { water: match[1] !== undefined })))
    },
  },
  {
    pattern: /^\/fixtures\/imagery\/(\d+)\/(\d+)\/(\d+)\.png$/,
    respond: (match, query, response) => {
      const [z, x, y] = tileCoordinates(match, 1)

      response.setHeader('Content-Type', 'image/png')
      response.end(Buffer.from(imageryTile(z, x, y)))
    },
  },
  {
    // A map service answering `GetMap` in Web Mercator: the imagery tile its bounding box is.
    pattern: /^\/fixtures\/wms$/,
    respond: (match, query, response) => {
      const [west = 0, , east = 0, north = 0] = (query.get('BBOX') ?? '').split(',').map(Number)
      const span = east - west
      const level = Math.round(Math.log2((2 * WEB_MERCATOR_HALF_EXTENT_METERS) / span))

      response.setHeader('Content-Type', 'image/png')
      response.end(
        Buffer.from(
          imageryTile(level, Math.round((west + WEB_MERCATOR_HALF_EXTENT_METERS) / span), Math.round((WEB_MERCATOR_HALF_EXTENT_METERS - north) / span)),
        ),
      )
    },
  },
  {
    // Terrarium elevation: `?plain` the quantized-mesh terrain's heights alone, `?water` the water fixture's.
    pattern: /^\/fixtures\/dem\/(\d+)\/(\d+)\/(\d+)\.png$/,
    respond: (match, query, response) => {
      const [z, x, y] = tileCoordinates(match, 1)

      response.setHeader('Content-Type', 'image/png')
      response.end(Buffer.from(terrariumTile(z, x, y, { hills: !query.has('plain'), water: query.has('water') })))
    },
  },
]

/** The vector map styles: the base one (`?live` for the live tiles), buildings, labels, scripts, relief, patterns. */
const STYLE_ROUTES: FixtureRoute[] = [
  { pattern: /^\/fixtures\/style\.json$/, respond: (match, query, response) => sendJson(response, fixtureStyle({ live: query.has('live') })) },
  { pattern: /^\/fixtures\/style-buildings\.json$/, respond: (match, query, response) => sendJson(response, fixtureBuildingStyle()) },
  {
    // `?effect=neon` makes the town labels name that symbol effect in their metadata.
    pattern: /^\/fixtures\/style-labels\.json$/,
    respond: (match, query, response) => sendJson(response, fixtureLabelStyle({ symbolEffect: query.get('effect') })),
  },
  { pattern: /^\/fixtures\/style-scripts\.json$/, respond: (match, query, response) => sendJson(response, fixtureScriptStyle()) },
  {
    // `?only=hillshade` draws the hillshade alone, on mid-grey.
    pattern: /^\/fixtures\/style-relief\.json$/,
    respond: (match, query, response) => sendJson(response, fixtureReliefStyle({ only: query.get('only') })),
  },
  { pattern: /^\/fixtures\/style-patterns\.json$/, respond: (match, query, response) => sendJson(response, fixturePatternStyle()) },
]

/** The sprite sheet (`@2x` too), the vector tiles and the live vector tiles, whose lakes take the colour set by the app. */
const VECTOR_ROUTES: FixtureRoute[] = [
  {
    pattern: /^\/fixtures\/sprite(@2x)?\.(json|png)$/,
    respond: (match, query, response) => {
      const { json, png } = fixtureSprite(match[1] === undefined ? 1 : 2)

      response.setHeader('Content-Type', match[2] === 'json' ? 'application/json' : 'image/png')
      response.end(match[2] === 'json' ? JSON.stringify(json) : Buffer.from(png))
    },
  },
  {
    // `?value=%23e0457b` sets the colour; empty: the style's blue.
    pattern: /^\/fixtures\/vector-live\/water-color$/,
    respond: (match, query, response, state) => {
      const value = query.get('value')

      state.liveWaterColor = value === null || value === '' ? undefined : value
      sendJson(response, { waterColor: state.liveWaterColor ?? null })
    },
  },
  {
    pattern: /^\/fixtures\/vector-live\/(\d+)\/(\d+)\/(\d+)\.pbf$/,
    respond: (match, query, response, state) => {
      const [z, x, y] = tileCoordinates(match, 1)

      response.setHeader('Content-Type', 'application/x-protobuf')
      response.setHeader('Cache-Control', 'no-store')
      response.end(Buffer.from(vectorTile(z, x, y, state.liveWaterColor)))
    },
  },
  {
    pattern: /^\/fixtures\/vector\/(\d+)\/(\d+)\/(\d+)\.pbf$/,
    respond: (match, query, response) => {
      const [z, x, y] = tileCoordinates(match, 1)

      response.setHeader('Content-Type', 'application/x-protobuf')
      response.end(Buffer.from(vectorTile(z, x, y)))
    },
  },
]

/** The 3D Tiles tileset (tileset.ts). A tile it does not have is a 404. */
const TILESET_ROUTES: FixtureRoute[] = [
  { pattern: /^\/fixtures\/tileset\/tileset\.json$/, respond: (match, query, response) => sendJson(response, tilesetJson()) },
  {
    pattern: /^\/fixtures\/tileset\/([\w-]+)\.glb$/,
    respond: (match, query, response) => {
      const tile = tilesetTile(match[1] ?? '')

      response.setHeader('Content-Type', 'model/gltf-binary')
      response.statusCode = tile === null ? 404 : 200
      response.end(tile === null ? undefined : Buffer.from(tile))
    },
  },
]

const ROUTES = [...TILE_ROUTES, ...STYLE_ROUTES, ...VECTOR_ROUTES, ...TILESET_ROUTES]

/**
 * Serves synthetic terrain, imagery, elevation and a vector map style under /fixtures/, so the playground runs with
 * no network. The routes are the tables above: `/fixtures/terrain/` (and `terrain-water/` with a sea and its water
 * mask), `imagery/`, `dem/`, `vector/` and `vector-live/`, the 3D Tiles tileset `tileset/`, and the styles `style*.json`.
 */
export const fixtureTiles = (): Plugin => {
  const state: FixtureState = { liveWaterColor: undefined }

  return {
    name: 'react-three-earth-fixture-tiles',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const [url = '', queryText = ''] = (request.url ?? '').split('?')

        for (const route of ROUTES) {
          const match = route.pattern.exec(url)

          if (match !== null) {
            route.respond(match, new URLSearchParams(queryText), response, state)

            return
          }
        }

        next()
      })
    },
  }
}
