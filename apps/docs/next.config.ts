import { createMDX } from 'fumadocs-mdx/next'
import type { NextConfig } from 'next'
import { fileURLToPath } from 'node:url'

// GitHub Pages serves a project site under /<repository>/, and the workflow says which. Locally it is the root.
const basePath = (process.env.BASE_PATH ?? '/').replace(/\/$/, '')

/** The part of webpack's configuration the docs change. */
interface WebpackConfiguration {
  cache: unknown
  plugins: object[]
  resolve: { alias: Record<string, string | false | string[]>; extensionAlias?: Record<string, string[]> }
}

/** What Next.js passes beside webpack's configuration, as far as the docs read it. */
interface WebpackContext {
  dev: boolean
  isServer: boolean
  webpack: { IgnorePlugin: new (options: { resourceRegExp: RegExp }) => object }
}

/** A package's source, so the live examples always run the code in the tree, not a build. */
const library = (path: string) => fileURLToPath(new URL(`../../packages/${path}`, import.meta.url))

/** The plugin packages the examples import, by folder under packages/ (the npm name is @earthkit/<folder>). */
const PLUGINS = [
  { name: 'clouds', react: 'tsx' },
  { name: 'draw', react: 'ts' },
  { name: 'measure', react: 'ts' },
  { name: 'geocoder', react: 'ts' },
  { name: 'compare', react: 'ts' },
  { name: 'tracks', react: 'tsx' },
  { name: 'data-layers', react: 'tsx' },
  { name: 'analysis', react: 'tsx' },
  { name: 'geotiff', react: 'tsx' },
  { name: 'terrain-style', react: 'ts' },
  { name: 'water', react: 'tsx' },
  { name: 'boats', react: 'tsx' },
  { name: 'physics', react: 'tsx' },
  { name: 'scatter', react: 'tsx' },
  { name: 'weather', react: 'ts' },
  { name: 'postprocessing', react: 'tsx' },
  { name: 'stars', react: 'tsx' },
  { name: 'moon', react: 'tsx' },
  { name: 'controls', react: 'ts' },
]

/** Subpath entry points of the plugin packages, by folder under packages/. */
const PLUGIN_SUBPATHS: Record<string, Record<string, string>> = {
  water: { physics: 'physics.ts', nodes: 'nodes.ts' },
  formats: {
    geojson: 'geojson.ts',
    'geojson-table': 'geojson-table.ts',
    csv: 'csv.ts',
    'csv-table': 'csv-table.ts',
    gpx: 'gpx.ts',
    'gpx-table': 'gpx-table.ts',
    kml: 'kml.ts',
    'kml-table': 'kml-table.ts',
    flatgeobuf: 'flatgeobuf.ts',
    'flatgeobuf-table': 'flatgeobuf-table.ts',
    shapefile: 'shapefile.ts',
    'shapefile-table': 'shapefile-table.ts',
    geoparquet: 'geoparquet.ts',
    'geoparquet-table': 'geoparquet-table.ts',
  },
  draw: { geometry: 'geometry/index.ts' },
  boats: { hull: 'hull/index.ts' },
  physics: { rapier: 'rapier.ts' },
  scatter: { placement: 'placement/index.ts', grass: 'grass/index.ts' },
}

const config: NextConfig = {
  output: 'export',
  // Only `out` is published: the server's code runs once, to write the pages
  experimental: { serverMinification: false },
  outputFileTracingExcludes: { '*': ['**/*'] },
  basePath,
  // Every page is a folder with an index.html, which any static host serves
  trailingSlash: true,
  images: { unoptimized: true },
  // `pnpm typecheck` covers the site (CI runs it on every pull request), so the build does not check it again
  typescript: { ignoreBuildErrors: true },
  // A second mount would create a second WebGPU device for every example
  reactStrictMode: false,
  env: {
    NEXT_PUBLIC_BASE_PATH: basePath,
    NEXT_PUBLIC_REPOSITORY_URL: process.env.REPOSITORY_URL ?? 'https://github.com/Romainlg29/earthkit',
  },
  // webpack, not Turbopack: the libraries' source imports './Earth.js' for './Earth.ts', which only webpack's
  // extensionAlias maps (Turbopack has no equivalent yet)
  webpack: (webpackConfig: WebpackConfiguration, { dev, isServer, webpack }: WebpackContext) => {
    // Writing the cache takes 12 s and 1.4 GB, and CI does not keep it
    if (!dev) webpackConfig.cache = false

    webpackConfig.resolve.extensionAlias = { '.js': ['.ts', '.tsx', '.js'] }
    webpackConfig.resolve.alias = {
      ...webpackConfig.resolve.alias,
      '@earthkit/globe/react$': library('react-three-earth/src/react/index.tsx'),
      '@earthkit/globe$': library('react-three-earth/src/index.ts'),
      '@earthkit/globe/nodes$': library('react-three-earth/src/nodes.ts'),
      '@earthkit/globe/rendering$': library('react-three-earth/src/rendering.ts'),
      '@earthkit/globe/plugin$': library('react-three-earth/src/plugin.ts'),
      '@earthkit/globe/atmosphere$': library('react-three-earth/src/atmosphere/index.ts'),
      '@earthkit/globe/tiles$': library('react-three-earth/src/tiles/index.ts'),
      '@earthkit/globe/vector$': library('react-three-earth/src/vector/index.ts'),
      '@earthkit/globe/geodesy$': library('react-three-earth/src/geodesy.ts'),
      '@earthkit/globe/query$': library('react-three-earth/src/query/index.ts'),
      '@earthkit/baked-atmosphere$': library('baked-atmosphere/src/index.ts'),
      '@earthkit/weather/effects/react$': library('weather/src/effects/react.tsx'),
      '@earthkit/weather/effects$': library('weather/src/effects/index.ts'),
      ...Object.fromEntries(
        Object.entries(PLUGIN_SUBPATHS).flatMap(([name, subpaths]) =>
          Object.entries(subpaths).map(([subpath, file]) => [`@earthkit/${name}/${subpath}$`, library(`${name}/src/${file}`)]),
        ),
      ),
      ...Object.fromEntries(
        PLUGINS.flatMap(({ name, react }) => [
          [`@earthkit/${name}/react$`, library(`${name}/src/react/index.${react}`)],
          [`@earthkit/${name}$`, library(`${name}/src/index.ts`)],
        ]),
      ),
    }

    // The globes run in the browser only, so the server's build leaves out their libraries. "Cannot find module 'three'" (or
    // '@earthkit/globe') means a server component imports one: load it with `dynamic(…, { ssr: false })`
    if (isServer) {
      webpackConfig.plugins.push(new webpack.IgnorePlugin({ resourceRegExp: /^(?:@earthkit|@react-three|@dimforge|three)(?:\/|$)/ }))
    }

    // With `outputFileTracingExcludes`: no list of the files a Node server would need
    webpackConfig.plugins = webpackConfig.plugins.filter(plugin => plugin.constructor.name !== 'TraceEntryPointsPlugin')

    return webpackConfig
  },
}

export default createMDX()(config)
