// Ground scattering: procedural placement, detail, thinning, density maps, map features and surfaces.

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

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = {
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
}
