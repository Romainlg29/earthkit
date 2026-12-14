/** The clouds' coverage assertions: none at zero, more as it grows. */
const cloudCoverage = result => [
  ['no clouds at coverage 0 (under 1 % of pixels changed by the plugin)', result.shares?.[0] < 0.01],
  [
    'the clouds cover more of the globe as the coverage grows (0.25 < 0.5 < 0.8, by 2 points of the screen each; measured 5.6, 9.1, 11.9 lit and 10.3, 15.7, 19.3 unlit)',
    result.shares?.[0.25] + 0.02 < result.shares?.[0.5] && result.shares?.[0.5] + 0.02 < result.shares?.[0.8],
  ],
  ['half cover changes 8 to 30 % of the screen from orbit (the globe fills about 40 %)', result.shares?.[0.5] > 0.08 && result.shares?.[0.5] < 0.3],
]

/** The clouds' coverage maps, flat view and sky bands. */
const cloudMaps = result => [
  [
    'a coverage map overcast west of -30° and clear east of it: clouds west (over 40 % of pixels changed), none east (under 2 %)',
    result.map?.west > 0.4 && result.map?.east < 0.02,
  ],
  [
    'a coverage map overcast north of 25° N and a faint transparent haze south of it: clouds north (over 40 %), none south (under 2 %)',
    result.map?.north > 0.4 && result.map?.south < 0.02,
  ],
  [
    'no clouds on the flat map at coverage 0.8 (view settled, under 1 % of pixels changed)',
    result.flatView?.mode === '2d' && result.flatView?.morph === 1 && result.flat < 0.01,
  ],
  ['under the clouds, their bases change over 10 % of the sky band', result.sky > 0.1],
  ['towards the horizon from above, thick clouds change over 3 % of the band below it against a flat sheet', result.thick > 0.03],
]

/** The clouds' shadows on the ground (WebGPU only). */
const cloudShadows = result => [
  // Under the overcast's diffuse light (a quarter of the light above the deck) the shade is lighter than under a blue sky.
  [
    'overcast clouds shade the ground from the sun (mean luminance under 85 % of the same ground without shadows)',
    result.shadow?.overcast < result.shadow?.sunlit * 0.85,
  ],
  [
    'clear skies cast no shadow (mean luminance within 2 levels of the ground without shadows)',
    Math.abs(result.shadow?.clear - result.shadow?.clearSunlit) < 2,
  ],
]

/** Scatter's procedural defaults and worker placement. */
const scatterPlacement = result => [
  ['procedural by default: the conifers draw with only a geometry (the default rules)', result.settings?.spacingMeters === 7 && result.settings?.seed === 1],
  [
    'woods placed in the worker on the fixture hills (over 10,000 conifers)',
    result.near?.conifers?.instances > 10_000 && result.near?.conifers?.placement === 'worker',
  ],
  ['no boulders on the gentle fixture hills (their slopes are under 12°)', result.near?.rocks?.instances === 0],
  ['the objects show on the ground (over 3 % of the lower half changes)', result.drawn > 0.03],
]

/** Scatter's levels of detail and impostors. */
const scatterDetail = result => [
  [
    'levels of detail: the conifers draw their far level too (more draw calls than tiles)',
    result.near?.conifers?.drawCalls > result.near?.conifers?.tilesDrawn,
  ],
  [
    'impostors: baked, and drawn from 8 km (the conifers and broadleaves past 1.2 km and 800 m)',
    result.far?.conifers?.impostorsBaking === 0 && result.far?.broadleaves?.impostorsBaking === 0 && result.far?.conifers?.drawCalls > 0,
  ],
]

/** Scatter's seeding, thinning with distance and its absence on the flat map. */
const scatterThinning = result => [
  ['seeded: removed and installed again, the same conifers drawn', result.remounted?.conifers?.instancesDrawn === result.near?.conifers?.instancesDrawn],
  [
    'thinned with distance: from 8 km, over dozens of times more ground, no more conifers drawn than up close (under 1.25×)',
    result.far?.conifers?.instancesDrawn > 0 && result.far?.conifers?.instancesDrawn < result.near?.conifers?.instancesDrawn * 1.25,
  ],
]

/** Scatter draws nothing on the flat map. */
const scatterFlat = result => [
  ['hidden on the flat map (nothing drawn)', result.flat?.conifers?.instancesDrawn === 0 && result.flat?.broadleaves?.instancesDrawn === 0],
]

/** The passes a dry weather, a storm and rain register. */
const precipitationPasses = result => [
  ['a dry weather draws no pass', result.dryPasses?.length === 0 && result.dryAgainPasses?.length === 0],
  [
    'the effects stand by: the passes registered when dry are those of the storm',
    typeof result.dryRegistered === 'string' && result.dryRegistered.includes('precipitation') && result.dryRegistered === result.stormRegistered,
  ],
  [
    'rain adds one fused radiance pass after the clouds, and the drops on the lens last',
    result.rainPasses?.join() === 'precipitation:radiance:-50:fused,lens-droplets:radiance:50:unavailable',
  ],
]

/** What rain, snow, drying up and a storm draw. */
const precipitationDrawn = result => [
  ['the rain streaks the sky (over 0.5 % of its pixels beyond the noise, under 40 %)', result.rain > result.noise + 0.005 && result.rain < 0.4],
  ['snow streaks it too, on the same pass (uniforms only)', result.snow > result.noise + 0.005 && result.snowKeptPass === true],
  ['drying up restores the sky (within 0.1 % of the noise)', result.dryAgain < result.noise + 0.001],
  [
    'a downpour with lightning adds the flashes and the wet lens, in order after the rain',
    result.stormPasses?.join() === 'precipitation:radiance:-50:fused,lightning:radiance:-40:fused,lens-droplets:radiance:50:unavailable',
  ],
  ['the lightning flashes (several in 4 s at 60 a minute) and the lens is wet', result.stormPlugins?.flashes > 0 && result.stormPlugins?.wetness > 0.3],
]

export const TERRAIN_AND_CAMERA = {
  ...Object.fromEntries(
    ['webgpu', 'webgl2'].map(name => [`precipitation, ${name}`, result => [...precipitationPasses(result), ...precipitationDrawn(result)]]),
  ),
  'clouds, ultra': result => [
    ['inside the layer, the volumetric clouds surround the camera (over 20 % of pixels changed by the plugin)', result.inside > 0.2],
    // Measured 34 % under the iterated multiple scattering and 27 % under Hillaire's table (the default): the clouds draw the
    // same, but the haze around them is 3 to 4 levels bluer, and many pixels sit at the check's 20-level line.
    ['from above, they change over 25 % of the ground below the horizon', result.below > 0.25],
    ['and nothing in the sky above it (under 1 %: no clouds from behind the camera)', result.sky < 0.01],
  ],
  ...Object.fromEntries(
    ['webgpu', 'webgl2'].map(name => [
      `clouds, ${name}`,
      result => [...cloudCoverage(result), ...cloudMaps(result), ...(name === 'webgpu' ? cloudShadows(result) : [])],
    ]),
  ),
  ...Object.fromEntries(
    ['webgpu', 'webgl2'].map(name => [
      `scatter, ${name}`,
      result => [...scatterPlacement(result), ...scatterDetail(result), ...scatterThinning(result), ...scatterFlat(result)],
    ]),
  ),
  'scatter, density map': result => [
    ['woods placed from the mask, decoded in the browser (over 2,000 conifers on it)', result.located?.woods > 2000 && result.conifers?.placement === 'worker'],
    ['they stand on its woods squares: under 10 % as many on the open ones (bilinear edges)', result.located?.open < result.located?.woods * 0.1],
    ['none outside the mask (its outsideWeight is 0; a few on its edge)', result.located?.outside < result.located?.woods * 0.02],
  ],
  'scatter, map features': result => [
    [
      'woods placed inside the land use polygons tagged forest, read through the vector tile worker (over 2,000 conifers)',
      result.located?.forest > 2000 && result.conifers?.placement === 'worker',
    ],
    ['hardly any in the clearing, a hole of the forest (under 2 % as many; a few on its edge)', result.located?.clearing < result.located?.forest * 0.02],
    [
      'hardly any on the farmland or anywhere else (under 5 % as many; a few on the edges)',
      result.located?.farmland + result.located?.elsewhere < result.located?.forest * 0.05,
    ],
  ],
  'scatter, surface': result => [
    [
      "woods placed on the app's model instead of the terrain, in the worker (over 500 conifers)",
      result.located?.onTops > 500 && result.conifers?.placement === 'worker',
    ],
    ['every one on a terrace top: none on a wall or under a higher terrace', result.located?.elsewhere === 0],
    ['drawn', result.located?.drawn > 0],
  ],
  'raster-dem terrain, north pole': result => [['no hole at the pole (no black at the centre)', result.centreBlackShare === 0]],
  'raster-dem terrain, 2d': result => [
    ['view settled on the map', result.view?.mode === '2d' && result.view?.morph === 1],
    ['imagery drapes on the map (over 50 % checker pixels)', result.greenShare > 0.5],
  ],
  // `<Terrain exaggeration={2}>`, then 1, on both terrain kinds and on the flat map.
  ...Object.fromEntries(
    ['raster-dem', 'quantized-mesh', '2d'].map(name => [
      `terrain exaggeration, ${name}`,
      result => [
        ['every point of the grid has a height', result.exaggerated?.count === 49 && result.plain?.count === 49],
        ["at 2, heights read twice the fixture's (within 8 m)", result.exaggerated?.maximum < 8],
        ["back at 1, heights read the fixture's (within 5 m)", result.plain?.maximum < 5],
        ['the change redraws the relief (over 2 % of pixels change)', result.changedShare > 0.02],
        ['without rebuilding the terrain', result.sameTerrain === true],
      ],
    ]),
  ),
  // `?terrain=style`: an empty <Terrain>, a style with root terrain (exaggeration 1.5), center, zoom, bearing and pitch.
  'style root properties': result => [
    ['the earth built the terrain from the style', result.fromStyle === true],
    ['every point of the grid has a height', result.heights?.count === 49],
    ["heights read 1.5 times the fixture's (within 8 m)", result.heights?.maximum < 8],
    ["the camera starts at the style's center", Math.abs(result.camera?.center[0] + 90) < 0.05 && Math.abs(result.camera?.center[1]) < 0.05],
    [
      'at its zoom, bearing and pitch',
      Math.abs(result.camera?.zoom - 9) < 0.15 && Math.abs(result.camera?.headingDegrees - 30) < 0.5 && Math.abs(result.camera?.pitchDegrees + 70) < 0.5,
    ],
    ["the style's raster layer drapes on it (over 50 % checker pixels)", result.greenShare > 0.5],
    ['the terrain credit shows', result.attributions?.includes('Synthetic test elevation')],
  ],
  'relief style with fixtures, 3d': result => [
    ['the raster layer drapes on the terrain', result.imageryShare > 0.2],
    ['no warnings', result.warnings.length === 0],
  ],
  ...Object.fromEntries(
    ['hillshade seams', 'hillshade seams webgl2', 'hillshade globe'].map(name => [
      `relief style with fixtures, ${name}`,
      result => [
        ['no seam at tile or region edges', result.seams.length === 0],
        ['hills are lit and shaded', result.litShare > 0.01 && result.shadedShare > 0.05],
        ['no warnings', result.warnings.length === 0],
      ],
    ]),
  ),
  ...Object.fromEntries(
    ['georeferenced image', 'georeferenced image webgl2'].map(name => [
      name,
      result => [
        [
          'each quadrant lands inside its corner',
          result.colours.red === 'red' && result.colours.green === 'green' && result.colours.blue === 'blue' && result.colours.yellow === 'yellow',
        ],
        ['the picture ends at its top edge (margin, then nothing)', result.colours.marginInside === 'red' && result.colours.marginOutside === 'white'],
        ['no errors', result.errors.length === 0],
      ],
    ]),
  ),
  'georeferenced video': result => [
    ['the video draws and changes colour over time', result.maximumHueChange > 40],
    ['no errors', result.errors.length === 0],
  ],
  // The runtime style API: setPaintProperty, setLayerVisibility, addLayer, setFeatureState on fixture lakes.
  'vector map style with fixtures, runtime style': result => [
    ['lakes start blue', result.before.blueShare > 0.002 && result.before.pinkShare < 0.0005],
    [
      'setPaintProperty recolours the lakes',
      result.recoloured.pinkShare > result.before.blueShare * 0.6 && result.recoloured.blueShare < result.before.blueShare * 0.2,
    ],
    ['setLayerVisibility hides them', result.hidden.pinkShare < result.before.blueShare * 0.1 && result.hidden.blueShare < result.before.blueShare * 0.1],
    ['they come back blue', result.restored.blueShare > result.before.blueShare * 0.8 && result.restored.pinkShare < 0.0005],
    [
      'setFeatureState highlights one lake of three',
      result.hovered.pinkShare > result.before.blueShare * 0.05 && result.hovered.blueShare > result.before.blueShare * 0.2,
    ],
    ['feature-state reads back', result.featureState.hover === true],
    ['a hover redraws regions without processing tiles again', result.tilesProcessedDuringHover === 0 && result.hover.regionsRedrawn > 0],
  ],
  // queryRenderedFeatures, layer click / pointerenter / pointerleave, hover feature-state and cursor, querySourceFeatures.
  'vector map style with fixtures, feature queries and layer events': result => [
    [
      'a point on Lake Kawaguchi returns it, as a polygon',
      result.lake.features.some(
        feature => feature.layer === 'water' && feature.id === 1 && feature.name === 'Lake Kawaguchi' && feature.geometry === 'Polygon',
      ),
    ],
    [
      'a point on East Road 6 returns the road above its casing',
      result.road.features.some(feature => feature.layer === 'road' && feature.name === 'East Road 6') &&
        result.road.features.findIndex(feature => feature.layer === 'road' && feature.name === 'East Road 6') <
          result.road.features.findIndex(feature => feature.layer === 'road-casing'),
    ],
    [
      'a mouse click reaches the layer listener with the lake only',
      result.clicked.length === 1 && JSON.stringify(result.clicked[0]) === JSON.stringify([{ layer: 'water', id: 1 }]),
    ],
    ['lakes start blue', result.before.blueShare > 0.002 && result.before.pinkShare < 0.0005],
    [
      'hovering sets feature-state, the pointer cursor and pointerenter',
      result.hover.state.hover === true && result.hover.cursor === 'pointer' && JSON.stringify(result.hover.entered) === '[1]',
    ],
    ['the hovered lake turns pink, the others stay blue', result.hovered.pinkShare > 0.0005 && result.hovered.blueShare > 0.001],
    [
      'leaving clears the state, the cursor and fires pointerleave',
      result.leave.state.hover === false && result.leave.cursor === '' && result.leave.entered.length === 0,
    ],
    ['the lake is blue again', result.left.pinkShare < 0.0005 && result.left.blueShare > result.before.blueShare * 0.8],
    [
      'a whole-screen query and querySourceFeatures list the three lakes',
      JSON.stringify(result.screenLakes) === '[1,2,3]' && JSON.stringify(result.sourceLakes) === '[1,2,3]',
    ],
  ],
  ...Object.fromEntries(
    ['webgpu', 'webgl2'].map(name => [
      `vector map style with fixtures, patterns, ${name}`,
      result => [
        ['background-pattern covers the land (green checks)', result.sprite.meadowShare > 0.5],
        ['fill-pattern stripes the lakes, dark and light', result.sprite.darkBlueShare > 0.004 && result.sprite.lightBlueShare > 0.003],
        ['line-pattern dashes the primary roads', result.sprite.redShare > 0.008],
        ['the image the sprite lacks draws nothing and is reported once', result.sprite.magentaShare === 0 && JSON.stringify(result.missing) === '["hatch"]'],
        ['addImage draws it', result.added.magentaShare > 0.001],
        [
          'updateImage replaces it',
          result.updated.magentaShare < result.added.magentaShare * 0.1 && result.updated.yellowShare > result.added.yellowShare + 0.001,
        ],
        ['the other patterns stay', result.updated.darkBlueShare > result.sprite.darkBlueShare * 0.8 && result.updated.redShare > result.sprite.redShare * 0.8],
      ],
    ]),
  ),
  'camera and events with fixtures': result => {
    const angle = (left, right) => Math.abs(((((left - right + 180) % 360) + 360) % 360) - 180)

    return [
      ['unproject then project lands within 1 px', result.worstProjectErrorPixels < 1],
      ['unproject lands on the terrain queryTerrainElevation reports (within 1 m)', result.worstElevationErrorMeters < 1],
      ['a terrain point round-trips through the screen within 1 m', result.worstRoundTripMeters < 1],
      ['the flat map round-trips within 1 px', result.worstFlatProjectErrorPixels < 1],
      [
        'getView keeps centre, zoom and heading through the morph',
        Math.abs(result.flatView.center[0] - result.topDownView.center[0]) < 1e-4 &&
          Math.abs(result.flatView.center[1] - result.topDownView.center[1]) < 1e-4 &&
          Math.abs(result.flatView.zoom - result.topDownView.zoom) < 0.01 &&
          angle(result.flatView.headingDegrees, result.topDownView.headingDegrees) < 0.1,
      ],
      ['the morph fires movestart, moveend, then idle', result.morphEvents.join() === 'movestart,moveend,idle'],
    ]
  },
}
