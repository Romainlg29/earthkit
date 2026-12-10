import { QuantizedMeshSource, QuantizedMeshWaterMask, RasterDemSource } from '@earthkit/globe/react'
import { WaterSeafloor, WaterWaveMesh, WaterWaves } from '@earthkit/water/react'

import { elevationAttribution, elevationTilesUrl, useFixtures } from './data'

/** `?quality=minimal`, `low` or `high` forces the sea's quality level; by default the device decides. */
export const requestedQuality = (() => {
  const quality = new URLSearchParams(location.search).get('quality')

  return quality === 'minimal' || quality === 'low' || quality === 'high' ? quality : 'auto'
})()

/** The sea's waves, mesh and seafloor, as the gallery's sea and boats examples draw it. */
export const SeaParts = ({ elevationSeafloor }: { elevationSeafloor: boolean }) => (
  <>
    <WaterWaves />
    <WaterWaveMesh />
    <WaterSeafloor source={elevationSeafloor ? 'elevation' : 'shore'} />
  </>
)

/** The terrain the sea shades on: the fixtures' mask, or Terrarium elevation whose heights below sea level are the water. */
export const seaTerrain = useFixtures ? (
  <QuantizedMeshSource url={`${import.meta.env.BASE_URL}fixtures/terrain-water/`}>
    <QuantizedMeshWaterMask />
  </QuantizedMeshSource>
) : (
  <RasterDemSource
    url={elevationTilesUrl}
    encoding="terrarium"
    maximumZoom={15}
    flattenBelowSeaLevel
    seafloorMaximumZoom={10}
    attribution={elevationAttribution}
  />
)
