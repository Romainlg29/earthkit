import { StrictMode, useEffect, useMemo, useState, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'

import './styles.css'

import { AfterburnerDemo } from './AfterburnerDemo'
import { AfterburnerExample } from './examples/AfterburnerExample'
import { AnalysisExample } from './examples/AnalysisExample'
import { AtmosphereTest } from './AtmosphereTest'
import { CameraExample } from './examples/CameraExample'
import { CityExample } from './examples/CityExample'
import { TilesetExample } from './examples/TilesetExample'
import { CompareExample } from './examples/CompareExample'
import { ControllersExample } from './examples/ControllersExample'
import { CloudsExample } from './examples/CloudsExample'
import { LoadingExample } from './examples/LoadingExample'
import { WeatherExample } from './examples/WeatherExample'
import { ScatterExample } from './examples/ScatterExample'
import { GrassExample } from './examples/GrassExample'
import { NightExample } from './examples/NightExample'
import { RiversExample } from './examples/RiversExample'
import { SeaExample } from './examples/SeaExample'
import { BoatsExample } from './examples/BoatsExample'
import { DrawExample } from './examples/DrawExample'
import { EarthExample } from './examples/EarthExample'
import { GeoJsonFilesExample } from './examples/GeoJsonFilesExample'
import { GeocoderExample } from './examples/GeocoderExample'
import { EmbeddedExample } from './examples/EmbeddedExample'
import { HeatmapExample } from './examples/HeatmapExample'
import { MeasureExample } from './examples/MeasureExample'
import { OverlayExample } from './examples/OverlayExample'
import { PeaksExample } from './examples/PeaksExample'
import { PhysicsExample } from './examples/PhysicsExample'
import { PerformanceExample } from './examples/PerformanceExample'
import { RenderPassesExample } from './examples/RenderPassesExample'
import { SdfShapesExample } from './examples/SdfShapesExample'
import { ShapesExample } from './examples/ShapesExample'
import { LayersExample } from './examples/LayersExample'
import { TerrainEditsExample } from './examples/TerrainEditsExample'
import { TerrainExample } from './examples/TerrainExample'
import { SourcesExample } from './examples/SourcesExample'
import { TracksExample } from './examples/TracksExample'
import { MoonExample } from './examples/MoonExample'
import { StarsExample } from './examples/StarsExample'
import { WorldLabelsExample } from './examples/WorldLabelsExample'
import { MapDemo } from './MapDemo'
import { PrecisionTest } from './PrecisionTest'
import { WaterTest } from './WaterTest'
import { InteractionTest } from './InteractionTest'
import { LifecycleTest } from './LifecycleTest'
import { ProviderTest } from './ProviderTest'
import { ExampleNavigationContext, type ExampleNavigation } from './examples/navigation'

const params = new URLSearchParams(location.search)
const test = params.get('test')

const scenes = {
  precision: PrecisionTest,
  afterburner: AfterburnerDemo,
  atmosphere: AtmosphereTest,
  water: WaterTest,
  interaction: InteractionTest,
  lifecycle: LifecycleTest,
  provider: ProviderTest,
}
// `?example=<name>`: the gallery's focused examples (src/examples/), on live data or `?fixtures`.
const examples = {
  earth: EarthExample,
  camera: CameraExample,
  city: CityExample,
  tileset: TilesetExample,
  labels: WorldLabelsExample,
  geojson: PeaksExample,
  'geojson-files': GeoJsonFilesExample,
  heatmap: HeatmapExample,
  terrain: TerrainExample,
  'terrain-edits': TerrainEditsExample,
  overlay: OverlayExample,
  sources: SourcesExample,
  tracks: TracksExample,
  layers: LayersExample,
  embedded: EmbeddedExample,
  draw: DrawExample,
  shapes: ShapesExample,
  measure: MeasureExample,
  analysis: AnalysisExample,
  geocoder: GeocoderExample,
  compare: CompareExample,
  controllers: ControllersExample,
  sea: SeaExample,
  boats: BoatsExample,
  physics: PhysicsExample,
  clouds: CloudsExample,
  scatter: ScatterExample,
  grass: GrassExample,
  rivers: RiversExample,
  night: NightExample,
  stars: StarsExample,
  moon: MoonExample,
  weather: WeatherExample,
  performance: PerformanceExample,
  loading: LoadingExample,
  sdf: SdfShapesExample,
  effects: RenderPassesExample,
  afterburner: AfterburnerExample,
}

type ExampleName = keyof typeof examples
const isExample = (name: string | null): name is ExampleName => name !== null && name !== 'embedded' && Object.hasOwn(examples, name)
/** The gallery example an address opens: `?example=<name>`, or the first one for the bare address. */
const galleryExample = (search: string): ExampleName | null => {
  if (search === '' || search === '?') return 'earth'

  const name = new URLSearchParams(search).get('example')

  return isExample(name) ? name : null
}

/**
 * The gallery as one page: the sidebar opens another example in place (a new address, the back button returns), and
 * the example remounts with a canvas of its own.
 */
const Gallery = ({ initial }: { initial: ExampleName }) => {
  const [current, setCurrent] = useState(initial)

  useEffect(() => {
    const follow = () => {
      const name = galleryExample(location.search)

      if (name !== null) setCurrent(name)
      else location.reload()
    }

    addEventListener('popstate', follow)

    return () => removeEventListener('popstate', follow)
  }, [])
  const navigation = useMemo<ExampleNavigation>(
    () => ({
      current,
      open: (example, href) => {
        if (!isExample(example) || example === current) return

        history.pushState(null, '', href)
        setCurrent(example)
      },
    }),
    [current],
  )
  const Example = examples[current]

  return (
    <ExampleNavigationContext.Provider value={navigation}>
      <Example key={current} />
    </ExampleNavigationContext.Provider>
  )
}

// The bare address opens the gallery; `?globe` (or any other parameters) the full demo map.
const requestedExample = params.get('example')
const initialExample = galleryExample(location.search)
const Scene: ComponentType =
  initialExample !== null
    ? () => <Gallery initial={initialExample} />
    : (examples[requestedExample as ExampleName] ?? scenes[test as keyof typeof scenes] ?? MapDemo)

// `?strict` renders under React's StrictMode, which runs every effect twice.
createRoot(document.querySelector('#root')!).render(
  params.has('strict') ? (
    <StrictMode>
      <Scene />
    </StrictMode>
  ) : (
    <Scene />
  ),
)
