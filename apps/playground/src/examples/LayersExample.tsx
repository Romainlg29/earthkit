import type { Earth as EarthImpl } from '@earthkit/globe'
import type { Graticule as GraticuleImpl } from '@earthkit/data-layers'
import { Arcs, Columns, FlowLines, Graticule, useGraticuleLabels, WindParticles } from '@earthkit/data-layers/react'
import { Imagery, RasterTileSource } from '@earthkit/globe/react'
import { useMemo, useState } from 'react'

import { SegmentedControl, SwitchControl } from './controls'
import { satelliteAttribution, satelliteTilesUrl, useFixtures } from './data'
import { ExampleShell } from './ExampleShell'
import { createArcs, createColumns, createFlowLines, createWind } from './layersData'
import { flyToPlace, placesFor, type Place } from './places'

type Layer = 'wind' | 'arcs' | 'columns' | 'flow'

const requested = new URLSearchParams(location.search).get('layer') as Layer | null
const WORLD: Place = { name: 'World', view: { center: [10, 30, 0], distanceMeters: 14_000_000, headingDegrees: 0, pitchDegrees: -75 } }
const [TOWN] = placesFor<Place>(
  [{ name: 'Grenoble', view: { center: [5.73, 45.18, 300], distanceMeters: 24_000, headingDegrees: 20, pitchDegrees: -40 } }],
  [{ name: 'Fixture city', view: { center: [-90, 0, 3900], distanceMeters: 24_000, headingDegrees: 20, pitchDegrees: -40 } }],
) as [Place]
const placeOf = (layer: Layer): Place => (layer === 'flow' ? TOWN : WORLD)

const arcs = createArcs()
const columns = createColumns()
const flowLines = createFlowLines([TOWN.view.center[0], TOWN.view.center[1]])

/** The number of each grid line, at the edge of the map. */
const GridLabels = ({ graticule }: { graticule: GraticuleImpl | null }) =>
  useGraticuleLabels(graticule).map(({ text, axis, xPixels, yPixels }) => (
    <span key={`${axis} ${text}`} className="grid-label" data-axis={axis} style={{ left: xPixels, top: yPixels }}>
      {text}
    </span>
  ))

/** `?example=layers`: wind particles, arcs, columns, flow lines and the grid of `@earthkit/data-layers`. `?layer=` picks one. */
export const LayersExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [layer, setLayer] = useState<Layer>(requested ?? 'wind')
  const [grid, setGrid] = useState(true)
  const [graticule, setGraticule] = useState<GraticuleImpl | null>(null)
  const wind = useMemo(() => createWind(), [])

  return (
    <ExampleShell
      title="Data layers"
      description="Wind particles, arcs between places, columns as tall as a number, and lines things flow along, all drawn on the GPU over the terrain. The grid of longitudes and latitudes gets closer as you go down. The data is made up."
      camera={placeOf(layer).view}
      onEarth={setEarth}
      viewSwitch
      overlay={grid ? <GridLabels graticule={graticule} /> : null}
      panel={
        <>
          <SegmentedControl
            label="Layer"
            value={layer}
            options={[
              { value: 'wind', label: 'Wind' },
              { value: 'arcs', label: 'Arcs' },
              { value: 'columns', label: 'Columns' },
              { value: 'flow', label: 'Flows' },
            ]}
            onValueChange={(value: Layer) => {
              if (placeOf(value) !== placeOf(layer)) flyToPlace(earth, placeOf(value))

              setLayer(value)
            }}
          />
          <SwitchControl label="Longitude and latitude grid" checked={grid} onCheckedChange={setGrid} />
        </>
      }
    >
      <Imagery>
        <RasterTileSource url={satelliteTilesUrl} levels={useFixtures ? 19 : 15} attribution={satelliteAttribution} />
      </Imagery>
      {grid ? <Graticule ref={setGraticule} opacity={0.45} /> : null}
      {layer === 'wind' ? <WindParticles field={wind} count={4000} widthPixels={2} /> : null}
      {layer === 'arcs' ? <Arcs arcs={arcs} flow={{ count: 2 }} /> : null}
      {layer === 'columns' ? <Columns columns={columns} radiusMeters={60_000} sides={24} /> : null}
      {layer === 'flow' ? (
        <FlowLines lines={flowLines} spacingMeters={900} speedMetersPerSecond={400} heightOffsetMeters={20} maximumSegmentMeters={150} />
      ) : null}
    </ExampleShell>
  )
}
