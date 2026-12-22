import type { CameraController, CameraView, Earth as EarthImpl } from '@earthkit/globe'
import type { AtmosphereParameters, HeightFogOptions, ObjectShadowOptions } from '@earthkit/globe/atmosphere'
import { EarthProvider, type EarthControls, type Terrain } from '@earthkit/globe/react'
import { Fragment, useEffect, useState, type ComponentProps, type ComponentType, type ReactNode } from 'react'

import { cameraFromParams, useFixtures } from './data'
import { ExampleSidebar, useMediaQuery } from './ExampleSidebar'
import { ShellCanvas } from './ShellCanvas'
import { afternoonSolarHours, cameraLongitude, dateAtLocalSolarHours, parseTimeOfDay, TimeOfDay } from './TimeOfDay'
import './examples.css'

const searchParams = new URLSearchParams(location.search)
/** `?date=<ISO time>` fixes the sun, so browser checks see the same light at any hour. Default: today, in low afternoon light (now under `?fixtures`). */
const requestedDate = new Date(searchParams.get('date') ?? Number.NaN)
const date = Number.isNaN(requestedDate.getTime()) ? undefined : requestedDate
/** `?time=HH:MM`: local solar time at the example's starting view, on the UTC day of `?date`, or today. */
const requestedTimeOfDay = parseTimeOfDay(searchParams.get('time'))

/** `?timings`: GPU timestamps (where the device has them), for the examples that show per-pass times. */
export const trackTimestamp = searchParams.has('timings')
/** `?details=0`: no sidebar or time bar, for the browser checks that read the map's pixels. */
const hideDetails = searchParams.get('details') === '0'

declare global {
  interface Window {
    /** Hides or shows the sidebar and the time bar, for the browser checks. */
    setExampleDetailsHidden?: (hidden: boolean) => void
  }
}

/** The sun's time an example opens at: `?time`, else `?date`, else low afternoon light at its starting view (now under `?fixtures`). */
const initialDate = (view: CameraView, openingSolarHours?: number): Date => {
  const [longitudeDegrees, latitudeDegrees] = cameraFromParams(view).center

  if (requestedTimeOfDay !== null) return dateAtLocalSolarHours(requestedTimeOfDay, longitudeDegrees, date)

  if (date !== undefined) return date

  if (openingSolarHours !== undefined) return dateAtLocalSolarHours(openingSolarHours, longitudeDegrees)

  return useFixtures ? new Date() : dateAtLocalSolarHours(afternoonSolarHours(latitudeDegrees), longitudeDegrees)
}

export interface ExampleShellProps {
  title: string
  /** One or two sentences on what the example shows; plain text or inline elements. */
  description: ReactNode
  camera: CameraView
  /** The local solar time the example opens at, hours, unless `?time` or `?date` says otherwise. Default: low afternoon light. */
  openingSolarHours?: number
  /** Inside `<Earth>`: imagery, markers, hooks. */
  children?: ReactNode
  /** The terrain's source. Default: the quantized-mesh terrain. */
  terrain?: ReactNode
  /** `<Terrain exaggeration>`. */
  exaggeration?: number
  /** `<Terrain edits>`: a stable array (state or `useMemo`). */
  terrainEdits?: ComponentProps<typeof Terrain>['edits']
  /** `<Terrain material>`. */
  createTerrainMaterial?: ComponentProps<typeof Terrain>['material']
  /** `<Terrain key>`: a new one remounts the terrain, so tiles on screen take a new `createTerrainMaterial`. */
  terrainKey?: string
  /** Buttons and inputs under the description. */
  panel?: ReactNode
  /** A plugin's provider (`<DrawProvider>`, or one from `pluginProvider`), placed around the whole example, panel and overlay included. Define it outside render. */
  provider?: ComponentType<{ children?: ReactNode }>
  /** The physically based sky and sun; false lights the map evenly instead. Default: true unless `?atmosphere=0`. */
  atmosphere?: boolean
  /** `<Atmosphere exposure>`: lower for a dim, overcast day. Default: the atmosphere's. */
  atmosphereExposure?: number
  /** `<Atmosphere initialParameters>`, read at mount. A new haze applies live through `useAtmosphere(state => state.setHaze)`. Default: the atmosphere's. */
  atmosphereParameters?: AtmosphereParameters
  /** `<Atmosphere sunOcclusion>`: the overcast's share of the sky, for a scene with no cloud layer. */
  atmosphereSunOcclusion?: number
  /** `<AtmosphereHeightFog>`: a ground fog, live. */
  atmosphereHeightFog?: HeightFogOptions
  /** `<AtmosphereObjectShadows>`: buildings and meshes with `castShadow` cast shadows, live. */
  objectShadows?: ObjectShadowOptions
  /** The cinematic grade (bloom, colour grading, vignette) over the atmosphere; false for an example with its own screen effects. Default: true unless `?look=0` or `?fixtures`. */
  cinematicLook?: boolean
  /** `<AtmosphereStandInSky>`: the approximate sky while the textures load, on while true (live). Default: true. */
  standInSky?: boolean
  /** `<Atmosphere initialCache initialPrecomputedTextures>`, read when it mounts: `atmosphere.reload` applies new ones. */
  atmosphereLoading?: { initialCache?: boolean; initialPrecomputedTextures?: string | URL | ArrayBuffer }
  /** Props for `<EarthControls>`. */
  controls?: ComponentProps<typeof EarthControls>
  /** Makes the controller `<EarthControls globe>` uses instead of the map's own, on mount. Change `controlsKey` with it. */
  createGlobeController?: (earth: EarthImpl) => CameraController
  /** Remounts `<EarthControls>` when it changes, so a new `createGlobeController` takes effect. */
  controlsKey?: string
  /** Receives the vanilla `Earth` once mounted: the panel's buttons drive `earth.camera`. */
  onEarth?: (earth: EarthImpl) => void
  /** Shows the sidebar and the time-of-day bar. Default: true. */
  showCard?: boolean
  /** DOM over the canvas, in its box (a slider's handle). */
  overlay?: ReactNode
  /** The DOM around the canvas, for an example that embeds the map in a page. Default: the whole window. */
  className?: string
  /** The sun's time, overriding `?date`, `?time` and the time-of-day slider (which it hides). Default: the slider's, which opens in low afternoon light (now under `?fixtures`). */
  date?: Date
  /** Show the globe / flat map button in the map controls. Default: false. */
  viewSwitch?: boolean
  /** GPU timestamps for frame and pass times (read when the canvas mounts). Default: `?timings`. */
  gpuTimings?: boolean
}

/**
 * The frame every gallery example shares: a full-window canvas with terrain, the atmosphere and the map controls,
 * the sidebar listing every example with this one's description and controls, and the time-of-day bar. The sidebar
 * collapses to its title on narrow screens so the map stays usable on a phone.
 */
export const ExampleShell = ({
  title,
  description,
  camera,
  openingSolarHours,
  panel,
  provider: PluginProvider = Fragment,
  overlay,
  showCard = true,
  className = 'example-canvas',
  date: dateOverride,
  children,
  onEarth,
  ...canvasProps
}: ExampleShellProps) => {
  const [sunDate, setSunDate] = useState(() => initialDate(camera, openingSolarHours))
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [longitudeDegrees, setLongitudeDegrees] = useState(() => cameraFromParams(camera).center[0])
  // The browser checks clear the map of the sidebar and the time bar (`?details=0`, or `setExampleDetailsHidden`).
  const [detailsHidden, setDetailsHidden] = useState(hideDetails)

  useEffect(() => {
    window.setExampleDetailsHidden = setDetailsHidden
  }, [])
  useEffect(() => {
    if (showCard) document.title = `${title} · earthkit playground`
  }, [title, showCard])
  // A bar of its own at the bottom of the map, or a row in the sidebar where the window is too narrow for both.
  const timeBarInMap = useMediaQuery('(min-width: 700px)')
  const timeOfDay = (variant: 'bar' | 'row') =>
    dateOverride === undefined ? <TimeOfDay date={sunDate} onChange={setSunDate} longitudeDegrees={longitudeDegrees} variant={variant} /> : null
  const handleEarth = (mounted: EarthImpl) => {
    setEarth(mounted)
    onEarth?.(mounted)
  }

  // The slider reads local solar time where the camera came to rest: follow it after each move.
  useEffect(() => {
    if (!earth) return

    const follow = () => setLongitudeDegrees(current => cameraLongitude(earth, current))

    earth.addEventListener('moveend', follow)

    return () => earth.removeEventListener('moveend', follow)
  }, [earth])

  return (
    <EarthProvider date={dateOverride ?? sunDate}>
      <PluginProvider>
        <div className={className}>
          <ShellCanvas {...canvasProps} gpuTimings={canvasProps.gpuTimings ?? trackTimestamp} camera={camera} onEarth={handleEarth}>
            {children}
          </ShellCanvas>
          {overlay}
          {showCard && !detailsHidden ? (
            <ExampleSidebar title={title} description={description} panel={panel} footer={timeBarInMap ? null : timeOfDay('row')} />
          ) : null}
          {showCard && !detailsHidden && timeBarInMap ? timeOfDay('bar') : null}
        </div>
      </PluginProvider>
    </EarthProvider>
  )
}
