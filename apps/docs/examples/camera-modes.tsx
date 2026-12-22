import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { FirstPersonController, FlyController, OrbitTargetController } from '@earthkit/controls'
import { useCameraController } from '@earthkit/controls/react'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import { type CameraController, type GeographicTuple, type Earth as EarthInstance } from '@earthkit/globe'
import {
  Atmosphere,
  AtmosphereStandInSky,
  AttributionControl,
  Controls,
  Earth,
  EarthProvider,
  EarthControls,
  EarthControlsBoxZoom,
  EarthControlsDoubleClickZoom,
  Imagery,
  RasterDemSource,
  RasterTileSource,
  Terrain,
  RenderPipeline,
} from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'
import { useState } from 'react'

const MONT_BLANC: GeographicTuple = [6.8652, 45.8326, 4806]

/** Each mode's controller, made on mount. The map's own controller needs none. */
const MODES = {
  map: null,
  walk: (earth: EarthInstance) => new FirstPersonController(earth),
  fly: (earth: EarthInstance) => new FlyController(earth),
  orbit: (earth: EarthInstance) => {
    const orbit = new OrbitTargetController(earth, { target: MONT_BLANC, distanceMeters: 6000, pitchDegrees: -25 })

    orbit.autoRotateRadiansPerSecond = 0.1

    return orbit
  },
} satisfies Record<string, ((earth: EarthInstance) => CameraController) | null>

type Mode = keyof typeof MODES

/** `<EarthControls>` with one of the package's controllers. Its arrows would fight the controller, so the keyboard part is left out. */
const CustomControls = ({ create }: { create: (earth: EarthInstance) => CameraController }) => {
  const controller = useCameraController(create)

  return (
    <EarthControls globe={controller}>
      <EarthControlsBoxZoom />
      <EarthControlsDoubleClickZoom />
    </EarthControls>
  )
}

/** The map's controls, walking, a drone and an orbit around Mont Blanc: click the map, then W A S D and the mouse. */
export default function CameraModes() {
  const [mode, setMode] = useState<Mode>('fly')
  const create = MODES[mode]

  return (
    <EarthProvider initialView={{ center: [6.87, 45.9], zoom: 12.5, headingDegrees: 200, pitchDegrees: -20 }}>
      <Canvas
        renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }}
        camera={{ fov: 60, near: 1, far: 1e8 }}
        dpr={[1, 1.5]}
      >
        <Earth>
          <Terrain>
            <RasterDemSource
              url="https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
              encoding="terrarium"
              maximumZoom={15}
              attribution='Elevation: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Mapzen Terrain Tiles</a>'
            />
          </Terrain>
          <Imagery>
            <RasterTileSource
              url="https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg"
              levels={15}
              attribution='<a href="https://s2maps.eu">Sentinel-2 cloudless</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020)'
            />
          </Imagery>
          <RenderPipeline>
            <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl}>
              <AtmosphereStandInSky />
            </Atmosphere>
          </RenderPipeline>
          {/* A controller is read on mount: the key remounts the controls when the mode changes */}
          {create === null ? <EarthControls key="map" /> : <CustomControls key={mode} create={create} />}
          <Controls className="example-panel">
            {(Object.keys(MODES) as Mode[]).map(name => (
              <button key={name} type="button" aria-pressed={mode === name} onClick={() => setMode(name)}>
                {name}
              </button>
            ))}
          </Controls>
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
