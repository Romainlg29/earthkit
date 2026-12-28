// The map itself: precision, the fixture map in 3D and 2D, a terrain shading added late, React lifecycle and provider.

/** check name → assertions on its result, each [description, passes]. */
export const EXPECTATIONS = {
  'precision, highPrecision on': result => [
    ['1 cm spans more than 100 px', result.separationPx > 100],
    ['worst centroid error under 2 px', result.maxErrorPx !== null && result.maxErrorPx < 2],
  ],
  // Without 64-bit matrices the cubes collapse or jump; this proves the precision check can fail.
  'precision, highPrecision off': result => [['cubes lost or off by more than 5 px', result.maxErrorPx === null || result.maxErrorPx > 5]],
  'map with fixtures, atmosphere off': result => [
    ['more than 20 tiles loaded', result.tilesLoaded > 20],
    ['imagery drapes on terrain (over 50 % checker pixels)', result.greenShare > 0.5],
  ],
  'map with fixtures, atmosphere on': result => [
    ['more than 20 tiles loaded', result.tilesLoaded > 20],
    ['sky and haze render (over 50 % blue pixels)', result.blueSkyShare > 0.5],
    ['no black frame (under 5 % black pixels)', result.blackShare < 0.05],
  ],
  'terrain shading added after the first draw': result => [
    [
      "the terrain's new shader compiled in the background: no terrain pipeline created synchronously, at least one asynchronously",
      result.synchronousTerrainPipelines === 0 && result.asynchronousTerrainPipelines > 0,
    ],
    ['the tiles took the shading over (the ground under half as bright)', result.after < result.before * 0.5],
  ],
  'first tile swap, terrain': result => [
    ['tiles faded', result.fadingTiles > 0],
    [
      "the tiles' shader and their fading one compiled in the background: no terrain pipeline created synchronously",
      result.synchronousPipelines.length === 0 && result.backgroundPipelines.length === 2,
    ],
  ],
  // The flat map: the atmosphere fades out, so imagery shows unlit with or without it.
  'map with fixtures, 2d, atmosphere off': result => [
    ['view settled on the map', result.view?.mode === '2d' && result.view?.morph === 1],
    ['imagery drapes on the map (over 50 % checker pixels)', result.greenShare > 0.5],
  ],
  'map with fixtures, 2d, atmosphere on': result => [
    ['view settled on the map', result.view?.mode === '2d' && result.view?.morph === 1],
    ['imagery drapes on the map (over 50 % checker pixels)', result.greenShare > 0.5],
  ],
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
}
