// The gallery examples, imagery layers added at runtime and the afterburner plume.

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = {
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
}
