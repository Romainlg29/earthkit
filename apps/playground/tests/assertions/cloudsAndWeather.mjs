// Clouds (coverage, maps, shadows, ultra quality) and the weather's precipitation effects.

/** The clouds' coverage assertions: none at zero, more as it grows. */
const cloudCoverage = result => [
  ['no clouds at coverage 0 (under 1 % of pixels changed by the plugin)', result.shares?.[0] < 0.01],
  [
    'the clouds cover more of the globe as the coverage grows (0.25 < 0.5 < 0.8, by 2 points of the screen each; measured 5.6, 9.1, 11.9 lit and 10.3, 15.7, 19.3 unlit)',
    result.shares?.[0.25] + 0.02 < result.shares?.[0.5] && result.shares?.[0.5] + 0.02 < result.shares?.[0.8],
  ],
  [
    'the clouds stay the same from orbit as their rays move within the pixel (four pictures within 1 point of the screen; 3 when the ground cut them)',
    result.settled?.length === 4 && Math.max(...result.settled) - Math.min(...result.settled) < 0.01,
  ],
  [
    'overcast clouds leave no hole from orbit towards the limb (over 95 % of pixels white, north and south; 26 and 61 % when the ground cut them)',
    result.overcast?.north > 0.95 && result.overcast?.south > 0.95,
  ],
  ['half cover changes 8 to 30 % of the screen from orbit (the globe fills about 40 %)', result.shares?.[0.5] > 0.08 && result.shares?.[0.5] < 0.3],
]

/** The clouds' coverage maps, flat view and sky bands. */
const cloudMaps = result => [
  [
    'a coverage map overcast west of -30° and clear east of it: clouds west (over 40 % of pixels changed), none east (under 2 %)',
    result.map?.west > 0.4 && result.map?.east < 0.02,
  ],
  [
    'a coverage map overcast north of 25° N and a faint transparent haze south of it: clouds north (over 40 %), none south (under 2 %)',
    result.map?.north > 0.4 && result.map?.south < 0.02,
  ],
  [
    'no clouds on the flat map at coverage 0.8 (view settled, under 1 % of pixels changed)',
    result.flatView?.mode === '2d' && result.flatView?.morph === 1 && result.flat < 0.01,
  ],
  ['under the clouds, their bases change over 10 % of the sky band', result.sky > 0.1],
  ['towards the horizon from above, thick clouds change over 3 % of the band below it against a flat sheet', result.thick > 0.03],
]

/** The clouds' shadows on the ground (WebGPU only). */
const cloudShadows = result => [
  // Under the overcast's diffuse light (a quarter of the light above the deck) the shade is lighter than under a blue sky.
  [
    'overcast clouds shade the ground from the sun (mean luminance under 85 % of the same ground without shadows)',
    result.shadow?.overcast < result.shadow?.sunlit * 0.85,
  ],
  [
    'cumulus each shade their own part of the ground, with sunlit ground between (5 to 70 % of it shaded)',
    result.shadow?.cumulusShadedShare > 0.05 && result.shadow?.cumulusShadedShare < 0.7,
  ],
  [
    'under a low sun the towers of tall cumulus shade most of the ground, not all (75 to 99 % of it)',
    result.shadow?.lowSunShadedShare > 0.75 && result.shadow?.lowSunShadedShare < 0.99,
  ],
  [
    'clear skies cast no shadow (mean luminance within 2 levels of the ground without shadows)',
    Math.abs(result.shadow?.clear - result.shadow?.clearSunlit) < 2,
  ],
]

/** The passes a dry weather, a storm and rain register. */
const precipitationPasses = result => [
  ['a dry weather draws no pass', result.dryPasses?.length === 0 && result.dryAgainPasses?.length === 0],
  [
    'the effects stand by: the passes registered when dry are those of the storm',
    typeof result.dryRegistered === 'string' && result.dryRegistered.includes('precipitation') && result.dryRegistered === result.stormRegistered,
  ],
  [
    'rain adds one fused radiance pass after the clouds, and the drops on the lens last',
    result.rainPasses?.join() === 'precipitation:radiance:-50:fused,lens-droplets:radiance:50:unavailable',
  ],
]

/** What rain, snow, drying up and a storm draw. */
const precipitationDrawn = result => [
  ['the rain streaks the sky (over 0.5 % of its pixels beyond the noise, under 40 %)', result.rain > result.noise + 0.005 && result.rain < 0.4],
  ['snow dots it (under 10 %), on the same pass (uniforms only)', result.snow > result.noise + 0.005 && result.snow < 0.1 && result.snowKeptPass === true],
  ['drying up restores the sky (within 0.1 % of the noise)', result.dryAgain < result.noise + 0.001],
  [
    'a downpour with lightning adds the flashes and the wet lens, in order after the rain',
    result.stormPasses?.join() === 'precipitation:radiance:-50:fused,lightning:radiance:-40:fused,lens-droplets:radiance:50:unavailable',
  ],
  ['the lightning flashes and the lens is wet', result.stormPlugins?.flashes > 0 && result.stormPlugins?.wetness > 0.3],
  [
    'at a boltShare of 1, every flash since strikes as a bolt',
    result.stormPlugins?.boltShare === 1 &&
      result.stormPlugins.flashes > result.stormFlashesBefore.flashes &&
      result.stormPlugins.bolts - result.stormFlashesBefore.bolts === result.stormPlugins.flashes - result.stormFlashesBefore.flashes,
  ],
]

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = {
  'clouds, storm horizon': result => [
    ['no pale line where the sky shows between the ground and the clouds (under 10 levels brighter; 4.9, and 22 before)', result.pale < 10],
    ['nor a dark one (under 10)', result.dark < 10],
    ['from inside the storm, no step along the horizon (under 2 levels; 0 to 0.4, and 5.6 before)', result.insideStep < 2],
    ['a flash of lightning in the cloud a kilometre ahead lights it (over 20 levels brighter)', result.flash.lit > 20],
    ['and leaves none of its light behind (under 2 levels)', Math.abs(result.flash.after) < 2],
    ['rain stops at sea level where no ground has loaded (the foot of the picture over 5 warmer than the horizon; 10, and 1 before)', result.rainWarmth > 5],
  ],
  'clouds, placed storm': result => [
    ['the tower and the anvil stand over the horizon (their pixels change over 60 %; 96 and 89)', result.tower > 0.6 && result.anvil > 0.6],
    ['with clear air under the rim of the anvil (under 5 % changed)', result.underRim < 0.05],
    ['its shadow falls on the ground (over 50 % changed)', result.shadow > 0.5],
    ['the storm gone, the sky and the ground are as before (under 2 %)', result.after < 0.02],
  ],
  'clouds, bands': result => [
    ['a band stands in a clear layer (over 90 % of its pixels change)', result.overcast.band > 0.9],
    ['and the sky stays clear beside it (under 2 %)', result.overcast.beside < 0.02],
    ['a band of no cover clears an overcast (under 5 % of its pixels differ from a clear sky)', result.clearing.band < 0.05],
    ['beside which the overcast stays (over 80 %)', result.clearing.beside > 0.8],
  ],
  'clouds, in motion': result => [
    ['clouds keep their edges in flight (under 800 pixels off the picture at rest; 164 to 225, and 2,123 before)', result.changed < 800],
    ['a turn leaves no dots of cloud on an object before them (under 10 pixels; 3, and 76 before)', result.crossPixels > 1000 && result.cloudOnCross < 10],
  ],
  'clouds, flat deck': result => [
    ['inside a flat deck, the light that diffuses down through it shows (mean luminance over 130; 205, and 70 without it)', result.insideLuminance > 130],
    ['and inside cumulus the light around the camera (over 130; 186, and 76 without it)', result.insideCumulusLuminance > 130],
    [
      'createTransmittanceAlongRay fades an effect inside the deck with its distance, exponentially (3, 6 and 30 m: 0.56, 0.31, 0.003)',
      result.through[0] > 0.4 && result.through[0] < 0.7 && Math.abs(result.through[1] - result.through[0] ** 2) < 0.05 && result.through[2] < 0.02,
    ],
    [
      'createProbe reads the same thickness at the camera (0.19 per metre), with no sun left and light around it',
      Math.abs(Math.exp(-3 * result.probe[0].extinction) - result.through[0]) < 0.02 && result.probe[0].sun < 0.01 && result.probe[0].radiance > 0.02,
    ],
    ['under the deck, clear air and no sun', result.probe[1].extinction === 0 && result.probe[1].sun < 0.05 && result.probe[1].radiance === 0],
    ['over it, clear air in full sun', result.probe[2].extinction === 0 && result.probe[2].sun === 1 && result.probe[2].radiance === 0],
    ['a dark cross in front of the deck shows (over 1,500 pixels darker; 2,283)', result.darker > 1500],
    ['with no lighter fringe around it, where the clouds stopped short of it (under 50 pixels; 0, and 1,083 before)', result.lighter < 50],
    ['a glass pane on the translucent layer in front of the deck shows (over 3,000 orange pixels; 4,450)', result.glassInFront > 3000],
    ['and hardly behind it (under 200; 24)', result.glassBehind < 200],
  ],
  ...Object.fromEntries(
    ['webgpu', 'webgl2'].map(name => [`precipitation, ${name}`, result => [...precipitationPasses(result), ...precipitationDrawn(result)]]),
  ),
  'clouds, ultra': result => [
    ['inside the layer, the volumetric clouds surround the camera (over 20 % of pixels changed by the plugin)', result.inside > 0.2],
    [`no black dots inside the cloud, where the haze is measured to a point beside the camera (${result.black} black pixels)`, result.black === 0],
    // Measured 34 % under the iterated multiple scattering and 27 % under Hillaire's table (the default): the clouds draw the
    // same, but the haze around them is 3 to 4 levels bluer, and many pixels sit at the check's 20-level line.
    ['from above, they change over 25 % of the ground below the horizon', result.below > 0.25],
    ['and nothing in the sky above it (under 1 %: no clouds from behind the camera)', result.sky < 0.01],
  ],
  ...Object.fromEntries(
    ['webgpu', 'webgl2'].map(name => [
      `clouds, ${name}`,
      result => [...cloudCoverage(result), ...cloudMaps(result), ...(name === 'webgpu' ? cloudShadows(result) : [])],
    ]),
  ),
}
