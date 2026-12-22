// 3D buildings and the screen clip.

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

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = {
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
  ...Object.fromEntries(
    ['webgpu', 'webgl2'].map(name => [
      `object shadows, ${name}`,
      result => [
        ['the buildings cast', result.casters > 0],
        ['the ground and walls behind them darken (3 to 30 % of the pixels)', result.darkerShare > 0.03 && result.darkerShare < 0.3],
        ['nothing gets brighter', result.brighterShare < 0.002],
        ['a still view draws no cascade again, but for one refresh of each', result.drawnWhileStill <= 3],
      ],
    ]),
  ),
  '3d buildings, draped': result => [
    ['nothing stands in 3D', result.inspection === null],
    ['footprints are drawn on the ground instead', result.redShare > 0.004 && result.redShare < 0.02],
  ],
}
