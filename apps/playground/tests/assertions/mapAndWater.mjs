/** The map controls' buttons, compass and scale. */
const mapControlsView = result => [
  ['the controls are in the top-right corner', result.corner.top >= 0 && result.corner.right >= 0 && result.corner.right < 40],
  [
    'navigation, view, geolocate and fullscreen buttons are there',
    ['Zoom in', 'Zoom out', 'Switch to the flat map', 'Show my location', 'Enter fullscreen'].every(label => result.labels.includes(label)),
  ],
  ['zoom in adds one level', Math.abs(result.zoomInDelta - 1) < 0.05],
  ['two zoom outs after it go one level below the start', Math.abs(result.zoomOutDelta + 1) < 0.05],
  ['the compass needle turns against the heading', result.compassTurned.includes('rotateZ(-45')],
  ['the compass resets north and looks down', Math.abs(result.resetHeading) < 0.5 && result.resetPitch < -89],
  ['the scale is a round number', /^(1|2|3|5)0* (m|km)$/.test(result.scaleText ?? '') && result.scaleWidth > 20 && result.scaleWidth <= 101],
  ['the scale changes with the zoom', result.scaleAfterZoom !== result.scaleText],
  ['the view button flattens the map and offers the globe', result.flat.mode === '2d' && result.flat.text.trim() === '3D'],
  ['and goes back', result.globe.mode === '3d' && result.globe.text.trim() === '2D'],
  ['a press on a control is not a click on the map', result.mapClicksFromControls === 0],
]

/** The map controls' geolocate, fullscreen and phone sizes. */
const mapControlsDevice = result => [
  ['geolocate flies to the position', Math.abs(result.geolocate.longitude + 90) < 0.05 && Math.abs(result.geolocate.latitude - 0.02) < 0.05],
  ['geolocate follows, with a dot and an accuracy circle', result.geolocate.pressed === 'true' && result.geolocate.circle],
  ['a second press stops following and removes the dot', result.geolocate.dotAfterStop === false],
  ['fullscreen enters and leaves', (result.fullscreen.native || result.fullscreen.pseudo) && result.fullscreen.pressed === 'true' && result.fullscreenExited],
  [
    'phone: every button is at least 44 pixels and inside the screen',
    result.phone.sizes.length >= 6 && result.phone.sizes.every(size => size >= 44) && result.phone.inside,
  ],
  ['phone: a tap on zoom in zooms', Math.abs(result.phone.zoomInDelta - 1) < 0.05],
]

export const MAP_AND_WATER = {
  'precision, highPrecision on': result => [
    ['1 cm spans more than 100 px', result.separationPx > 100],
    ['worst centroid error under 2 px', result.maxErrorPx !== null && result.maxErrorPx < 2],
  ],
  // Without 64-bit matrices the cubes collapse or jump; this proves the precision check can fail.
  'precision, highPrecision off': result => [['cubes lost or off by more than 5 px', result.maxErrorPx === null || result.maxErrorPx > 5]],
  'map with fixtures, atmosphere off': result => [
    ['more than 20 tiles loaded', result.tilesLoaded > 20],
    ['imagery drapes on terrain (over 50 % checker pixels)', result.greenShare > 0.5],
  ],
  'map with fixtures, atmosphere on': result => [
    ['more than 20 tiles loaded', result.tilesLoaded > 20],
    ['sky and haze render (over 50 % blue pixels)', result.blueSkyShare > 0.5],
    ['no black frame (under 5 % black pixels)', result.blackShare < 0.05],
  ],
  'light shafts under the clouds': result => [
    ['the clouds shade the haze over the ground (over 3 % darker with light shafts)', result.withLuminance < result.withoutLuminance * 0.97],
    ['no black frame (under 5 % black pixels)', result.blackShare < 0.05],
  ],
  'precomputed atmosphere textures': result => [
    ['the exported file holds the textures, gzipped (2 to 4 MB)', result.fileBytes > 2e6 && result.fileBytes < 4e6],
    ['the second page loads them instead of generating them', result.fromPrecomputed === true],
    ['loading them is faster than generating them', result.loadedMilliseconds < result.generatedMilliseconds],
    ['the sky and haze render (over 50 % blue pixels)', result.blueSkyShare > 0.5],
    ['the same image as with generated textures (under 2 % of pixels differ)', result.differingShare < 0.02],
  ],
  'stand-in sky': result => [
    ['the stand-in shows while the textures generate', result.readyBefore === false && result.shareBefore === 1],
    ['it draws a blue sky (over 80 % of the top tenth blue), over the ground where tiles are missing', result.standInTopBlueShare > 0.8],
    ['no black frame (under 5 % black pixels)', result.standInBlackShare < 0.05],
    ['it fades into the real sky (over 50 % blue pixels after)', result.realBlueSkyShare > 0.5],
    ['close to the real sky (its top tenth under 30 levels apart on average)', result.skyDifferenceLevels < 30],
  ],
  'terrain shading added after the first draw': result => [
    [
      "the terrain's new shader compiled in the background: no terrain pipeline created synchronously, at least one asynchronously",
      result.synchronousTerrainPipelines === 0 && result.asynchronousTerrainPipelines > 0,
    ],
    ['the tiles took the shading over (the ground under half as bright)', result.after < result.before * 0.5],
  ],
  'map with fixtures, height fog': result => [
    ['fog fills the lowlands (over 50 % of the lower third bright and grey)', result.fogShare > 0.5],
    ['no black frame (under 5 % black pixels)', result.blackShare < 0.05],
  ],
  // The flat map: the atmosphere fades out, so imagery shows unlit with or without it.
  'map with fixtures, 2d, atmosphere off': result => [
    ['view settled on the map', result.view?.mode === '2d' && result.view?.morph === 1],
    ['imagery drapes on the map (over 50 % checker pixels)', result.greenShare > 0.5],
  ],
  'map with fixtures, 2d, atmosphere on': result => [
    ['view settled on the map', result.view?.mode === '2d' && result.view?.morph === 1],
    ['imagery drapes on the map (over 50 % checker pixels)', result.greenShare > 0.5],
  ],
  'map controls': result => [...mapControlsView(result), ...mapControlsDevice(result)],
  'keyboard and accessibility': result => [
    ['the map is a focusable region named "Map", around the canvas', result.region?.tabIndex === 0 && result.region?.holdsCanvas],
    ['Tab reaches the map', result.focusedByTab],
    ['the right arrow pans east', result.panEastDegrees > 0 && Math.abs(result.panLatitudeChange) < result.panEastDegrees / 4],
    ['= zooms in one level', Math.abs(result.zoomInDelta - 1) < 0.05],
    ['Shift + right turns 15°', Math.abs(result.turnDegrees - 15) < 0.5],
    ['Shift + up tilts 10°', Math.abs(result.tiltDegrees - 10) < 0.5],
    ['two presses of - zoom out two levels', Math.abs(result.twoZoomOutsDelta + 2) < 0.05],
    ['the keys do not scroll the page', !result.pageScrolled],
    ['a double click zooms in', result.doubleClickZoomDelta > 0.5],
    ['axe-core finds no violation with the controls and anchors', result.violations.length === 0],
    ['nor with a popup open', result.popupViolations.length === 0],
    ['with prefers-reduced-motion the view switches without a morph', result.reducedMotionInBetweenFrames === 0],
  ],
  'globe pointer controls': result => [
    ['a drag keeps the grabbed point under the pointer', result.dragOffsetDegrees < 0.002],
    ['the wheel zooms in to the point under the pointer', result.wheelInZoomDelta > 0.3 && result.wheelInOffsetDegrees < 0.002],
    [
      'the wheel zooms out keeping heading and pitch',
      result.wheelOutZoomDelta < -0.3 && Math.abs(result.wheelOutHeadingChange) < 0.5 && Math.abs(result.wheelOutPitchChange) < 0.5,
    ],
    ['a double click halves the distance to the point under it', Math.abs(result.doubleClickZoomDelta - 1) < 0.15 && result.doubleClickOffsetDegrees < 0.002],
    [
      'the right button turns the heading and tilts towards the horizon about the point under it',
      Math.abs(result.turnHeadingChange) > 5 && result.turnPitchChange > 2 && result.turnPivotOffsetDegrees < 0.002,
    ],
    ['the pivot marker shows while turning, and goes after', result.pivotMarkerShown && result.pivotMarkerRemoved],
    ['a drag let go while moving flings on past the pointer, then stops', result.flingPastPointerDegrees > 0.002 && result.flingStillMovingDegrees < 1e-6],
  ],
  // The same on the flat map, looking straight down: a turn changes the heading only.
  'flat map pointer controls': result => [
    ['a drag keeps the grabbed point under the pointer', result.dragOffsetDegrees < 0.002],
    ['the wheel zooms in to the point under the pointer', result.wheelInZoomDelta > 0.3 && result.wheelInOffsetDegrees < 0.002],
    [
      'the wheel zooms out keeping heading and pitch',
      result.wheelOutZoomDelta < -0.3 && Math.abs(result.wheelOutHeadingChange) < 0.5 && Math.abs(result.wheelOutPitchChange) < 0.5,
    ],
    ['a double click halves the distance to the point under it', Math.abs(result.doubleClickZoomDelta - 1) < 0.15 && result.doubleClickOffsetDegrees < 0.002],
    [
      'the right button turns the heading about the point under it, still looking straight down',
      Math.abs(result.turnHeadingChange) > 5 && Math.abs(result.turnPitchChange) < 0.5 && result.turnPivotOffsetDegrees < 0.002,
    ],
    ["at the map's top height the wheel out leaves the point under the pointer", result.topWheelOutOffsetDegrees < 0.01],
    ['the pivot marker shows while turning, and goes after', result.pivotMarkerShown && result.pivotMarkerRemoved],
    ['a drag let go while moving flings on past the pointer, then stops', result.flingPastPointerDegrees > 0.002 && result.flingStillMovingDegrees < 1e-6],
  ],
  'box zoom and cooperative gestures': result => [
    ['Shift + drag draws the box and removes it on release', result.boxShown && result.boxRemoved],
    [
      'the box fills the screen: +2.32 levels (1000 / 200 = 5 = 2^2.32), centred on the box, heading kept',
      Math.abs(result.boxZoomDelta - Math.log2(5)) < 0.1 && result.boxCentreOffsetDegrees < 0.02 && Math.abs(result.boxHeadingChange) < 0.01,
    ],
    ['the box is not a map click', result.boxMapClicks === 0],
    [
      'cooperative: a plain wheel leaves the zoom, with a hint',
      result.plainWheelZoomDelta === 0 &&
        result.wheelHint?.opacity === '1' &&
        /Ctrl \+ scroll/.test(result.wheelHint.text) &&
        result.wheelHint.role === 'status',
    ],
    ['cooperative: Ctrl + wheel zooms', result.controlWheelZoomDelta > 0.1],
    [
      'cooperative: one finger leaves the map, with a hint',
      result.touchCooperative.oneFingerMovedDegrees === 0 && result.touchCooperative.hint === 'Use two fingers to move the map',
    ],
    ['cooperative: two fingers pinch the map', result.touchCooperative.pinchZoomDelta > 0.5],
    [
      'by default one finger still pans and two fingers pinch',
      result.touchDefault.oneFingerMovedDegrees > 0.05 && result.touchDefault.hint === null && result.touchDefault.pinchZoomDelta > 0.5,
    ],
  ],
  'attribution control': result => [
    ['wide window shows the terrain and OpenStreetMap credits', result.wide.text === 'Synthetic test terrain | © OpenStreetMap contributors'],
    [
      'the OpenStreetMap credit is a safe link',
      result.wide.links.length === 1 &&
        result.wide.links[0].href === 'https://www.openstreetmap.org/copyright' &&
        result.wide.links[0].target === '_blank' &&
        result.wide.links[0].rel === 'noopener noreferrer',
    ],
    ['it sits in the bottom-right corner', result.wide.bottomRight?.right === 0 && result.wide.bottomRight?.bottom === 0],
    [
      'earth.getAttributions() lists terrain first, then imagery',
      JSON.stringify(result.wide.earthAttributions) ===
        JSON.stringify(['Synthetic test terrain', '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors']),
    ],
    ['wide window has no toggle button', result.wide.textVisible && !result.wide.buttonVisible],
    ['narrow window is compact: only the button', result.compact.buttonVisible && !result.compact.textVisible],
    ['the button expands the credits', result.expanded.buttonVisible && result.expanded.textVisible && result.expanded.text.includes('OpenStreetMap')],
    [
      "a style's source attribution shows once it loads",
      result.vector.text === 'Synthetic test terrain | © Fixture map data' && result.vector.links[0]?.href === 'https://example.com/fixture-map',
    ],
  ],
  // Redrawn in place: the lakes change colour and never disappear while regions redraw.
  'vector map style with fixtures, invalidate': result => [
    ['lakes start blue', result.before.blueShare > 0.002 && result.before.pinkShare < 0.0005],
    ['invalidate reports pending recompositions', result.pendingAfterCall > 0],
    ['lakes end pink', result.after.pinkShare > result.before.blueShare * 0.6 && result.after.blueShare < result.before.blueShare * 0.2],
    ['no frame of missing texture (lakes stay drawn)', result.minimumLakeShareDuringRedraw > result.before.blueShare * 0.6],
    // The bounds cover the lakes, not the whole view: far regions (the horizon, the globe) stay as they are.
    ['only regions reaching into the bounds marked', result.pendingAfterCall < result.regionsHeld],
    [
      'each marked region redrawn once (a few new tiles may load meanwhile)',
      result.regionsRedrawn >= result.pendingAfterCall && result.regionsRedrawn <= result.pendingAfterCall + 10,
    ],
  ],
  // Raster, colour relief and hillshade layers of a style (fixture imagery and Terrarium DEM), under the vector roads.
  ...Object.fromEntries(
    ['2d', '2d webgl2'].map(name => [
      `relief style with fixtures, ${name}`,
      result => [
        ['the raster layer draws the imagery (over 40 % green checker)', result.imageryShare > 0.4],
        ['vector roads draw above it', result.primaryRoadShare > 0.003],
        ['hillshade lights and shades the hills', result.lightShare > 0.02 && result.shadedShare > 0.005],
        ['no warnings', result.warnings.length === 0],
      ],
    ]),
  ),
  // Terrain from Terrarium tiles of the quantized-mesh fixture's heights.
  'raster-dem terrain, heights': result => [
    ['every point of the grid has a height', result.heightErrorsMeters?.count === 49],
    ['over hills 500 m high or more', result.heightErrorsMeters?.heightRangeMeters >= 500],
    ['heights match the fixture within 3 m (measured: under 2 m; quantized-mesh: under 5 m)', result.heightErrorsMeters?.maximum < 3],
  ],
  'raster-dem terrain, heights, quantized-mesh for comparison': result => [['every point of the grid has a height', result.heightErrorsMeters?.count === 49]],
  ...Object.fromEntries(
    ['pitched', 'pitched webgl2'].map(name => [
      `raster-dem terrain, ${name}`,
      result => [
        ['imagery drapes on the terrain (over 50 % checker pixels)', result.greenShare > 0.5],
        ['the terrain credit shows', result.attributions?.[0] === 'Synthetic test elevation'],
      ],
    ]),
  ),
  ...Object.fromEntries(
    ['quantized-mesh', 'quantized-mesh webgl2', 'raster-dem', '2d'].map(name => [
      `water mask, ${name}`,
      result => [
        ['the view holds sea and land (30 to 70 % water away from the coast)', result.waterShare > 0.3 && result.waterShare < 0.7 && result.compared > 300],
        ["the mask matches the fixture's sea away from the coast (over 95 %; flipped within tiles: under 80 %)", result.agreement > 0.95],
        ...(name === 'raster-dem'
          ? [
              [
                'the seafloor is drawn at sea level: over sea more than 1000 m deep, heights read within 100 m of 0 (the chords of 35 km mesh cells sag up to about 60 m below the ellipsoid)',
                result.seaHeights?.count > 10 && result.seaHeights.maximumMeters < 100,
              ],
            ]
          : []),
        ...(name === '2d' ? [['view settled on the map', result.view?.mode === '2d' && result.view?.morph === 1]] : []),
      ],
    ]),
  ),
  ...Object.fromEntries(
    ['webgpu', 'webgl2'].map(name => [
      `sky reflection, ${name}`,
      result => [
        [
          'below the horizon, the smooth sea mirrors the brighter horizon sky (10 levels over the matte sea; measured 204 against 185)',
          result.glossy?.horizonLuminance > result.matte?.horizonLuminance + 10,
        ],
        [
          'below the camera, the smooth sea shows the blue sky overhead (blue minus red 15 over the matte sea; measured 70 against 40)',
          result.glossy?.belowBlueness > result.matte?.belowBlueness + 15,
        ],
        [
          'from below sea level (under the ellipsoid), no black line along the horizon: every stretch of it over 60 in luminance (a black line measured 23)',
          result.belowSeaLevel?.darkestHorizonLuminance > 60,
        ],
      ],
    ]),
  ),
  'water interaction, exactness': result => [
    ['the GPU ran every step of the eWave solver (no error)', result.steps > 0 && result.error === undefined],
    ['the square scrolled 16 texels west halfway, as the camera moved', result.scrolledTexels === -16],
    [
      'its heights match the CPU reference within 1 % of the tallest wave, the scroll, heading, ramp and widened patch included',
      result.relativeDifference < 0.01,
    ],
    ['the pressure made waves at all (over 5 cm)', result.maximumHeightMeters > 0.05],
  ],
  'water interaction, wake': result => [
    ['the wave mesh shows and the interactive waves run under the moving pressure', result.meshVisible === true && result.awake === 1],
    ['both probes read the sea', result.hull?.ready === true && result.far?.ready === true],
    ['the water sinks under the hull (over 10 cm below the far probe)', result.hull?.waveHeightMeters < result.far?.waveHeightMeters - 0.1],
  ],
  'boats, wake': result => [
    [
      'the motorboat moves on its own along its course and turns (over 40 m, heading changed)',
      result.movedMeters > 40 && result.motorboat?.headingDegrees !== result.startHeadingDegrees,
    ],
    [
      'both boats float, keels their draft below the water beside them (within 1 m)',
      Math.abs(result.motorboat?.heightMeters - (result.sea?.motorboat.sides - 0.5)) < 1 &&
        Math.abs(result.trawler?.heightMeters - (result.sea?.trawler.sides - 2.2)) < 1,
    ],
    [
      'the sea holds them level enough (pitch and roll under 0.3 rad)',
      [result.motorboat, result.trawler].every(boat => Math.abs(boat?.pitchRadians) < 0.3 && Math.abs(boat?.rollRadians) < 0.3),
    ],
    [
      'the motorboat (Froude 0.87) throws spray off its bows and draws it; the slow trawler (0.24, no breaking bow) far fewer',
      result.spray?.motorboat.clumps > 10 &&
        result.spray.motorboat.drawn === result.spray.motorboat.clumps &&
        result.spray.motorboat.visible &&
        result.spray.trawler.clumps < result.spray.motorboat.clumps / 3,
    ],
    [
      "their wakes run and the water sinks under the slow, deep trawler (over 0.5 m below the water beside it: the fixture's probes read 0.25 m steps)",
      result.awake === 1 && result.sea?.trawler.under < result.sea?.trawler.sides - 0.5,
    ],
  ],
}
