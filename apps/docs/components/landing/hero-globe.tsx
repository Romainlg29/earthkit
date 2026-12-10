'use client'

import { AtmosphereParameters } from '@earthkit/globe/atmosphere'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import { toCartesian } from '@earthkit/globe'
import { Clouds } from '@earthkit/clouds/react'
import {
  Atmosphere,
  AtmosphereStandInSky,
  AtmosphereStars,
  Earth,
  EarthProvider,
  EarthControls,
  EarthControlsBoxZoom,
  EarthControlsDoubleClickZoom,
  Imagery,
  QuantizedMeshSource,
  RasterTileSource,
  Terrain,
  useAtmosphereInstance,
  useEarth,
  RenderPipeline,
} from '@earthkit/globe/react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useRef, useState } from 'react'
import { MathUtils, Vector3 } from 'three'

// The equinox at 06:25 UTC: dawn runs down 7° W, just beyond the horizon the camera sees, so the sun lights the
// atmosphere along the limb. The same start at any hour of the reader's day.
const START_MILLISECONDS = Date.parse('2026-03-20T06:25:00Z')
const START_DATE = new Date(START_MILLISECONDS)
// Then time runs an hour every 30 seconds: the day comes over the horizon and up to the camera, lighting the clouds.
const TIME_SCALE = 120
// Once the morning reaches the middle of the screen (2.5 hours, 75 seconds), a fade to black and back to dawn
const LOOP_MILLISECONDS = 2.5 * 3_600_000
const FADE_SECONDS = 1.5

// The camera hangs 900 km over the Atlantic's night side, on the equator under the equinox sun, and looks
// east toward the dawn
const LATITUDE_DEGREES = 0
const LONGITUDE_DEGREES = -34
const HEIGHT_METERS = 900_000
const FIELD_OF_VIEW_DEGREES = 38
// How far over the horizon the limb sits, as a share of half the screen's height: near the top edge
const LIMB_FROM_CENTRE = 0.72

const EARTH_RADIUS_METERS = 6_371_000
// The horizon dips below level by acos(R / (R + h)) from this height
const HORIZON_DIP_DEGREES = MathUtils.radToDeg(Math.acos(EARTH_RADIUS_METERS / (EARTH_RADIUS_METERS + HEIGHT_METERS)))
// Looking down by the dip puts the horizon at the centre; further down lifts it toward the top
const PITCH_DEGREES = HORIZON_DIP_DEGREES + (FIELD_OF_VIEW_DEGREES / 2) * LIMB_FROM_CENTRE

// The first screen of the site: Hillaire's multiple-scattering table instead of the iterated orders generates the
// lookup textures about six times faster on a first visit (later visits load them from IndexedDB either way)
const ATMOSPHERE_PARAMETERS = AtmosphereParameters.create({ multipleScattering: 'approximated' })

const up = new Vector3()
const east = new Vector3()
const forward = new Vector3()
const target = new Vector3()

/** Places the camera at the start, over a longitude, looking east and down so the limb sits near the top of the screen. */
const placeCamera = (
  camera: { position: Vector3; up: Vector3; lookAt: (target: Vector3) => void; updateMatrixWorld: () => void },
  longitudeDegrees: number,
) => {
  toCartesian([longitudeDegrees, LATITUDE_DEGREES, HEIGHT_METERS], camera.position)
  // Local up and east from neighbouring points, whatever the scene's axes
  toCartesian([longitudeDegrees, LATITUDE_DEGREES, HEIGHT_METERS + 1000], up)
    .sub(camera.position)
    .normalize()
  toCartesian([longitudeDegrees + 0.01, LATITUDE_DEGREES, HEIGHT_METERS], east)
    .sub(camera.position)
    .normalize()
  const pitch = MathUtils.degToRad(PITCH_DEGREES)

  forward.copy(east).multiplyScalar(Math.cos(pitch)).addScaledVector(up, -Math.sin(pitch))
  camera.up.copy(up)
  camera.lookAt(target.copy(camera.position).add(forward))
  camera.updateMatrixWorld()
}

/**
 * Runs the sun's clock fast from dawn, and starts over behind a fade to black. Still for readers who asked for less
 * motion.
 */
const TimeLapse = ({ running }: { running: boolean }) => {
  const earth = useEarth()
  const canvas = useThree(state => state.renderer.domElement)
  const elapsedMilliseconds = useRef(0)
  const [stillness] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)

  useFrame((_state, deltaSeconds) => {
    if (stillness || !running) return

    const advanceMilliseconds = Math.min(deltaSeconds, 0.1) * 1000 * TIME_SCALE

    elapsedMilliseconds.current += advanceMilliseconds
    const fadeMilliseconds = FADE_SECONDS * 1000 * TIME_SCALE

    if (elapsedMilliseconds.current > LOOP_MILLISECONDS + fadeMilliseconds) elapsedMilliseconds.current = 0

    // Faded out over the loop's last seconds, back in once it starts again
    canvas.style.opacity = elapsedMilliseconds.current > LOOP_MILLISECONDS ? '0' : '1'
    earth.date = new Date(START_MILLISECONDS + elapsedMilliseconds.current)
  })

  return null
}

// Frames to wait after the clouds mount before showing the globe: their shaders compile on the first ones
const SETTLE_FRAMES = 12

/**
 * Brings the scene up in stages so no single frame does all the work: the atmosphere's lookup textures first (a few
 * milliseconds of GPU per frame, or a read from IndexedDB on later visits), then the clouds, then a fade in once their shaders have compiled.
 */
const Stages = ({ onReady }: { onReady: () => void }) => {
  const atmosphere = useAtmosphereInstance()
  const [stage, setStage] = useState<'atmosphere' | 'clouds' | 'ready'>('atmosphere')
  const framesSinceClouds = useRef(0)

  useFrame(() => {
    // The textures are in once their generation time is known, before `ready` settles (it also reads the skylight
    // back to the CPU, which the hero does not need); a failed generation moves on too, without a sky
    const texturesDone = atmosphere.generationTimeMilliseconds !== null || (atmosphere.ready !== null && !atmosphere.generating)

    if (stage === 'atmosphere' && texturesDone) setStage('clouds')
    else if (stage === 'clouds' && ++framesSinceClouds.current > SETTLE_FRAMES) {
      setStage('ready')
      onReady()
    }
  })

  return (
    <>
      {stage !== 'atmosphere' && <Clouds coverage={0.35} />}
      <TimeLapse running={stage === 'ready'} />
    </>
  )
}

/** The landing's background: a sliver of the Earth from orbit, dawn along its rim, night below. */
export default function HeroGlobe({ onReady }: { onReady: () => void }) {
  return (
    <EarthProvider date={START_DATE}>
      <Canvas
        renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }}
        camera={{ fov: FIELD_OF_VIEW_DEGREES, near: 10, far: 1e8 }}
        dpr={[1, 1.25]}
        onCreated={state => placeCamera(state.camera, LONGITUDE_DEGREES)}
      >
        <Earth>
          <Terrain>
            <QuantizedMeshSource url="https://terrain.reearth.land/cesium-mesh/ellipsoid/" attribution="Terrain: Re:Earth Terrain, Mapterhorn" />
          </Terrain>
          <Imagery>
            <RasterTileSource
              url="https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg"
              levels={15}
              attribution='<a href="https://s2maps.eu">Sentinel-2 cloudless</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020)'
            />
          </Imagery>
          {/* Under the default exposure: a darker, moodier morning that keeps the title readable */}
          <RenderPipeline>
            <Atmosphere initialParameters={ATMOSPHERE_PARAMETERS} exposure={5}>
              <AtmosphereStars />
              <AtmosphereStandInSky />
              <Stages onReady={onReady} />
            </Atmosphere>
          </RenderPipeline>
          {/* The landing page does not scroll: the wheel and one finger move the globe directly */}
          <EarthControls label="The Earth at dawn">
            <EarthControlsBoxZoom />
            <EarthControlsDoubleClickZoom />
          </EarthControls>
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
