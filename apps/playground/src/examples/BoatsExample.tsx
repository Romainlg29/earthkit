import type { Boat as BoatImpl } from '@earthkit/boats'
import { compileInBackground } from '@earthkit/globe/rendering'
import { Boat, BoatSpray, BoatWake } from '@earthkit/boats/react'
import { Imagery, MapStyleSource } from '@earthkit/globe/react'
import type { Water as WaterImpl } from '@earthkit/water'
import { useWater, Water } from '@earthkit/water/react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { BoxGeometry, ExtrudeGeometry, Group, Mesh, Shape } from 'three'
import { MeshStandardNodeMaterial } from 'three/webgpu'

import { ActionButton, ActionButtons, ControlStatus, SliderControl, SwitchControl } from './controls'
import { rasterBasemapStyle, useFixtures } from './data'
import { requestedQuality, SeaParts, seaTerrain } from './SeaParts'
import { ExampleShell } from './ExampleShell'
import { placesFor, type Place } from './places'

declare global {
  interface Window {
    /** The browser checks read `boat.state` and drive `setCourse`. */
    boats?: { motorboat: BoatImpl | null; trawler: BoatImpl | null }
    boatsWater?: WaterImpl | null
  }
}

/**
 * Over the water and looking down on it: the wakes run on a 384 m square around the camera (a little ahead of it), so
 * the boats circle within 90 m of the view's centre. The fixture's water lies at about -700 m.
 */
const [HARBOUR] = placesFor<Place>(
  [{ name: 'Solent', view: { center: [-1.29, 50.79, 0], distanceMeters: 350, headingDegrees: 20, pitchDegrees: -55 } }],
  [{ name: 'Fixture sea', view: { center: [-60, -7.5, -774], distanceMeters: 350, headingDegrees: 20, pitchDegrees: -55 } }],
)

const METERS_PER_DEGREE_LATITUDE = 111_132
/** The boats' speeds (m/s) and rates of turn (°/s, starboard positive): circles of 86 m and 67 m. */
const MOTORBOAT_SPEED = 9
const MOTORBOAT_TURN = 6
const TRAWLER_SPEED = 3.5
const TRAWLER_TURN = -3

/** A point some metres east and north of the harbour's centre. */
const nearHarbour = (eastMeters: number, northMeters: number) => {
  const [longitudeDegrees, latitudeDegrees] = HARBOUR!.view.center
  const metersPerDegreeLongitude = METERS_PER_DEGREE_LATITUDE * Math.cos((latitudeDegrees * Math.PI) / 180)

  return {
    position: [longitudeDegrees + eastMeters / metersPerDegreeLongitude, latitudeDegrees + northMeters / METERS_PER_DEGREE_LATITUDE] as [number, number],
  }
}

/**
 * A plain hull with a wheelhouse, in the boat's frame (x starboard, y forward, z up, the keel at 0): its waterline the
 * full beam aft, curving to a pointed bow over the front 30 %. Its bow foam and spray follow that outline.
 */
const createModel = (lengthMeters: number, beamMeters: number, depthMeters: number, hullColor: string) => {
  const hullMaterial = new MeshStandardNodeMaterial({ color: hullColor, roughness: 0.5 })
  const white = new MeshStandardNodeMaterial({ color: '#f2f0ea', roughness: 0.4 })

  // Compiled in the background: the boat shows a few frames late instead of freezing the page as it appears.
  for (const material of [hullMaterial, white]) compileInBackground(material, { onlyBeforeFirstDraw: true })

  const halfLength = lengthMeters / 2
  const halfBeam = beamMeters / 2
  const shoulder = halfLength - lengthMeters * 0.3
  const outline = new Shape()
    .moveTo(-halfBeam, -halfLength)
    .lineTo(halfBeam, -halfLength)
    .lineTo(halfBeam, shoulder)
    .quadraticCurveTo(halfBeam, halfLength - lengthMeters * 0.08, 0, halfLength)
    .quadraticCurveTo(-halfBeam, halfLength - lengthMeters * 0.08, -halfBeam, shoulder)
    .closePath()
  // Extruded up from the keel.
  const body = new Mesh(new ExtrudeGeometry(outline, { depth: depthMeters, bevelEnabled: false, curveSegments: 8 }), hullMaterial)
  const cabin = new Mesh(new BoxGeometry(beamMeters * 0.6, lengthMeters * 0.25, depthMeters), white)

  cabin.position.set(0, -lengthMeters * 0.05, depthMeters * 1.5)
  const model = new Group()

  model.add(body, cabin)
  const dispose = () => {
    for (const mesh of [body, cabin]) mesh.geometry.dispose()

    hullMaterial.dispose()
    white.dispose()
  }

  return { model, dispose }
}

/** The sea the boats float on, around the whole example so its panel reads it too. */
const BoatsWater = ({ children }: { children?: ReactNode }) => (
  <Water quality={requestedQuality} preset="calm">
    <SeaParts elevationSeafloor={!useFixtures} />
    {children}
  </Water>
)

/** The browser checks read the sea from `window.boatsWater`. */
const ExposeWater = () => {
  const water = useWater()

  useEffect(() => {
    window.boatsWater = water

    return () => {
      window.boatsWater = null
    }
  }, [water])

  return null
}

interface BoatsPanelProps {
  speed: number
  turn: number
  wake: boolean
  onSpeed: (speed: number) => void
  onTurn: (turn: number) => void
  onWake: (wake: boolean) => void
  onRestart: () => void
}

/** The motorboat's speed and turn, the wakes, and the Froude number the speed makes. */
const BoatsPanel = ({ speed, turn, wake, onSpeed, onTurn, onWake, onRestart }: BoatsPanelProps) => (
  <>
    <SliderControl label="Motorboat speed" value={speed} min={0} max={16} step={0.5} onValueChange={onSpeed} format={value => `${value.toFixed(1)} m/s`} />
    <SliderControl label="Turning" value={turn} min={-8} max={8} step={0.5} onValueChange={onTurn} format={value => `${value.toFixed(1)}°/s`} />
    <SwitchControl label="Wakes" checked={wake} onCheckedChange={onWake} />
    <ActionButtons>
      <ActionButton onClick={onRestart}>Back to the start</ActionButton>
    </ActionButtons>
    <ControlStatus>{`Froude number ${(speed / Math.sqrt(9.81 * 11)).toFixed(2)}: ${speed / Math.sqrt(9.81 * 11) < 0.5 ? 'a displacement wake' : 'planing, its wake narrows'}`}</ControlStatus>
  </>
)

/**
 * `?example=boats`: `@earthkit/boats` on an `@earthkit/water` sea. A motorboat and a trawler circle the harbour, each
 * floating on the waves and pressing the water with its weight, so their Kelvin wakes come out of the sea's own physics:
 * the trawler's 19.5° arms, the faster motorboat's narrower ones, both whitened astern. Under WebGPU only (the wakes run
 * in compute shaders), close to the water.
 */
export const BoatsExample = () => {
  const [motorboat, setMotorboat] = useState<BoatImpl | null>(null)
  const [trawler, setTrawler] = useState<BoatImpl | null>(null)
  const [speed, setSpeed] = useState(MOTORBOAT_SPEED)
  const [turn, setTurn] = useState(MOTORBOAT_TURN)
  const [wake, setWake] = useState(true)
  // A new key puts both boats back where they started.
  const [round, setRound] = useState(0)
  const style = useMemo(() => rasterBasemapStyle(), [])
  const models = useMemo(() => ({ motorboat: createModel(11, 3.6, 1.2, '#b8202f'), trawler: createModel(22, 6.5, 2.4, '#1d3557') }), [])

  useEffect(() => () => Object.values(models).forEach(({ dispose }) => dispose()), [models])
  useEffect(() => {
    window.boats = { motorboat, trawler }
  }, [motorboat, trawler])

  return (
    <ExampleShell
      provider={BoatsWater}
      title="Boats"
      description="Boats that float on the waves and make their own wakes: the Kelvin pattern from deep water's dispersion, a foam trail astern and a breaking bow wave at speed. Under WebGPU, close to the water."
      camera={HARBOUR!.view}
      terrain={seaTerrain}
      panel={<BoatsPanel speed={speed} turn={turn} wake={wake} onSpeed={setSpeed} onTurn={setTurn} onWake={setWake} onRestart={() => setRound(round + 1)} />}
    >
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
      <ExposeWater />
      <Boat
        key={`motorboat-${round}`}
        ref={setMotorboat}
        lengthMeters={11}
        beamMeters={3.6}
        draftMeters={0.5}
        blockCoefficient={0.4}
        // Heading east, turning to starboard: the circle's centre lies south of the start, at the view's centre.
        {...nearHarbour(0, MOTORBOAT_SPEED / ((MOTORBOAT_TURN * Math.PI) / 180))}
        headingDegrees={90}
        speedMetersPerSecond={speed}
        rateOfTurnDegreesPerSecond={turn}
      >
        {wake ? <BoatWake /> : null}
        <BoatSpray />
        <primitive object={models.motorboat.model} />
      </Boat>
      <Boat
        key={`trawler-${round}`}
        ref={setTrawler}
        lengthMeters={22}
        beamMeters={6.5}
        draftMeters={2.2}
        // Heading east, turning to port: around the view's centre, inside the motorboat's circle.
        {...nearHarbour(0, -TRAWLER_SPEED / ((-TRAWLER_TURN * Math.PI) / 180))}
        headingDegrees={90}
        speedMetersPerSecond={TRAWLER_SPEED}
        rateOfTurnDegreesPerSecond={TRAWLER_TURN}
      >
        {wake ? <BoatWake /> : null}
        <BoatSpray />
        <primitive object={models.trawler.model} />
      </Boat>
    </ExampleShell>
  )
}
