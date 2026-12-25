import type { Earth as EarthImpl } from '@earthkit/globe'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import { CloudCoverageMap, StormClouds, detectCloudQuality, type CloudQuality, type CloudType, type Clouds as CloudsImpl } from '@earthkit/clouds'
import { CloudCoverageSource, Clouds, CloudShadows } from '@earthkit/clouds/react'
import { useEffect, useMemo, useState } from 'react'

import { CloudsChoices, CloudsSliders, VIEWS, type CloudSettings } from './CloudsPanel'
import { rasterBasemapStyle, withLayersAbove } from './data'
import { ExampleShell } from './ExampleShell'
import { paintClimateCoverage } from './climateCoverage'

declare global {
  interface Window {
    clouds?: CloudsImpl
    CloudCoverageMap?: typeof CloudCoverageMap
    StormClouds?: typeof StormClouds
  }
}

/** The painted coverage map's URL while `mapped`, null otherwise (painted once, freed when the example unmounts). */
const useClimateCoverage = (mapped: boolean): string | null => {
  const [url, setUrl] = useState<string | null>(null)

  useEffect(() => {
    if (!mapped || url !== null) return

    let cancelled = false

    void paintClimateCoverage().then(
      painted => {
        if (cancelled) URL.revokeObjectURL(painted)
        else setUrl(painted)
      },
      (error: unknown) => console.warn('The example could not paint its coverage map.', error),
    )

    return () => void (cancelled = true)
  }, [mapped, url])
  useEffect(() => () => void (url !== null && URL.revokeObjectURL(url)), [url])

  return mapped ? url : null
}

/** The layers above are drawn at `'high'` at most: an example named ultra shows the finest volume in the low clouds. */
const qualityAbove = (quality: CloudQuality | 'auto'): CloudQuality | 'auto' => (quality === 'ultra' ? 'high' : quality)

interface LayerAboveProps {
  quality: CloudQuality | 'auto'
  shadows: boolean
  windMetersPerSecond: number
}

/**
 * The layers a sky stacks over the low clouds: patches of small altocumulus puffs in the middle (at most `'high'`: their
 * volume shows from farther), and thin cirrus high up, each blown faster than the one below.
 */
const LayersAbove = ({ quality, shadows, windMetersPerSecond }: LayerAboveProps) => (
  <>
    <Clouds
      key={`altocumulus-${quality}`}
      name="altocumulus"
      cloudType="stratocumulus"
      quality={qualityAbove(quality)}
      highestQuality="high"
      coverage={0.25}
      altitudeMeters={5500}
      thicknessMeters={400}
      cloudSizeMeters={6000}
      densityScale={0.5}
      windMetersPerSecond={windMetersPerSecond * 1.5}
      seed={3}
    >
      {shadows ? <CloudShadows /> : null}
    </Clouds>
    <Clouds
      key={`cirrus-${quality}`}
      name="cirrus"
      cloudType="cirrus"
      quality={qualityAbove(quality)}
      highestQuality="high"
      coverage={0.4}
      altitudeMeters={9000}
      thicknessMeters={0}
      windMetersPerSecond={windMetersPerSecond * 2}
      seed={5}
    >
      {shadows ? <CloudShadows /> : null}
    </Clouds>
  </>
)

/** The settings the example opens with, from the query: `?cloudType=`, `?layers=` and `?cloudQuality=`. */
const initialSettings = (): CloudSettings => {
  const params = new URLSearchParams(location.search)

  return {
    coverage: 0.5,
    altitudeMeters: 3000,
    densityScale: 1,
    thicknessMeters: 1500,
    windMetersPerSecond: 20,
    mapped: false,
    shadows: true,
    cloudType: (params.get('cloudType') as CloudType | null) ?? 'varied',
    layersAbove: withLayersAbove,
    quality: (params.get('cloudQuality') as CloudQuality | null) ?? 'auto',
  }
}

/**
 * `?example=clouds`: `@earthkit/clouds` with no input, procedural clouds over the whole globe, lit by the atmosphere's
 * sun and sky, hazed with its air and shading the ground. Fly from orbit to under the clouds and change their coverage,
 * height, thickness, wind and shadows, or draw the cover from a map (here one painted from the climate's cloud belts).
 */
export const CloudsExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [clouds, setClouds] = useState<CloudsImpl | null>(null)
  const [settings, setSettings] = useState(initialSettings)
  const { coverage, altitudeMeters, densityScale, thicknessMeters, windMetersPerSecond, shadows, cloudType, layersAbove, quality } = settings
  const onChange = (changes: Partial<CloudSettings>) => setSettings(previous => ({ ...previous, ...changes }))
  const style = useMemo(() => rasterBasemapStyle(), [])
  const coverageUrl = useClimateCoverage(settings.mapped)

  useEffect(() => {
    if (clouds === null) return

    window.clouds = clouds // the browser checks read clouds.state
    window.CloudCoverageMap = CloudCoverageMap // and give it coverage maps
    window.StormClouds = StormClouds // or storms
  }, [clouds])

  return (
    <ExampleShell
      title="Clouds"
      description="A cloud layer over the whole globe, procedural by default: lit by the sun and sky at its height, bright on top and grey beneath, hazed by the air."
      camera={VIEWS[0]!.view}
      onEarth={setEarth}
      panel={
        <>
          <CloudsChoices
            earth={earth}
            settings={settings}
            quality={clouds?.quality ?? (quality === 'auto' ? detectCloudQuality() : quality)}
            onChange={onChange}
          />
          <CloudsSliders settings={settings} onChange={onChange} />
        </>
      }
    >
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
      <Clouds
        key={quality}
        ref={setClouds}
        quality={quality}
        coverage={coverage}
        altitudeMeters={altitudeMeters}
        densityScale={densityScale}
        thicknessMeters={thicknessMeters}
        windMetersPerSecond={windMetersPerSecond}
        cloudType={cloudType}
      >
        {shadows ? <CloudShadows /> : null}
        {coverageUrl === null ? null : <CloudCoverageSource url={coverageUrl} />}
      </Clouds>
      {layersAbove ? <LayersAbove quality={quality} shadows={shadows} windMetersPerSecond={windMetersPerSecond} /> : null}
    </ExampleShell>
  )
}
