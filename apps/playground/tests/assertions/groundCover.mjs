// Grass, rivers and lakes, and cities at night.

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = {
  ...Object.fromEntries(
    ['webgpu', 'webgl2'].map(name => [
      `grass, ${name}`,
      result => [
        [
          'blades stand around a camera at walking height with no data (over 20,000), in two draw calls',
          result.near?.blades > 20_000 && result.near?.drawCalls <= 2,
        ],
        ['they show on the ground (over 20 % of the lower half changes when mown by a density map)', result.changed > 0.2],
        ['the ground is shaded as a meadow past the blades (over 20 % of the lower half)', result.meadow > 0.2],
        ['none on the flat map', result.flat?.drawn === false],
      ],
    ]),
  ),
  ...Object.fromEntries(
    ['webgpu', 'webgl2'].map(name => [
      `rivers, ${name}`,
      result => [
        [
          'the river runs along its line, north-east, at its speed (1.2 m/s)',
          result.river?.eastMetersPerSecond > 0.7 &&
            result.river?.northMetersPerSecond > 0.2 &&
            Math.abs(Math.hypot(result.river.eastMetersPerSecond, result.river.northMetersPerSecond) - 1.2) < 0.15,
        ],
        ['no water 60 m off, past its bank', result.bank === null],
        ['the lake holds water', result.lake?.bankDistanceMeters > 5],
        ['drawn over the ground (over 5 % of the lower half changes without it)', result.changed > 0.05],
        ['it moves with no wind (over 0.3 % changes between two frames)', result.moved > 0.003],
      ],
    ]),
  ),
  'night, windows': result => [
    ['windows light up at night (over 1 % of the lower half)', result.atNight > 0.01],
    ['and not by day (under 0.1 %)', result.byDay < 0.001],
  ],
  'night, streets': result => [
    ['street lights show at night (over 0.5 % of the lower half)', result.atNight > 0.005],
    ['and not by day (under 0.1 %)', result.byDay < 0.001],
  ],
}
