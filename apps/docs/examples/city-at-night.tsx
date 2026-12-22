import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import { type StyleSpecification } from '@earthkit/globe/vector'
import {
  Atmosphere,
  AtmosphereStandInSky,
  AttributionControl,
  Earth,
  EarthProvider,
  EarthControls,
  Imagery,
  MapStyleSource,
  QuantizedMeshSource,
  RenderPipeline,
  Terrain,
} from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'

// OpenFreeMap's OpenMapTiles vector tiles, free and keyless, drawn by a small style of our own
const style: StyleSpecification = {
  version: 8,
  sources: { openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
  layers: [
    { id: 'land', type: 'background', paint: { 'background-color': '#e9e6df' } },
    { id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water', paint: { 'fill-color': '#9fb4c4' } },
    { id: 'parks', type: 'fill', source: 'openmaptiles', 'source-layer': 'park', paint: { 'fill-color': '#cfd8c3' } },
    {
      id: 'roads',
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'transportation',
      paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.5, 17, 6] },
    },
    {
      id: 'buildings',
      type: 'fill-extrusion',
      source: 'openmaptiles',
      'source-layer': 'building',
      minzoom: 14,
      paint: {
        // Taller towers lighter, so the skyline reads
        'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 8], 0, '#b9b2a6', 150, '#f4f1ea'],
        'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 14, 0, 15, ['coalesce', ['get', 'render_height'], 8]],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
      },
    },
  ],
}

// 20:45 in New York
const evening = new Date('2026-09-21T00:45:00Z')

// The streets alone, in the colour of their lamps: shown as light, at night only
const streetLights: StyleSpecification = {
  version: 8,
  sources: style.sources,
  layers: [
    {
      id: 'lamps',
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'transportation',
      paint: {
        'line-color': '#ffad5c',
        'line-opacity': 0.6,
        'line-width': ['interpolate', ['exponential', 1.7], ['zoom'], 9, 2, 13, 5, 18, 40],
        'line-blur': ['interpolate', ['exponential', 1.7], ['zoom'], 9, 1, 13, 3, 18, 28],
      },
    },
  ],
}

/** Lower Manhattan after sunset: windows light up in the 3D buildings and the streets glow. */
export default function CityAtNight() {
  return (
    <EarthProvider initialView={{ center: [-74.012, 40.707], zoom: 15.2, headingDegrees: 30, pitchDegrees: -20 }} date={evening}>
      <Canvas renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }} camera={{ fov: 60, near: 1, far: 1e8 }} dpr={[1, 2]}>
        <Earth>
          <Terrain>
            <QuantizedMeshSource url="https://terrain.reearth.land/cesium-mesh/ellipsoid/" attribution="Terrain: Re:Earth Terrain, Mapterhorn" />
          </Terrain>
          <Imagery>
            <MapStyleSource
              style={style}
              windowLights={{ litShare: 0.45 }}
              attribution='<a href="https://openfreemap.org">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            />
          </Imagery>
          <Imagery nightLights={0.35}>
            <MapStyleSource style={streetLights} />
          </Imagery>
          <RenderPipeline>
            <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl}>
              <AtmosphereStandInSky />
            </Atmosphere>
          </RenderPipeline>
          <EarthControls />
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
