import { TerrainEditSet, type Earth as EarthImpl, type LocalPointMeters, type TerrainEdit } from '@earthkit/globe'
import { useEarthEvent, useInstance } from '@earthkit/globe/react'
import { useTerrainStyle } from '@earthkit/terrain-style/react'
import { useEffect, useMemo, useState } from 'react'

import { ActionButton, ActionButtons, ControlStatus, SegmentedControl, SliderControl } from './controls'
import { useFixtures } from './data'
import { ExampleShell } from './ExampleShell'
import { addBrushStroke, BRUSH_HEIGHT_METERS, BRUSH_RADIUS_METERS, brushEdit, WORK_AREA_HALF_SIDE_METERS } from './terrainEditsBrush'

interface Site {
  position: [longitudeDegrees: number, latitudeDegrees: number]
  /** Direction of the runway, degrees clockwise from north. */
  runwayHeadingDegrees: number
}

/** A hillside where a runway needs earthworks: live, above Courchevel; with `?fixtures`, a gentle fixture slope. */
const SITE: Site = useFixtures ? { position: [-77.15, 0.02], runwayHeadingDegrees: 90 } : { position: [6.6345, 45.3925], runwayHeadingDegrees: 40 }

const RUNWAY_LENGTH_METERS = 1200
const RUNWAY_WIDTH_METERS = 60
const RADIANS = Math.PI / 180

type Tool = 'raise' | 'lower'

/** The runway's corners in the site's local frame: a rectangle along `headingDegrees`, centred on the origin. */
const runwayRing = (headingDegrees: number): [number, number][] => {
  const east = Math.sin(headingDegrees * RADIANS)
  const north = Math.cos(headingDegrees * RADIANS)
  const corner = (alongMeters: number, acrossMeters: number): [number, number] => [
    east * alongMeters + north * acrossMeters,
    north * alongMeters - east * acrossMeters,
  ]
  const halfLength = RUNWAY_LENGTH_METERS / 2
  const halfWidth = RUNWAY_WIDTH_METERS / 2

  return [corner(-halfLength, -halfWidth), corner(halfLength, -halfWidth), corner(halfLength, halfWidth), corner(-halfLength, halfWidth)]
}

declare global {
  interface Window {
    /** What the browser check reads: the site and the runway's level, once flattened. */
    terrainEditsExample?: Site & { runwayHeightMeters: number | null }
  }
}

/** Turns taps into points of the site's local frame. */
const SITE_FRAME = new TerrainEditSet({ origin: SITE.position, edits: [] })

/** Tapping the ground with the brush adds a stroke where the tap lands (a raycast, so on the edited ground). */
const Brush = ({ onStroke }: { onStroke: (point: LocalPointMeters) => void }) => {
  useEarthEvent('click', event => {
    if (event.geographic === null) return

    const [longitudeDegrees, latitudeDegrees] = event.geographic

    onStroke(SITE_FRAME.toLocal(longitudeDegrees * RADIANS, latitudeDegrees * RADIANS, { eastMeters: 0, northMeters: 0 }))
  })

  return null
}

/** The edits: the runway, once levelled, then the brush's strokes over it. */
const useSiteEdits = () => {
  const [runwayHeightMeters, setRunwayHeightMeters] = useState<number | null>(null)
  const [blendWidthMeters, setBlendWidthMeters] = useState(80)
  const [brushDeltasMeters, setBrushDeltasMeters] = useState<Float32Array | null>(null)

  const siteEdits = useMemo(() => {
    const edits: TerrainEdit[] = []

    if (runwayHeightMeters !== null) {
      edits.push({ type: 'flatten', ring: runwayRing(SITE.runwayHeadingDegrees), heightMeters: runwayHeightMeters, blendWidthMeters })
    }

    if (brushDeltasMeters !== null) edits.push(brushEdit(brushDeltasMeters))

    return edits
  }, [runwayHeightMeters, blendWidthMeters, brushDeltasMeters])
  const editSets = useInstance(() => (siteEdits.length === 0 ? [] : [new TerrainEditSet({ origin: SITE.position, edits: siteEdits })]), [siteEdits])

  useEffect(() => {
    window.terrainEditsExample = { ...SITE, runwayHeightMeters }
  }, [runwayHeightMeters])

  return {
    editSets,
    runwayHeightMeters,
    setRunwayHeightMeters,
    blendWidthMeters,
    setBlendWidthMeters,
    addStroke: (point: LocalPointMeters, heightMeters: number) => setBrushDeltasMeters(previous => addBrushStroke(previous, point, heightMeters)),
    clear: () => {
      setRunwayHeightMeters(null)
      setBrushDeltasMeters(null)
    },
  }
}

interface EditsPanelProps {
  site: ReturnType<typeof useSiteEdits>
  status: string
  tool: Tool
  onToolChange: (tool: Tool) => void
  onFlatten: () => void
  onClear: () => void
}

const EditsPanel = ({ site, status, tool, onToolChange, onFlatten, onClear }: EditsPanelProps) => (
  <>
    <ActionButtons label="Runway">
      <ActionButton onClick={onFlatten} pressed={site.runwayHeightMeters !== null}>
        Flatten the runway
      </ActionButton>
      <ActionButton onClick={onClear}>Clear the edits</ActionButton>
    </ActionButtons>
    <SliderControl
      label="Blend width"
      value={site.blendWidthMeters}
      min={0}
      max={200}
      step={10}
      onValueChange={site.setBlendWidthMeters}
      format={value => `${value} m`}
    />
    <SegmentedControl
      label="Brush"
      value={tool}
      options={[
        { value: 'raise', label: 'Raise', name: 'Raise the ground' },
        { value: 'lower', label: 'Lower', name: 'Lower the ground' },
      ]}
      onValueChange={onToolChange}
    />
    <ControlStatus>{status}</ControlStatus>
  </>
)

/**
 * `?example=terrain-edits`: terrain edits (`<Terrain edits>`, `TerrainEditSet`). A runway flattened into a hillside, and
 * a raise and lower brush: tap the ground. The tiles move their vertices, so raycasts (the taps), height reads, the
 * colours by slope (`@earthkit/terrain-style`) and the flat map follow the edited ground.
 */
export const TerrainEditsExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const site = useSiteEdits()
  const [tool, setTool] = useState<Tool>('raise')
  const [status, setStatus] = useState('Flatten the runway, then tap the ground to raise or lower it.')
  const createTerrainMaterial = useTerrainStyle({ color: 'alpine' })

  const flattenRunway = (): void => {
    if (site.runwayHeightMeters !== null) return

    // The level of the ground at the runway's middle, before any edit: half cut, half fill.
    const height = earth?.terrain?.sampleElevation(SITE.position[0] * RADIANS, SITE.position[1] * RADIANS) ?? null

    if (height === null) {
      setStatus('The terrain under the runway is still loading: try again in a moment.')

      return
    }

    site.setRunwayHeightMeters(Math.round(height))
    setStatus(`Runway levelled at ${Math.round(height)} m. Tap the ground to raise or lower it.`)
  }

  const handleStroke = (point: LocalPointMeters): void => {
    if (Math.max(Math.abs(point.eastMeters), Math.abs(point.northMeters)) > WORK_AREA_HALF_SIDE_METERS - BRUSH_RADIUS_METERS) {
      setStatus(`The brush works within ${WORK_AREA_HALF_SIDE_METERS / 1000} km of the runway: tap closer.`)

      return
    }

    site.addStroke(point, tool === 'raise' ? BRUSH_HEIGHT_METERS : -BRUSH_HEIGHT_METERS)
    setStatus(`${tool === 'raise' ? 'Raised' : 'Lowered'} the ground by up to ${BRUSH_HEIGHT_METERS} m.`)
  }

  return (
    <ExampleShell
      title="Terrain edits"
      description="Flatten a runway into a hillside and reshape the ground with a brush. Raycasts, heights and markers follow the edited ground."
      camera={{
        center: [...SITE.position, useFixtures ? 1020 : 1850],
        distanceMeters: 3200,
        headingDegrees: SITE.runwayHeadingDegrees - 60,
        pitchDegrees: -35,
      }}
      onEarth={setEarth}
      terrainEdits={site.editSets}
      createTerrainMaterial={createTerrainMaterial}
      panel={
        <EditsPanel
          site={site}
          status={status}
          tool={tool}
          onToolChange={setTool}
          onFlatten={flattenRunway}
          onClear={() => {
            site.clear()
            setStatus('Back to the source terrain.')
          }}
        />
      }
    >
      <Brush onStroke={handleStroke} />
    </ExampleShell>
  )
}
