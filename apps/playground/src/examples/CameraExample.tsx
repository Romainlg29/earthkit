import { useFrame } from '@react-three/fiber'
import type { CameraLimits, GeographicTuple, AnchorHtml as AnchorHtmlImpl, Earth as EarthImpl } from '@earthkit/globe'
import { AnchorHtml, GeoJsonSource, Imagery, MapStyleSource, StyleLayer } from '@earthkit/globe/react'
import type { FeatureCollection, Point } from 'geojson'
import { useEffect, useMemo, useRef, useState } from 'react'

import { ActionButton, ActionButtons, ControlStatus } from './controls'
import { rasterBasemapStyle } from './data'
import { ExampleShell } from './ExampleShell'

/** No height: the orbit circles the summit where the terrain has it. */
const MONT_BLANC: GeographicTuple = [6.8652, 45.8326]

/** Summits of the western Alps: what "Frame the summits" fits. */
const summits: FeatureCollection<Point, { name: string }> = {
  type: 'FeatureCollection',
  features: [
    { name: 'Mont Blanc', coordinates: [6.8652, 45.8326] },
    { name: 'Matterhorn', coordinates: [7.6586, 45.9763] },
    { name: 'Grand Combin', coordinates: [7.2992, 45.9375] },
    { name: 'Dent Blanche', coordinates: [7.6122, 46.0342] },
    { name: 'Gran Paradiso', coordinates: [7.2664, 45.5181] },
  ].map(({ name, coordinates }) => ({ type: 'Feature', properties: { name }, geometry: { type: 'Point', coordinates } })),
}

/** Keeps the camera over the western Alps, not too far out, never level with the horizon. */
const ALPS_LIMITS: CameraLimits = {
  minimumZoom: 7,
  maximumZoom: 16,
  maximumTiltDegrees: 70,
  maximumBounds: { westDegrees: 5.5, southDegrees: 45, eastDegrees: 8.5, northDegrees: 46.6 },
}

/** The paraglider's loop over Chamonix: about 2.5 km across, a turn every 80 seconds, rising and sinking. */
const paragliderPosition = (seconds: number) => {
  const angle = (seconds / 80) * 2 * Math.PI

  return [6.87 + 0.018 * Math.cos(angle), 45.93 + 0.011 * Math.sin(angle), 2600 + 150 * Math.sin(angle * 3)] as [number, number, number]
}

/** An anchored element flying its loop. Moved before `earth.update`, so a follow centres it in the same frame. */
const Paraglider = ({ onMarker }: { onMarker: (marker: AnchorHtmlImpl) => void }) => {
  const marker = useRef<AnchorHtmlImpl>(null)
  const seconds = useRef(0)

  useEffect(() => {
    if (marker.current !== null) onMarker(marker.current)
  }, [onMarker])
  useFrame(
    ({ delta }) => {
      seconds.current += delta
      marker.current?.setPosition(paragliderPosition(seconds.current))
    },
    { phase: 'update', before: 'earth:update' },
  )

  return (
    <AnchorHtml ref={marker} position={paragliderPosition(0)}>
      <span className="camera-paraglider" role="img" aria-label="Paraglider">
        🪂
      </span>
    </AnchorHtml>
  )
}

type Mode = 'follow' | 'orbit' | null

/** The buttons: each one a camera helper on `earth.camera`. */
const CameraPanel = ({ earth, paraglider }: { earth: EarthImpl | null; paraglider: AnchorHtmlImpl | null }) => {
  const [mode, setMode] = useState<Mode>(null)
  const [limited, setLimited] = useState(false)

  // A pan ends a follow and any input ends an orbit: read what holds the camera now and then.
  useEffect(() => {
    if (earth === null) return

    const id = setInterval(() => setMode(earth.camera.trackingMode), 250)

    return () => clearInterval(id)
  }, [earth])
  if (earth === null) return null

  const camera = earth.camera
  const toggleLimits = () => {
    camera.setLimits(limited ? {} : ALPS_LIMITS)
    setLimited(!limited)
  }

  return (
    <>
      <ActionButtons label="Fly">
        <ActionButton onClick={() => void camera.flyTo({ center: [7.6586, 45.9763], zoom: 13, pitchDegrees: -55, headingDegrees: 200 })}>
          Fly to the Matterhorn
        </ActionButton>
        <ActionButton onClick={() => void camera.fitBounds(summits, { paddingPixels: 60, pitchDegrees: -45 })}>Frame the summits</ActionButton>
      </ActionButtons>
      <ActionButtons label="Follow">
        <ActionButton
          pressed={mode === 'follow'}
          disabled={paraglider === null}
          onClick={() => {
            if (mode === 'follow') camera.stop()
            else if (paraglider !== null) camera.follow(paraglider, { zoom: 14.5, pitchDegrees: -40 })

            setMode(camera.trackingMode)
          }}
        >
          Follow the paraglider
        </ActionButton>
        <ActionButton
          pressed={mode === 'orbit'}
          onClick={() => {
            if (mode === 'orbit') camera.stop()
            else camera.orbit(MONT_BLANC, { zoom: 12, pitchDegrees: -30 })

            setMode(camera.trackingMode)
          }}
        >
          Orbit Mont Blanc
        </ActionButton>
      </ActionButtons>
      <ActionButtons label="Limits">
        <ActionButton pressed={limited} onClick={toggleLimits}>
          Keep to the Alps
        </ActionButton>
      </ActionButtons>
      <div aria-live="polite">
        <ControlStatus>
          {mode === 'follow' ? 'Following: zoom and turn freely, drag to stop.' : mode === 'orbit' ? 'Orbiting: any input stops it.' : 'Free camera.'}
          {limited ? ' Limited to zoom 7 to 16, 70° of tilt and the western Alps.' : ''}
        </ControlStatus>
      </div>
    </>
  )
}

/**
 * `?example=camera`: the camera helpers on `earth.camera`. A curved flight (`flyTo`), framing GeoJSON (`fitBounds`),
 * following a moving element (`follow`), circling a summit (`orbit`) and limits on zoom, tilt and area (`setLimits`).
 */
export const CameraExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [paraglider, setParaglider] = useState<AnchorHtmlImpl | null>(null)
  const style = useMemo(() => rasterBasemapStyle({ 'raster-saturation': -0.3 }), [])

  return (
    <ExampleShell
      title="Camera helpers"
      description="Curved flights, framing a set of places, following a moving element, circling a summit, and limits that keep the user over the Alps."
      camera={{ center: [7.1, 45.6, 0], distanceMeters: 120_000, headingDegrees: 10, pitchDegrees: -50 }}
      onEarth={setEarth}
      panel={<CameraPanel earth={earth} paraglider={paraglider} />}
    >
      <Imagery>
        <MapStyleSource style={style}>
          <GeoJsonSource id="summits" data={summits}>
            <StyleLayer
              id="summit-points"
              type="circle"
              paint={{ 'circle-color': '#e0603a', 'circle-radius': 6, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 }}
            />
            <StyleLayer
              id="summit-names"
              type="symbol"
              layout={{ 'text-field': '{name}', 'text-size': 13, 'text-anchor': 'top', 'text-offset': [0, 0.8] }}
              paint={{ 'text-color': '#1d2333', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 }}
            />
          </GeoJsonSource>
        </MapStyleSource>
      </Imagery>
      <Paraglider onMarker={setParaglider} />
    </ExampleShell>
  )
}
