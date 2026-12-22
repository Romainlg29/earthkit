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
} from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'
import { useState } from 'react'

const PEAKS = [
  { name: 'Mont Blanc', position: [6.8652, 45.8326], heightMeters: 4806 },
  { name: 'Grandes Jorasses', position: [6.9881, 45.8688], heightMeters: 4208 },
  { name: 'Aiguille Verte', position: [6.9705, 45.9346], heightMeters: 4122 },
  { name: 'Aiguille du Midi', position: [6.8875, 45.8789], heightMeters: 3842 },
] satisfies { name: string; position: [number, number]; heightMeters: number }[]

const PIN = {
  display: 'block',
  width: 20,
  height: 20,
  padding: 0,
  border: '2px solid #fff',
  borderRadius: '50% 50% 50% 0',
  background: '#171717',
  transform: 'translateY(-10px) rotate(-45deg)',
  cursor: 'pointer',
} as const
const POPUP = {
  padding: '8px 10px',
  borderRadius: 8,
  background: '#fff',
  color: '#171717',
  font: '13px system-ui',
  boxShadow: '0 1px 4px rgb(0 0 0 / 0.3)',
} as const

/** Pins on the Mont Blanc massif, each opening a popup. Anchors sit on the terrain and hide behind ridges. */
export default function Anchors() {
  const [selected, setSelected] = useState<string | null>(null)
  const open = PEAKS.find(peak => peak.name === selected)

  return (
    <EarthProvider initialView={{ center: [6.92, 45.86], zoom: 11.6, headingDegrees: 120, pitchDegrees: -30 }}>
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
          <EarthControls />
          {PEAKS.map(peak => (
            // Without a height, an anchor sits on the terrain, read again as finer tiles load
            <AnchorHtml key={peak.name} position={peak.position} anchor="bottom">
              <button
                type="button"
                aria-label={peak.name}
                aria-expanded={selected === peak.name}
                style={PIN}
                onClick={() => setSelected(selected === peak.name ? null : peak.name)}
              />
            </AnchorHtml>
          ))}
          {open === undefined ? null : (
            // The popup is one more anchor, drawn while a pin is selected
            <AnchorHtml position={open.position} anchor="bottom" offsetPixels={{ xPixels: 0, yPixels: -30 }}>
              <div role="dialog" aria-label={open.name} style={POPUP}>
                <strong>{open.name}</strong>
                <div>{open.heightMeters.toLocaleString('en')} m</div>
              </div>
            </AnchorHtml>
          )}
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
