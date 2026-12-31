'use client'

import dynamic from 'next/dynamic'
import type { ComponentType, FC } from 'react'

const Loading = () => <div className="example-fallback">Starting…</div>

// Browser only: three/webgpu has nothing to render on the server
const load = (module: () => Promise<{ default: ComponentType }>): ComponentType => dynamic(module, { ssr: false, loading: Loading })

/** Every live example, by its file name in examples/. */
const EXAMPLES = {
  'first-globe': load(() => import('@/examples/first-globe')),
  'city-buildings': load(() => import('@/examples/city-buildings')),
  'city-at-night': load(() => import('@/examples/city-at-night')),
  anchors: load(() => import('@/examples/anchors')),
  tileset: load(() => import('@/examples/tileset')),
  'fast-loading': load(() => import('@/examples/fast-loading')),
  'draw-shapes': load(() => import('@/examples/draw-shapes')),
  'measure-distances': load(() => import('@/examples/measure-distances')),
  'search-places': load(() => import('@/examples/search-places')),
  'swipe-compare': load(() => import('@/examples/swipe-compare')),
  'stylised-terrain': load(() => import('@/examples/stylised-terrain')),
  'moving-aircraft': load(() => import('@/examples/moving-aircraft')),
  'arcs-and-columns': load(() => import('@/examples/arcs-and-columns')),
  'wind-particles': load(() => import('@/examples/wind-particles')),
  viewshed: load(() => import('@/examples/viewshed')),
  'geojson-files': load(() => import('@/examples/geojson-files')),
  'geotiff-scene': load(() => import('@/examples/geotiff-scene')),
  sea: load(() => import('@/examples/sea')),
  boats: load(() => import('@/examples/boats')),
  'falling-crates': load(() => import('@/examples/falling-crates')),
  'cloud-layer': load(() => import('@/examples/cloud-layer')),
  forest: load(() => import('@/examples/forest')),
  meadow: load(() => import('@/examples/meadow')),
  'flowing-river': load(() => import('@/examples/flowing-river')),
  'weather-presets': load(() => import('@/examples/weather-presets')),
  'screen-effects': load(() => import('@/examples/screen-effects')),
  'camera-modes': load(() => import('@/examples/camera-modes')),
} satisfies Record<string, ComponentType>

export type ExampleName = keyof typeof EXAMPLES

/** One live example. */
export const Live: FC<{ name: ExampleName }> = ({ name }) => {
  const Example = EXAMPLES[name]

  return <Example />
}
