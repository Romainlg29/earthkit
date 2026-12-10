import { FirstPersonController, FlyController, geodeticFromCartesian, groundHeightMeters, OrbitTargetController } from '@earthkit/controls'
import { toCartesian, type CameraController, type Earth as EarthImpl } from '@earthkit/globe'
import { EarthControlsBoxZoom, EarthControlsDoubleClickZoom, Imagery, MapStyleSource, useEarth } from '@earthkit/globe/react'
import { useThree } from '@react-three/fiber'
import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react'

import { ControlStatus, SegmentedControl } from './controls'
import { rasterBasemapStyle, useFixtures } from './data'
import { ExampleShell } from './ExampleShell'
import { FIXTURE_PEAK } from './places'

/** Where the example starts, and the summit the orbit circles: Mont Blanc, or the fixture's peak. */
const START = useFixtures ? FIXTURE_PEAK.view : { longitudeDegrees: 6.87, latitudeDegrees: 45.9, heightMeters: 1000, distanceMeters: 9000, headingDegrees: 200, pitchDegrees: -20 }
const SUMMIT = useFixtures ? { longitudeDegrees: -90, latitudeDegrees: 0, heightMeters: 3900 } : { longitudeDegrees: 6.8652, latitudeDegrees: 45.8326, heightMeters: 4806 }

type Mode = 'map' | 'walk' | 'fly' | 'orbit'

/** Each mode's controller (`@earthkit/controls`), made when the controls mount. The map's own needs none. */
const CONTROLLERS: Record<Mode, ((earth: EarthImpl) => CameraController) | undefined> = {
  map: undefined,
  walk: earth => new FirstPersonController(earth),
  fly: earth => new FlyController(earth),
  orbit: earth => {
    const orbit = new OrbitTargetController(earth, { target: SUMMIT, distanceMeters: useFixtures ? 3000 : 6000, pitchDegrees: -25 })
    orbit.autoRotateRadiansPerSecond = 0.1
    return orbit
  },
}

const HINTS: Record<Mode, string> = {
  map: 'Drag to pan, right drag or Shift + drag to turn, scroll to zoom.',
  walk: 'Click the map, then W A S D to walk (Shift runs) and drag to look. The eyes stay 1.7 m above the ground.',
  fly: 'Click the map, then W A S D to fly, E or Space up, Q or C down, Shift faster, and drag to look. The speed grows with the height.',
  orbit: 'The camera circles the summit. Drag to turn around it and scroll to come closer.',
}

declare global {
  interface Window {
    /** The browser check's handle: switch modes and read the camera's height above the ground. */
    controllersExample?: { setMode: (mode: Mode) => void; heightAboveGroundMeters: () => number | null; distanceToSummitMeters: () => number; position: () => number[] }
  }
}

/** Hands the browser check the mode switch and the camera's height above the ground under it. */
const CheckHandle = ({ setMode }: { setMode: Dispatch<SetStateAction<Mode>> }) => {
  const earth = useEarth()
  const camera = useThree(state => state.camera)
  useEffect(() => {
    window.controllersExample = {
      setMode,
      heightAboveGroundMeters: () => {
        const ground = groundHeightMeters(earth, camera.position)
        return ground === null ? null : geodeticFromCartesian(camera.position).heightMeters - ground
      },
      distanceToSummitMeters: () => camera.position.distanceTo(toCartesian(SUMMIT)),
      position: () => camera.position.toArray(),
    }
    return () => {
      window.controllersExample = undefined
    }
  }, [earth, camera, setMode])
  return null
}

/**
 * `?example=controllers`: the camera controllers of `@earthkit/controls` (walk, drone, orbit) in place of the map's
 * own, switched from the panel. Each is passed to `<EarthControls globe>`, remounted with a key, keyboard part left out.
 */
export const ControllersExample = () => {
  const [mode, setMode] = useState<Mode>('map')
  const style = useMemo(() => rasterBasemapStyle(), [])

  return (
    <ExampleShell
      title="Camera controllers"
      description="Walk on the terrain, fly a drone or orbit a summit, with @earthkit/controls. Each controller replaces the map's own; write your own on the same interface."
      camera={START}
      createGlobeController={CONTROLLERS[mode]}
      controlsKey={mode}
      controls={{ children: mode === 'map' ? undefined : [<EarthControlsBoxZoom key="box" />, <EarthControlsDoubleClickZoom key="double" />] }}
      panel={
        <>
          <SegmentedControl
            label="Camera"
            value={mode}
            options={[
              { value: 'map', label: 'Map' },
              { value: 'walk', label: 'Walk' },
              { value: 'fly', label: 'Fly' },
              { value: 'orbit', label: 'Orbit' },
            ]}
            onValueChange={setMode}
          />
          <ControlStatus>{HINTS[mode]}</ControlStatus>
        </>
      }
    >
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
      <CheckHandle setMode={setMode} />
    </ExampleShell>
  )
}
