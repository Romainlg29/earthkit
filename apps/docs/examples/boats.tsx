import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { compileInBackground, prefersWebGLBackend } from '@earthkit/globe/rendering'
import { Boat, BoatSpray, BoatWake } from '@earthkit/boats/react'
import {
  Atmosphere,
  AtmosphereStandInSky,
  AttributionControl,
  Controls,
  Earth,
  EarthProvider,
  EarthControls,
  Imagery,
  RasterDemSource,
  RasterTileSource,
  RenderPipeline,
  Terrain,
} from '@earthkit/globe/react'
import { Water, WaterSeafloor, WaterWaveMesh, WaterWaves } from '@earthkit/water/react'
import { Canvas } from '@react-three/fiber'
import { useState } from 'react'
import { MeshStandardNodeMaterial } from 'three/webgpu'

/** The Solent off Cowes: where the boats circle, at the view's centre. */
const LONGITUDE = -1.29
const LATITUDE = 50.79
const METERS_PER_DEGREE_LATITUDE = 111_132

/** A point some metres east and north of the centre. */
const offset = (eastMeters: number, northMeters: number) => {
  const metersPerDegreeLongitude = METERS_PER_DEGREE_LATITUDE * Math.cos((LATITUDE * Math.PI) / 180)

  return { position: [LONGITUDE + eastMeters / metersPerDegreeLongitude, LATITUDE + northMeters / METERS_PER_DEGREE_LATITUDE] as [number, number] }
}

/** The motorboat's circle, around the trawler's 67 m one: its rate of turn follows its speed to keep it. */
const MOTORBOAT_RADIUS_METERS = 86
const TRAWLER_SPEED = 3.5
const TRAWLER_RADIUS_METERS = 67

/** The rate of turn (°/s, starboard positive) that keeps a boat at this speed on a circle of this radius. */
const rateOfTurn = (speedMetersPerSecond: number, radiusMeters: number) => {
  return (speedMetersPerSecond / radiusMeters) * (180 / Math.PI)
}

const motorboatPaint = new MeshStandardNodeMaterial({ color: '#b8202f', roughness: 0.5 })
const trawlerPaint = new MeshStandardNodeMaterial({ color: '#1d3557', roughness: 0.5 })
const wheelhousePaint = new MeshStandardNodeMaterial({ color: '#f2f0ea', roughness: 0.4 })

// Compiled in the background: the boats show a few frames late instead of freezing the page as they appear.
for (const paint of [motorboatPaint, trawlerPaint, wheelhousePaint]) compileInBackground(paint, { onlyBeforeFirstDraw: true })

/** A plain hull and wheelhouse in the boat's frame: x starboard, y forward, z up, the keel at 0. */
const Hull = ({
  lengthMeters,
  beamMeters,
  depthMeters,
  paint,
}: {
  lengthMeters: number
  beamMeters: number
  depthMeters: number
  paint: MeshStandardNodeMaterial
}) => {
  return (
    <group>
      <mesh position={[0, 0, depthMeters / 2]} material={paint}>
        <boxGeometry args={[beamMeters, lengthMeters, depthMeters]} />
      </mesh>
      <mesh position={[0, -lengthMeters * 0.05, depthMeters * 1.5]} material={wheelhousePaint}>
        <boxGeometry args={[beamMeters * 0.6, lengthMeters * 0.25, depthMeters]} />
      </mesh>
    </group>
  )
}

/** The Solent's relief: elevation tiles for the terrain, satellite imagery draped over it. */
const SolentRelief = () => (
  <>
    <Terrain>
      {/* Heights at or below sea level are the water mask the sea shades; Terrarium needs them flattened */}
      <RasterDemSource
        url="https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
        encoding="terrarium"
        maximumZoom={15}
        flattenBelowSeaLevel
        // Terrarium holds the seafloor only to zoom 10 near coasts: closer tiles keep it, for the depth below
        seafloorMaximumZoom={10}
        attribution='Elevation: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Mapzen Terrain Tiles</a>'
      />
    </Terrain>
    <Imagery>
      <RasterTileSource
        url="https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg"
        levels={15}
        attribution='<a href="https://s2maps.eu">Sentinel-2 cloudless</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020)'
      />
    </Imagery>
  </>
)

/** The motorboat, 11 m long and light: past Froude 0.5 it starts to plane and its wake narrows. */
const Motorboat = ({ speed }: { speed: number }) => (
  <Boat
    lengthMeters={11}
    beamMeters={3.6}
    draftMeters={0.5}
    blockCoefficient={0.4}
    // Heading east, turning to starboard: north of the centre
    {...offset(0, MOTORBOAT_RADIUS_METERS)}
    headingDegrees={90}
    speedMetersPerSecond={speed}
    rateOfTurnDegreesPerSecond={rateOfTurn(speed, MOTORBOAT_RADIUS_METERS)}
  >
    <BoatWake />
    <BoatSpray />
    <Hull lengthMeters={11} beamMeters={3.6} depthMeters={1.2} paint={motorboatPaint} />
  </Boat>
)

/** The trawler is slow and deep: the classic 19.5° Kelvin wedge, no breaking bow. */
const Trawler = () => (
  <Boat
    lengthMeters={22}
    beamMeters={6.5}
    draftMeters={2.2}
    // Heading east, turning to port: south of the centre
    {...offset(0, -TRAWLER_RADIUS_METERS)}
    headingDegrees={90}
    speedMetersPerSecond={TRAWLER_SPEED}
    rateOfTurnDegreesPerSecond={-rateOfTurn(TRAWLER_SPEED, TRAWLER_RADIUS_METERS)}
  >
    <BoatWake />
    <BoatSpray />
    <Hull lengthMeters={22} beamMeters={6.5} depthMeters={2.4} paint={trawlerPaint} />
  </Boat>
)

/**
 * A motorboat and a trawler on the Solent. Each floats on the waves and presses the water with its weight, so its Kelvin
 * wake comes out of the sea's own physics; fast enough, its bow breaks and throws spray. Wakes need WebGPU.
 */
export default function Boats() {
  const [speed, setSpeed] = useState(9)
  const froude = speed / Math.sqrt(9.81 * 11)

  return (
    <EarthProvider initialView={{ center: [LONGITUDE, LATITUDE, 0], distanceMeters: 350, headingDegrees: 20, pitchDegrees: -55 }}>
      <Canvas renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }} camera={{ fov: 60, near: 1, far: 1e8 }} dpr={[1, 2]}>
        <Earth>
          <SolentRelief />
          <RenderPipeline>
            <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl}>
              <AtmosphereStandInSky />
            </Atmosphere>
          </RenderPipeline>
          {/* The seafloor shows through the Solent's shallows, from the elevation's depth */}
          <Water preset="calm">
            <WaterWaves />
            <WaterWaveMesh />
            <WaterSeafloor source="elevation" />
            <Motorboat speed={speed} />
            <Trawler />
          </Water>
          <EarthControls />
          <Controls className="example-panel">
            <label>
              Motorboat {speed.toFixed(1)} m/s
              <input type="range" min={0} max={16} step={0.5} value={speed} onChange={event => setSpeed(Number(event.target.value))} />
            </label>
            <span>
              Froude {froude.toFixed(2)}: {froude < 0.5 ? 'a displacement wake' : 'planing, its wake narrows'}
            </span>
          </Controls>
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
