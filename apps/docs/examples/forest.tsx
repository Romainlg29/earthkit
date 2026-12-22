import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import {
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
} from '@earthkit/globe/react'
import { Scatter, ScatterContactShadow, ScatterWindSway } from '@earthkit/scatter/react'
import { Canvas } from '@react-three/fiber'
import { ConeGeometry, DodecahedronGeometry } from 'three'
import { MeshStandardNodeMaterial } from 'three/webgpu'

// Made once, outside render: a new geometry or material makes a new plugin. The scatter ships no objects: these
// stand-ins would be your own models' geometry.
const treeGeometry = new ConeGeometry(2.2, 9, 6).translate(0, 4.5, 0)
const treeMaterial = new MeshStandardNodeMaterial({ color: '#2f5d36', roughness: 0.9 })
const rockGeometry = new DodecahedronGeometry(1.2).translate(0, 0.6, 0)
const rockMaterial = new MeshStandardNodeMaterial({ color: '#8a8580', roughness: 1 })

/** Conifers and boulders over the Black Forest, placed per terrain tile in a worker and thinned with distance. */
export default function Forest() {
  return (
    <EarthProvider initialView={{ center: [8.1, 47.9], zoom: 15.5, headingDegrees: 30, pitchDegrees: -14 }}>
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
          <RenderPipeline>
            <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl}>
              <AtmosphereStandInSky />
            </Atmosphere>
          </RenderPipeline>
          {/* Placement rules are settings: density, patches, slope and height limits, scale and tilt */}
          <Scatter name="trees" geometry={treeGeometry} material={treeMaterial}>
            <ScatterContactShadow opacity={0.6} />
            <ScatterWindSway degrees={3} />
          </Scatter>
          <Scatter
            name="rocks"
            geometry={rockGeometry}
            material={rockMaterial}
            spacingMeters={12}
            density={0.35}
            patchCoverage={0.6}
            patchSizeMeters={300}
            slopeDegrees={[12, 65]}
            scale={[0.5, 2.2]}
            alignToSurface={1}
            fullDensityDistanceMeters={150}
            maximumDistanceMeters={1500}
            thinningCompensation={0.3}
            seed={3}
          />
          <EarthControls />
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
