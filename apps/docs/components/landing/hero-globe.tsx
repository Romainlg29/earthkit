'use client'

import { AtmosphereParameters, prefersWebGLBackend, toCartesian } from '@earthkit/globe'
import { Atmosphere, Earth, Imagery, QuantizedMeshSource, RasterTileSource, Terrain } from '@earthkit/globe/react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useRef, useState } from 'react'
import { MathUtils, Vector3 } from 'three'

// The equinox at 06:25 UTC: dawn runs down 7° W, just beyond the horizon the camera sees, so the sun lights the
// atmosphere along the limb. Fixed, so the hero looks the same at any hour.
const DATE = new Date('2026-03-20T06:25:00Z')

// The camera hangs 900 km over the Atlantic's night side, on the equator under the equinox sun, and looks
// east toward the dawn
const LATITUDE_DEGREES = 0
const START_LONGITUDE_DEGREES = -34
const HEIGHT_METERS = 900_000
const FIELD_OF_VIEW_DEGREES = 38
// How far over the horizon the limb sits, as a share of half the screen's height: near the top edge
const LIMB_FROM_CENTRE = 0.72
// A slow sway east and back, so the page is alive without drawing the eye or reaching the dawn
const SWAY_DEGREES = 1.2
const SWAY_PERIOD_SECONDS = 90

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

/** Places the camera over a longitude, looking east and down so the limb sits near the top of the screen. */
function placeCamera(camera: { position: Vector3; up: Vector3; lookAt: (target: Vector3) => void; updateMatrixWorld: () => void }, longitudeDegrees: number) {
  toCartesian({ longitudeDegrees, latitudeDegrees: LATITUDE_DEGREES, heightMeters: HEIGHT_METERS }, camera.position)
  // Local up and east from neighbouring points, whatever the scene's axes
  toCartesian({ longitudeDegrees, latitudeDegrees: LATITUDE_DEGREES, heightMeters: HEIGHT_METERS + 1000 }, up).sub(camera.position).normalize()
  toCartesian({ longitudeDegrees: longitudeDegrees + 0.01, latitudeDegrees: LATITUDE_DEGREES, heightMeters: HEIGHT_METERS }, east).sub(camera.position).normalize()
  const pitch = MathUtils.degToRad(PITCH_DEGREES)
  forward.copy(east).multiplyScalar(Math.cos(pitch)).addScaledVector(up, -Math.sin(pitch))
  camera.up.copy(up)
  camera.lookAt(target.copy(camera.position).add(forward))
  camera.updateMatrixWorld()
}

/** Sways the camera, unless the reader asked for less motion. */
function Sway() {
  const camera = useThree(state => state.camera)
  const elapsedSeconds = useRef(0)
  const [stillness] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  useFrame((_, deltaSeconds) => {
    if (stillness) return
    elapsedSeconds.current += Math.min(deltaSeconds, 0.1)
    placeCamera(camera, START_LONGITUDE_DEGREES + SWAY_DEGREES * Math.sin((elapsedSeconds.current / SWAY_PERIOD_SECONDS) * Math.PI * 2))
  })
  return null
}

/** The landing's background: a sliver of the Earth from orbit, dawn along its rim, night below. */
export default function HeroGlobe() {
  return (
    <Canvas
      renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }}
      camera={{ fov: FIELD_OF_VIEW_DEGREES, near: 10, far: 1e8 }}
      dpr={[1, 1.5]}
      onCreated={state => placeCamera(state.camera, START_LONGITUDE_DEGREES)}
    >
      <Earth date={DATE}>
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
        <Atmosphere parameters={ATMOSPHERE_PARAMETERS} />
        <Sway />
      </Earth>
    </Canvas>
  )
}
