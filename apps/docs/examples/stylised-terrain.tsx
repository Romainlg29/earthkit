import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import {
  Atmosphere,
  AtmosphereStandInSky,
  AttributionControl,
  Controls,
  Earth,
  EarthProvider,
  EarthControls,
  RasterDemSource,
  RenderPipeline,
  Terrain,
} from '@earthkit/globe/react'
import type { TerrainStylePreset } from '@earthkit/terrain-style'
import { useTerrainStyle } from '@earthkit/terrain-style/react'
import { Canvas } from '@react-three/fiber'
import { useState } from 'react'

const PRESETS: TerrainStylePreset[] = ['alpine', 'atlas', 'desert', 'monochrome', 'slope-classes']

/** The Bernese Alps coloured from the heights alone, with no imagery: elevation, slope and aspect drive the colour. */
export default function StylisedTerrain() {
  const [preset, setPreset] = useState<TerrainStylePreset>('alpine')
  // Tiles take the material as they load: the `key` remounts the terrain, so a new preset restyles it
  const material = useTerrainStyle({ color: preset })

  return (
    <EarthProvider initialView={{ center: [7.98, 46.55], zoom: 11.5, headingDegrees: 170, pitchDegrees: -28 }}>
      <Canvas renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }} camera={{ fov: 60, near: 1, far: 1e8 }} dpr={[1, 2]}>
        <Earth>
          <Terrain key={preset} material={material}>
            {/* Mapzen's Terrarium tiles on AWS Open Data: free, no key */}
            <RasterDemSource
              url="https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
              encoding="terrarium"
              maximumZoom={15}
              attribution='Elevation: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Mapzen Terrain Tiles</a>'
            />
          </Terrain>
          <RenderPipeline>
            <Atmosphere initialPrecomputedTextures={bakedAtmosphereTexturesUrl}>
              <AtmosphereStandInSky />
            </Atmosphere>
          </RenderPipeline>
          <EarthControls />
          <Controls className="example-panel">
            {PRESETS.map(name => (
              <button key={name} type="button" aria-pressed={preset === name} onClick={() => setPreset(name)}>
                {name}
              </button>
            ))}
          </Controls>
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
