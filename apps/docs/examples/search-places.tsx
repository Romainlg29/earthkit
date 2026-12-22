import { bakedAtmosphereTexturesUrl } from '@earthkit/baked-atmosphere'
import { PhotonProvider } from '@earthkit/geocoder'
import { GeocoderInput, GeocoderProvider, GeocoderResults, useGeocoder } from '@earthkit/geocoder/react'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import {
  AnchorHtml,
  Atmosphere,
  AtmosphereStandInSky,
  AttributionControl,
  Controls,
  Earth,
  EarthProvider,
  EarthControls,
  Imagery,
  QuantizedMeshSource,
  useInstance,
  RasterTileSource,
  Terrain,
  RenderPipeline,
} from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'

/** A combobox: the input and the list wire the keyboard, the focus and the ARIA roles; the markup and styles are yours. */
const SearchBox = () => {
  const status = useGeocoder(state => state.status)

  return (
    <Controls className="example-panel example-search">
      <GeocoderInput placeholder="Search places" aria-label="Search places" />
      <GeocoderResults aria-label="Places">
        {result => (
          <>
            <strong>{result.name}</strong> <span>{result.description}</span>
          </>
        )}
      </GeocoderResults>
      {status === 'error' && <p role="status">The search service did not answer.</p>}
    </Controls>
  )
}

/** The selected place, drawn by the app: the geocoder only holds it in its state. */
const SelectedPlace = () => {
  const selected = useGeocoder(state => state.selected)

  if (selected === null) return null

  return (
    <AnchorHtml position={selected.position} anchor="bottom">
      <div
        role="img"
        aria-label={selected.name}
        style={{
          width: 18,
          height: 18,
          border: '2px solid #fff',
          borderRadius: '50% 50% 50% 0',
          background: '#171717',
          transform: 'translateY(-9px) rotate(-45deg)',
        }}
      />
    </AnchorHtml>
  )
}

/** Search as you type with Photon (OpenStreetMap data); picking a place flies there and pins it. */
export default function SearchPlaces() {
  const photon = useInstance(() => new PhotonProvider({ url: 'https://photon.komoot.io' }), [])

  return (
    <EarthProvider initialView={{ center: [10, 30], zoom: 1.6, headingDegrees: 0, pitchDegrees: -90 }}>
      <GeocoderProvider provider={photon}>
        <SearchMap />
      </GeocoderProvider>
    </EarthProvider>
  )
}

const SearchMap = () => (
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
      <SelectedPlace />
      <SearchBox />
      <AttributionControl className="example-credits" />
    </Earth>
  </Canvas>
)
