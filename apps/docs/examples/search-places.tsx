import { Geocoder, PhotonProvider } from '@earthkit/geocoder'
import { useGeocoder, useGeocoderState } from '@earthkit/geocoder/react'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import { AnchorHtml, Atmosphere, AttributionControl, Controls, Earth, EarthProvider, EarthControls, Imagery, QuantizedMeshSource, RasterTileSource, Terrain, createPluginStore, RenderPipeline } from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'

/** A combobox: `useGeocoder` wires the keyboard, the list and the ARIA roles; the markup and styles are yours. */
const SearchBox = ({ geocoder }: { geocoder: Geocoder }) => {
  const { inputProps, listboxProps, getOptionProps, results, status } = useGeocoder(geocoder)
  return (
    <Controls className="example-panel example-search">
      <input {...inputProps} placeholder="Search places" aria-label="Search places" />
      <ul {...listboxProps} aria-label="Places">
        {results.map((result, index) => (
          <li key={result.id} {...getOptionProps(index)}>
            <strong>{result.name}</strong> <span>{result.description}</span>
          </li>
        ))}
      </ul>
      {status === 'error' && <p role="status">The search service did not answer.</p>}
    </Controls>
  )
}

/** The geocoder, installed by its provider and read from any component under it. */
const { Provider: GeocoderProvider, usePluginStore: useGeocoderPlugin } = createPluginStore({
  name: 'Geocoder',
  create: () => new Geocoder({ provider: new PhotonProvider({ url: 'https://photon.komoot.io' }) }),
})

/** The selected place, drawn by the app: the geocoder only holds it in its state. */
const SelectedPlace = () => {
  const geocoder = useGeocoderPlugin()
  const selected = useGeocoderState(geocoder, state => state.selected)
  if (selected === null) return null
  return (
    <AnchorHtml position={[selected.longitudeDegrees, selected.latitudeDegrees]} anchor="bottom">
      <div role="img" aria-label={selected.name} style={{ width: 18, height: 18, border: '2px solid #fff', borderRadius: '50% 50% 50% 0', background: '#171717', transform: 'translateY(-9px) rotate(-45deg)' }} />
    </AnchorHtml>
  )
}

/** Search as you type with Photon (OpenStreetMap data); picking a place flies there and pins it. */
export default function SearchPlaces() {
  return (
    <EarthProvider initialView={{ longitudeDegrees: 10, latitudeDegrees: 30, zoom: 1.6, headingDegrees: 0, pitchDegrees: -90 }}>
      <GeocoderProvider>
        <SearchMap />
      </GeocoderProvider>
    </EarthProvider>
  )
}

const SearchMap = () => {
  const geocoder = useGeocoderPlugin()
  return (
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
          <Atmosphere />
        </RenderPipeline>
        <EarthControls />
        <SelectedPlace />
        <SearchBox geocoder={geocoder} />
        <AttributionControl className="example-credits" />
      </Earth>
    </Canvas>
  )
}
