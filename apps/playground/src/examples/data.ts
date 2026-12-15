import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import { type CameraView } from '@earthkit/globe'
import { type ExpressionSpecification, type StyleLayerPaint, type StyleSpecification, type VectorSourceSpecification } from '@earthkit/globe/vector'

/**
 * Where the examples read their data. The live pages stream free public services (no key): Re:Earth terrain,
 * EOX's Sentinel-2 cloudless satellite mosaic and OpenStreetMap raster tiles, OpenFreeMap vector tiles (OpenMapTiles
 * schema) and Terrarium elevation on AWS.
 * `?fixtures` swaps every URL for the playground's synthetic tiles, for the browser checks (the sandbox reaches
 * no tile host). Override the live hosts in apps/playground/.env.
 */
const params = new URLSearchParams(location.search)

export const useFixtures = params.has('fixtures')
const base = import.meta.env.BASE_URL

export const terrainUrl = useFixtures
  ? `${base}fixtures/terrain/`
  : ((import.meta.env.VITE_TERRAIN_URL as string | undefined) ?? 'https://terrain.reearth.land/cesium-mesh/ellipsoid/')
export const terrainAttribution = useFixtures ? 'Synthetic test terrain' : 'Terrain: Re:Earth Terrain, Mapterhorn'
export const rasterTilesUrl = useFixtures
  ? `${base}fixtures/imagery/{z}/{x}/{y}.png`
  : (import.meta.env.VITE_IMAGERY_URL ?? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png')
export const rasterAttribution = useFixtures ? 'Fixture imagery' : '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
/** EOX's Sentinel-2 cloudless mosaic for a year (s2maps.eu): about 10 m a pixel, so sharp to zoom 15. */
export const eoxSatelliteUrl = (layer: string) => `https://tiles.maps.eox.at/wmts/1.0.0/${layer}/default/g/{z}/{y}/{x}.jpg`
export const satelliteTilesUrl = useFixtures ? rasterTilesUrl : (import.meta.env.VITE_SATELLITE_URL ?? eoxSatelliteUrl('s2cloudless-2020_3857'))
export const satelliteAttribution = useFixtures
  ? rasterAttribution
  : '<a href="https://s2maps.eu">Sentinel-2 cloudless</a> by EOX IT Services GmbH (contains modified Copernicus Sentinel data)'
const satelliteMaximumZoom = useFixtures ? 18 : 15
/** `?imagery=map` shows the street map where an example would show satellite imagery. */
const preferStreetMap = params.get('imagery') === 'map'

export const elevationTilesUrl = useFixtures
  ? `${base}fixtures/dem/{z}/{x}/{y}.png`
  : (import.meta.env.VITE_DEM_URL ?? 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png')
export const elevationAttribution = useFixtures ? 'Synthetic test elevation' : 'Elevation: Mapzen, AWS Terrain Tiles'

/** WebGL 2 where WebGPU is slow (Safari); `?webgl` forces it, `?webgpu` forces WebGPU. */
export const forceWebGL = params.has('webgl') || (!params.has('webgpu') && prefersWebGLBackend())
export const withAtmosphere = params.get('atmosphere') !== '0'
/** The examples' cinematic grade on live data; `?look=0` or `?look=1` overrides. Off under `?fixtures`, whose checks compare pixels. */
export const withCinematicLook = params.has('look') ? params.get('look') !== '0' : !useFixtures
/**
 * The clouds example's layers above the low clouds (altocumulus and cirrus), as a sky stacks them, on live data;
 * `?layers=stacked` or `?layers=one` overrides (`?cirrus` too, for stacked). Off under `?fixtures`, whose checks measure one layer.
 */
export const withLayersAbove = params.has('layers') ? params.get('layers') !== 'one' : params.has('cirrus') || !useFixtures

/**
 * The vector tile layers the examples' styles read. OpenMapTiles names live (OpenFreeMap); the fixture tiles name
 * theirs differently and carry a few of each, so the same style functions draw both.
 */
export interface VectorSchema {
  source: VectorSourceSpecification
  water: string
  roads: string
  /** Line features with a `name`, for road labels. */
  roadNames: string
  /** Road class values that count as major roads. */
  majorRoadClasses: string[]
  places: string
  buildings: string
  buildingHeight: ExpressionSpecification
  buildingBase: ExpressionSpecification
}

export const vectorSchema: VectorSchema = useFixtures
  ? {
      source: { type: 'vector', tiles: [`${base}fixtures/vector/{z}/{x}/{y}.pbf`], maxzoom: 14, attribution: 'Fixture map data' },
      water: 'water',
      roads: 'roads',
      roadNames: 'roads',
      majorRoadClasses: ['primary'],
      places: 'scripts',
      buildings: 'buildings',
      buildingHeight: ['get', 'height'],
      buildingBase: ['get', 'base'],
    }
  : {
      source: { type: 'vector', url: import.meta.env.VITE_OPENMAPTILES_URL ?? 'https://tiles.openfreemap.org/planet' },
      water: 'water',
      roads: 'transportation',
      roadNames: 'transportation_name',
      majorRoadClasses: ['motorway', 'trunk', 'primary'],
      places: 'place',
      buildings: 'building',
      buildingHeight: ['coalesce', ['get', 'render_height'], 8],
      buildingBase: ['coalesce', ['get', 'render_min_height'], 0],
    }

/** Which raster basemap an example shows: satellite imagery for scenery, the street map under data it draws. */
export type Basemap = 'satellite' | 'map'

/** A raster basemap as a one-layer style, so GeoJSON layers can sit on it. `paint` tints it. */
export const rasterBasemapStyle = (paint: StyleLayerPaint<'raster'> = {}, basemap: Basemap = 'satellite'): StyleSpecification => {
  const satellite = basemap === 'satellite' && !preferStreetMap
  const source = satellite
    ? { type: 'raster' as const, tiles: [satelliteTilesUrl], tileSize: 256, maxzoom: satelliteMaximumZoom, attribution: satelliteAttribution }
    : { type: 'raster' as const, tiles: [rasterTilesUrl], tileSize: 256, maxzoom: useFixtures ? 18 : 19, attribution: rasterAttribution }

  return {
    version: 8,
    sources: { basemap: source },
    layers: [{ id: 'basemap', type: 'raster', source: 'basemap', paint }],
  }
}

/** A camera view from `?camera=longitude,latitude,height,distance,heading,pitch`, else `fallback`. */
export const cameraFromParams = (fallback: CameraView): CameraView => {
  // Read now, not at load: switching examples in place drops `?camera` from the address.
  const given = new URLSearchParams(location.search).get('camera')?.split(',') ?? []
  const numbers = given.map(text => Number.parseFloat(text))
  const [longitudeDegrees, latitudeDegrees, heightMeters, distanceMeters, headingDegrees, pitchDegrees] = numbers
  const view = { ...fallback, center: [...fallback.center] as [number, number, number?] }

  if (Number.isFinite(longitudeDegrees)) view.center[0] = longitudeDegrees!

  if (Number.isFinite(latitudeDegrees)) view.center[1] = latitudeDegrees!

  if (Number.isFinite(heightMeters)) view.center[2] = heightMeters

  if (Number.isFinite(distanceMeters)) view.distanceMeters = distanceMeters!

  if (Number.isFinite(headingDegrees)) view.headingDegrees = headingDegrees

  if (Number.isFinite(pitchDegrees)) view.pitchDegrees = pitchDegrees

  return view
}
