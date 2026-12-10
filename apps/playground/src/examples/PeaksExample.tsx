import type { Earth as EarthImpl } from '@earthkit/globe'
import type { ExpressionSpecification, GeoJsonSource as GeoJsonSourceImpl } from '@earthkit/globe/vector'
import { AnchorHtml, GeoJsonSource, Imagery, MapStyleSource, StyleLayer } from '@earthkit/globe/react'
import type { LayerPointerEvent } from '@earthkit/globe'
import { useMemo, useRef, useState } from 'react'

import { rasterBasemapStyle } from './data'
import { ActionButton, ActionButtons } from './controls'
import { ExampleShell } from './ExampleShell'
import { peaks, type PeakProperties } from './peaks'

interface SelectedPeak extends PeakProperties {
  longitudeDegrees: number
  latitudeDegrees: number
}

/** Elevation colour ramp: green hills to white eight-thousanders. */
const ELEVATION_COLOR: ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['get', 'elevationMeters'],
  1000,
  '#3aa267',
  3500,
  '#e6b33c',
  6000,
  '#e0603a',
  8000,
  '#f4f1ff',
]

/**
 * `?example=geojson`: the world's notable summits from app data (`<GeoJsonSource cluster>`) over OpenStreetMap.
 * Clusters count their peaks and keep the highest; hovering a peak highlights it through feature-state.
 */
export const PeaksExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [selected, setSelected] = useState<SelectedPeak | null>(null)
  const source = useRef<GeoJsonSourceImpl | null>(null)
  // A cluster flies in to where it splits (`getClusterExpansionZoom`), a peak opens its popup.
  // Each layer acts on its own features only, so a click near both does one thing.
  const onPick = (layerId: string) => (event: LayerPointerEvent<'click'>) => {
    const feature = event.features[0]

    if (feature?.geometry.type !== 'Point' || feature.layer.id !== layerId) return

    const [longitudeDegrees, latitudeDegrees] = feature.geometry.coordinates as [number, number]

    if (layerId === 'peak-clusters') {
      void source.current
        ?.getClusterExpansionZoom(feature.properties.cluster_id as number)
        .then(zoom => event.target.camera.flyTo({ center: [longitudeDegrees, latitudeDegrees], zoom: zoom + 0.5 }))

      return
    }

    setSelected({ ...(feature.properties as unknown as PeakProperties), longitudeDegrees, latitudeDegrees })
  }
  const style = useMemo(() => rasterBasemapStyle({ 'raster-saturation': -0.5, 'raster-brightness-max': 0.9 }), [])

  return (
    <ExampleShell
      title="GeoJSON, clusters and popups"
      description="Sixty summits from app data, clustered by distance on screen. Tap a cluster to zoom in, tap a peak for its details. With a mouse, hovering highlights it."
      camera={{ center: [60, 25, 0], distanceMeters: 16_000_000, headingDegrees: 0, pitchDegrees: -90 }}
      onEarth={setEarth}
      panel={
        <ActionButtons>
          <ActionButton onClick={() => void earth?.camera.flyTo({ center: [86.93, 27.99], zoom: 9, pitchDegrees: -40, headingDegrees: 20 })}>
            Fly to Everest
          </ActionButton>
          <ActionButton onClick={() => void earth?.camera.flyTo({ center: [60, 25], distanceMeters: 16_000_000, pitchDegrees: -90, headingDegrees: 0 })}>
            Whole world
          </ActionButton>
        </ActionButtons>
      }
    >
      <Imagery>
        <MapStyleSource style={style}>
          <GeoJsonSource
            id="peaks"
            data={peaks}
            cluster
            clusterRadiusPixels={50}
            clusterProperties={{ highestMeters: ['max', ['get', 'elevationMeters']] }}
            ref={source}
          >
            <StyleLayer
              id="peak-clusters"
              type="circle"
              cursor="pointer"
              tolerancePixels={12}
              onClick={onPick('peak-clusters')}
              filter={['has', 'point_count']}
              paint={{
                'circle-color': ['interpolate', ['linear'], ['get', 'highestMeters'], 3000, '#3aa267', 6000, '#e0603a', 8000, '#8f5cf6'],
                'circle-radius': ['interpolate', ['linear'], ['get', 'point_count'], 2, 14, 20, 26],
                'circle-opacity': 0.9,
                'circle-stroke-color': '#ffffff',
                'circle-stroke-width': 2,
              }}
            />
            <StyleLayer
              id="peak-counts"
              type="symbol"
              filter={['has', 'point_count']}
              layout={{ 'text-field': '{point_count_abbreviated}', 'text-size': 14 }}
              paint={{ 'text-color': '#ffffff' }}
            />
            <StyleLayer
              id="peak-points"
              type="circle"
              cursor="pointer"
              hoverState
              tolerancePixels={12}
              onClick={onPick('peak-points')}
              filter={['!', ['has', 'point_count']]}
              paint={{
                'circle-color': ELEVATION_COLOR,
                'circle-radius': ['case', ['boolean', ['feature-state', 'hover'], false], 11, 7],
                'circle-stroke-color': ['case', ['boolean', ['feature-state', 'hover'], false], '#ffd43b', '#1d2333'],
                'circle-stroke-width': 2,
              }}
            />
            <StyleLayer
              id="peak-names"
              type="symbol"
              filter={['!', ['has', 'point_count']]}
              layout={{ 'text-field': '{name}', 'text-size': 13, 'text-anchor': 'top', 'text-offset': [0, 0.9] }}
              paint={{ 'text-color': '#1d2333', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 }}
            />
          </GeoJsonSource>
        </MapStyleSource>
      </Imagery>
      {selected ? (
        <AnchorHtml
          key={selected.name}
          position={[selected.longitudeDegrees, selected.latitudeDegrees]}
          anchor="bottom"
          offsetPixels={{ xPixels: 0, yPixels: -10 }}
        >
          <div className="example-popup" role="dialog" aria-label={selected.name}>
            <button type="button" className="example-popup-close" aria-label="Close" onClick={() => setSelected(null)}>
              ×
            </button>
            <strong>{selected.name}</strong>
            {selected.elevationMeters.toLocaleString('en')} m · {selected.country}
          </div>
        </AnchorHtml>
      ) : null}
    </ExampleShell>
  )
}
