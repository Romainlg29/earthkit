import type { Earth as EarthImpl } from '@earthkit/globe'
import { eastNorthUpAxes, geodeticToEarthCentered } from '@earthkit/globe/geodesy'
import type { Moon as MoonPlugin } from '@earthkit/moon'
import { Moon, useMoonMap } from '@earthkit/moon/react'
import { useThree } from '@react-three/fiber'
import { useEffect, useRef, useState } from 'react'
import type { PerspectiveCamera } from 'three'

import { ActionButton, SwitchControl } from './controls'
import { ExampleShell } from './ExampleShell'
import { PlaceSelect } from './PlaceSelect'
import { placesFor, type Place } from './places'

const PLACES = placesFor(
  [
    { name: 'The Pic du Midi', view: { center: [0.1423, 42.9364, 2877], distanceMeters: 30, headingDegrees: 160, pitchDegrees: 25 } },
    { name: 'The Atacama', view: { center: [-70.4045, -24.6272, 2635], distanceMeters: 30, headingDegrees: 0, pitchDegrees: 30 } },
  ],
  [{ name: 'The fixture hills', view: { center: [-90, 0, 3900], distanceMeters: 30, headingDegrees: 0, pitchDegrees: 40 } }],
)
const query = new URLSearchParams(location.search)
/** `?moonMap=<url>`: an equirectangular map of the Moon (NASA's CGI Moon Kit, for one); else a made-up surface. */
const mapUrl = query.get('moonMap')
/** `?telescope`: open looking at the Moon through a 1.5° field of view. */
const openInTelescope = query.has('telescope')
const TELESCOPE_FIELD_OF_VIEW_DEGREES = 1.5
const DEGREES = 180 / Math.PI
const observerScratch = [0, 0, 0]

/** The compass direction and the elevation of the Moon from a place, degrees. */
const moonFrom = (moon: MoonPlugin, place: Place): { headingDegrees: number; pitchDegrees: number } => {
  const [longitude, latitude, height = 0] = place.view.center
  const { east, north, up } = eastNorthUpAxes(longitude / DEGREES, latitude / DEGREES)

  geodeticToEarthCentered(longitude / DEGREES, latitude / DEGREES, height, observerScratch)
  const toMoon = moon.position.clone().multiplyScalar(1000).sub({ x: observerScratch[0]!, y: observerScratch[1]!, z: observerScratch[2]! }).normalize()
  const along = (axis: [number, number, number]) => toMoon.x * axis[0] + toMoon.y * axis[1] + toMoon.z * axis[2]

  return { headingDegrees: (Math.atan2(along(east), along(north)) * DEGREES + 360) % 360, pitchDegrees: Math.asin(along(up)) * DEGREES }
}

/** Turns the camera's field of view to a telescope's and back. */
const Telescope = ({ on }: { on: boolean }) => {
  const camera = useThree(state => state.camera) as PerspectiveCamera

  useEffect(() => {
    const before = camera.fov

    if (!on) return

    camera.fov = TELESCOPE_FIELD_OF_VIEW_DEGREES
    camera.updateProjectionMatrix()

    return () => {
      camera.fov = before
      camera.updateProjectionMatrix()
    }
  }, [camera, on])

  return null
}

/**
 * `?example=moon`: the real Moon. `<Moon>` places it to a few arcseconds, turns it with its libration, maps its surface
 * (`?moonMap=<url>`, or a made-up one) and lights its night side with earthshine. Look at it through the telescope.
 */
export const MoonExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [real, setReal] = useState(true)
  const [earthshine, setEarthshine] = useState(true)
  const [telescope, setTelescope] = useState(openInTelescope)
  const moon = useRef<MoonPlugin>(null)
  const map = useMoonMap(mapUrl)
  const place = PLACES[0]!

  const lookAtMoon = () => {
    if (moon.current === null || earth === null) return

    // From wherever the camera stands now, so after a place is picked too.
    // Without a height, the centre sits on the loaded terrain: the screen's centre is sky, which reads as sea level.
    const [longitude, latitude] = earth.camera.getView().center
    const here: Place = { name: '', view: { ...place.view, center: [longitude, latitude] } }

    void earth.camera.flyTo({ ...here.view, ...moonFrom(moon.current, here) })
  }

  useEffect(() => {
    if (!openInTelescope || earth === null) return

    // Once the plugin has placed the Moon, on the first frames.
    const id = setInterval(() => {
      if (moon.current === null || moon.current.position.lengthSq() === 0) return

      earth.camera.jumpTo({ ...place.view, ...moonFrom(moon.current, place) })
      clearInterval(id)
    }, 100)

    return () => clearInterval(id)
  }, [earth, place])

  return (
    <ExampleShell
      title="Moon"
      description="The Moon at its place to a few arcseconds, turned by its libration, with its surface map and earthshine. Look at it through the telescope."
      camera={place.view}
      openingSolarHours={23}
      onEarth={setEarth}
      panel={
        <>
          <PlaceSelect label="Place" places={PLACES} earth={earth} />
          <ActionButton onClick={lookAtMoon}>Look at the Moon</ActionButton>
          <SwitchControl label="Telescope" checked={telescope} onCheckedChange={setTelescope} />
          <SwitchControl label="Real Moon" checked={real} onCheckedChange={setReal} />
          <SwitchControl label="Earthshine" checked={earthshine} onCheckedChange={setEarthshine} />
        </>
      }
    >
      <Telescope on={telescope} />
      {real ? <Moon ref={moon} map={map} earthshineIntensity={earthshine ? 1 : 0} /> : null}
    </ExampleShell>
  )
}
