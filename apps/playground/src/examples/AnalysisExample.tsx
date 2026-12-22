import type { Earth as EarthImpl, EarthEventMap } from '@earthkit/globe'
import {
  computeCutAndFill,
  createTerrainHeightQuery,
  type CutAndFillResult,
  type LineOfSight as LineOfSightImpl,
  type Sight,
  type SunHours as SunHoursImpl,
  type Viewshed as ViewshedImpl,
} from '@earthkit/analysis'
import { Contours, LineOfSight, SunHours, useAnalysis, Viewshed } from '@earthkit/analysis/react'
import { Imagery, RasterTileSource } from '@earthkit/globe/react'
import { useEffect, useMemo, useState } from 'react'

import { ActionButton, ActionButtons, ControlStatus, SegmentedControl, SliderControl, SwitchControl } from './controls'
import { satelliteAttribution, satelliteTilesUrl, useFixtures } from './data'
import { ExampleShell } from './ExampleShell'
import { placesFor, type Place } from './places'

type Tool = 'viewshed' | 'sight' | 'sun'

const requested = new URLSearchParams(location.search).get('tool') as Tool | null
const [PLACE] = placesFor<Place>(
  [{ name: 'Chamonix', view: { center: [6.87, 45.92, 1000], distanceMeters: 16_000, headingDegrees: 30, pitchDegrees: -50 } }],
  // A slope of the fixture terrain, which rolls gently: 100 m over the square looked at.
  [{ name: 'Fixture slope', view: { center: [-83.8, 4.3, 2000], distanceMeters: 16_000, headingDegrees: 30, pitchDegrees: -50 } }],
) as [Place]
const CENTER: [number, number] = [PLACE.view.center[0], PLACE.view.center[1]]
const RADIUS_METERS = 4000
const percent = (share: number) => `${Math.round(share * 100)} %`

/** A square of 600 m around a place, as a GeoJSON polygon's coordinates. */
const plotAround = ([longitude, latitude]: [number, number]): [number, number][][] => {
  const up = 300 / 111_195
  const across = up / Math.cos((latitude * Math.PI) / 180)

  return [
    [
      [longitude - across, latitude - up],
      [longitude + across, latitude - up],
      [longitude + across, latitude + up],
      [longitude - across, latitude + up],
    ],
  ]
}

const ViewshedStatus = ({ viewshed }: { viewshed: ViewshedImpl | null }) => {
  const state = useAnalysis(viewshed)

  return (
    <ControlStatus>
      {state?.result == null
        ? 'Looking around…'
        : `${percent(state.result.visibleShare)} of the ground is in view, ${(state.result.visibleAreaSquareMeters / 1e6).toFixed(1)} km².`}
    </ControlStatus>
  )
}

const SunStatus = ({ sunHours, position }: { sunHours: SunHoursImpl | null; position: [number, number] }) => {
  const state = useAnalysis(sunHours)
  const hours = sunHours?.hoursAt(...position) ?? null

  return (
    <ControlStatus>
      {state?.result == null || hours === null
        ? 'Following the sun…'
        : `${hours.toFixed(1)} h of sunshine at the point, of ${state.result.daylightHours.toFixed(1)} h of daylight.`}
    </ControlStatus>
  )
}

const SightStatus = ({ lineOfSight }: { lineOfSight: LineOfSightImpl | null }) => {
  const result = useAnalysis(lineOfSight)?.results[0]

  if (result == null) return <ControlStatus>Click the map for the line&apos;s end.</ControlStatus>

  return (
    <ControlStatus>
      {result.visible
        ? `In view, ${(result.distanceMeters / 1000).toFixed(1)} km away.`
        : `The ground is in the way after ${((result.obstruction?.distanceMeters ?? 0) / 1000).toFixed(1)} km of ${(result.distanceMeters / 1000).toFixed(1)}.`}
    </ControlStatus>
  )
}

/** `window.analysis` lets the browser checks read the results. */
const expose = (analysis: ViewshedImpl | SunHoursImpl | LineOfSightImpl | null) => {
  if (analysis !== null) (window as unknown as { analysis: unknown }).analysis = analysis
}

/** The day the sun is followed: the 21st, so June and December are the solstices. */
const dayOf = (month: number) => new Date(Date.UTC(2026, month, 21, 12))

/** The place looked from or at: it moves where the map is clicked. */
const usePoint = (earth: EarthImpl | null) => {
  const [point, setPoint] = useState(CENTER)

  useEffect(() => {
    const move = ({ geographic }: EarthEventMap['click']) => {
      if (geographic !== null) setPoint([geographic[0], geographic[1]])
    }

    earth?.addEventListener('click', move)

    return () => earth?.removeEventListener('click', move)
  }, [earth])

  return point
}

/** Levels the ground around the point, for as long as the point stays. */
const LevelGround = ({ earth, point }: { earth: EarthImpl | null; point: [number, number] }) => {
  const [leveling, setLeveling] = useState<{ point: [number, number]; result: CutAndFillResult } | null>(null)

  return (
    <>
      <ActionButtons label="Level 600 × 600 m at the point">
        <ActionButton
          disabled={earth === null}
          onClick={() => setLeveling({ point, result: computeCutAndFill(plotAround(point), createTerrainHeightQuery(earth!)) })}
        >
          Cut and fill
        </ActionButton>
      </ActionButtons>
      {leveling?.point === point ? (
        <ControlStatus>
          {`Level at ${Math.round(leveling.result.targetHeightMeters)} m, moving ${Math.round(leveling.result.cutCubicMeters).toLocaleString('en')} m³ of earth.`}
        </ControlStatus>
      ) : null}
    </>
  )
}

const MonthSlider = ({ month, onChange }: { month: number; onChange: (month: number) => void }) => (
  <SliderControl
    label="Month"
    value={month}
    min={0}
    max={11}
    step={1}
    format={value => dayOf(value).toLocaleString('en', { month: 'long' })}
    onValueChange={onChange}
  />
)

const TOOLS = [
  { value: 'viewshed', label: 'View' },
  { value: 'sight', label: 'Line of sight' },
  { value: 'sun', label: 'Sunshine' },
] as const

/**
 * `?example=analysis`: viewshed, line of sight, hours of sunshine, cut and fill and contours of `@earthkit/analysis`, over the
 * loaded terrain. Click to move the point. `?tool=` picks one.
 */
export const AnalysisExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [tool, setTool] = useState<Tool>(requested ?? 'viewshed')
  const [height, setHeight] = useState(10)
  const [month, setMonth] = useState(11)
  const [contours, setContours] = useState(true)
  const [viewshed, setViewshed] = useState<ViewshedImpl | null>(null)
  const [sunHours, setSunHours] = useState<SunHoursImpl | null>(null)
  const [lineOfSight, setLineOfSight] = useState<LineOfSightImpl | null>(null)
  const point = usePoint(earth)
  // A new array looks along its lines again.
  const sights = useMemo<Sight[]>(() => {
    const target: [number, number] = point === CENTER ? [CENTER[0] + 0.03, CENTER[1] + 0.01] : point

    return [{ observer: { position: CENTER, heightAboveGroundMeters: height }, target: { position: target } }]
  }, [point, height])

  useEffect(() => expose({ viewshed, sun: sunHours, sight: lineOfSight }[tool]), [tool, viewshed, sunHours, lineOfSight])

  return (
    <ExampleShell
      title="Terrain analysis"
      description="What can be seen from a point, whether two places see each other, how many hours of sunshine the ground gets, and how much earth to move to level it: all worked out in the browser from the terrain on the screen. Click the map to move the point."
      camera={PLACE.view}
      onEarth={setEarth}
      panel={
        <>
          <SegmentedControl label="Analysis" value={tool} options={TOOLS} onValueChange={(value: Tool) => setTool(value)} />
          {tool === 'sun' ? (
            <MonthSlider month={month} onChange={setMonth} />
          ) : (
            <SliderControl label="Height above the ground" value={height} min={2} max={200} step={2} format={value => `${value} m`} onValueChange={setHeight} />
          )}
          {tool === 'viewshed' ? <ViewshedStatus viewshed={viewshed} /> : null}
          {tool === 'sight' ? <SightStatus lineOfSight={lineOfSight} /> : null}
          {tool === 'sun' ? <SunStatus sunHours={sunHours} position={point} /> : null}
          <SwitchControl label="Contour lines" checked={contours} onCheckedChange={setContours} />
          <LevelGround earth={earth} point={point} />
        </>
      }
    >
      <Imagery>
        <RasterTileSource url={satelliteTilesUrl} levels={useFixtures ? 19 : 15} attribution={satelliteAttribution} />
      </Imagery>
      {tool === 'viewshed' ? <Viewshed ref={setViewshed} observer={point} observerHeightMeters={height} radiusMeters={RADIUS_METERS} /> : null}
      {tool === 'sight' ? <LineOfSight ref={setLineOfSight} sights={sights} /> : null}
      {tool === 'sun' ? <SunHours ref={setSunHours} center={point} radiusMeters={RADIUS_METERS} date={dayOf(month)} /> : null}
      {contours ? <Contours intervalMeters={useFixtures ? 5 : null} color="#3d2b1a" opacity={0.6} /> : null}
    </ExampleShell>
  )
}
