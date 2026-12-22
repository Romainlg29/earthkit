import type { Earth as EarthImpl } from '@earthkit/globe'
import { GeoTiffSource } from '@earthkit/geotiff/react'
import { GeoJsonSource, Imagery, MapStyleSource, NavigationMinimap, RasterTileSource, StyleLayer, WmsSource, WmtsSource } from '@earthkit/globe/react'
import { useState } from 'react'

import surveyUrl from '../../../../packages/geotiff/test/fixtures/survey-utm.tif?url'
import { SegmentedControl } from './controls'
import { rasterTilesUrl, satelliteAttribution, satelliteTilesUrl, useFixtures } from './data'
import { ExampleShell } from './ExampleShell'
import { flyToPlace, placesFor, type Place } from './places'

type Source = 'geotiff' | 'wms' | 'wmts'

const requested = new URLSearchParams(location.search).get('source') as Source | null
const WORLD: Place = { name: 'World', view: { center: [15, 30, 0], distanceMeters: 12_000_000, headingDegrees: 0, pitchDegrees: -80 } }
const [SCENE] = placesFor<Place>(
  [{ name: 'Nile, Sudan', view: { center: [33.5, 18.6, 300], distanceMeters: 160_000, headingDegrees: 0, pitchDegrees: -60 } }],
  [{ name: 'Fixture survey', view: { center: [-93, 42, 0], distanceMeters: 9000, headingDegrees: 0, pitchDegrees: -60 } }],
) as [Place]
const placeOf = (source: Source): Place => (source === 'geotiff' ? SCENE : WORLD)

const EMPTY_STYLE = { version: 8 as const, sources: {}, layers: [] }

/** A Sentinel-2 scene in true colour, from the public archive of cloud-optimised GeoTIFFs on AWS. */
const SCENE_URL = useFixtures
  ? surveyUrl
  : 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/36/Q/WD/2020/7/S2A_36QWD_20200701_0_L2A/TCI.tif'
const SCENE_ATTRIBUTION = useFixtures ? 'Fixture survey' : 'Contains modified Copernicus Sentinel data 2020'
const wms = useFixtures
  ? { url: `${import.meta.env.BASE_URL}fixtures/wms`, layers: 'grid', attribution: 'Fixture map service' }
  : { url: 'https://tiles.maps.eox.at/wms', layers: 'terrain-light', format: 'image/jpeg', attribution: 'Terrain Light by EOX, © OpenStreetMap contributors' }
/** A day's picture of the Earth by NASA's Terra satellite. */
const wmts = useFixtures
  ? {
      url: `${import.meta.env.BASE_URL}fixtures/imagery/{TileMatrix}/{TileCol}/{TileRow}.png`,
      layer: 'grid',
      tileMatrixSet: 'any',
      attribution: 'Fixture map service',
    }
  : {
      url: 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/{Layer}/default/{Time}/{TileMatrixSet}/{TileMatrix}/{TileRow}/{TileCol}.jpg',
      layer: 'MODIS_Terra_CorrectedReflectance_TrueColor',
      tileMatrixSet: 'GoogleMapsCompatible_Level9',
      levels: 10,
      dimensions: { Time: '2026-06-21' },
      attribution: 'NASA EOSDIS GIBS',
    }
const label = {
  type: 'Feature' as const,
  properties: { name: SCENE.name },
  geometry: { type: 'Point' as const, coordinates: [SCENE.view.center[0], SCENE.view.center[1]] },
}
const LABEL_HEIGHT_METERS = SCENE.view.distanceMeters / 8

/** `?example=sources`: a GeoTIFF read in place, a WMS and a WMTS, with an overview map. `?source=` picks one. */
export const SourcesExample = () => {
  const [earth, setEarth] = useState<EarthImpl | null>(null)
  const [source, setSource] = useState<Source>(requested ?? 'geotiff')

  return (
    <ExampleShell
      title="GeoTIFF and map services"
      description="A satellite scene read straight from its cloud-optimised GeoTIFF, only the parts on screen; a web map service (WMS); and a tiled one (WMTS). Click the overview map to go elsewhere, or drag it. The scene's name floats above it."
      camera={placeOf(source).view}
      onEarth={setEarth}
      viewSwitch
      overlay={<NavigationMinimap className="example-minimap" url={rasterTilesUrl} maximumTileLevel={17} zoomOffset={5} />}
      panel={
        <SegmentedControl
          label="Source"
          value={source}
          options={[
            { value: 'geotiff', label: 'GeoTIFF' },
            { value: 'wms', label: 'WMS' },
            { value: 'wmts', label: 'WMTS' },
          ]}
          onValueChange={(value: Source) => {
            if (placeOf(value) !== placeOf(source)) flyToPlace(earth, placeOf(value))

            setSource(value)
          }}
        />
      }
    >
      <Imagery>
        <RasterTileSource url={satelliteTilesUrl} levels={useFixtures ? 19 : 15} attribution={satelliteAttribution} />
      </Imagery>
      <Imagery key={source}>
        {source === 'geotiff' ? <GeoTiffSource url={SCENE_URL} attribution={SCENE_ATTRIBUTION} /> : null}
        {source === 'wms' ? <WmsSource {...wms} /> : null}
        {source === 'wmts' ? <WmtsSource {...wmts} /> : null}
      </Imagery>
      <Imagery>
        <MapStyleSource style={EMPTY_STYLE}>
          <GeoJsonSource id="scene" data={label} />
          <StyleLayer
            id="scene-name"
            type="symbol"
            source="scene"
            layout={{ 'text-field': '{name}', 'text-size': 16, 'symbol-height-offset': LABEL_HEIGHT_METERS }}
            paint={{ 'text-color': '#ffffff', 'text-halo-color': '#1d2333', 'text-halo-width': 2 }}
          />
        </MapStyleSource>
      </Imagery>
    </ExampleShell>
  )
}
