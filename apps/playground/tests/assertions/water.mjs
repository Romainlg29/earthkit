// Water: the sea over the water mask, its sky reflection, the interactive waves and boat wakes.

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = {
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
