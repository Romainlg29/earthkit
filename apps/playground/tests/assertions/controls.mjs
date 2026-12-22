// Map controls, keyboard access, pointer gestures, the attribution control and camera animations and events.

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

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = {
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
        /(Ctrl|⌘) \+ scroll/.test(result.wheelHint.text) &&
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
  'camera animations and pointer events with fixtures': result => {
    const angle = (left, right) => Math.abs(((((left - right + 180) % 360) + 360) % 360) - 180)
    const endsAt = (flight, pitchDegrees) =>
      flight.completed &&
      Math.abs(flight.view.center[0] - result.target.center[0]) < 1e-6 &&
      Math.abs(flight.view.center[1] - result.target.center[1]) < 1e-6 &&
      Math.abs(flight.view.zoom - result.target.zoom) < 1e-3 &&
      angle(flight.view.headingDegrees, result.target.headingDegrees) < 0.01 &&
      Math.abs(flight.view.pitchDegrees - pitchDegrees) < 0.01
    const click = result.clicks[0]

    return [
      ['flyTo Tokyo → Paris ends at the requested view on the globe', endsAt(result.globe, -50)],
      ['flyTo Tokyo → Paris ends at the requested view on the flat map', endsAt(result.flat, -90)],
      ['the flights zoom out on the way', result.globe.lowestZoom < 6 && result.flat.lowestZoom < 6],
      ['the flights take about their 4 s', Math.abs(result.globe.seconds - 4) < 1 && Math.abs(result.flat.seconds - 4) < 1],
      [
        'zoom and rotate events fire inside movestart and moveend',
        // The heading can settle a frame before the zoom, so the two ends come in either order
        ['globe', 'flat'].every(name =>
          ['movestart,zoomstart,rotatestart,zoomend,rotateend,moveend', 'movestart,zoomstart,rotatestart,rotateend,zoomend,moveend'].includes(
            result[name].events.join(),
          ),
        ),
      ],
      ['the mouse wheel stops a running flight', result.flightCompleted === false],
      [
        'fitBounds puts the box inside 40 px of padding',
        result.fit.completed && result.fit.corners.every(corner => corner.xPixels > 39 && corner.xPixels < 761 && corner.yPixels > 39 && corner.yPixels < 561),
      ],
      ['one click (a drag is not a click)', result.clicks.length === 1],
      ['the click reports its screen position', click?.screen.xPixels === 400 && click?.screen.yPixels === 300],
      [
        'the click reports the position under it, on the terrain',
        click?.geographic != null &&
          Math.abs(click.geographic[0] + 89.6) < 1e-4 &&
          Math.abs(click.geographic[1] - 0.3) < 1e-4 &&
          Math.abs(click.geographic[2] - result.elevationAtCenter) < 1 &&
          result.elevationAtCenter > 1000,
      ],
      ['pointermove fires with the pointer', result.pointerMoves > 0],
    ]
  },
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
