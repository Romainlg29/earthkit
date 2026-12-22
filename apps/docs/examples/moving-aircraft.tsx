import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import {
  Atmosphere,
  AtmosphereStandInSky,
  AttributionControl,
  Controls,
  Earth,
  EarthControls,
  EarthProvider,
  Imagery,
  RasterDemSource,
  RasterTileSource,
  RenderPipeline,
  Terrain,
  useInstance,
} from '@earthkit/globe/react'
import { TrackClock, type TrackSample } from '@earthkit/tracks'
import { TrackedObject, Tracks, useTrackClock } from '@earthkit/tracks/react'
import { Canvas } from '@react-three/fiber'
import { ConeGeometry, Mesh, MeshStandardMaterial, Vector3 } from 'three'

const CITIES: [longitude: number, latitude: number][] = [
  [2.35, 48.86],
  [-74.01, 40.71],
  [139.69, 35.69],
  [-46.63, -23.55],
  [77.21, 28.61],
  [18.42, -33.92],
  [151.21, -33.87],
  [-118.24, 34.05],
  [55.27, 25.2],
  [103.82, 1.35],
]
const COLORS = ['#ffd43b', '#ff922b', '#74c0fc', '#f783ac', '#8ce99a']
const HOURS = 24
const DEGREES = Math.PI / 180

const toVector = ([longitude, latitude]: [number, number]) => new Vector3().setFromSphericalCoords(1, (90 - latitude) * DEGREES, longitude * DEGREES)

/** A made-up flight along the great circle: an app reads its own positions instead. */
const createFlight = (index: number): { id: string; color: string; samples: TrackSample[] } => {
  const from = toVector(CITIES[index % CITIES.length]!)
  const to = toVector(CITIES[(index + 1 + (index % (CITIES.length - 1))) % CITIES.length]!)
  const angle = from.angleTo(to)
  const axis = from.clone().cross(to).normalize()
  const startSeconds = ((index * 0.618) % 1) * HOURS * 3600 * 0.6

  return {
    id: `flight-${index}`,
    color: COLORS[index % COLORS.length]!,
    samples: Array.from({ length: 41 }, (_empty, step) => {
      const share = step / 40
      const { x, y, z } = from.clone().applyAxisAngle(axis, share * angle)

      return {
        timeSeconds: startSeconds + (share * angle * 6_371_000) / 245,
        position: [Math.atan2(x, z) / DEGREES, Math.asin(y) / DEGREES, 11_000 * Math.min(1, share * 12, (1 - share) * 12)] as const,
      }
    }),
  }
}

const FLIGHTS = Array.from({ length: 200 }, (_empty, index) => createFlight(index))
// Pointed along y, the way models fly; 70 m long
const aircraft = new Mesh(new ConeGeometry(20, 70, 5), new MeshStandardMaterial({ color: 'white', emissive: '#555555' }))

/** Two hundred flights played back, with their trails. The clock's controls work while the map renders nothing in React. */
export default function MovingAircraft() {
  const clock = useInstance(() => new TrackClock({ range: [0, HOURS * 3600], timeSeconds: 8 * 3600, rate: 60, loop: true }), [])
  const { timeSeconds, playing, rate } = useTrackClock(clock)

  return (
    <EarthProvider initialView={{ center: [20, 30], zoom: 2.4 }}>
      <Canvas renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }} camera={{ fov: 60, near: 1, far: 1e8 }} dpr={[1, 2]}>
        <Earth>
          <Terrain>
            <RasterDemSource
              url="https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
              encoding="terrarium"
              maximumZoom={15}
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
          <RenderPipeline>
            <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl}>
              <AtmosphereStandInSky />
            </Atmosphere>
          </RenderPipeline>
          <Tracks model={aircraft} clock={clock} minimumSizePixels={14} trail={{ seconds: 2400, widthPixels: 1.5 }}>
            {FLIGHTS.map(({ id, color, samples }) => (
              <TrackedObject key={id} id={id} color={color} samples={samples} />
            ))}
          </Tracks>
          <EarthControls />
          <Controls className="example-panel">
            <button type="button" onClick={() => (playing ? clock.pause() : clock.play())}>
              {playing ? 'Pause' : 'Play'}
            </button>
            <button type="button" onClick={() => clock.setRate(-rate)}>
              {rate > 0 ? 'Backwards' : 'Forwards'}
            </button>
            <input type="range" aria-label="Time" min={0} max={HOURS * 3600} value={timeSeconds} onChange={event => clock.seek(Number(event.target.value))} />
          </Controls>
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
