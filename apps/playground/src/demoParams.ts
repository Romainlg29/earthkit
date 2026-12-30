import { AtmosphereParameters, type AerosolType } from '@earthkit/globe/atmosphere'
import { prefersWebGLBackend } from '@earthkit/globe/rendering'
import type { CameraView, ViewMode } from '@earthkit/globe'
import type { StyleSpecification } from '@earthkit/globe/vector'

import { capsule, smoothUnion, sphere, torus, translate, union } from './sdf/distance'
import { sdfShapes } from './sdf/sdfShapes'
import { selectionGlow } from './effects/selectionGlow'
import { vignette } from './effects/vignette'
import { sdfGlow } from './styleLayers/sdfGlow'
import { stripedFill } from './styleLayers/stripedFill'
import { neonLabels } from './symbolEffects/neonLabels'
import { pluginProvider } from './PluginProvider'

export const OPENSTREETMAP_ATTRIBUTION = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'

export const params = new URLSearchParams(location.search)
export const useFixtures = params.has('fixtures')
export const terrainUrl = useFixtures
  ? `${import.meta.env.BASE_URL}fixtures/terrain/`
  : (import.meta.env.VITE_TERRAIN_URL ?? 'https://terrain.reearth.land/cesium-mesh/ellipsoid/')
export const imageryUrl = useFixtures
  ? `${import.meta.env.BASE_URL}fixtures/imagery/{z}/{x}/{y}.png`
  : (import.meta.env.VITE_IMAGERY_URL ?? 'https://tile.openstreetmap.org/{z}/{x}/{y}.png')
// `?terrain=dem` builds the terrain from Terrarium elevation tiles (`<RasterDemSource>`): with `?fixtures`, the
// quantized-mesh fixture's heights; `?terrain=dem-hills` adds the relief fixture's round hills.
export const terrainKind = params.get('terrain') ?? 'quantized-mesh'
export const demUrl = useFixtures
  ? `${import.meta.env.BASE_URL}fixtures/dem/{z}/{x}/{y}.png${terrainKind === 'dem-hills' ? '' : '?plain'}`
  : (import.meta.env.VITE_DEM_URL ?? 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png')
// `?terrain=style` leaves <Terrain> empty and draws a style whose root `terrain`, `center`, `zoom`, `bearing` and
// `pitch` the earth follows: terrain from the DEM tiles above, exaggerated 1.5 times, seen from over (-90°, 0°).
export const rootStyle: StyleSpecification | undefined =
  terrainKind === 'style'
    ? {
        version: 8,
        center: [-90, 0],
        zoom: 9,
        bearing: 30,
        pitch: 20,
        terrain: { source: 'dem', exaggeration: 1.5 },
        sources: {
          dem: { type: 'raster-dem', tiles: [demUrl], encoding: 'terrarium', maxzoom: useFixtures ? 12 : 15, attribution: 'Synthetic test elevation' },
          imagery: { type: 'raster', tiles: [imageryUrl], tileSize: 256, maxzoom: useFixtures ? 17 : 19 },
        },
        layers: [{ id: 'imagery', type: 'raster', source: 'imagery' }],
      }
    : undefined
// `?exaggeration=2` scales the terrain's heights (`<Terrain exaggeration>`); tests change it with `window.setExaggeration`.
export const initialExaggeration = Number(params.get('exaggeration') ?? 1)
export const withAtmosphere = params.get('atmosphere') !== '0'
export const initialView: ViewMode = params.get('view') === '2d' ? '2d' : '3d'
// `?map=vector` drapes a MapLibre style (vector tiles) instead of raster imagery; `?map=patterns|labels|scripts|buildings|relief|hillshade`
// pick a fixture style (with `?fixtures`). `?test=invalidate` reads tiles whose lake colour the check changes on the server.
// `?symbols=draped` lays labels on the ground; `?neon` installs the symbol effect (src/symbolEffects/), `?neon=late` leaves it out.
const showNeonLabels = params.has('neon')
const neonLabelsPlugin = neonLabels()

if (showNeonLabels) Object.assign(window, { neonLabelsPlugin })

const liveFixtures = useFixtures && params.get('test') === 'invalidate'
// `?map=relief` (with `?fixtures`) adds a raster layer, colour relief and hillshade from Terrarium elevation tiles;
// `?map=hillshade` the hillshade alone on mid-grey, for the seam check. `?map=labels` adds a dense grid of towns.
const fixtureStyleUrl =
  params.get('map') === 'patterns'
    ? '/fixtures/style-patterns.json'
    : params.get('map') === 'labels'
      ? `/fixtures/style-labels.json${showNeonLabels ? '?effect=neon' : ''}`
      : params.get('map') === 'scripts'
        ? '/fixtures/style-scripts.json'
        : params.get('map') === 'buildings'
          ? '/fixtures/style-buildings.json'
          : params.get('map') === 'relief'
            ? '/fixtures/style-relief.json'
            : params.get('map') === 'hillshade'
              ? '/fixtures/style-relief.json?only=hillshade'
              : `/fixtures/style.json${liveFixtures ? '?live' : ''}`
const fixtureOnlyStyles = ['patterns', 'labels', 'scripts', 'buildings', 'relief', 'hillshade']

export const mapStyleUrl =
  params.get('map') === 'vector' || (useFixtures && fixtureOnlyStyles.includes(params.get('map') ?? ''))
    ? useFixtures
      ? fixtureStyleUrl
      : import.meta.env.VITE_MAP_STYLE_URL
    : undefined
export const symbolPlacement = params.get('symbols') === 'draped' ? 'draped' : 'screen'
// `?map=buildings` (with `?fixtures`) adds 3D buildings on the fixture peak (-90°, 0°, 3900 m); `?extrusions=draped`
// draws their footprints flat instead.
export const extrusionMode = params.get('extrusions') === 'draped' ? 'draped' : '3d'

if (params.get('map') === 'vector' && mapStyleUrl === undefined) {
  console.warn('Set VITE_MAP_STYLE_URL in apps/playground/.env for ?map=vector; showing raster imagery.')
}

// The atmosphere's lookup textures are cached between page loads, in dev too: the cache key holds
// ATMOSPHERE_PRECOMPUTE_VERSION, which a unit test makes you bump when the generating shaders change.
// `?nocache` always generates them, for timing generation on a device.
export const atmosphereCache = !params.has('nocache')
// `?precomputedAtmosphere=<url>` loads lookup textures exported with `earth.atmosphere.exportTextures()` instead of generating them.
export const precomputedAtmosphere = params.get('precomputedAtmosphere') ?? undefined
// `?standInSky=0` turns off the approximate sky drawn from the first frame while the lookup textures load.
export const standInSky = params.get('standInSky') !== '0'
// `?atmosphereBudget=<milliseconds>` (or Infinity) sets the GPU time per frame spent generating them.
export const atmosphereBudget = params.has('atmosphereBudget') ? Number(params.get('atmosphereBudget')) : undefined
export const showStatistics = params.get('stats') !== '0'
// `?antialiasing=none` and `?dithering=0` turn off the pipeline's FXAA and dithering (for measuring their cost).
export const atmosphereAntialiasing = params.get('antialiasing') === 'none' ? 'none' : 'fxaa'
export const atmosphereDithering = params.get('dithering') !== '0'
// `?moonlight=<intensity>` scales the moonlight (0 turns it off).
export const moonlightIntensity = params.has('moonlight') ? Number(params.get('moonlight')) : 1
// `?volume` reads nearby haze from the aerial-perspective volume (to compare its cost with `?timestamps`).
export const aerialPerspectiveVolume = params.has('volume')
// `?exposure=<value>` overrides the atmosphere's exposure (default 10): a low one shows the sun's disk unsaturated.
export const atmosphereExposure = params.has('exposure') ? Number(params.get('exposure')) : undefined
// `?fog=<visibility meters>,<altitude meters>,<scale height meters>` adds height fog (`?fog=300,0,150`).
const [fogVisibilityMeters, fogAltitudeMeters, fogScaleHeightMeters] = (params.get('fog') ?? '')
  .split(',')
  .map(value => (value === '' ? undefined : Number(value)))

export const heightFog = params.has('fog')
  ? { visibilityMeters: fogVisibilityMeters, altitudeMeters: fogAltitudeMeters, scaleHeightMeters: fogScaleHeightMeters }
  : undefined
// `?overcast=<0 to 1>` sets how much of the sky clouds cover (`sunOcclusion`), without drawing clouds.
export const sunOcclusion = params.has('overcast') ? Number(params.get('overcast')) : undefined
// `?airglow=<brightness>` sets the airglow's brightness (1 by default, 0 off).
export const airglowIntensity = params.has('airglow') ? Number(params.get('airglow')) : undefined
// `?aerosol=<type>` sets a measured kind of haze (urban, maritimeClean, desert...), `&visibility=<meters>` its amount.
// `?iterated` precomputes the multiple scattering order by order (`multipleScattering: 'iterated'`) instead of with
// Hillaire's table (the default).
const multipleScattering = params.has('iterated') ? 'iterated' : 'approximated'

export const atmosphereParameters = params.has('aerosol')
  ? AtmosphereParameters.fromAerosol(params.get('aerosol') as AerosolType, Number(params.get('visibility')) || undefined, { multipleScattering })
  : params.has('iterated')
    ? AtmosphereParameters.create({ multipleScattering })
    : undefined
// `?timestamps` records GPU timestamps without the overlay, for tests/atmosphere-cost.mjs.
// `?anchors` adds anchored HTML pins and popups (on the fixture terrain's highest hill with `?fixtures`).
export const showAnchors = params.has('anchors')
// `?cooperative` turns on cooperative gestures: Ctrl + wheel and two fingers move the map, for a map in a scrolling page.
export const cooperativeGestures = params.has('cooperative')
// `?sdf` installs the example plugin (src/sdf/) and puts a raymarched shape on the peak, half buried in it.
export const showSdfShapes = params.has('sdf')
export const sdfShapesPlugin = sdfShapes()
// `?glow` (with `?fixtures&map=vector`) installs the style layer type examples (src/styleLayers/): a glow around
// the primary roads (worker module, offscreen maximum blending) and striped lakes (built-in fill, own shader).
// `?glow=late` leaves them out: the browser check installs them after the style loaded (window.styleLayerTypePlugins).
export const showStyleLayerTypes = params.has('glow')
// `?hover` (with `?fixtures&map=vector`) highlights the lake under the pointer through feature-state, shows a pointer cursor
// over lakes and roads, and logs clicked features (`window.layerClicks`) and the hovered lake (`window.hoveredFeatures`).
export const showHover = params.has('hover') && useFixtures
const styleLayerTypePlugins = [sdfGlow(), stripedFill()]
// `?effects` installs the render pass and draped layer examples (src/effects/): a vignette with a highlight lift,
// and a glow around a selected place (`window.effectPlugins.selectionGlow.select(position)`). `?effects=late`
// leaves them out: the browser check installs and removes them at runtime.
const showEffects = params.has('effects')
const effectPlugins = { vignette: vignette(), selectionGlow: selectionGlow() }

// `?georef=image` (or `video`) drapes a picture (or video) from public/georef/ over a skewed quad near (-90°, 0°), above the
// imagery. The browser check reads `window.georefCorners` and `window.videoSource`.
export const georef = params.get('georef')
export const georefCorners = [
  [-90.02, 0.02],
  [-89.99, 0.025],
  [-89.985, -0.005],
  [-90.025, -0.01],
] as const

if (georef !== null) Object.assign(window, { georefCorners })

export const PluginProvider = pluginProvider([
  ...(showSdfShapes ? [sdfShapesPlugin] : []),
  ...(showStyleLayerTypes && params.get('glow') !== 'late' ? styleLayerTypePlugins : []),
  ...(showEffects && params.get('effects') !== 'late' ? [effectPlugins.vignette, effectPlugins.selectionGlow] : []),
  ...(showNeonLabels && params.get('neon') !== 'late' ? [neonLabelsPlugin] : []),
])

if (showStyleLayerTypes) Object.assign(window, { styleLayerTypePlugins })

if (showEffects) Object.assign(window, { effectPlugins })

// `?geojson` (with `?fixtures&map=vector`) adds app data through <GeoJsonSource>: an area, a route with a gradient and
// clustered stations (src/geojson/). The browser check moves the area (`window.moveGeoJsonArea`) and queries clusters.
export const showGeoJson = params.has('geojson')
// `?shapes=geojson` or `?shapes=table` (with `?fixtures&map=vector`) draws the same shapes from either kind of data.
const requestedShapes = params.get('shapes')

export const shapesFrom = requestedShapes === 'geojson' || requestedShapes === 'table' || requestedShapes === 'url' ? requestedShapes : null
// `?heatmap` (with `?fixtures&map=vector`) adds two heatmap layers over GeoJSON points (src/heatmap/): one straddles a
// tile edge, for the seam check, the other has a colour ramp of its own.
export const showHeatmap = params.has('heatmap')
// Module scope: each distinct distance function is its own pipeline.
export const beacon = union(smoothUnion(sphere(260), translate(capsule(90, 450), [0, 0, -450]), 120), translate(torus(420, 50), [0, 0, 100]))
// WebGL 2 where WebGPU is slow (Safari); `?webgl` forces it anywhere, `?webgpu` forces WebGPU
// (`?webgl` wins if both are given).
export const forceWebGL = params.has('webgl') || (!params.has('webgpu') && prefersWebGLBackend())
const defaultDate = new Date('2026-11-22T07:00:00Z')
const requestedDate = new Date(params.get('date') ?? Number.NaN)

export const date = Number.isNaN(requestedDate.getTime()) ? defaultDate : requestedDate

/**
 * Mount Fuji from the south-east, late afternoon. Override with
 * `?camera=longitude,latitude,height,distance,heading,pitch` (degrees and meters), e.g. from space:
 * `?camera=138.7,35.4,0,8000000,0,-20`.
 */
export const readCameraView = (): CameraView => {
  const defaults = [138.7274, 35.3606, 2000, 60_000, -40, -25] as const
  const given = params.get('camera')?.split(',') ?? []
  // Empty or non-numeric fields keep their default
  const [longitudeDegrees, latitudeDegrees, heightMeters, distanceMeters, headingDegrees, pitchDegrees] = defaults.map((fallback, index) => {
    const value = Number.parseFloat(given[index] ?? '')

    return Number.isFinite(value) ? value : fallback
  }) as [number, number, number, number, number, number]

  return { center: [longitudeDegrees, latitudeDegrees, heightMeters], distanceMeters, headingDegrees, pitchDegrees }
}
