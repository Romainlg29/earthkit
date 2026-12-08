import { createMDX } from 'fumadocs-mdx/next'
import type { NextConfig } from 'next'
import { fileURLToPath } from 'node:url'

// GitHub Pages serves a project site under /<repository>/, and the workflow says which. Locally it is the root.
const basePath = (process.env.BASE_PATH ?? '/').replace(/\/$/, '')

/** A package's source, so the live examples always run the code in the tree, not a build. */
const library = (path: string) => fileURLToPath(new URL(`../../packages/${path}`, import.meta.url))

/** The plugin packages the examples import, by folder under packages/ (the npm name is @earthkit/<folder>). */
const PLUGINS = [
  { name: 'clouds', react: 'tsx' },
  { name: 'draw', react: 'ts' },
  { name: 'measure', react: 'ts' },
  { name: 'geocoder', react: 'ts' },
  { name: 'compare', react: 'ts' },
  { name: 'terrain-style', react: 'ts' },
  { name: 'water', react: 'tsx' },
  { name: 'boats', react: 'tsx' },
  { name: 'scatter', react: 'tsx' },
  { name: 'weather', react: 'ts' },
  { name: 'postprocessing', react: 'tsx' },
  { name: 'controls', react: 'ts' },
]

const config: NextConfig = {
  output: 'export',
  basePath,
  // Every page is a folder with an index.html, which any static host serves
  trailingSlash: true,
  images: { unoptimized: true },
  // A second mount would create a second WebGPU device for every example
  reactStrictMode: false,
  env: {
    NEXT_PUBLIC_BASE_PATH: basePath,
    NEXT_PUBLIC_REPOSITORY_URL: process.env.REPOSITORY_URL ?? 'https://github.com/Romainlg29/earthkit',
  },
  // webpack, not Turbopack: the libraries' source imports './Earth.js' for './Earth.ts', which only webpack's
  // extensionAlias maps (Turbopack has no equivalent yet)
  webpack: webpackConfig => {
    webpackConfig.resolve.extensionAlias = { '.js': ['.ts', '.tsx', '.js'] }
    webpackConfig.resolve.alias = {
      ...webpackConfig.resolve.alias,
      '@earthkit/globe/react$': library('react-three-earth/src/react/index.tsx'),
      '@earthkit/globe$': library('react-three-earth/src/index.ts'),
      '@earthkit/weather/effects/react$': library('weather/src/effects/react.tsx'),
      '@earthkit/weather/effects$': library('weather/src/effects/index.ts'),
      ...Object.fromEntries(
        PLUGINS.flatMap(({ name, react }) => [
          [`@earthkit/${name}/react$`, library(`${name}/src/react/index.${react}`)],
          [`@earthkit/${name}$`, library(`${name}/src/index.ts`)],
        ]),
      ),
    }
    return webpackConfig
  },
}

export default createMDX()(config)
