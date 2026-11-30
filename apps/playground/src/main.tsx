import { StrictMode, useEffect, useMemo, useState, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'

import './styles.css'

import { AfterburnerDemo } from './AfterburnerDemo'
import { AtmosphereTest } from './AtmosphereTest'
import { CameraExample } from './examples/CameraExample'
import { CityExample } from './examples/CityExample'
import { CompareExample } from './examples/CompareExample'
import { CloudsExample } from './examples/CloudsExample'
import { WeatherExample } from './examples/WeatherExample'
import { ScatterExample } from './examples/ScatterExample'
import { SeaExample } from './examples/SeaExample'
import { DrawExample } from './examples/DrawExample'
import { GeocoderExample } from './examples/GeocoderExample'
import { EmbeddedExample } from './examples/EmbeddedExample'
import { HeatmapExample } from './examples/HeatmapExample'
import { MeasureExample } from './examples/MeasureExample'
import { NightCityExample } from './examples/NightCityExample'
import { OverlayExample } from './examples/OverlayExample'
import { PeaksExample } from './examples/PeaksExample'
import { ShapesExample } from './examples/ShapesExample'
import { ShowcaseExample } from './examples/ShowcaseExample'
import { TerrainExample } from './examples/TerrainExample'
import { WorldLabelsExample } from './examples/WorldLabelsExample'
import { MapDemo } from './MapDemo'
import { PrecisionTest } from './PrecisionTest'
import { WaterTest } from './WaterTest'
import { ExampleNavigationContext, type ExampleNavigation } from './examples/navigation'

const params = new URLSearchParams(location.search)
const test = params.get('test')

const scenes = { precision: PrecisionTest, afterburner: AfterburnerDemo, atmosphere: AtmosphereTest, water: WaterTest }
// `?example=<name>`: the gallery's focused examples (src/examples/), on live data or `?fixtures`.
const examples = { camera: CameraExample, city: CityExample, labels: WorldLabelsExample, geojson: PeaksExample, heatmap: HeatmapExample, terrain: TerrainExample, overlay: OverlayExample, embedded: EmbeddedExample, night: NightCityExample, draw: DrawExample, shapes: ShapesExample, measure: MeasureExample, geocoder: GeocoderExample, compare: CompareExample, sea: SeaExample, clouds: CloudsExample, scatter: ScatterExample, weather: WeatherExample, showcase: ShowcaseExample }
type ExampleName = keyof typeof examples
const isExample = (name: string | null): name is ExampleName => name !== null && name !== 'embedded' && Object.hasOwn(examples, name)

/**
 * The gallery as one page: the sidebar opens another example in place (a new address, the back button returns), and
 * the example remounts with a canvas of its own.
 */
function Gallery({ initial }: { initial: ExampleName }) {
  const [current, setCurrent] = useState(initial)
  useEffect(() => {
    const follow = () => {
      const name = new URLSearchParams(location.search).get('example')
      if (isExample(name)) setCurrent(name)
      else location.reload()
    }
    addEventListener('popstate', follow)
    return () => removeEventListener('popstate', follow)
  }, [])
  const navigation = useMemo<ExampleNavigation>(() => ({
    current,
    open: (example, href) => {
      if (!isExample(example) || example === current) return
      history.pushState(null, '', href)
      setCurrent(example)
    },
  }), [current])
  const Example = examples[current]
  return (
    <ExampleNavigationContext.Provider value={navigation}>
      <Example key={current} />
    </ExampleNavigationContext.Provider>
  )
}

const requestedExample = params.get('example')
const Scene: ComponentType = isExample(requestedExample)
  ? () => <Gallery initial={requestedExample} />
  : (examples[requestedExample as ExampleName] ?? scenes[test as keyof typeof scenes] ?? MapDemo)

// `?strict` renders under React's StrictMode, which runs every effect twice.
createRoot(document.getElementById('root')!).render(params.has('strict') ? <StrictMode><Scene /></StrictMode> : <Scene />)
