import { Canvas, useThree } from '@react-three/fiber'
import { setCameraView, type CameraController, type CameraView, type Earth as EarthImpl } from '@earthkit/globe'
import {
  Atmosphere,
  AtmosphereAerialPerspectiveVolume,
  AtmosphereHeightFog,
  AtmosphereLightShafts,
  AtmosphereObjectShadows,
  AtmosphereStandInSky,
  AtmosphereStars,
  Earth,
  EarthControls,
  QuantizedMeshSource,
  QuantizedMeshWaterMask,
  RenderPipeline,
  Terrain,
  useEarth,
} from '@earthkit/globe/react'
import { Bloom, ColorGrading, Vignette } from '@earthkit/postprocessing/react'
import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react'

import { MapControls } from '../controls/MapControls'
import { cameraFromParams, forceWebGL, terrainAttribution, terrainUrl, withAtmosphere, withCinematicLook } from './data'
import type { ExampleShellProps } from './ExampleShell'

/** `?shafts`: the sun shadows (clouds) shadow the haze too, for light shafts. */
const lightShafts = new URLSearchParams(location.search).has('shafts')

const InitialView = ({ view, onEarth }: { view: CameraView; onEarth?: (earth: EarthImpl) => void }) => {
  const camera = useThree(state => state.camera)
  const earth = useEarth()
  const latest = useRef({ view, onEarth })

  latest.current = { view, onEarth }

  useLayoutEffect(() => {
    setCameraView(camera, cameraFromParams(latest.current.view))
    window.earth = earth // the browser checks read earth.inspect()
    window.camera = camera
    latest.current.onEarth?.(earth)
    // Once: the camera is the user's after this
  }, [camera, earth])

  return null
}

/** `<EarthControls>`, with the globe controller `create` makes once on mount (none: the map's own). */
const ShellControls = ({ create, ...props }: ComponentProps<typeof EarthControls> & { create?: (earth: EarthImpl) => CameraController }) => {
  const earth = useEarth()
  const [globe] = useState(() => create?.(earth))

  return <EarthControls globe={globe} {...props} />
}

/** A filmic grade for aerial views: a little punch and colour, a faint glow on the brightest pixels, a soft vignette. */
const CinematicLook = () => (
  <>
    <Bloom strength={0.1} threshold={4} />
    <ColorGrading power={1.15} saturation={1.15} />
    <Vignette strength={0.3} />
  </>
)

/** Plain lights for `?atmosphere=0`. */
const PlainLights = () => {
  return (
    <>
      <ambientLight intensity={0.6} />
      <directionalLight position={[1e7, 0, 1e7]} intensity={2} />
    </>
  )
}

export type ShellCanvasProps = Omit<
  ExampleShellProps,
  'title' | 'description' | 'panel' | 'provider' | 'showCard' | 'overlay' | 'className' | 'date' | 'onEarth'
> & {
  onEarth: (earth: EarthImpl) => void
}

/** The canvas of an example: the globe with its terrain, the example's own layers, the sky and the controls. */
export const ShellCanvas = ({
  camera,
  children,
  terrain,
  exaggeration,
  terrainEdits,
  createTerrainMaterial,
  terrainKey,
  controls,
  createGlobeController,
  controlsKey,
  atmosphere = withAtmosphere,
  atmosphereExposure,
  atmosphereParameters,
  atmosphereSunOcclusion,
  atmosphereHeightFog,
  objectShadows,
  standInSky = true,
  cinematicLook = true,
  atmosphereLoading,
  viewSwitch = false,
  gpuTimings,
  onEarth,
}: ShellCanvasProps) => (
  <Canvas
    renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL, trackTimestamp: gpuTimings }}
    camera={{ fov: 60, near: 1, far: 1e8 }}
    dpr={[1, 2]}
  >
    <Earth>
      <InitialView view={camera} onEarth={onEarth} />
      <Terrain key={terrainKey} exaggeration={exaggeration} edits={terrainEdits} material={createTerrainMaterial}>
        {terrain ?? (
          <QuantizedMeshSource url={terrainUrl} attribution={terrainAttribution}>
            <QuantizedMeshWaterMask />
          </QuantizedMeshSource>
        )}
      </Terrain>
      <RenderPipeline>
        {children}
        {atmosphere ? (
          <Atmosphere exposure={atmosphereExposure} initialParameters={atmosphereParameters} sunOcclusion={atmosphereSunOcclusion} {...atmosphereLoading}>
            <AtmosphereStars />
            <AtmosphereAerialPerspectiveVolume />
            {standInSky ? <AtmosphereStandInSky /> : null}
            {atmosphereHeightFog ? <AtmosphereHeightFog {...atmosphereHeightFog} /> : null}
            {objectShadows ? <AtmosphereObjectShadows {...objectShadows} /> : null}
            {lightShafts ? <AtmosphereLightShafts /> : null}
          </Atmosphere>
        ) : (
          <PlainLights />
        )}
        {atmosphere && cinematicLook && withCinematicLook ? <CinematicLook /> : null}
      </RenderPipeline>
      <ShellControls key={controlsKey} create={createGlobeController} {...controls} />
      <MapControls viewSwitch={viewSwitch} />
    </Earth>
  </Canvas>
)
