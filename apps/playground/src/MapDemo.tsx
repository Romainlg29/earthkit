import { Canvas } from '@react-three/fiber'
import { type Earth as EarthImpl, type MapStyleSource as MapStyleSourceImpl, type VideoSource as VideoSourceImpl, type ViewMode } from '@earthkit/globe'
import {
  Atmosphere,
  AtmosphereAerialPerspectiveVolume,
  AtmosphereHeightFog,
  AtmosphereStandInSky,
  AtmosphereStars,
  Earth,
  EarthProvider,
  EarthControls,
  EarthControlsCooperativeGestures,
  EarthControlsDefaults,
  ImageSource,
  Imagery,
  MapStyleSource,
  PerformanceStats,
  QuantizedMeshSource,
  RasterDemSource,
  RasterTileSource,
  RenderPipeline,
  Terrain,
  VideoSource,
} from '@earthkit/globe/react'
import { useState } from 'react'

import { AnchorsDemo } from './AnchorsDemo'
import { MapControls } from './controls/MapControls'
import { GeoJsonExample } from './geojson/GeoJsonExample'
import { HeatmapExample } from './heatmap/HeatmapExample'
import { AtmosphereStatus, FeatureInteractions, HoverLayer, InitialView, PlainLights, SdfShapes, StyleLayerTypeExamples } from './demoLayers'
import * as demo from './demoParams'

declare global {
  interface Window {
    earth?: EarthImpl
    setView?: (view: ViewMode) => void
    setExaggeration?: (exaggeration: number) => void
    camera?: import('three').Camera
    /** The canvas renderer, for scripts that resolve GPU timestamps themselves (`?timestamps`). */
    renderer?: import('three/webgpu').WebGPURenderer
    mapStyleSource?: MapStyleSourceImpl | null
    videoSource?: VideoSourceImpl | null
    styleImagesMissing?: string[]
    layerClicks?: import('@earthkit/globe').RenderedFeature[][]
    hoveredFeatures?: import('@earthkit/globe').RenderedFeature[]
  }
}

/** The terrain: Terrarium elevation tiles with `?terrain=dem`, quantized-mesh otherwise, or the style's own. */
const DemoTerrain = ({ exaggeration }: { exaggeration: number }) => (
  <Terrain exaggeration={exaggeration}>
    {demo.rootStyle !== undefined ? null : demo.terrainKind.startsWith('dem') ? (
      <RasterDemSource
        url={demo.demUrl}
        encoding="terrarium"
        maximumZoom={demo.useFixtures ? 12 : 15}
        attribution={demo.useFixtures ? 'Synthetic test elevation' : 'Terrain: Mapzen, AWS Terrain Tiles'}
      />
    ) : (
      <QuantizedMeshSource url={demo.terrainUrl} attribution={demo.useFixtures ? 'Synthetic test terrain' : 'Terrain: Re:Earth Terrain, Mapterhorn'} />
    )}
  </Terrain>
)

/** The imagery: the root style, a vector style (`?map=`) with its example layers, or raster tiles. */
const DemoImagery = () => {
  if (demo.rootStyle !== undefined) return <MapStyleSource style={demo.rootStyle} ref={source => void (window.mapStyleSource = source)} />

  if (demo.mapStyleUrl !== undefined) {
    return (
      <MapStyleSource
        url={demo.mapStyleUrl}
        symbols={demo.symbolPlacement}
        extrusions={demo.extrusionMode}
        ref={source => void (window.mapStyleSource = source)}
        onStyleImageMissing={imageId => (window.styleImagesMissing ??= []).push(imageId)}
      >
        {demo.showStyleLayerTypes ? <StyleLayerTypeExamples /> : null}
        {demo.showGeoJson ? <GeoJsonExample /> : null}
        {demo.showHeatmap ? <HeatmapExample /> : null}
        {demo.showHover ? <HoverLayer /> : null}
      </MapStyleSource>
    )
  }

  return <RasterTileSource url={demo.imageryUrl} levels={demo.useFixtures ? 18 : 19} attribution={demo.OPENSTREETMAP_ATTRIBUTION} />
}

/** `?georef=image` or `video`: a picture or video draped over a skewed quad. */
const DemoGeoreferenced = () => {
  if (demo.georef === 'image') {
    return (
      <Imagery>
        <ImageSource url={`${import.meta.env.BASE_URL}georef/quadrants.png`} coordinates={demo.georefCorners} />
      </Imagery>
    )
  }

  if (demo.georef === 'video') {
    return (
      <Imagery>
        <VideoSource
          urls={[`${import.meta.env.BASE_URL}georef/hue.webm`]}
          coordinates={demo.georefCorners}
          ref={source => void (window.videoSource = source)}
        />
      </Imagery>
    )
  }

  return null
}

/** The atmosphere with the options of the query, or plain lights when it is off. */
const DemoAtmosphere = () => {
  if (!demo.withAtmosphere) return <PlainLights />

  return (
    <Atmosphere
      initialCache={demo.atmosphereCache}
      initialPrecomputedTextures={demo.precomputedAtmosphere}
      generationBudgetMillisecondsPerFrame={demo.atmosphereBudget}
      moonlightIntensity={demo.moonlightIntensity}
      exposure={demo.atmosphereExposure}
      initialParameters={demo.atmosphereParameters}
      sunOcclusion={demo.sunOcclusion}
    >
      <AtmosphereStars airglowIntensity={demo.airglowIntensity} />
      {demo.standInSky ? <AtmosphereStandInSky /> : null}
      {demo.aerialPerspectiveVolume ? <AtmosphereAerialPerspectiveVolume /> : null}
      {demo.heightFog ? <AtmosphereHeightFog {...demo.heightFog} /> : null}
    </Atmosphere>
  )
}

/** The scene inside the canvas. */
const DemoScene = ({ exaggeration, onViewChange }: { exaggeration: number; onViewChange: (view: ViewMode) => void }) => (
  <Earth>
    <InitialView />
    {demo.showStatistics ? <PerformanceStats /> : null}
    <DemoTerrain exaggeration={exaggeration} />
    <Imagery>
      <DemoImagery />
    </Imagery>
    <DemoGeoreferenced />
    <RenderPipeline antialiasing={demo.atmosphereAntialiasing} dithering={demo.atmosphereDithering}>
      <DemoAtmosphere />
    </RenderPipeline>
    <EarthControls>
      <EarthControlsDefaults />
      {demo.cooperativeGestures ? <EarthControlsCooperativeGestures /> : null}
    </EarthControls>
    <MapControls onViewChange={onViewChange} geolocate />
    {demo.showAnchors ? <AnchorsDemo fixtures={demo.useFixtures} /> : null}
    {demo.showSdfShapes ? <SdfShapes /> : null}
    {demo.showHover && demo.mapStyleUrl !== undefined ? <FeatureInteractions /> : null}
  </Earth>
)

export const MapDemo = () => {
  const [view, setView] = useState<ViewMode>(demo.initialView)

  window.setView = setView // tests switch the view like the button does
  const [exaggeration, setExaggeration] = useState(demo.initialExaggeration)

  window.setExaggeration = setExaggeration

  return (
    <>
      <EarthProvider date={demo.date} view={view}>
        <demo.PluginProvider>
          <Canvas
            renderer={{
              antialias: true,
              reversedDepthBuffer: true,
              forceWebGL: demo.forceWebGL,
              trackTimestamp: demo.showStatistics || demo.params.has('timestamps'),
            }}
            camera={{ fov: 60, near: 1, far: 1e8 }}
            dpr={[1, 2]}
          >
            <DemoScene exaggeration={exaggeration} onViewChange={setView} />
          </Canvas>
        </demo.PluginProvider>
      </EarthProvider>
      <a href={`${import.meta.env.BASE_URL}examples.html`} style={{ position: 'absolute', top: 8, left: 8, color: '#fff', opacity: 0.85 }}>
        Examples
      </a>
      {demo.withAtmosphere && <AtmosphereStatus />}
    </>
  )
}
