// Anchors and popups on the terrain.

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = {
  'anchors with fixtures': result => [
    ['the pin sits on the hill (terrain height within 50 m of 3900 m)', Math.abs(result.peakHeightMeters - 3900) < 50],
    ["the app's pin is a labelled button", result.peakIsButton && result.peakLabel === 'Fixture peak'],
    ["no style of the library's: no stylesheet, no class on the element", result.stylesheetsInjected === 0 && result.peakClassName === ''],
    ['React content renders in the anchor', result.buriedText === 'sea level'],
    ['an anchor under the hill fades (occluded, opacity 0.2)', result.buriedVisibility === 'occluded' && Number(result.buriedOpacity) === 0.2],
    ['checked on every frame of the camera move, the pin crossing the screen', result.frames >= 35 && result.travelPixels > 50],
    // Rounded to whole pixels: at most half a pixel on each axis. A frame of lag would be several pixels here.
    ['the anchor is placed in the frame that draws (transform within pixel rounding of project)', result.maximumTransformErrorPixels <= Math.SQRT1_2 + 1e-6],
    ["the pin's tip stays within 1 px of its projected point while the camera moves", result.maximumElementErrorPixels <= 1],
    ['hidden behind the globe', result.behindHorizon.visibility === 'hidden' && result.behindHorizon.cssVisibility === 'hidden'],
    [
      "the app's popup, one more anchor, opens on click above the pin",
      result.popup.text.includes('Fixture peak') && Math.abs(result.popup.gapAbovePinPixels) <= 1 && result.popup.centreOffsetPixels <= 1,
    ],
    [
      'dragging moves the anchor, fires onDragEnd once, and leaves the map still',
      result.drag.dragEnds === 1 && result.drag.movedPixels > 60 && result.drag.cameraMovedMeters < 1,
    ],
    [
      'controlled popups: a click on another pin moves the selection (one open), a second click closes it',
      JSON.stringify(result.selection) ===
        JSON.stringify({
          afterFirst: { selected: 'east', open: ['Place east'] },
          afterSecond: { selected: 'west', open: ['Place west'] },
          afterThird: { selected: null, open: [] },
        }),
    ],
    [
      'under StrictMode: five anchors, four pins, content and popup render, no errors',
      result.strictMode.anchorElements === 5 &&
        result.strictMode.pins === 4 &&
        result.strictMode.buriedText === 'sea level' &&
        result.strictMode.popupText.includes('Fixture peak') &&
        result.strictMode.errors.length === 0,
    ],
  ],
}
