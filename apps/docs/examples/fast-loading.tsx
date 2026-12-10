import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import {
  Atmosphere,
  AtmosphereStandInSky,
  AtmosphereStars,
  AttributionControl,
  Controls,
  Earth,
  EarthProvider,
  EarthControls,
  Imagery,
  QuantizedMeshSource,
  RasterTileSource,
  Terrain,
  useAtmosphereInstance,
  useEarthLoaded,
  RenderPipeline,
} from '@earthkit/globe/react'
import { Canvas } from '@react-three/fiber'
import { useState } from 'react'

// Free public services, no key: Re:Earth terrain and EOX's Sentinel-2 cloudless mosaic
const TERRAIN_URL = 'https://terrain.reearth.land/cesium-mesh/ellipsoid/'
const IMAGERY_URL = 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg'

/** Whether the first view has loaded: tiles, imagery, shaders and the sky's lookup textures. */
const LoadingStatus = () => {
  const loaded = useEarthLoaded()

  return <span>{loaded ? 'Loaded' : 'Loading the view…'}</span>
}

/** Saves the sky's lookup textures as atmosphere.bin.gz, to serve with the app as `initialPrecomputedTextures`. */
const ExportButton = () => {
  const atmosphere = useAtmosphereInstance()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const file = await atmosphere.exportTextures() // waits until the textures are ready
      const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([file])), download: 'atmosphere.bin.gz' })

      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000) // some browsers read it after the click returns
    } catch (failure) {
      // On WebGL 2 the read-back can fail: export on a WebGPU browser.
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button type="button" onClick={() => void save()} disabled={busy}>
        {busy ? 'Exporting…' : 'Export atmosphere.bin.gz'}
      </button>
      {error === null ? null : <span>{error}</span>}
    </>
  )
}

/**
 * The atmosphere's loading options. The stand-in sky (on by default) draws an approximate sky from the first frame
 * while the lookup textures generate, then fades into the real one. `cache={false}` here so that every visit shows it; leave the cache
 * on in an app. Add `precomputedTextures="/atmosphere.bin.gz"` with the exported file to skip generation altogether.
 */
export default function FastLoading() {
  return (
    <EarthProvider initialView={{ center: [6.6, 46.25], zoom: 9, headingDegrees: 120, pitchDegrees: -12 }}>
      <Canvas renderer={{ antialias: true, reversedDepthBuffer: true, forceWebGL: prefersWebGLBackend() }} camera={{ fov: 60, near: 1, far: 1e8 }} dpr={[1, 2]}>
        <Earth>
          <Terrain>
            <QuantizedMeshSource url={TERRAIN_URL} attribution="Terrain: Re:Earth Terrain, Mapterhorn" />
          </Terrain>
          <Imagery>
            <RasterTileSource
              url={IMAGERY_URL}
              levels={15}
              attribution='<a href="https://s2maps.eu">Sentinel-2 cloudless</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020)'
            />
          </Imagery>
          <RenderPipeline>
            <Atmosphere initialCache={false}>
              <AtmosphereStars />
              {/* The approximate sky from the first frame, while the lookup textures generate */}
              <AtmosphereStandInSky />
              {/* Inside <Atmosphere>, for useAtmosphereInstance() */}
              <Controls className="example-panel">
                <LoadingStatus />
                <ExportButton />
              </Controls>
            </Atmosphere>
          </RenderPipeline>
          <EarthControls />
          <AttributionControl className="example-credits" />
        </Earth>
      </Canvas>
    </EarthProvider>
  )
}
