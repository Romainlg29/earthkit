import type { Boat as BoatImpl } from '@earthkit/boats'
import { compileInBackground } from '@earthkit/globe/rendering'
import { Boat } from '@earthkit/boats/react'
import { Imagery, MapStyleSource, QuantizedMeshSource, RasterDemSource } from '@earthkit/globe/react'
import type { Water as WaterImpl } from '@earthkit/water'
import { Water } from '@earthkit/water/react'
import { useEffect, useMemo, useState } from 'react'
import { BoxGeometry, ExtrudeGeometry, Group, Mesh, Shape } from 'three'
import { MeshStandardNodeMaterial } from 'three/webgpu'

import { ActionButton, ActionButtons, ControlStatus, SliderControl, SwitchControl } from './controls'
import { elevationAttribution, elevationTilesUrl, rasterBasemapStyle, useFixtures } from './data'
import { ExampleShell } from './ExampleShell'
import { placesFor, type Place } from './places'

declare global {
  interface Window {
    /** The browser checks read `boat.state` and drive `setCourse`. */
    boats?: { motorboat: BoatImpl | null; trawler: BoatImpl | null }
    boatsWater?: WaterImpl | null
  }
}

/** `?quality=minimal`, `low` or `high` forces the sea's quality level; by default the device decides. */
const requestedQuality = (() => {
  const quality = new URLSearchParams(location.search).get('quality')
  return quality === 'minimal' || quality === 'low' || quality === 'high' ? quality : 'auto'
})()

/**
 * Over the water and looking down on it: the wakes run on a 384 m square around the camera (a little ahead of it), so
 * the boats circle within 90 m of the view's centre. The fixture's water lies at about -700 m.
 */
const [HARBOUR] = placesFor<Place>(
  [{ name: 'Solent', view: { longitudeDegrees: -1.29, latitudeDegrees: 50.79, heightMeters: 0, distanceMeters: 350, headingDegrees: 20, pitchDegrees: -55 } }],
  [{ name: 'Fixture sea', view: { longitudeDegrees: -60, latitudeDegrees: -7.5, heightMeters: -774, distanceMeters: 350, headingDegrees: 20, pitchDegrees: -55 } }],
)

const METERS_PER_DEGREE_LATITUDE = 111_132
/** The boats' speeds (m/s) and rates of turn (°/s, starboard positive): circles of 86 m and 67 m. */
const MOTORBOAT_SPEED = 9
const MOTORBOAT_TURN = 6
const TRAWLER_SPEED = 3.5
const TRAWLER_TURN = -3

/** A point some metres east and north of the harbour's centre. */
const nearHarbour = (eastMeters: number, northMeters: number) => {
  const { longitudeDegrees, latitudeDegrees } = HARBOUR!.view
  const metersPerDegreeLongitude = METERS_PER_DEGREE_LATITUDE * Math.cos((latitudeDegrees * Math.PI) / 180)
  return { longitudeDegrees: longitudeDegrees + eastMeters / metersPerDegreeLongitude, latitudeDegrees: latitudeDegrees + northMeters / METERS_PER_DEGREE_LATITUDE }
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

/**
 * `?example=boats`: `@earthkit/boats` on an `@earthkit/water` sea. A motorboat and a trawler circle the harbour, each
 * floating on the waves and pressing the water with its weight, so their Kelvin wakes come out of the sea's own physics:
 * the trawler's 19.5° arms, the faster motorboat's narrower ones, both whitened astern. Under WebGPU only (the wakes run
 * in compute shaders), close to the water.
 */
export const BoatsExample = () => {
  const [water, setWater] = useState<WaterImpl | null>(null)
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
    window.boatsWater = water
  }, [motorboat, trawler, water])

  return (
    <ExampleShell
      title="Boats"
      description="Boats that float on the waves and make their own wakes: the Kelvin pattern from deep water's dispersion, a foam trail astern and a breaking bow wave at speed. Under WebGPU, close to the water."
      camera={HARBOUR!.view}
      terrain={
        useFixtures ? (
          <QuantizedMeshSource url={`${import.meta.env.BASE_URL}fixtures/terrain-water/`} />
        ) : (
          <RasterDemSource url={elevationTilesUrl} encoding="terrarium" maximumZoom={15} flattenBelowSeaLevel seafloorMaximumZoom={10} attribution={elevationAttribution} />
        )
      }
      panel={
        <>
          <SliderControl label="Motorboat speed" value={speed} min={0} max={16} step={0.5} onValueChange={setSpeed} format={value => `${value.toFixed(1)} m/s`} />
          <SliderControl label="Turning" value={turn} min={-8} max={8} step={0.5} onValueChange={setTurn} format={value => `${value.toFixed(1)}°/s`} />
          <SwitchControl label="Wakes" checked={wake} onCheckedChange={setWake} />
          <ActionButtons>
            <ActionButton onClick={() => setRound(round + 1)}>Back to the start</ActionButton>
          </ActionButtons>
          <ControlStatus>{water === null ? 'Waiting for the sea…' : `Froude number ${(speed / Math.sqrt(9.81 * 11)).toFixed(2)}: ${speed / Math.sqrt(9.81 * 11) < 0.5 ? 'a displacement wake' : 'planing, its wake narrows'}`}</ControlStatus>
        </>
      }
    >
      <Imagery>
        <MapStyleSource style={style} />
      </Imagery>
      <Water quality={requestedQuality} ref={setWater} preset="calm" depthFromElevation={!useFixtures} />
      <Boat
        key={`motorboat-${round}`}
        ref={setMotorboat}
        water={water}
        lengthMeters={11}
        beamMeters={3.6}
        draftMeters={0.5}
        blockCoefficient={0.4}
        // Heading east, turning to starboard: the circle's centre lies south of the start, at the view's centre.
        {...nearHarbour(0, MOTORBOAT_SPEED / ((MOTORBOAT_TURN * Math.PI) / 180))}
        headingDegrees={90}
        speedMetersPerSecond={speed}
        rateOfTurnDegreesPerSecond={turn}
        wake={wake}
      >
        <primitive object={models.motorboat.model} />
      </Boat>
      <Boat
        key={`trawler-${round}`}
        ref={setTrawler}
        water={water}
        lengthMeters={22}
        beamMeters={6.5}
        draftMeters={2.2}
        // Heading east, turning to port: around the view's centre, inside the motorboat's circle.
        {...nearHarbour(0, -TRAWLER_SPEED / ((-TRAWLER_TURN * Math.PI) / 180))}
        headingDegrees={90}
        speedMetersPerSecond={TRAWLER_SPEED}
        rateOfTurnDegreesPerSecond={TRAWLER_TURN}
        wake={wake}
      >
        <primitive object={models.trawler.model} />
      </Boat>
    </ExampleShell>
  )
}
