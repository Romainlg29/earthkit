/** The `?glow` layers as drawn: glow along primary roads only, stripes of both blues in the lakes. */
const styleLayerExpectations = result => {
  const magenta = ([red, green, blue]) => red > 110 && blue > 80 && red > green + 60 && blue > green + 40

  return [
    ['the glow covers part of the map (over 3 % magenta pixels)', result.magentaShare > 0.03],
    ['beside a primary road: glow', magenta(result.samples[0])],
    ['beside a minor road: no glow (the layer filter applies)', !magenta(result.samples[1])],
    ['lakes are striped in both blues', result.stripeDarkShare > 0.003 && result.stripeLightShare > 0.003 && result.stripeChanges > 40],
  ]
}

/** The `?effects` examples: a vignette darkens the corners only, the glow follows the selection, removal restores the plain map. */
const effectExpectations = (result, { glowIsMagenta }) => {
  const pink = ([red, green, blue]) => (glowIsMagenta ? red > 110 && blue > 80 && red > green + 60 && blue > green + 40 : red > green + 30 && blue > green + 15)
  const pluginPasses = inspection => inspection.renderPasses.filter(pass => pass.name !== 'fxaa')

  return [
    [
      'the vignette darkens the corners (by over 15 %) and leaves the middle',
      result.installed.corners < result.plain.corners * 0.85 && Math.abs(result.installed.reference - result.plain.reference) < result.plain.reference * 0.03,
    ],
    [
      'both passes are built, fused',
      pluginPasses(result.installed)
        .map(pass => `${pass.name}:${pass.stage}:${pass.active}:${pass.timing}`)
        .join() === 'highlight-lift:radiance:true:fused,vignette:display:true:fused',
    ],
    [
      'nothing glows before a selection, and no region is drawn',
      result.installed.magentaShare === 0 && result.installed.drapedLayers[0]?.regionsDrawn === 0 && !pink(result.installed.samples[0]),
    ],
    [
      'selecting marks only the regions around the place',
      result.pendingAfterSelect > 0 && result.pendingAfterSelect < result.selected.drapedLayers[0].regions / 2,
    ],
    [
      'the glow draws at the selected place, above the imagery',
      pink(result.selected.samples[0]) && !pink(result.selected.samples[1]) && (!glowIsMagenta || result.selected.magentaShare > 0.001),
    ],
    [
      'only regions inside the bounds get a texture',
      result.selected.drapedLayers[0].regionsDrawn > 0 && result.selected.drapedLayers[0].regionsDrawn < result.selected.drapedLayers[0].regions / 2,
    ],
    ['moving the selection moves the glow and clears the old place', pink(result.moved.samples[1]) && !pink(result.moved.samples[0])],
    [
      'removing the plugins restores the plain map',
      result.removed.magentaShare === 0 &&
        pluginPasses(result.removed).length === 0 &&
        result.removed.drapedLayers.length === 0 &&
        Math.abs(result.removed.corners - result.plain.corners) < 1,
    ],
  ]
}

export const STYLE_LAYERS = {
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
        ['globe', 'flat'].every(name => result[name].events.join() === 'movestart,zoomstart,rotatestart,zoomend,rotateend,moveend'),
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
  // The example plugin (src/sdf/): a raymarched shape on the fixture peak, half buried.
  'sdf shapes plugin, near, atmosphere off': result => [
    ['the plugin shows one shape with one pipeline', result.plugin?.details?.shown === 1 && result.plugin?.details?.pipelines === 1],
    // Without the written depth, the box's back faces (underground) hide the lower visible part: 0.0006 measured.
    ['the shape renders, depth written (over 0.085 % orange pixels)', result.orangeShare > 0.00085],
    ['the terrain hides its buried half', result.orangeBelowGround < 20],
  ],
  'sdf shapes plugin, near, atmosphere on': result => [
    ['lit by the atmosphere: orange at its centre', result.samples[0][0] - result.samples[0][2] > 60],
    ['no black frame', result.blackShare < 0.05],
    ['the terrain hides its buried half', result.orangeBelowGround < 20],
  ],
  'sdf shapes plugin, far, atmosphere on': (result, results) => {
    const near = results.find(other => other.check === 'sdf shapes plugin, near, atmosphere on')
    const saturation = sample => sample[0] - sample[2]

    return [['hazed with distance: less saturated far away than near', near !== undefined && saturation(result.samples[0]) < saturation(near.samples[0]) - 20]]
  },
  'sdf shapes plugin, 2d': result => [
    [
      'on its spot on the flat map: orange at its projected centre',
      result.centreVisible && result.samples[0][0] > 180 && result.samples[0][0] - result.samples[0][2] > 100,
    ],
    ['not black on the map (emits its colour)', result.orangeShare > 0.002 && result.blackShare < 0.01],
  ],
  'sdf shapes plugin, webgl2': (result, results) => {
    const webgpu = results.find(other => other.check === 'sdf shapes plugin, near, atmosphere off')

    return [
      [
        'WebGL2 draws the same shape as WebGPU',
        webgpu !== undefined && Math.abs(result.orangeShare - webgpu.orangeShare) <= webgpu.orangeShare * 0.25 && result.orangeBelowGround < 20,
      ],
    ]
  },
  // Custom style layer types (src/styleLayers/): a glow around primary roads and striped lakes.
  'style layer types, webgpu': result => styleLayerExpectations(result),
  'style layer types, webgl2': (result, results) => {
    const webgpu = results.find(other => other.check === 'style layer types, webgpu')

    return [
      ...styleLayerExpectations(result),
      ['WebGL2 draws the same glow as WebGPU', webgpu !== undefined && Math.abs(result.magentaShare - webgpu.magentaShare) <= webgpu.magentaShare * 0.1],
    ]
  },
  'style layer types, registered late': result => [
    ['nothing custom before the plugins are installed', result.before.magentaShare < 0.001 && result.before.stripeDarkShare < 0.001],
    ...styleLayerExpectations(result.added).map(([label, ok]) => [`installed after the style loaded: ${label}`, ok]),
    ['gone again once the plugins are removed', result.removed.magentaShare < 0.001 && result.removed.stripeDarkShare < 0.001],
    ['no tile fetched again for either change', result.tileRequestsAfterLoad === 0],
  ],
  // Render passes and draped layers (src/effects/), installed at runtime, the selection moved, then removed.
  'render passes and draped layers, webgpu': result => effectExpectations(result, { glowIsMagenta: true }),
  'render passes and draped layers, webgl2': (result, results) => {
    const webgpu = results.find(other => other.check === 'render passes and draped layers, webgpu')

    return [
      ...effectExpectations(result, { glowIsMagenta: true }),
      [
        'WebGL2 draws the same glow as WebGPU',
        webgpu !== undefined && Math.abs(result.selected.magentaShare - webgpu.selected.magentaShare) <= webgpu.selected.magentaShare * 0.1,
      ],
    ]
  },
  'render passes and draped layers, atmosphere on': result => [
    ...effectExpectations(result, { glowIsMagenta: false }),
    [
      'the built-in FXAA is reported, last in the display stage',
      result.plain.renderPasses.map(pass => pass.name).join() === 'fxaa' &&
        result.installed.renderPasses.map(pass => pass.name).join() === 'highlight-lift,vignette,fxaa' &&
        result.installed.renderPasses.at(-1).timing === 'unavailable',
    ],
  ],
  // StrictMode mounts, unmounts and mounts again: the plugin is removed and installed once more, its shape kept.
  // GeoJSON sources (`?geojson`): an area, a route with a line gradient, clustered points; setData redraws near the change.
  ...Object.fromEntries(
    ['webgpu', 'webgl2', 'strict mode'].map(name => [
      `geojson sources, ${name}`,
      result => [
        ['the area draws (magenta)', result.before.magentaShare > 0.002],
        ['the route draws with its gradient, red at the start and cyan at the end', result.before.redShare > 0.001 && result.before.cyanShare > 0.003],
        ['the clusters draw (green)', result.before.greenShare > 0.0008 && result.close.greenShare > 0.003],
        [
          'a new data prop moves the area east',
          result.moved.magentaCentreX > result.before.magentaCentreX + 0.05 &&
            Math.abs(result.moved.magentaShare - result.before.magentaShare) < result.before.magentaShare * 0.5,
        ],
        [
          'the route and clusters stay as they were',
          Math.abs(result.moved.cyanShare - result.before.cyanShare) < 0.001 && Math.abs(result.moved.greenShare - result.before.greenShare) < 0.0005,
        ],
        ['updateData redraws regions', result.regionsRedrawnAfterUpdateData > 0],
        [
          'setData far from the view leaves the detailed regions in view as they are',
          result.detailedRegionsHeld >= 4 && result.detailedRegionsRedrawn === 0 && result.regionsRedrawnFarFromView < result.regionsHeldClose,
        ],
        ['a cluster query reaches the worker and states the fix', /has no cluster 987654.*use a `cluster_id`/.test(result.clusterQuery)],
      ],
    ]),
  ),
  // Heatmap layers (`?heatmap`): MapLibre's default ramp over points straddling a tile edge, and a magenta ramp.
  ...Object.fromEntries(
    ['2d', '2d webgl2', '3d'].map(name => [
      `heatmap layers, ${name}`,
      (result, results) => {
        const webgpu = results.find(other => other.check === 'heatmap layers, 2d')

        return [
          ['the quake heatmap draws, with its red core', result.heatShare > 0.02 && result.redShare > (name === '3d' ? 0.0001 : 0.005)],
          ['the sensor heatmap draws in its own magenta ramp', result.magentaShare > 0.0005],
          ['no heatmap layer is skipped, no error', result.warnings.length === 0 && result.errors.length === 0],
          // Measured: 22 against 25 seamless; 57 against 38 with ring tiles left out (a seam).
          ...(name === '3d'
            ? []
            : [
                [
                  'no seam at the tile edge: the colour steps across it no more than beside it',
                  result.edgeRows > 100 && result.edgeStep < result.nearbyStep * 1.2,
                ],
              ]),
          ...(name === '2d webgl2'
            ? [
                [
                  'WebGL2 draws the same heat as WebGPU',
                  webgpu !== undefined &&
                    Math.abs(result.redShare - webgpu.redShare) <= webgpu.redShare * 0.1 &&
                    Math.abs(result.magentaShare - webgpu.magentaShare) <= webgpu.magentaShare * 0.2,
                ],
              ]
            : []),
        ]
      },
    ]),
  ),
  // Instances live as long as their component: StrictMode's double mount disposes nothing early, a real unmount disposes each once.
  ...Object.fromEntries(
    ['plain', 'strict mode'].map(name => [
      `lifecycle, ${name}`,
      result => {
        const live = entry => entry.calls === 1
        const countOf = (disposals, kind) => disposals.filter(entry => entry.kind === kind).length

        return [
          [
            'terrain, imagery and the plugin are in place after the first mount',
            result.first.terrain && result.first.imageryOnTerrain === 1 && result.first.plugins === 1,
          ],
          [
            'no instance is disposed more than once, then or later',
            [result.first.disposals, result.unmounted.disposals, result.second.disposals].every(list => list.every(item => live(item))),
          ],
          [
            'unmounting disposes the one Earth that stayed live, and its terrain and imagery',
            countOf(result.unmounted.disposals, 'Earth') === countOf(result.first.disposals, 'Earth') + 1 &&
              countOf(result.unmounted.disposals, 'Terrain') > countOf(result.first.disposals, 'Terrain') &&
              countOf(result.unmounted.disposals, 'Imagery') > countOf(result.first.disposals, 'Imagery'),
          ],
          ['the Earth of the first mount is not disposed before the unmount', countOf(result.first.disposals, 'Earth') === 0],
          ['mounting again builds a working map', result.second.terrain && result.second.imageryOnTerrain === 1 && result.second.plugins === 1],
          ['no error', result.errors.length === 0],
        ]
      },
    ]),
  ),
  // <EarthProvider> outside <Canvas>: the bridge carries it in, each provider is its own map, no provider throws and says how to fix it.
  provider: result => [
    ['a component outside the canvas and one inside it read the same Earth', result.sameInstanceEachSide],
    ['two maps side by side are two instances, each connected to its own scene', result.twoInstances && result.scenes.every(Boolean) && result.scenesDiffer],
    ['both maps load terrain', result.tilesLoaded.every(count => count > 0)],
    [
      '<Earth> without a provider throws an error that names the fix',
      typeof result.missingProviderMessage === 'string' && result.missingProviderMessage.includes('<Earth> must sit inside <EarthProvider>'),
    ],
    ['no other error', result.errors.length === 0],
  ],
  'sdf shapes plugin, strict mode': (result, results) => {
    const plain = results.find(other => other.check === 'sdf shapes plugin, near, atmosphere off')

    return [
      [
        'one shape, one pipeline, no error',
        result.plugin?.ready === true && result.plugin?.details?.shown === 1 && result.plugin?.details?.pipelines === 1 && result.errors.length === 0,
      ],
      ['draws the same shape as without StrictMode', plain !== undefined && Math.abs(result.orangeShare - plain.orangeShare) <= plain.orangeShare * 0.1],
    ]
  },
}
