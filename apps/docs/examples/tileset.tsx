import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import {
  AnchorHtml,
  Atmosphere,
  AtmosphereStandInSky,
  AttributionControl,
  Earth,
  EarthProvider,
  EarthControls,
  Imagery,
  QuantizedMeshSource,
  RasterTileSource,
  RenderPipeline,
  Terrain,
  Tileset,
  useEarth,
  useEarthEvent,
} from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'
import { useState } from 'react'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'

// Outside the component: a new loader would load the tileset again
const dracoLoader = new DRACOLoader()
const LABEL = { padding: '4px 8px', borderRadius: 6, background: '#fff', color: '#171717', font: '13px system-ui' } as const

/** A pin where the last click met the tileset, with its height. */
const HeightPin = () => {
  const earth = useEarth()
  const [place, setPlace] = useState<[number, number, number] | null>(null)

  useEarthEvent('click', ({ screen }) => {
    const hit = earth.pickTileset(screen)

    setPlace(hit === null ? null : [hit.position[0], hit.position[1], hit.position[2] ?? 0])
  })

  return place === null ? null : (
    <AnchorHtml position={place} anchor="bottom">
      <div style={LABEL}>{place[2].toFixed(1)} m</div>
    </AnchorHtml>
  )
}

/** Photogrammetry of an office park, streamed as 3D Tiles over the terrain. */
export default function TilesetExample() {
  return (
    <EarthProvider initialView={{ center: [-75.5966, 40.0388, 60], distanceMeters: 420, headingDegrees: 20, pitchDegrees: -30 }}>
      <Canvas renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }} camera={{ fov: 60, near: 1, far: 1e8 }} dpr={[1, 2]}>
        <Earth>
          <Terrain>
            <QuantizedMeshSource url="https://terrain.reearth.land/cesium-mesh/ellipsoid/" attribution="Terrain: Re:Earth Terrain, Mapterhorn" />
          </Terrain>
          <Imagery>
            <RasterTileSource
              url="https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg"
              levels={15}
              attribution='<a href="https://s2maps.eu">Sentinel-2 cloudless</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020)'
            />
          </Imagery>
          <Tileset
            url="https://pelican-public.s3.amazonaws.com/3dtiles/agi-hq/tileset.json"
            attribution="Photogrammetry: AGI, Cesium"
            dracoLoader={dracoLoader}
          />
          <HeightPin />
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
