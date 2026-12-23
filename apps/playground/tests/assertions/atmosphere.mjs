// The atmosphere: light shafts, precomputed textures, the stand-in sky, height fog and live haze.

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = {
  'haze, live': result => [
    ['the new haze reaches the same atmosphere (no remount, no lit shader compiles again)', result.sameAtmosphere === true],
    ['its lookup textures load again', result.reloading === true],
    ['the old sky stays on screen while they load (ready, old haze, no stand-in)', result.keptSky === true],
    ['its uniforms take the hazier extinction', result.hazyExtinction > result.clearExtinction * 3],
    ['the picture turns greyer', result.hazy.saturation < result.clear.saturation - 0.02],
  ],
  'thick haze over short paths': result => [['the haze over 20 and 200 m is within 1 % of its integral', result.shortPathError < 0.01]],
  'light shafts under the clouds': result => [
    ['the clouds shade the haze over the ground (over 3 % darker with light shafts)', result.withLuminance < result.withoutLuminance * 0.97],
    ['no black frame (under 5 % black pixels)', result.blackShare < 0.05],
  ],
  'precomputed atmosphere textures': result => [
    ['the exported file holds the textures, gzipped (2 to 4 MB)', result.fileBytes > 2e6 && result.fileBytes < 4e6],
    // No limit on the time: a fast GPU generates them sooner than a page downloads and unpacks the file.
    ['the second page loads them instead of generating them', result.fromPrecomputed === true],
    ['the sky and haze render (over 50 % blue pixels)', result.blueSkyShare > 0.5],
    ['the same image as with generated textures (under 2 % of pixels differ)', result.differingShare < 0.02],
  ],
  'stand-in sky': result => [
    ['the stand-in shows while the textures generate', result.readyBefore === false && result.shareBefore === 1],
    ['it draws a blue sky (over 80 % of the top tenth blue), over the ground where tiles are missing', result.standInTopBlueShare > 0.8],
    ['no black frame (under 5 % black pixels)', result.standInBlackShare < 0.05],
    ['it fades into the real sky (over 50 % blue pixels after)', result.realBlueSkyShare > 0.5],
    ['close to the real sky (its top tenth under 30 levels apart on average)', result.skyDifferenceLevels < 30],
  ],
  'map with fixtures, height fog': result => [
    ['fog fills the lowlands (over 50 % of the lower third bright and grey)', result.fogShare > 0.5],
    ['no black frame (under 5 % black pixels)', result.blackShare < 0.05],
  ],
}
