// Terrain: raster-dem heights, exaggeration, relief and hillshade styles, georeferenced images and video.

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = {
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
}
