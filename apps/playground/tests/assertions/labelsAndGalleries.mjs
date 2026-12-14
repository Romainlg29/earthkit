// Screen-space labels on a dense grid of towns (124 labels, a third fit at 40 km).
const screenLabels = (result, textShare = 0.005) => [
  ...(textShare === null ? [] : [[`text draws (over ${textShare * 100} % text pixels)`, result.textShare > textShare]]),
  [
    'between 20 and 80 labels show, most of them towns',
    result.labelsShown >= 20 && result.labelsShown <= 80 && result.towns >= result.labelsShown - result.roadNames - 6,
  ],
  ['no two placed labels overlap (road names glyph by glyph)', result.overlaps === 0],
  ['no text repeats at one place', result.duplicates === 0],
  ['every label shown is on the screen', result.onScreen],
  [
    'labels at the centre are 14 to 26 px tall (text size and padding)',
    result.centralBoxHeightPixels !== null && result.centralBoxHeightPixels > 14 && result.centralBoxHeightPixels < 26,
  ],
  ['all terrain heights read', result.inspection?.elevationsPending === 0],
  ['no label hidden behind the flat fixture ground', result.inspection?.labelsOccluded === 0],
  ['some towns moved beside their point (variable anchors)', result.townsBesideTheirPoint > 0],
  ['places show their icons, which collide apart from their text', result.iconLabels >= 2],
  ...(textShare === null ? [] : [['red pins and the blue summit disc draw', result.redPixels > 20 && result.bluePixels > 20]]),
  ['a feature query at a label answers its town', result.queryAtLabel !== null && result.queryAtLabel.names[0] === result.queryAtLabel.text],
]

// Place names in other scripts: each shows, reported as the style gives it, and draws text.
const SCRIPT_NAMES = ['القاهرة', 'תל אביב', 'شارع السلام 12', 'Haifa (חיפה)', 'नई दिल्ली', 'ถนนสุขุมวิท']

// 3D buildings on the fixture peak plateau (3900 m): 26 blocks, a courtyard across four tiles, a glass tower.
const standing = result => [
  ['building tiles drawn, deeper than the source maximum zoom (overzoomed)', result.inspection?.tilesDrawn > 0 && Math.max(...result.tileZooms) >= 15],
  [
    'every building stands on the terrain as read (3900 m plateau, within 1 m)',
    result.lowestElevation !== null && result.lowestElevation > result.groundAtCenter - 1 && result.highestElevation < result.groundAtCenter + 1,
  ],
  ['the terrain under every building shown is read', result.inspection?.elevationsPending === 0],
]

const pitchedBuildings = result => [
  ...standing(result),
  ['walls and roofs draw: over 3 % red pixels (footprints alone: under 1 %)', result.redShare > 0.03],
  ['the translucent glass tower draws', result.blueShare > 0.003],
]

export const LABELS_AND_GALLERIES = {
  // The symbol effect example (src/symbolEffects/): towns turn neon when the plugin is installed, back when removed.
  ...Object.fromEntries(
    ['webgpu', 'webgl2'].map(name => [
      `symbol effects, ${name}`,
      result => [
        [
          'before the plugin, towns draw the standard look, with no neon',
          result.before.towns > 10 && result.before.standardShare > 0.003 && result.before.greenShare < 0.0005,
        ],
        // Once while the plugin is missing, once again after it was removed.
        [
          'a warning names the layer and the missing effect, once per absence',
          result.warnings.length === 2 && result.warnings.every(warning => warning.includes('"town-label"') && warning.includes('"neon"')),
        ],
        [
          'installed, towns draw neon: green text with a magenta outline, fewer pixels of the standard text colour (roads share it)',
          result.installed.greenShare > 0.002 && result.installed.magentaShare > 0.005 && result.installed.standardShare < result.before.standardShare * 0.9,
        ],
        ['the same towns show (placement is unchanged)', Math.abs(result.installed.towns - result.before.towns) <= 2],
        ['installing processes no tile again', result.tilesProcessedOnInstall === 0],
        ['removed, the standard look is back', result.removed.greenShare < 0.0005 && result.removed.standardShare > result.before.standardShare * 0.8],
      ],
    ]),
  ),
  ...Object.fromEntries(['top-down', 'pitched', 'webgl2', 'strict mode'].map(name => [`screen-space labels, ${name}`, result => screenLabels(result)])),
  // The haze covers the text colour: no text-pixel count, but the same placement as without it.
  'screen-space labels, atmosphere on': result => screenLabels(result, null),
  // Unlit on the flat map: the same placement as the top-down globe, thinner text against the grey land.
  'screen-space labels, 2d': result => screenLabels(result, 0.002),
  ...Object.fromEntries(
    ['top-down', 'webgl2'].map(name => [
      `script labels, ${name}`,
      result => [
        ['every script label shows, with its text in reading order', SCRIPT_NAMES.every(text => result.labels.some(label => label.text === text))],
        ['every script label draws text pixels', result.labels.length > 0 && result.labels.every(label => label.textPixels > 30)],
        [
          'the vertical Japanese labels stand taller than wide',
          ['東京都庁', '富士Q'].every(text => (result.labels.find(label => label.text === text)?.heightOverWidth ?? 0) > 2),
        ],
      ],
    ]),
  ),
  ...Object.fromEntries(
    ['road names, pitched', 'road names, top-down'].map(name => [
      `screen-space labels, ${name}`,
      result => [
        ['road names show along their roads, none upside down', result.roadNames >= 2 && result.roadNamesUpsideDown === 0],
        ['no label hidden behind the flat fixture ground', result.inspection?.labelsOccluded === 0],
        ['no two placed labels overlap (road names glyph by glyph)', result.overlaps === 0],
        ['no text repeats at one place', result.duplicates === 0],
        ['all terrain heights read', result.inspection?.elevationsPending === 0],
      ],
    ]),
  ),
  'screen-space labels, draped': result => [
    ['no label faces the viewer', result.labelsShown === 0 && result.inspection === null && result.queryAtLabel === null],
    ['labels are drawn on the ground instead', result.textShare > 0.005],
  ],
  ...Object.fromEntries(['pitched', 'webgl2', 'strict mode'].map(name => [`3d buildings, ${name}`, pitchedBuildings])),
  // `Imagery.screenClip`: the kept half is unchanged, the clipped half loses its imagery, labels and buildings. `top` on
  // WebGL2 proves the screen's v runs downwards on both backends.
  ...Object.fromEntries(
    ['buildings', 'labels', 'webgl2'].map(name => [
      `screen clip, ${name}`,
      result => [
        ['the kept half looks as before (under 1 % of its pixels changed)', result.keptChangedShare < 0.01],
        ['the clipped half lost the layer (over 30 % of its pixels changed)', result.clippedChangedShare > 0.3],
        ['no label or building is left in the clipped half (under 1 % of its pixels stand out)', result.clippedStandingOutShare < 0.01],
      ],
    ]),
  ),
  '3d buildings, atmosphere on': result => [...standing(result), ['lit and hazed walls and roofs draw', result.redShare > 0.03]],
  '3d buildings, top-down': result => [
    ...standing(result),
    ['roofs draw', result.redShare > 0.005],
    ['the courtyard shows the ground through its hole (screen centre)', result.center[0] - result.center[1] < 40],
  ],
  '3d buildings, 2d': result => [...standing(result), ['buildings draw on the flat map', result.redShare > 0.005]],
  '3d buildings, draped': result => [
    ['nothing stands in 3D', result.inspection === null],
    ['footprints are drawn on the ground instead', result.redShare > 0.004 && result.redShare < 0.02],
  ],
  'haze, live': result => [
    ['the new haze reaches the same atmosphere (no remount, no lit shader compiles again)', result.sameAtmosphere === true],
    ['its lookup textures load again', result.reloading === true],
    ['the old sky stays on screen while they load (ready, old haze, no stand-in)', result.keptSky === true],
    ['its uniforms take the hazier extinction', result.hazyExtinction > result.clearExtinction * 3],
    ['the picture turns greyer', result.hazy.saturation < result.clear.saturation - 0.02],
  ],
  // Gallery examples (`?example=<name>`, src/examples/) on the fixtures.
  'gallery example, loading': result => [
    ['the sky generates (status text), the stand-in on', /Atmosphere: ready in [\d.]+ s, generated/.test(result.first)],
    ['the exported textures load from the baked file after a restart', /from the baked file/.test(result.second)],
    ['useEarthLoaded reports the first view loaded', /first view loaded/.test(result.second)],
    [
      'the default baked file of @earthkit/baked-atmosphere downloads and loads',
      result.defaultFileBytes > 2e6 && /from the default baked file/.test(result.third ?? ''),
    ],
    ['the switches reload the same atmosphere in place (no remount, no lit shader compiles again)', result.sameAtmosphere === true],
  ],
  'gallery example, earth': result => [
    ['the road trip stops from the GeoJSON source show', ['Geneva', 'Chamonix', 'Zermatt'].every(name => result.labels.includes(name))],
  ],
  'gallery example, performance': result => [
    ['usePerformanceSample reports frames and draw calls', result.sample.framesPerSecond > 0 && result.sample.drawCalls > 0 && result.sample.triangles > 0],
    ['the panel shows them', /fps/.test(result.panel) && /Draw calls/.test(result.panel)],
  ],
  'gallery example, city': result => [['buildings stand in 3D', result.buildings > 10]],
  'gallery example, labels': result => [
    ['names in Arabic, Hebrew, Hindi and Thai show', ['القاهرة', 'תל אביב', 'नई दिल्ली', 'ถนนสุขุมวิท'].every(name => result.labels.includes(name))],
    ['the vertical button stands Japanese names in columns', result.verticalLabel !== null && result.verticalLabel.height > result.verticalLabel.width],
  ],
  'gallery example, geojson': result => [
    ['peak names and cluster counts from the GeoJSON source show', result.labels.includes('Shishapangma') && result.labels.some(text => /^\d+$/.test(text))],
    ['a click on a peak opens its popup', /Manaslu.*8,163 m/.test(result.popup ?? '')],
  ],
  'gallery example, camera': result => [
    ['fitBounds on the GeoJSON frames every summit', result.framed === true],
    ['follow keeps the moving paraglider at the centre of the screen', result.follow.mode === 'follow' && result.follow.offsetPixels < 30],
    ['a drag ends the follow', result.follow.afterDrag === null],
    ['orbit turns around Mont Blanc and keeps it at the centre', Math.abs(result.orbit.turnedDegrees) > 5 && result.orbit.centreMovedDegrees < 0.01],
    [
      'the limits hold a jump out at zoom 7, over the Alps',
      result.limited.zoom > 6.99 && result.limited.longitudeDegrees <= 8.5 + 1e-6 && result.limited.latitudeDegrees <= 46.6 + 1e-6,
    ],
  ],
  'gallery example, heatmap': result => [['the heat draws', result.heatShare > 0.007]],
  'gallery example, terrain': result => [
    ['the slider exaggerates the terrain', result.exaggeration === 3],
    [
      'with no layers the alpine terrain style colours the ground by elevation: green lowlands, earthy hilltops',
      result.stylized.green > 0.2 && result.stylized.earth > 0.02,
    ],
    ['the monochrome preset reloads the tiles grey', result.monochrome.grey > 0.8],
  ],
  'imagery, many layers added at runtime': result => [
    ['seven imagery layers are on the terrain', result.layerCount === 7],
    ['the ground still draws with them', result.after.ground > 0.5 && result.after.ground > result.before.ground * 0.8],
    ['the red picture added last shows on the ground', result.after.red > 0.01 && result.before.red < 0.002],
    ['tiles loaded after the layers (a pan and a zoom in) draw too', result.moved.ground > 0.5 && result.moved.unpackedMeshes === 0],
  ],
  'gallery example, overlay': result => [
    ['the radar picture draws', result.radar.shown.share > 0.003],
    [
      'playing steps to other frames: the rain moves',
      result.radar.played.share > 0.003 && Math.abs(result.radar.played.centreX - result.radar.shown.centreX) > 4,
    ],
    ['the opacity slider hides it', result.radar.hidden.share < result.radar.shown.share * 0.1],
  ],
  // The plugin examples in the gallery's frame.
  'gallery example, sdf': result => [
    ['the sidebar shows the example', result.sdf.sidebar > 0],
    [
      'the raymarched shape stands on the peak, and the colour buttons turn it from orange to blue',
      result.sdf.before.blue < 0.0005 && result.sdf.after.blue > 0.002 && result.sdf.before.orange > result.sdf.after.orange * 3,
    ],
  ],
  'gallery example, effects': result => [
    ['the vignette darkens the corners', result.effects.on.ratio < result.effects.off.ratio * 0.8],
    ['a click on the map places the glow there', result.effects.status.startsWith('Glow at') && result.effects.glowAfter > result.effects.glowBefore + 100],
  ],
  // The plume drawn when on, hidden (not unmounted) when off: the on screenshot differs from the off one.
  'afterburner over terrain, plume on': result => [['the plume shows over the terrain', result.plumeChangedShare > 0.001]],
  'gallery example, afterburner': result => [
    ['the sidebar shows the example and lists the gallery', result.sidebar > 0 && result.listed > 0],
    ['the plume is lit by the atmosphere', [result.lighting?.sunLight].flat().some(value => value > 0)],
  ],
  'gallery example, geocoder': result => [
    [
      'typing a word searches once, after the pause, and lists the fixture places',
      JSON.stringify(result.geocoder.searches) === '["fixture"]' &&
        result.geocoder.options.length === 3 &&
        result.geocoder.options[0].startsWith('Fixture Peak') &&
        result.geocoder.expanded === 'true',
    ],
    [
      'the down arrow picks the first result, announced with aria-activedescendant',
      result.geocoder.activeDescendant !== null && result.geocoder.activeDescendant === result.geocoder.activeOptionId,
    ],
    [
      'Enter selects it: the name fills the box, the list closes, the camera flies to the point at zoom 16',
      result.geocoder.query === 'Fixture Peak' &&
        result.geocoder.listHidden &&
        Math.abs(result.geocoder.view.center[0] + 90) < 0.01 &&
        Math.abs(result.geocoder.view.center[1]) < 0.01 &&
        Math.abs(result.geocoder.view.zoom - 16) < 0.5,
    ],
    ['a pin named after the place drops on it', result.geocoder.marker?.label === 'Fixture Peak' && result.geocoder.marker.visibility !== 'hidden'],
    ['a click on the map reverse geocodes it: the peak nearby', result.geocoder.reverse === 'Here: Fixture Peak, Synthetic range'],
  ],
  // `@earthkit/compare`: the street map before the line, the green fixture imagery after it, one camera.
  'gallery example, compare': result => [
    ['the street map shows before the line, the imagery after', result.compare.initial[0] < 0.05 && result.compare.initial[1] > 0.3],
    ['dragging the handle moves the line to three quarters', Math.abs(result.compare.dragged.valueNow - 75) < 3],
    ['the band the line crossed shows the street map, the rest the imagery', result.compare.dragged.bands[0] < 0.05 && result.compare.dragged.bands[1] > 0.3],
    ['dragging the handle does not pan the map', Math.abs(result.compare.dragged.camera + 90) < 0.001],
    ['Home puts the line at the left edge: imagery everywhere', result.compare.keyboard.valueNow === 0 && result.compare.keyboard.bands[0] > 0.3],
    [
      'top and bottom: the street map above, the imagery below',
      result.compare.horizontal.orientation === 'vertical' && result.compare.horizontal.bands[0] < 0.05 && result.compare.horizontal.bands[1] > 0.3,
    ],
  ],
  'gallery example, controllers': result => [
    ['walking puts the eyes 1.7 m above the ground', Math.abs(result.controllers.walkHeight - 1.7) < 0.3],
    ['the drone holds still without keys', result.controllers.stillWithoutKeys < 0.05],
    ['W held flies the drone forward, above its 2 m floor', result.controllers.flown > 5 && result.controllers.flyHeight > 1.9],
    ['the orbit takes over, 3 km from the summit', Math.abs(result.controllers.orbitDistance - 3000) < 150],
    ['back on the map, the keyboard zooms again', result.controllers.mapZoomed],
  ],
  'gallery example, embedded': result => [
    [
      'a plain wheel over the map scrolls the page, not the map',
      result.wheel.after.scroll > result.wheel.before.scroll &&
        Math.abs(result.wheel.after.distance - result.wheel.before.distance) < result.wheel.before.distance * 0.01,
    ],
  ],
  ...Object.fromEntries(
    ['globe, mouse', 'globe, touch', 'flat map, touch'].map(name => [
      `drawing, ${name}`,
      result => [
        [
          'four taps place four vertices of a polygon that can finish',
          result.inProgress.drawing && result.inProgress.vertexCount === 4 && result.inProgress.canFinish,
        ],
        [
          'taps on the first and last vertices finish a polygon and a line, a tap places a point',
          JSON.stringify(result.features) === '["Polygon","LineString","Point"]' && JSON.stringify(result.vertices) === '[5,3,1]',
        ],
        ['a drag still pans the map', result.panned],
        ['finished features drape on the terrain (red line and point, green fill)', result.redPixels > 300 && result.greenPixels > 2000],
        [
          'the draped layer draws only inside its bounds',
          result.drapedLayers[0]?.regionsDrawn > 0 && result.drapedLayers[0].regionsDrawn < result.drapedLayers[0].regions,
        ],
      ],
    ]),
  ),
  ...Object.fromEntries(
    ['globe, mouse', 'flat map, touch'].map(name => [
      `measuring, ${name}`,
      result => [
        ...(name === 'globe, mouse' ? [['the length follows the pointer while drawing', result.liveFollowsPointer]] : []),
        ['four taps show the area being drawn', result.liveArea > 0],
        [
          'taps on the last and first vertices finish a distance and an area',
          JSON.stringify(result.kinds) === '["distance","area"]' && JSON.stringify(result.vertices) === '[3,4]' && result.liveAfter === null,
        ],
        ['the length is geodesic: within 0.5 % of the spherical one', result.lengthMeters > 1000 && Math.abs(result.lengthAgainstSphere - 1) < 0.005],
        ['the area and its perimeter are measured', result.areaSquareMeters > 1e6 && result.perimeterMeters > 1000],
        [
          'the elevation profile samples the loaded terrain along the line',
          result.profile?.samples === 64 &&
            result.profile.known >= 60 &&
            result.profile.finite &&
            Math.abs(result.profile.lengthMeters - result.lengthMeters) < 1e-6,
        ],
        [
          'each measurement has its label, and the panel draws the profile',
          result.labels.length === 2 && result.labels.every(text => /\d/.test(text)) && result.chart,
        ],
        ['the measurements drape on the terrain in yellow', result.yellowPixels > 1500],
      ],
    ]),
  ),
  ...Object.fromEntries(
    ['globe, mouse', 'globe, touch', 'flat map, touch'].map(name => [
      `editing, ${name}`,
      result => [
        ['a tap selects the polygon, with its gizmo', result.selected === 1 && result.gizmoFirst],
        ['a second tap on it shows its vertex handles', result.editingVertices],
        ['a drag on a vertex handle moves that vertex only', result.vertexMoved],
        ['a tap on a midpoint inserts a vertex, which is picked', result.verticesAfterInsert === 5 && result.pickedAfterInsert === 1],
        ['a drag inside the selection moves it whole, and the camera stays', result.movedWhole && result.cameraHeldDuringMove],
        ['each edit fires one update', result.updates === 3],
        ['a picked vertex is deleted, and undo brings it back', result.deleted && result.verticesAfterDelete === 4 && result.verticesAfterUndo === 5],
        ['a drag off the selection still pans', result.pannedOffSelection],
        [
          'a tap on the empty map leaves edit mode, keeping the selection; a second clears it',
          result.leftEditingOnEmptyTap && result.selectedAfterEmptyTap === 0,
        ],
        ...(name === 'globe, mouse'
          ? [
              [
                'G, then X, moves the selection east only under the pointer, in one update on Enter',
                result.keyboardMove.updates === 1 &&
                  result.keyboardMove.eastDegrees > 1e-4 &&
                  result.keyboardMove.northDegrees < result.keyboardMove.eastDegrees * 0.01,
              ],
            ]
          : []),
      ],
    ]),
  ),
  ...Object.fromEntries(
    ['globe, mouse', 'flat map, touch'].map(name => [
      `shapes, ${name}`,
      result => [
        ['the six starting shapes stand as solids', result.startingSolids === 6],
        [
          'two taps draw a cylinder and two more a box, meshes of faces as tall as the height picked',
          JSON.stringify(result.drawn) === '[{"type":"MultiPolygon","faces":66,"heightMeters":600},{"type":"MultiPolygon","faces":6,"heightMeters":600}]' &&
            result.solids === 8,
        ],
        ['the solids draw over the map (orange prisms, magenta sphere)', result.orangePixels > 8000 && result.magentaPixels > 300],
        ['clearing removes every solid from the scene', result.solidsAfterClear === 0 && result.solidObjectsAfterClear === 0 && result.orangeAfterClear < 50],
      ],
    ]),
  ),
  'solids over the sky': result => [
    ['a see-through solid keeps its colour above the horizon: the sky goes behind it, not over it', result.aboveHorizon > 0.9 && result.belowHorizon > 0.9],
    // Before the translucent pass: 64 levels (dark above, pale below); after: 16, the sky and the ground behind differing.
    ["its shaded face keeps its shade across the horizon: hazed at its own distance, not the ground's", result.shadeStep < 30],
  ],
}
