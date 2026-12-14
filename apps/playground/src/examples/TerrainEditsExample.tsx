import { TerrainEditSet, type Earth as EarthImpl, type TerrainEdit } from '@earthkit/globe'
import { useEarthEvent } from '@earthkit/globe/react'
import { useTerrainStyle } from '@earthkit/terrain-style/react'
import { useMemo, useState } from 'react'

import { ActionButton, ActionButtons, ControlStatus, SegmentedControl, SliderControl } from './controls'
import { ExampleShell } from './ExampleShell'
import { useFixtures } from './data'

interface Site {
  name: string
  longitudeDegrees: number
  latitudeDegrees: number
  /** Direction of the runway, degrees clockwise from north. */
  runwayHeadingDegrees: number
}

/** A hillside where a runway needs earthworks: live, above Courchevel; with `?fixtures`, a gentle fixture slope. */
const SITE: Site = useFixtures
  ? { name: 'Fixture hillside', longitudeDegrees: -77.15, latitudeDegrees: 0.02, runwayHeadingDegrees: 90 }
  : { name: 'Courchevel hillside', longitudeDegrees: 6.6345, latitudeDegrees: 45.3925, runwayHeadingDegrees: 40 }

const RUNWAY_LENGTH_METERS = 1200
const RUNWAY_WIDTH_METERS = 60
const BRUSH_RADIUS_METERS = 150
const BRUSH_SPACING_METERS = 15
const BRUSH_HEIGHT_METERS = 25

type Tool = 'raise' | 'lower'

/** The runway's corners in the site's local frame: a rectangle along `headingDegrees`, centred on the origin. */
function runwayRing(headingDegrees: number): [number, number][] {
  const heading = (headingDegrees * Math.PI) / 180
  const alongEast = Math.sin(heading)
  const alongNorth = Math.cos(heading)
  const halfLength = RUNWAY_LENGTH_METERS / 2
  const halfWidth = RUNWAY_WIDTH_METERS / 2
  return [
    [-alongEast * halfLength - alongNorth * halfWidth, -alongNorth * halfLength + alongEast * halfWidth],
    [alongEast * halfLength - alongNorth * halfWidth, alongNorth * halfLength + alongEast * halfWidth],
    [alongEast * halfLength + alongNorth * halfWidth, alongNorth * halfLength - alongEast * halfWidth],
    [-alongEast * halfLength + alongNorth * halfWidth, -alongNorth * halfLength - alongEast * halfWidth],
  ]
}

/** Half the side of the square the brush works in, around the site: one delta grid holds every stroke. */
const WORK_AREA_HALF_SIDE_METERS = 2000
const WORK_AREA_SIDE = Math.ceil((2 * WORK_AREA_HALF_SIDE_METERS) / BRUSH_SPACING_METERS) + 1

/**
 * Adds a round brush stroke, `(1 − r²)²` over the brush radius, to the work area's deltas and returns them as a new array.
 * One grid for every stroke keeps the edit set's cost flat however many strokes there are; its outer ring stays 0.
 */
function addBrushStroke(deltasMeters: Float32Array | null, eastMeters: number, northMeters: number, heightMeters: number): Float32Array {
  const next = deltasMeters === null ? new Float32Array(WORK_AREA_SIDE * WORK_AREA_SIDE) : Float32Array.from(deltasMeters)
  const firstColumn = Math.max(1, Math.floor((eastMeters - BRUSH_RADIUS_METERS + WORK_AREA_HALF_SIDE_METERS) / BRUSH_SPACING_METERS))
  const lastColumn = Math.min(WORK_AREA_SIDE - 2, Math.ceil((eastMeters + BRUSH_RADIUS_METERS + WORK_AREA_HALF_SIDE_METERS) / BRUSH_SPACING_METERS))
  const firstRow = Math.max(1, Math.floor((northMeters - BRUSH_RADIUS_METERS + WORK_AREA_HALF_SIDE_METERS) / BRUSH_SPACING_METERS))
  const lastRow = Math.min(WORK_AREA_SIDE - 2, Math.ceil((northMeters + BRUSH_RADIUS_METERS + WORK_AREA_HALF_SIDE_METERS) / BRUSH_SPACING_METERS))
  for (let row = firstRow; row <= lastRow; row++) {
    for (let column = firstColumn; column <= lastColumn; column++) {
      const east = column * BRUSH_SPACING_METERS - WORK_AREA_HALF_SIDE_METERS - eastMeters
      const north = row * BRUSH_SPACING_METERS - WORK_AREA_HALF_SIDE_METERS - northMeters
      const radiusSquared = (east * east + north * north) / (BRUSH_RADIUS_METERS * BRUSH_RADIUS_METERS)
      if (radiusSquared < 1) next[row * WORK_AREA_SIDE + column] = next[row * WORK_AREA_SIDE + column]! + heightMeters * (1 - radiusSquared) ** 2
    }
  }
  return next
}

declare global {
  interface Window {
    /** What the browser check reads: the site and the runway's level, once flattened. */
    terrainEditsExample?: { longitudeDegrees: number; latitudeDegrees: number; runwayHeadingDegrees: number; runwayHeightMeters: number | null; editCount: number; strokeCount: number }
  }
}

/** Tapping the ground with the brush adds a stroke where the tap lands (a raycast, so on the edited ground). */
function Brush({ tool, onStroke }: { tool: Tool; onStroke: (eastMeters: number, northMeters: number, heightMeters: number) => void }) {
  useEarthEvent('click', event => {
    const position = event.geographic
    if (position === null) return
    const frame = new TerrainEditSet({ originLongitudeDegrees: SITE.longitudeDegrees, originLatitudeDegrees: SITE.latitudeDegrees, edits: [] })
    const local = frame.toLocal((position.longitudeDegrees * Math.PI) / 180, (position.latitudeDegrees * Math.PI) / 180, { eastMeters: 0, northMeters: 0 })
    onStroke(local.eastMeters, local.northMeters, tool === 'raise' ? BRUSH_HEIGHT_METERS : -BRUSH_HEIGHT_METERS)
  })
  return null
}

/**
 * `?example=terrain-edits`: terrain edits (`<Terrain edits>`, `TerrainEditSet`). A runway flattened into a hillside with a
 * blend band down to the slope, and a raise and lower brush: tap the ground. The ground is coloured by slope
 * (`@earthkit/terrain-style`), which reads the edited vertices. The tiles move their vertices, so raycasts
 * (the taps), height reads and the flat map follow the edited ground; `sampleEditedHeightMeters` gives the same heights
 * without three.js, for a server or a worker.
 */
export function TerrainEditsExample() {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [runwayHeightMeters, setRunwayHeightMeters] = useState<number | null>(null)
  const [blendWidthMeters, setBlendWidthMeters] = useState(80)
  const [brushDeltasMeters, setBrushDeltasMeters] = useState<Float32Array | null>(null)
  const [strokeCount, setStrokeCount] = useState(0)
  const [tool, setTool] = useState<Tool>('raise')
  const [status, setStatus] = useState('Flatten the runway, then tap the ground to raise or lower it.')
  // Coloured by slope and elevation from the tiles' own vertices: the levelled runway reads as flat ground at once.
  const createTerrainMaterial = useTerrainStyle({ color: 'alpine' })

  const edits = useMemo(() => {
    const list: TerrainEdit[] = []
    if (runwayHeightMeters !== null) list.push({ type: 'flatten', ring: runwayRing(SITE.runwayHeadingDegrees), heightMeters: runwayHeightMeters, blendWidthMeters })
    if (brushDeltasMeters !== null) {
      list.push({
        type: 'heightDeltas',
        southWestEastMeters: -WORK_AREA_HALF_SIDE_METERS,
        southWestNorthMeters: -WORK_AREA_HALF_SIDE_METERS,
        spacingMeters: BRUSH_SPACING_METERS,
        columns: WORK_AREA_SIDE,
        rows: WORK_AREA_SIDE,
        deltasMeters: brushDeltasMeters,
      })
    }
    const editSet = new TerrainEditSet({ originLongitudeDegrees: SITE.longitudeDegrees, originLatitudeDegrees: SITE.latitudeDegrees, edits: list })
    window.terrainEditsExample = { longitudeDegrees: SITE.longitudeDegrees, latitudeDegrees: SITE.latitudeDegrees, runwayHeadingDegrees: SITE.runwayHeadingDegrees, runwayHeightMeters, editCount: list.length, strokeCount }
    return list.length === 0 ? [] : [editSet]
  }, [runwayHeightMeters, blendWidthMeters, brushDeltasMeters, strokeCount])

  const flattenRunway = (): void => {
    if (runwayHeightMeters !== null) return
    // The level of the ground at the runway's middle, before any edit: half cut, half fill.
    const height = earth?.terrain?.sampleElevation((SITE.longitudeDegrees * Math.PI) / 180, (SITE.latitudeDegrees * Math.PI) / 180) ?? null
    if (height === null) return setStatus('The terrain under the runway is still loading: try again in a moment.')
    setRunwayHeightMeters(Math.round(height))
    setStatus(`Runway levelled at ${Math.round(height)} m. Tap the ground to raise or lower it.`)
  }

  return (
    <ExampleShell
      title="Terrain edits"
      description="Flatten a runway into a hillside and reshape the ground with a brush. Raycasts, heights and markers follow the edited ground."
      camera={{ longitudeDegrees: SITE.longitudeDegrees, latitudeDegrees: SITE.latitudeDegrees, heightMeters: useFixtures ? 1020 : 1850, distanceMeters: 3200, headingDegrees: SITE.runwayHeadingDegrees - 60, pitchDegrees: -35 }}
      onEarth={setEarth}
      terrainEdits={edits}
      createTerrainMaterial={createTerrainMaterial}
      panel={
        <>
          <ActionButtons label="Runway">
            <ActionButton onClick={flattenRunway} pressed={runwayHeightMeters !== null}>
              Flatten the runway
            </ActionButton>
            <ActionButton
              onClick={() => {
                setRunwayHeightMeters(null)
                setBrushDeltasMeters(null)
                setStrokeCount(0)
                setStatus('Back to the source terrain.')
              }}
            >
              Clear the edits
            </ActionButton>
          </ActionButtons>
          <SliderControl label="Blend width" value={blendWidthMeters} min={0} max={200} step={10} onValueChange={setBlendWidthMeters} format={value => `${value} m`} />
          <SegmentedControl
            label="Brush"
            value={tool}
            options={[
              { value: 'raise', label: 'Raise', name: 'Raise the ground' },
              { value: 'lower', label: 'Lower', name: 'Lower the ground' },
            ]}
            onValueChange={setTool}
          />
          <ControlStatus>{status}</ControlStatus>
        </>
      }
    >
      <Brush
        tool={tool}
        onStroke={(eastMeters, northMeters, heightMeters) => {
          if (Math.max(Math.abs(eastMeters), Math.abs(northMeters)) > WORK_AREA_HALF_SIDE_METERS - BRUSH_RADIUS_METERS) {
            setStatus(`The brush works within ${WORK_AREA_HALF_SIDE_METERS / 1000} km of the runway: tap closer.`)
            return
          }
          setBrushDeltasMeters(previous => addBrushStroke(previous, eastMeters, northMeters, heightMeters))
          setStrokeCount(previous => previous + 1)
          setStatus(`${heightMeters > 0 ? 'Raised' : 'Lowered'} the ground by up to ${Math.abs(heightMeters)} m.`)
        }}
      />
    </ExampleShell>
  )
}
