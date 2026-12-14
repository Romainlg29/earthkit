// Plugins drawing in the style: SDF shapes, custom style layer types and render passes with draped layers.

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

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = {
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
