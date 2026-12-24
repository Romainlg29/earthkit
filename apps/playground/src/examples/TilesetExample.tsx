import { type CameraView, type Earth as EarthImpl, type GeographicTuple, type Tileset as TilesetImpl, type TilesetHit } from '@earthkit/globe'
import { Imagery, RasterTileSource, Tileset, useEarth } from '@earthkit/globe/react'
import { useEffect, useState } from 'react'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'

import { ControlStatus, SelectControl, SliderControl } from './controls'
import { satelliteAttribution, satelliteTilesUrl, useFixtures } from './data'
import { ExampleShell } from './ExampleShell'

interface TilesetChoice {
  name: string
  url: string
  attribution: string
  view: CameraView
  /** Heights of some samples are not the terrain's. */
  heightOffsetMeters?: number
  position?: GeographicTuple
}

const parameters = new URLSearchParams(location.search)
/** `?tileset=<url>`: a tileset of your own, flown to once its root has loaded. */
const requestedUrl = parameters.get('tileset')
const base = import.meta.env.BASE_URL
const cesiumSamples = 'https://raw.githubusercontent.com/CesiumGS/cesium/main/Specs/Data/Cesium3DTiles'

const LIVE_CHOICES: TilesetChoice[] = [
  {
    name: 'Photogrammetry',
    url: 'https://pelican-public.s3.amazonaws.com/3dtiles/agi-hq/tileset.json',
    attribution: 'Photogrammetry: AGI, Cesium',
    view: { center: [-75.5966, 40.0388, 60], distanceMeters: 420, headingDegrees: 20, pitchDegrees: -30 },
    heightOffsetMeters: -228,
  },
  {
    name: 'Gaussian splats',
    url: `${cesiumSamples}/GaussianSplats/tower/tileset.json`,
    attribution: 'Splats: Cesium samples',
    view: { center: [-75.5966, 40.0388, 95], distanceMeters: 120, headingDegrees: 20, pitchDegrees: -20 },
    // The sample stands at 2,815 m over another state.
    position: [-75.5966, 40.0388, 65],
  },
  {
    name: 'Buildings with properties',
    url: `${cesiumSamples}/Batched/BatchedWithBatchTable/tileset.json`,
    attribution: 'Buildings: Cesium samples',
    view: { center: [-75.6121, 40.0425, 30], distanceMeters: 260, headingDegrees: 20, pitchDegrees: -35 },
    heightOffsetMeters: 60,
  },
]
const FIXTURE_CHOICES: TilesetChoice[] = [
  {
    name: 'Fixture',
    url: `${base}fixtures/tileset/tileset.json`,
    attribution: 'Synthetic test tileset',
    view: { center: [-90, 0, 3900], distanceMeters: 500, headingDegrees: 30, pitchDegrees: -30 },
  },
]
const choices: TilesetChoice[] = [
  ...(requestedUrl === null ? [] : [{ name: 'Yours', url: requestedUrl, attribution: '', view: LIVE_CHOICES[0]!.view }]),
  ...(useFixtures ? FIXTURE_CHOICES : LIVE_CHOICES),
]
const dracoLoader = new DRACOLoader()

declare global {
  interface Window {
    /** The example's tileset, for the browser checks. */
    tileset?: TilesetImpl
  }
}

/** Picks the feature under a click. */
const FeaturePicker = ({ onPick }: { onPick: (hit: TilesetHit | null) => void }) => {
  const earth = useEarth()

  useEffect(() => {
    const pick = ({ screen }: { screen: { xPixels: number; yPixels: number } }): void => onPick(earth.pickTileset(screen))

    earth.addEventListener('click', pick)

    return () => earth.removeEventListener('click', pick)
  }, [earth, onPick])

  return null
}

const describe = (hit: TilesetHit | null): string => {
  if (hit === null) return 'Click a building or the ground of the capture.'

  const properties = Object.entries(hit.properties).map(([name, value]) => `${name}: ${String(value)}`)
  const height = `Height ${hit.position[2].toFixed(1)} m`

  return [height, ...properties].join(', ')
}

/** `?example=tileset`: 3D Tiles layers: photogrammetry, Gaussian splats and buildings whose properties a click reads. */
export const TilesetExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [choice, setChoice] = useState(choices[0]!)
  const [errorTargetPixels, setErrorTargetPixels] = useState(16)
  const [hit, setHit] = useState<TilesetHit | null>(null)

  return (
    <ExampleShell
      title="3D Tiles"
      description="Any 3D Tiles tileset, lit and hazed with the terrain. The camera stays above it, and measuring and drawing meet it."
      camera={choices[0]!.view}
      onEarth={setEarth}
      viewSwitch
      panel={
        <>
          {choices.length > 1 ? (
            <SelectControl
              label="Tileset"
              value={choice.name}
              options={choices.map(({ name }) => ({ value: name, label: name }))}
              onValueChange={name => {
                const next = choices.find(candidate => candidate.name === name)!

                setHit(null)
                setChoice(next)
                void earth?.camera.flyTo(next.view)
              }}
            />
          ) : null}
          <SliderControl label="Error, pixels" value={errorTargetPixels} min={2} max={64} step={2} onValueChange={setErrorTargetPixels} />
          <ControlStatus>{describe(hit)}</ControlStatus>
        </>
      }
    >
      <Imagery>
        <RasterTileSource url={satelliteTilesUrl} levels={useFixtures ? 19 : 15} attribution={satelliteAttribution} />
      </Imagery>
      <Tileset
        ref={tileset => {
          window.tileset = tileset ?? undefined
        }}
        key={choice.url}
        url={choice.url}
        attribution={choice.attribution}
        dracoLoader={dracoLoader}
        errorTargetPixels={errorTargetPixels}
        heightOffsetMeters={choice.heightOffsetMeters}
        position={choice.position}
        onLoad={tileset => {
          const bounds = choice.url === requestedUrl ? tileset.getBounds() : null
          const center = tileset.getCenter()

          if (bounds === null || center === null || earth === null) return

          void earth.camera.fitBounds(bounds, { durationSeconds: 0 })
          // At its own height: a tileset may stand far over the ground `fitBounds` looks at.
          earth.camera.jumpTo({ center })
        }}
      />
      <FeaturePicker onPick={setHit} />
    </ExampleShell>
  )
}
