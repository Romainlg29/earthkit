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
  Imagery,
  RasterDemSource,
  RasterTileSource,
  Terrain,
  RenderPipeline,
} from '@earthkit/globe/react'
import { Bloom, ColorGrading, Vignette } from '@earthkit/postprocessing/react'
import { Canvas } from '@react-three/fiber'
import { useState } from 'react'

type EffectName = 'bloom' | 'grading' | 'vignette'

/** Bloom, colour grading and a vignette over the Alps, each its own plugin, turned on and off on its own. */
export default function ScreenEffects() {
  const [enabled, setEnabled] = useState<Record<EffectName, boolean>>({ bloom: true, grading: true, vignette: true })
  const toggle = (name: EffectName) => setEnabled(current => ({ ...current, [name]: !current[name] }))

  return (
    <EarthProvider initialView={{ center: [7.66, 45.98], zoom: 12, headingDegrees: 200, pitchDegrees: -20 }}>
      <Canvas
        renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }}
        camera={{ fov: 60, near: 1, far: 1e8 }}
        dpr={[1, 1.5]}
      >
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
            {/* Each effect is its own plugin: active={false} removes its pass, so it costs nothing */}
            <Bloom strength={0.5} active={enabled.bloom} />
            <ColorGrading contrast={1.08} saturation={1.15} active={enabled.grading} />
            <Vignette strength={0.45} active={enabled.vignette} />
          </RenderPipeline>
          <EarthControls />
          <Controls className="example-panel">
            {(['bloom', 'grading', 'vignette'] as const).map(name => (
              <button key={name} type="button" aria-pressed={enabled[name]} onClick={() => toggle(name)}>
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
