import { accessibility, gestures } from './accessibility.mjs'
import { frameAllocations } from './allocations.mjs'
import { afterburnerChecks, anchors } from './anchors.mjs'
import { lightShafts, thickHaze } from './atmosphere.mjs'
import { cloudVolume, hazeLive } from './atmosphereLive.mjs'
import { BUILDINGS_PITCHED, buildings, objectShadows, screenClip } from './buildings.mjs'
import { cameraAndEvents, cameraAnimations } from './camera.mjs'
import { overcastDeck } from './cloudDeck.mjs'
import { stormHorizon } from './cloudHorizon.mjs'
import { cloudsInMotion } from './cloudMotion.mjs'
import { cloudBands, placedStorm } from './cloudStorms.mjs'
import { cloudLayer, precipitation } from './clouds.mjs'
import { controls, pointerControls } from './controls.mjs'
import { drawing, editing } from './drawing.mjs'
import { geoJsonSources, lifecycle, provider, shapeTables } from './geojson.mjs'
import { HEATMAP_2D_VIEW, heatmaps } from './heatmap.mjs'
import { screenSymbols, scriptLabels, symbolEffects } from './labels.mjs'
import { renderPassesAndDrapedLayers, styleLayerTypes } from './layers.mjs'
import { map, precision } from './map.mjs'
import { measuring } from './measure.mjs'
import { vectorPatterns } from './patterns.mjs'
import { RELIEF_FUJI, SEAMS, georeferenced, rasterDemTerrain, reliefMap, styleRoot, terrainExaggeration } from './relief.mjs'
import { cityAtNight, grassLayer, inlandWater, streetLights } from './groundCover.mjs'
import { scatterDensity, scatterFeatures, scatterLayer, scatterSurface } from './scatter.mjs'
import { terrainFirstSwap, tilesetFirstSwap } from './tileFade.mjs'
import { tilesetLayer } from './tilesets.mjs'
import { sdfShapes } from './sdf.mjs'
import { shapes, solidsOverSky } from './shapes.mjs'
import { heightFog, precomputedAtmosphere, shadingAfterDraw, standInSky } from './sky.mjs'
import { meshEditing, transforming } from './transforming.mjs'
import { attribution, vectorInvalidate, vectorMap } from './vector.mjs'
import { featureQueries, vectorStyleRuntime } from './vectorStyle.mjs'
import { boatsWake, interactionExactness, skyReflection, wake, waterMask } from './water.mjs'

export const LIST_CORE = [
  ['precision/on', () => precision(true)],
  ['precision/off', () => precision(false)],
  ['map/atmosphere-off', () => map(false)],
  ['map/atmosphere-on', () => map(true)],
  ['map/height-fog', () => heightFog()],
  ['map/precomputed-atmosphere', () => precomputedAtmosphere()],
  ['map/thick-haze', () => thickHaze()],
  ['map/haze-live', () => hazeLive()],
  ['map/stand-in-sky', () => standInSky()],
  ['map/shading-after-draw', () => shadingAfterDraw()],
  ['map/first-swap', () => terrainFirstSwap()],
  ['allocations/at-rest', () => frameAllocations('at rest', '', { moving: false })],
  ['allocations/moving', () => frameAllocations('camera turning', '&map=relief&camera=138.75,35.42,0,15000,-20,-60', { moving: true })],
  ['2d/atmosphere-off', () => map(false, '2d')],
  ['2d/atmosphere-on', () => map(true, '2d')],
  ['vector/overview', () => vectorMap('overview', '')],
  ['vector/close', () => vectorMap('close', '&camera=,,,9000,,-50')],
  ['vector/webgl2', () => vectorMap('webgl2', '&camera=,,,9000,,-50&webgl')],
  ['patterns/webgpu', () => vectorPatterns('webgpu', '')],
  ['patterns/webgl2', () => vectorPatterns('webgl2', '&webgl')],
  ['attribution', () => attribution()],
  ['controls', () => controls()],
  ['controls/globe-pointer', () => pointerControls()],
  ['controls/flat-map-pointer', () => pointerControls({ flat: true })],
  ['accessibility', () => accessibility()],
  ['gestures', () => gestures()],
  ['invalidate', () => vectorInvalidate()],
  ['style', () => vectorStyleRuntime()],
  ['lifecycle/plain', () => lifecycle('plain', '')],
  ['lifecycle/strict-mode', () => lifecycle('strict mode', '&strict')],
  ['provider', () => provider()],
  ['geojson/webgpu', () => geoJsonSources('webgpu', '')],
  ['geojson/webgl2', () => geoJsonSources('webgl2', '&webgl')],
  ['geojson/strict-mode', () => geoJsonSources('strict mode', '&strict')],
  ['geojson/shape-table', () => shapeTables()],
  ['heatmap/2d', () => heatmaps('2d', HEATMAP_2D_VIEW)],
  ['heatmap/2d-webgl2', () => heatmaps('2d webgl2', `${HEATMAP_2D_VIEW}&webgl`)],
  ['heatmap/3d', () => heatmaps('3d', '&camera=139.15,35.3,0,30000,20,-35')],
  ['query', () => featureQueries()],
  ['afterburner', () => afterburnerChecks()],
  ['camera', () => cameraAndEvents()],
  ['anchors', () => anchors()],
  ['animations', () => cameraAnimations()],
  ['sdf/near-atmosphere-off', () => sdfShapes('near, atmosphere off', '&atmosphere=0')],
  ['sdf/near-atmosphere-on', () => sdfShapes('near, atmosphere on', '', { distanceMeters: 3000, pitchDegrees: -10 })],
  ['sdf/far-atmosphere-on', () => sdfShapes('far, atmosphere on', '', { distanceMeters: 40000, pitchDegrees: -10 })],
  ['sdf/2d', () => sdfShapes('2d', '&atmosphere=0', { pitchDegrees: -60, view: '2d' })],
  ['sdf/webgl2', () => sdfShapes('webgl2', '&atmosphere=0&webgl')],
  ['sdf/strict-mode', () => sdfShapes('strict mode', '&atmosphere=0&strict')],
  ['layers/webgpu', () => styleLayerTypes('webgpu', '')],
  ['layers/webgl2', () => styleLayerTypes('webgl2', '&webgl')],
  ['layers/registered-late', () => styleLayerTypes('registered late', '', { late: true })],
  ['relief/2d', () => reliefMap('2d', `&map=relief${RELIEF_FUJI}`)],
  ['relief/2d-webgl2', () => reliefMap('2d webgl2', `&map=relief${RELIEF_FUJI}&webgl`)],
  ['relief/3d', () => reliefMap('3d', '&map=relief&camera=138.75,35.42,0,15000,-20,-60')],
  ['relief/hillshade-seams', () => reliefMap('hillshade seams', '&map=hillshade&view=2d&camera=-89.8,0.03,0,30000,0,-89', SEAMS)],
  ['relief/hillshade-seams-webgl2', () => reliefMap('hillshade seams webgl2', '&map=hillshade&view=2d&camera=-89.8,0.03,0,30000,0,-89&webgl', SEAMS)],
  ['relief/hillshade-globe', () => reliefMap('hillshade globe', '&map=hillshade&camera=-90,0,3000,150000,0,-89', SEAMS)],
  ['georef/image', () => georeferenced('image', '')],
  ['georef/image-webgl2', () => georeferenced('image', '&webgl', 'image webgl2')],
  ['georef/video', () => georeferenced('video', '')],
  ['effects/webgpu', () => renderPassesAndDrapedLayers('webgpu', '&atmosphere=0')],
  ['effects/webgl2', () => renderPassesAndDrapedLayers('webgl2', '&atmosphere=0&webgl')],
  ['effects/atmosphere-on', () => renderPassesAndDrapedLayers('atmosphere on', '')],
  ['labels/top-down', () => screenSymbols('top-down', '&atmosphere=0&camera=138.74,35.36,0,40000,0,-90')],
  ['labels/pitched', () => screenSymbols('pitched', '&atmosphere=0&camera=138.74,35.36,0,40000,0,-30')],
  ['labels/atmosphere-on', () => screenSymbols('atmosphere on', '&camera=138.74,35.36,0,40000,0,-30')],
  ['labels/2d', () => screenSymbols('2d', '&atmosphere=0&view=2d&camera=138.74,35.36,0,40000,0,-90')],
  ['labels/webgl2', () => screenSymbols('webgl2', '&atmosphere=0&webgl&camera=138.74,35.36,0,40000,0,-30')],
  ['labels/strict-mode', () => screenSymbols('strict mode', '&atmosphere=0&strict&camera=138.74,35.36,0,40000,0,-30')],
  ['labels/draped', () => screenSymbols('draped', '&atmosphere=0&symbols=draped&camera=138.74,35.36,0,40000,0,-30')],
  ['symbol-effects/webgpu', () => symbolEffects('webgpu', '')],
  ['symbol-effects/webgl2', () => symbolEffects('webgl2', '&webgl')],
  ['scripts/top-down', () => scriptLabels('top-down', '&atmosphere=0&camera=138.66,35.37,0,40000,0,-90')],
  ['scripts/webgl2', () => scriptLabels('webgl2', '&atmosphere=0&webgl&camera=138.66,35.37,0,40000,0,-90')],
  ['buildings/pitched', () => buildings('pitched', `&atmosphere=0${BUILDINGS_PITCHED}`)],
  ['buildings/top-down', () => buildings('top-down', '&atmosphere=0&camera=-90,0,3900,1200,0,-90')],
  // Midday at -90° (19:00 UTC): lit by the sun, hazed.
  ['buildings/atmosphere-on', () => buildings('atmosphere on', `&date=2026-11-22T19:00:00Z${BUILDINGS_PITCHED}`)],
  ['buildings/2d', () => buildings('2d', '&atmosphere=0&view=2d&camera=-90,0,3900,1200,20,-90')],
  ['buildings/webgl2', () => buildings('webgl2', `&atmosphere=0&webgl${BUILDINGS_PITCHED}`)],
  ['buildings/strict-mode', () => buildings('strict mode', `&atmosphere=0&strict${BUILDINGS_PITCHED}`)],
  ['buildings/shadows', () => objectShadows('webgpu', '')],
  ['buildings/shadows-webgl2', () => objectShadows('webgl2', '&webgl')],
  ['buildings/draped', () => buildings('draped', `&atmosphere=0&extrusions=draped${BUILDINGS_PITCHED}`)],
  // Without the town grid and from zoom 11 (the road-label minzoom), road names win room: along their roads, glyph by glyph.
  ['roads/pitched', () => screenSymbols('road names, pitched', '&atmosphere=0&camera=138.74,35.36,0,12000,0,-30', 'vector')],
  ['roads/top-down', () => screenSymbols('road names, top-down', '&atmosphere=0&camera=138.74,35.36,0,12000,0,-90', 'vector')],
  ['dem/heights', () => rasterDemTerrain('heights', '&camera=-90,0,0,400000,0,-90', { heights: true })],
  [
    'dem/heights-quantized-mesh',
    () => rasterDemTerrain('heights, quantized-mesh for comparison', '&terrain=quantized-mesh&camera=-90,0,0,400000,0,-90', { heights: true }),
  ],
  ['dem/pitched', () => rasterDemTerrain('pitched', '&camera=-90,0,0,80000,30,-25')],
  ['dem/pitched-webgl2', () => rasterDemTerrain('pitched webgl2', '&camera=-90,0,0,80000,30,-25&webgl')],
  ['dem/north-pole', () => rasterDemTerrain('north pole', '&camera=0,90,0,6000000,0,-90')],
  ['dem/2d', () => rasterDemTerrain('2d', '&camera=-90,0,0,80000,30,-40&view=2d')],
  ['style-root', () => styleRoot()],
  ['water/quantized-mesh', () => waterMask('quantized-mesh', '')],
  ['water/quantized-mesh-webgl2', () => waterMask('quantized-mesh webgl2', '&webgl')],
  ['water/raster-dem', () => waterMask('raster-dem', '&terrain=dem')],
  ['water/2d', () => waterMask('2d', '&view=2d')],
  ['water/sky-reflection', () => skyReflection('webgpu', '')],
  ['water/sky-reflection-webgl2', () => skyReflection('webgl2', '&webgl')],
  ['water/interaction', () => interactionExactness()],
  ['water/wake', () => wake()],
  ['boats/wake', () => boatsWake()],
  ['clouds/webgpu', () => cloudLayer('webgpu', '')],
  // WebGL2 without the atmosphere, whose lookup textures can take over ten minutes on a CPU rasteriser: the unlit path.
  ['clouds/webgl2', () => cloudLayer('webgl2', '&webgl&atmosphere=0')],
  ['weather/precipitation', () => precipitation('webgpu', '')],
  // WebGL2 without the atmosphere: the unlit path, and the drops' integer hash in GLSL.
  ['weather/precipitation-webgl2', () => precipitation('webgl2', '&webgl&atmosphere=0')],
  ['scatter/webgpu', () => scatterLayer('webgpu', '')],
  ['scatter/webgl2', () => scatterLayer('webgl2', '&webgl&atmosphere=0')],
  ['scatter/density', () => scatterDensity()],
  ['scatter/features', () => scatterFeatures()],
  ['scatter/surface', () => scatterSurface()],
  ['grass/webgpu', () => grassLayer('webgpu', '')],
  ['grass/webgl2', () => grassLayer('webgl2', '&webgl&atmosphere=0')],
  ['rivers/webgpu', () => inlandWater('webgpu', '')],
  ['rivers/webgl2', () => inlandWater('webgl2', '&webgl&atmosphere=0')],
  ['night/windows', () => cityAtNight()],
  ['night/streets', () => streetLights()],
  ['tilesets/webgpu', () => tilesetLayer('webgpu', '')],
  ['tilesets/first-swap', () => tilesetFirstSwap()],
  // WebGL2 without the atmosphere: the unlit path.
  ['tilesets/webgl2', () => tilesetLayer('webgl2', '&webgl&atmosphere=0')],
  ['clouds/ultra', () => cloudVolume()],
  ['clouds/deck', () => overcastDeck()],
  ['clouds/motion', () => cloudsInMotion()],
  ['clouds/horizon', () => stormHorizon()],
  ['clouds/storms', () => placedStorm()],
  ['clouds/bands', () => cloudBands()],
  ['clouds/light-shafts', () => lightShafts()],
  ['exaggeration/raster-dem', () => terrainExaggeration('raster-dem', '&terrain=dem&exaggeration=2')],
  ['exaggeration/quantized-mesh', () => terrainExaggeration('quantized-mesh', '&exaggeration=2')],
  ['exaggeration/2d', () => terrainExaggeration('2d', '&terrain=dem&exaggeration=2&view=2d')],
  ['screen-clip/buildings', () => screenClip('buildings', `&map=buildings${BUILDINGS_PITCHED}`, 'left')],
  ['screen-clip/labels', () => screenClip('labels', '&map=labels&camera=138.74,35.36,0,40000,0,-90', 'right')],
  ['screen-clip/webgl2', () => screenClip('webgl2', `&map=buildings&webgl${BUILDINGS_PITCHED}`, 'top')],
  ['draw/drawing-globe-mouse', () => drawing('globe, mouse')],
  ['draw/drawing-globe-touch', () => drawing('globe, touch', { touch: true })],
  ['draw/drawing-flat-touch', () => drawing('flat map, touch', { touch: true, flat: true })],
  ['draw/editing-globe-mouse', () => editing('globe, mouse')],
  ['draw/editing-globe-touch', () => editing('globe, touch', { touch: true })],
  ['draw/editing-flat-touch', () => editing('flat map, touch', { touch: true, flat: true })],
  ['draw/shapes-globe-mouse', () => shapes('globe, mouse')],
  ['draw/transforming-globe-mouse', () => transforming('globe, mouse')],
  ['draw/transforming-flat-touch', () => transforming('flat map, touch', { touch: true, flat: true })],
  ['draw/shapes-flat-touch', () => shapes('flat map, touch', { touch: true, flat: true })],
  ['draw/solids-over-sky', () => solidsOverSky()],
  ['draw/mesh-editing-globe-mouse', () => meshEditing('globe, mouse')],
  ['draw/mesh-editing-globe-touch', () => meshEditing('globe, touch', { touch: true })],
  ['measure/measuring-globe-mouse', () => measuring('globe, mouse')],
  ['measure/measuring-flat-touch', () => measuring('flat map, touch', { touch: true, flat: true })],
]
